import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { CONSOLES, CONSOLES_SQL, rankConsoles, settleConsoles } from '../jobs/lib/consoles.mjs';
import { COMPLETION_SQL } from '../jobs/lib/completion.mjs';
import { applyCompletion } from '../shared/scoring.mjs';
import { splitStatements } from '../jobs/lib/migrations.mjs';

/**
 * THE CONSOLE BOARDS, run against a real SQLite database.
 *
 * Martin, 30 December: "its going to be leaderboard but only ps5 games". These
 * hold it to that: the same scoring as All-time, one console's games, and
 * nothing it does can reach a Discord rank.
 */
let DatabaseSync = null;
try {
  ({ DatabaseSync } = await import('node:sqlite'));
} catch {
  DatabaseSync = null;
}
const needsSqlite = { skip: DatabaseSync ? false : 'node:sqlite needs Node 22.5 or newer' };

const read = (path) => readFile(new URL(path, import.meta.url), 'utf8');
const MIGRATION = await read('../migrations/046-member-consoles.sql');

/** A D1-shaped face on node:sqlite, recording what is written. */
function open({ migrated = true } = {}) {
  const d = new DatabaseSync(':memory:');
  d.exec(`
    CREATE TABLE members (psn_account_id TEXT, psn_online_id TEXT, last_update_at INTEGER,
                          points INTEGER, rank INTEGER, prev_rank INTEGER);
    CREATE TABLE games (np_comm_id TEXT PRIMARY KEY, platform TEXT, max_points INTEGER,
                        completion_weight INTEGER, boost INTEGER NOT NULL DEFAULT 0);
    CREATE TABLE trophies (np_comm_id TEXT, trophy_id INTEGER, points INTEGER, boost INTEGER);
    CREATE TABLE auto_pops (psn_account_id TEXT, np_comm_id TEXT, earned INTEGER, popped TEXT, popped_at INTEGER, checked_at INTEGER, PRIMARY KEY (psn_account_id, np_comm_id));
    CREATE TABLE member_games (psn_account_id TEXT, np_comm_id TEXT, points INTEGER,
                               earned_total INTEGER, earned_gold INTEGER DEFAULT 0,
                               earned_silver INTEGER DEFAULT 0, earned_bronze INTEGER DEFAULT 0,
                               progress INTEGER, earned_ids TEXT);
  `);
  if (migrated) for (const s of splitStatements(MIGRATION)) d.exec(s);
  const writes = [];
  return {
    d,
    writes,
    member: (id, name = id, scanned = 1) =>
      d.prepare('INSERT INTO members VALUES (?,?,?,999,1,2)').run(id, name, scanned),
    game: (id, platform, max = 1000, weight = 150) =>
      d.prepare('INSERT INTO games VALUES (?,?,?,?,0)').run(id, platform, max, weight),
    /** Ten bronzes is a whole game: 150 of 150. */
    owns: (who, id, points, bronze = 10) =>
      d.prepare('INSERT INTO member_games VALUES (?,?,?,?,0,0,?,?,NULL)')
        .run(who, id, points, bronze, bronze, bronze * 10),
    async query(sql, params = []) { return d.prepare(sql).all(...params).map((r) => ({ ...r })); },
    async runBatch(list) { for (const s of list) { writes.push(s); d.exec(s); } },
    board: (c) => d.prepare('SELECT * FROM member_consoles WHERE console = ? ORDER BY rank').all(c)
      .map((r) => ({ ...r })),
  };
}

test('each stack counts on its own board and nowhere else', needsSqlite, async () => {
  const db = open();
  db.member('a');
  db.game('G5', 'PS5'); db.game('G4', 'PS4');
  db.owns('a', 'G5', 500); db.owns('a', 'G4', 300);
  await settleConsoles(db);

  assert.equal(db.board('PS5')[0].points, 500);
  assert.equal(db.board('PS4')[0].points, 300);
  assert.equal(db.board('PS3').length, 0, 'nothing on PS3, so no row and no badge');
});

test('one list shared by several consoles counts once, and Vita only gets its own', needsSqlite, async () => {
  const db = open();
  db.member('a');
  db.game('X', 'PS3,PSVITA,PS4'); db.game('Y', 'PS3,PSVITA'); db.game('Z', 'PS5,PSPC');
  db.game('V', 'PSVITA');
  db.owns('a', 'X', 100); db.owns('a', 'Y', 20); db.owns('a', 'Z', 3); db.owns('a', 'V', 7000);
  await settleConsoles(db);

  assert.deepEqual(CONSOLES.map((c) => db.board(c)[0].points), [3, 100, 20, 7000]);
});

test('completion comes from that console only, and multiplies its points', needsSqlite, async () => {
  const db = open();
  db.member('a');
  db.game('G5', 'PS5'); db.game('G3', 'PS3');
  db.owns('a', 'G5', 1000, 10);
  db.owns('a', 'G3', 1000, 2);
  await settleConsoles(db);

  const [ps5] = db.board('PS5');
  assert.equal(ps5.completion, 100, 'an abandoned PS3 game does not touch PS5');
  assert.equal(ps5.points, 1000);
  const [ps3] = db.board('PS3');
  assert.equal(ps3.completion, 20);
  assert.equal(ps3.points, applyCompletion(1000, 20));
});

test('worthless and never-started games stay out of completion but still count as owned', needsSqlite, async () => {
  const db = open();
  db.member('a');
  db.game('REAL', 'PS5'); db.game('JUNK', 'PS5', 0); db.game('COLD', 'PS5');
  db.owns('a', 'REAL', 400, 10); db.owns('a', 'JUNK', 0, 5); db.owns('a', 'COLD', 0, 0);
  await settleConsoles(db);

  const [row] = db.board('PS5');
  assert.equal(row.completion, 100);
  assert.equal(row.projects, 3);
  assert.equal(row.completed, 1);
  assert.equal(row.trophies, 15);
});

test('it agrees with the All-time completion rule on a one-console library', needsSqlite, async () => {
  const db = open();
  db.member('a');
  db.game('A', 'PS5', 1000, 700); db.game('B', 'PS5', 1000, 1330);
  db.game('C', 'PS5', 0, 900); db.game('D', 'PS5', 50, 400);
  db.owns('a', 'A', 10, 7); db.owns('a', 'B', 90, 31); db.owns('a', 'C', 0, 9); db.owns('a', 'D', 0, 0);
  const allTime = db.d.prepare(COMPLETION_SQL).get('a');
  const console_ = db.d.prepare(CONSOLES_SQL).get();
  assert.equal(console_.earned, allTime.earned);
  assert.equal(console_.defined, allTime.defined);
});

test('ranked by points, then by name, and only among people on that console', () => {
  const total = (id, console, raw) => ({
    psn_account_id: id, psn_online_id: id, console, raw_points: raw, earned: 1, defined: 1,
  });
  const rows = rankConsoles([
    total('zed', 'PS5', 50), total('Abe', 'PS5', 50), total('top', 'PS5', 90),
    total('none', 'PS5', 0), total('zed', 'PS3', 5),
  ]);
  assert.deepEqual(
    rows.map((r) => [r.console, r.rank, r.psn_online_id]),
    [['PS5', 1, 'top'], ['PS5', 2, 'Abe'], ['PS5', 3, 'zed'], ['PS3', 1, 'zed']],
  );
});

test('a second night where nothing moved writes nothing', needsSqlite, async () => {
  const db = open();
  db.member('a'); db.member('b');
  db.game('G', 'PS5');
  db.owns('a', 'G', 500); db.owns('b', 'G', 400, 7);
  const first = await settleConsoles(db);
  assert.equal(first.written, 2);

  db.writes.length = 0;
  const second = await settleConsoles(db);
  assert.equal(second.written, 0);
  assert.deepEqual(db.writes, []);
});

test('an overtake moves prev_rank, and it holds until they next move', needsSqlite, async () => {
  const db = open();
  db.member('a'); db.member('b');
  db.game('G', 'PS5');
  db.owns('a', 'G', 500); db.owns('b', 'G', 400);
  await settleConsoles(db);
  assert.equal(db.board('PS5')[0].prev_rank, null, 'nobody has moved on the first night');

  db.d.exec("UPDATE member_games SET points = 600 WHERE psn_account_id = 'b'");
  await settleConsoles(db);
  await settleConsoles(db);
  assert.deepEqual(
    db.board('PS5').map((r) => [r.psn_account_id, r.rank, r.prev_rank]),
    [['b', 1, 2], ['a', 2, 1]],
  );
});

test('somebody who leaves is taken off, and an unscanned member never appears', needsSqlite, async () => {
  const db = open();
  db.member('a'); db.member('b'); db.member('new', 'new', null);
  db.game('G', 'PS5');
  db.owns('a', 'G', 500); db.owns('b', 'G', 400); db.owns('new', 'G', 900);
  await settleConsoles(db);
  assert.deepEqual(db.board('PS5').map((r) => r.psn_account_id), ['a', 'b']);

  db.d.exec("DELETE FROM members WHERE psn_account_id = 'a'");
  const { removed } = await settleConsoles(db);
  assert.equal(removed, 1);
  assert.deepEqual(db.board('PS5').map((r) => [r.psn_account_id, r.rank]), [['b', 1]]);
});

test('it never touches All-time', needsSqlite, async () => {
  const db = open();
  db.member('a');
  db.game('G', 'PS5'); db.owns('a', 'G', 500);
  const before = db.d.prepare('SELECT * FROM members').all();
  await settleConsoles(db);
  assert.deepEqual(db.d.prepare('SELECT * FROM members').all(), before);
  assert.ok(db.writes.length > 0);
  for (const sql of db.writes) assert.match(sql, /^(INSERT OR REPLACE INTO|DELETE FROM) member_consoles /);
});

test('without migration 046 it fails before the expensive query', needsSqlite, async () => {
  const db = open({ migrated: false });
  const asked = [];
  const query = db.query;
  db.query = (sql) => { asked.push(sql); return query(sql); };
  await assert.rejects(settleConsoles(db), /no such table/);
  assert.equal(asked.length, 1);
});

test('the rescore runs it after ranking, and survives it failing', async () => {
  const src = await read('../jobs/rescore.mjs');
  const main = src.slice(src.indexOf('async function main()'));
  const ranks = main.indexOf('await recomputeRanks()');
  const call = main.indexOf('await settleConsoles(db)');
  assert.ok(ranks > 0 && call > ranks, 'the prices have to be final first');
  assert.match(main.slice(ranks, call), /try \{/);
  assert.match(main.slice(call, call + 600), /catch \(err\)/);
});

test('/update moves that member at once, and reads nobody else\'s games', needsSqlite, async () => {
  const db = open();
  db.member('a'); db.member('b');
  db.game('G', 'PS5'); db.game('H', 'PS3');
  db.owns('a', 'G', 500); db.owns('b', 'G', 400); db.owns('b', 'H', 50);
  await settleConsoles(db);

  // b overtakes on PS5 and empties PS3. a's price moved too, but a did not scan.
  db.d.exec("UPDATE member_games SET points = 600 WHERE psn_account_id = 'b' AND np_comm_id = 'G'");
  db.d.exec("UPDATE member_games SET points = 0 WHERE np_comm_id = 'H'");
  db.d.exec("UPDATE member_games SET points = 499 WHERE psn_account_id = 'a'");
  const asked = [];
  const query = db.query;
  db.query = (sql, params) => { asked.push({ sql, params }); return query(sql, params); };
  const { removed } = await settleConsoles(db, { accountId: 'b' });

  assert.deepEqual(
    db.board('PS5').map((r) => [r.psn_account_id, r.rank, r.prev_rank, r.points]),
    [['b', 1, 2, 600], ['a', 2, 1, 500]],
    'a keeps the stored score until the rescore',
  );
  assert.equal(removed, 1, 'no points on PS3 any more, so no row');
  const heavy = asked.filter((q) => /JOIN member_games/.test(q.sql));
  assert.equal(heavy.length, 1);
  assert.match(heavy[0].sql, /m\.psn_account_id = \?/);
  assert.deepEqual(heavy[0].params, ['b']);
});

test('one member at a time ends up exactly where the full pass does', needsSqlite, async () => {
  const build = () => {
    const db = open();
    for (const m of ['a', 'b', 'c']) db.member(m);
    db.game('G5', 'PS5'); db.game('G4', 'PS4'); db.game('G43', 'PS3,PS4');
    db.owns('a', 'G5', 500, 7); db.owns('b', 'G5', 450); db.owns('c', 'G4', 90);
    db.owns('b', 'G43', 90); db.owns('a', 'G43', 10, 1);
    return db;
  };
  const all = build(); const each = build();
  await settleConsoles(all);
  for (const m of ['c', 'a', 'b']) await settleConsoles(each, { accountId: m });
  const strip = (db) => CONSOLES.map((c) => db.board(c).map(({ prev_rank, ...r }) => r));
  assert.deepEqual(strip(each), strip(all));
});

test('the scan calls it for the member who scanned, and survives it failing', async () => {
  const src = await read('../jobs/scan.mjs');
  const ranks = src.indexOf('const movements = await recomputeRanks()');
  const call = src.indexOf('await settleConsoles(db, { accountId: member.psn_account_id })');
  assert.ok(ranks > 0 && call > ranks);
  assert.match(src.slice(ranks, call), /try \{/);
  assert.match(src.slice(call, call + 120), /catch \(err\)/);
});
