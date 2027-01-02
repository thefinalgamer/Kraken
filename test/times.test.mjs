/**
 * The time boost, from the rule to the board.
 *
 * The end to end half runs the real migration, the real settle and the real
 * rescore pieces against SQLite, because the whole idea rests on one claim: share
 * the boost across the trophies and everything that adds trophies up is right.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import {
  earnedBoostSql, gameHours, isTimed, ownValueSql, shareBoost, timeBoost, timeState, unpaidBoostSql,
} from '../shared/times.mjs';
import { settlePops } from '../jobs/lib/autopops.mjs';
import { timeCell } from '../functions/games.js';
import {
  applyCompletion, boostWithin, explainDelta, localMultiplier, scoreGameTrophies, withEarnerCounted,
} from '../shared/scoring.mjs';
import { hasTimes, loadBoosts, memberBoosts, settleTimes, timesFrom } from '../jobs/lib/times.mjs';
import { settleLocalRarity } from '../jobs/lib/settle.mjs';
import { splitStatements } from '../jobs/lib/migrations.mjs';

let DatabaseSync = null;
try { ({ DatabaseSync } = await import('node:sqlite')); } catch { /* skipped below */ }
const needsSqlite = { skip: !DatabaseSync && 'this Node has no SQLite' };
const sum = (list, key) => list.reduce((n, t) => n + (t[key] ?? 0), 0);

test('100 points for every full ten hours, from twenty, with no cap', () => {
  const at = (h) => timeBoost({ time_hours: h });
  assert.deepEqual([19.9, 20, 29.9, 30, 64.7, 125.3, 1423].map(at), [0, 200, 200, 300, 600, 1200, 14200]);
  assert.equal(timeBoost({ time_hours: null }), 0);
  assert.equal(timeBoost({}), 0);
});

test('a mod beats the measured time, and idle beats both', () => {
  assert.equal(gameHours({ time_hours: 748.9, time_typed: 190 }), 190);
  assert.equal(timeBoost({ time_hours: 748.9, time_typed: 190 }), 1900);
  assert.equal(timeBoost({ time_hours: 771, time_idle: 1 }), 0);
  assert.equal(timeBoost({ time_typed: 500, time_idle: 1 }), 0);
});

test('which stopwatch a game wears', () => {
  const g = (o) => timeState({ max_points: 100, ...o });
  assert.equal(g({ boost: 600, time_hours: 64 }), 'boost');
  assert.equal(g({ time_idle: 1, time_hours: 400 }), 'idle');
  assert.equal(g({}), 'none yet');
  assert.equal(g({ time_hours: 6 }), null);
  assert.equal(g({ time_hours: 0 }), null, 'nobody needed ten hours');
  assert.equal(timeState({ max_points: 0 }), null, 'shovelware wears nothing');
  assert.equal(g({ time_hours: 64, boost: 0 }), null, 'never promises points not paid yet');
  assert.ok(isTimed('PS3,PS4') && isTimed('PS5') && !isTimed('PS3') && !isTimed('PSVITA'));
});

const list = () => [
  { id: 0, type: 'platinum', rate: 2, group: 'default' },
  { id: 1, type: 'gold', rate: 5, group: 'default' },
  { id: 2, type: 'silver', rate: 30, group: 'default' },
  { id: 3, type: 'bronze', rate: 80, group: null },
  { id: 4, type: 'bronze', rate: 0.5, group: '001' },
];

test('the boost goes on main trophies only, and always adds up exactly', () => {
  for (const boost of [100, 200, 700, 1200, 14200]) {
    const plain = scoreGameTrophies(list());
    const paid = scoreGameTrophies(list(), undefined, null, { boost });
    assert.equal(sum(paid, 'boost'), boost);
    assert.equal(sum(paid, 'points'), sum(plain, 'points') + boost);
    assert.equal(paid[0].boost, 0, 'nothing on the platinum');
    assert.equal(paid[4].boost, 0, 'nothing on DLC');
    assert.equal(paid[4].points, plain[4].points);
    assert.ok(paid[1].boost > paid[2].boost && paid[2].boost > paid[3].boost);
  }
});

test('shovelware and locked games get no boost however long they take', () => {
  const easy = [{ id: 1, type: 'gold', rate: 90 }, { id: 2, type: 'bronze', rate: 95 }];
  assert.equal(sum(scoreGameTrophies(easy, undefined, null, { boost: 5000 }), 'points'), 0);
  assert.equal(sum(scoreGameTrophies(list(), undefined, null, { boost: 5000, locked: true }), 'points'), 0);
});

test('a list with no weighted trophy is shared evenly', () => {
  const t = shareBoost([{ id: 1, type: 'platinum', points: 5 }, { id: 2, type: null, points: 5 }], 101);
  assert.equal(sum(t, 'boost'), 101);
  assert.equal(sum(t, 'points'), 111);
});

test('a live pop corrects the rarity part and leaves the boost alone', () => {
  const base = Math.round(279 * localMultiplier(2, 15));
  assert.equal(withEarnerCounted(base + 40, 2, 15, 40), withEarnerCounted(base, 2, 15) + 40);
  assert.equal(withEarnerCounted(base, 2, 15, undefined), withEarnerCounted(base, 2, 15));
});

test('times: 100% first, main game if not, and quick games say so', () => {
  const row = (id, mn, mh, fn, fh) => [id, mn, mh, null, null, fn, fh, null, null, 0, 0, null, null];
  const want = timesFrom(
    [row('A', 3, 60, 8, 90), row('B', 4, 70, 1, null), row('C', 1, null, 1, null)],
    [{ np_comm_id: 'A', title_search: 'a' }, { np_comm_id: 'Q', title_search: 'quick' },
      { np_comm_id: 'L', title_search: 'lost one' }],
    ['lost one'],
  );
  assert.deepEqual(want.get('A'), { hours: 90, people: 8 });
  assert.deepEqual(want.get('B'), { hours: 70, people: 4 });
  assert.deepEqual(want.get('C'), { hours: null, people: 1 });
  assert.deepEqual(want.get('Q'), { hours: 0, people: 0 });
  assert.equal(want.has('L'), false, 'long, but never matched: no time yet');
});

const wrap = (d) => ({
  async query(sql, params = []) {
    if (/;\s*\S/.test(sql)) { d.exec(sql); return []; }
    const st = d.prepare(sql);
    return /^\s*(SELECT|WITH)/i.test(sql) ? st.all(...params) : (st.run(...params), []);
  },
  async run(sql, params = []) { await this.query(sql, params); },
  async one(sql, params = []) { return (await this.query(sql, params))[0] ?? null; },
  async runBatch(list_) { for (const s of list_) d.exec(s); },
  async getState(key) {
    const r = d.prepare('SELECT value FROM kv WHERE key = ?').get(key);
    return r ? JSON.parse(r.value) : null;
  },
});

const migration = () => readFile(new URL('../migrations/048-time-boost.sql', import.meta.url), 'utf8');

async function board({ migrate = true } = {}) {
  const d = new DatabaseSync(':memory:');
  d.exec(`
    CREATE TABLE games (np_comm_id TEXT PRIMARY KEY, title TEXT, title_search TEXT, platform TEXT,
      max_points INTEGER, trophy_count INTEGER, local_started INTEGER, points_locked INTEGER DEFAULT 0);
    CREATE TABLE trophies (np_comm_id TEXT, trophy_id INTEGER, type TEXT, earned_rate REAL, points INTEGER,
      local_earned INTEGER DEFAULT 0, group_id TEXT, PRIMARY KEY (np_comm_id, trophy_id));
    CREATE TABLE member_games (psn_account_id TEXT, np_comm_id TEXT, progress INTEGER, earned_total INTEGER,
      earned_ids TEXT, points INTEGER, PRIMARY KEY (psn_account_id, np_comm_id));
    CREATE TABLE members (psn_account_id TEXT, psn_online_id TEXT, raw_points INTEGER, points INTEGER, completion REAL);
    CREATE TABLE kv (key TEXT PRIMARY KEY, value TEXT, updated_at INTEGER);`);
  const game = (id, title, pts = 1) => {
    d.prepare('INSERT INTO games (np_comm_id, title, title_search, platform, max_points) VALUES (?,?,?,?,?)')
      .run(id, title, title.toLowerCase(), 'PS4', pts);
    for (const t of list()) {
      d.prepare('INSERT INTO trophies (np_comm_id, trophy_id, type, earned_rate, points, group_id) VALUES (?,?,?,?,0,?)')
        .run(id, t.id, t.type, t.rate, t.group);
    }
  };
  game('NPWR1', 'Long One');
  game('NPWR06221_00', 'Grand Theft Auto V');
  game('NPWR3', 'Quick One');
  const own = (who, id, ids, progress) => d.prepare('INSERT INTO member_games VALUES (?,?,?,?,?,0)')
    .run(who, id, progress, ids.length, JSON.stringify(ids));
  for (const id of ['NPWR1', 'NPWR06221_00', 'NPWR3']) {
    own('all', id, [0, 1, 2, 3, 4], 100);
    own('main', id, [0, 1, 2, 3], 80);
  }
  own('half', 'NPWR1', [1], 50);
  for (const who of ['all', 'main', 'half']) {
    d.prepare('INSERT INTO members VALUES (?,?,0,0,100)').run(who, who);
  }
  const kv = (k, v) => d.prepare('INSERT INTO kv VALUES (?,?,0)').run(k, JSON.stringify(v));
  kv('playtime_clean:meta', { parts: 1, unlinked: [] });
  kv('playtime_clean:0', [
    ['NPWR06221_00', 0, null, null, null, 6, 748.9, 1, 2, 0, 0, null, null],
    ['NPWR1', 1, null, null, null, 3, 93.3, 1, 2, 0, 0, null, null],
  ]);
  if (migrate) {
    for (const s of splitStatements(await migration())) d.exec(s);
    d.exec(await readFile(new URL('../migrations/050-auto-pops.sql', import.meta.url), 'utf8'));
  }
  return { d, db: wrap(d) };
}

test('end to end: the whole boost for the main game, a share for a share', needsSqlite, async () => {
  const { d, db } = await board();
  assert.equal(await hasTimes(db), true);
  await settleTimes(db);
  assert.deepEqual([...await loadBoosts(db)].sort(), [['NPWR06221_00', 1900], ['NPWR1', 900]],
    'GTA goes by the 190 typed in the migration, not the 749 measured');
  assert.equal(d.prepare("SELECT time_hours AS h FROM games WHERE np_comm_id = 'NPWR3'").get().h, 0);

  await settleLocalRarity(db, ['NPWR1', 'NPWR3']);
  const g = d.prepare("SELECT max_points, boost FROM games WHERE np_comm_id = 'NPWR1'").get();
  const quick = d.prepare("SELECT max_points, boost FROM games WHERE np_comm_id = 'NPWR3'").get();
  assert.equal(g.boost, 900);
  assert.equal(quick.boost, 0);

  const pts = (who, id) => d.prepare('SELECT points AS p FROM member_games WHERE psn_account_id = ? AND np_comm_id = ?').get(who, id).p;
  const base = (ids) => d.prepare(`SELECT SUM(points - boost) AS p FROM trophies WHERE np_comm_id = 'NPWR1' AND trophy_id IN (${ids})`).get().p;
  assert.equal(pts('all', 'NPWR1'), base('0,1,2,3,4') + 900);
  assert.equal(pts('main', 'NPWR1'), base('0,1,2,3') + 900, 'no DLC, and still the whole boost');
  assert.equal(pts('half', 'NPWR1'), base('1') + 600, 'the gold is 90 of the 135');
  assert.equal(g.max_points, pts('all', 'NPWR1'));

  const again = await settleLocalRarity(db, ['NPWR1', 'NPWR3']);
  assert.equal(again.trophies, 0, 'a second settle moves nothing');

  d.exec("UPDATE games SET time_idle = 1 WHERE np_comm_id = 'NPWR1'");
  await settleLocalRarity(db, ['NPWR1']);
  assert.equal(d.prepare("SELECT boost AS b FROM games WHERE np_comm_id = 'NPWR1'").get().b, 0);
  assert.equal(pts('all', 'NPWR1'), base('0,1,2,3,4'), 'idle takes it straight back off');
});

test('pushed before the migrate, everything prices as it did', needsSqlite, async () => {
  const { d, db } = await board({ migrate: false });
  assert.equal(await hasTimes(db), false);
  await settleLocalRarity(db, ['NPWR1']);
  assert.ok(d.prepare("SELECT max_points AS p FROM games WHERE np_comm_id = 'NPWR1'").get().p > 0);
});

test('half an answer from the hours job changes nothing', needsSqlite, async () => {
  const { d, db } = await board();
  await settleTimes(db);
  d.exec(`UPDATE kv SET value = '{"parts":2}' WHERE key = 'playtime_clean:meta'`);
  assert.equal(await settleTimes(db), null);
  assert.equal(d.prepare("SELECT time_hours AS h FROM games WHERE np_comm_id = 'NPWR1'").get().h, 93.3);
});

test('the rescore and the settle both pay it, and a fresh database has the columns', async () => {
  const read = (f) => readFile(new URL(`../${f}`, import.meta.url), 'utf8');
  for (const f of ['jobs/rescore.mjs', 'jobs/lib/settle.mjs']) {
    assert.match(await read(f), /boost: boosts\??\.get\(row\.np_comm_id\) \?\? 0/, `${f} passes it through`);
  }
  const schema = await read('schema.sql');
  for (const col of (await migration()).match(/ADD COLUMN \w+/g)) {
    assert.ok(schema.includes(col.split(' ').pop()), `${col} is in schema.sql`);
  }
});

test('completion never touches the boost', needsSqlite, async () => {
  /**
   * Martin, 2 January: "the points were not to be touched by peoples overall % its an
   * added thing on top, this would allow for smaller people to get good points".
   */
  assert.equal(applyCompletion(1000, 50), 500);
  assert.equal(applyCompletion(1900, 50, 900), 500 + 900);
  assert.equal(applyCompletion(1900, 100, 900), 1900);
  assert.equal(applyCompletion(1900, 0, 900), 0, 'nothing finished, nothing scored');

  // Worked back from a score, for the pages that do not hold the games.
  const score = applyCompletion(348565, 71.21, 79926);
  assert.ok(Math.abs(applyCompletion(348565, 71.21, boostWithin(348565, score, 71.21)) - score) <= 1);
  assert.equal(boostWithin(1000, 500, 50), 0, 'and none is none');

  // End to end: a settle by somebody else pays it whole.
  const { d, db } = await board();
  await settleTimes(db);
  d.exec('UPDATE members SET completion = 40');
  await settleLocalRarity(db, ['NPWR1', 'NPWR06221_00', 'NPWR3']);
  assert.deepEqual([...await memberBoosts(db, ['all', 'half', 'nobody'])],
    [['all', 2800], ['half', 600], ['nobody', 0]]);
  const m = d.prepare("SELECT raw_points, points FROM members WHERE psn_account_id = 'all'").get();
  assert.equal(m.points, Math.floor((m.raw_points - 2800) * 0.4) + 2800);
});

test('auto popped trophies pay no boost anywhere, and a popped version borrows its time', needsSqlite, async () => {
  const { d, db } = await board();
  // NPWR1 on PS5: same five trophies, and everybody here moved a save, so it measured minutes.
  d.exec(`UPDATE games SET trophy_count = 5;
    INSERT INTO games (np_comm_id, title, title_search, platform, max_points, trophy_count)
      VALUES ('NPWR5', 'Long One', 'long one', 'PS5', 1, 5);
    INSERT INTO trophies (np_comm_id, trophy_id, type, earned_rate, points, group_id)
      SELECT 'NPWR5', trophy_id, type, earned_rate, 0, group_id FROM trophies WHERE np_comm_id = 'NPWR1';
    INSERT INTO members VALUES ('legit', 'legit', 0, 0, 100);
    INSERT INTO member_games VALUES ('all', 'NPWR5', 100, 5, '[0,1,2,3,4]', 0), ('half', 'NPWR5', 80, 4, '[0,1,2,3]', 0),
      ('legit', 'NPWR5', 80, 4, '[0,1,2,3]', 0);
    INSERT INTO auto_pops VALUES ('all', 'NPWR5', 5, '[0,1,2,3]', 9, 9), ('half', 'NPWR5', 4, '[1,2]', 9, 9);`);
  await settleTimes(db);
  assert.equal(d.prepare("SELECT time_hours AS h FROM games WHERE np_comm_id = 'NPWR5'").get().h, 93.3);
  assert.equal(d.prepare("SELECT time_people AS p FROM games WHERE np_comm_id = 'NPWR5'").get().p, 0);

  const left = await settlePops(db);
  assert.deepEqual([...left.get('all NPWR5')], [0, 1, 2, 3]);
  // 'half' only ever had trophy 1 on PS4, so 2 is paid on PS5 or it is paid nowhere.
  assert.deepEqual([...left.get('half NPWR5')], [1]);
  assert.equal(d.prepare("SELECT popped AS p FROM auto_pops WHERE psn_account_id = 'half'").get().p, '[1]');

  await settleLocalRarity(db, ['NPWR1', 'NPWR5']);
  const row = (who) => d.prepare(`SELECT mg.points, g.max_points AS full, ${ownValueSql()}, ${earnedBoostSql()} AS mine,
      ${unpaidBoostSql()} AS unpaid FROM member_games mg JOIN games g ON g.np_comm_id = mg.np_comm_id
      WHERE mg.psn_account_id = ? AND mg.np_comm_id = 'NPWR5'`).get(who);
  const all = row('all');
  assert.equal(all.mine, 0);
  assert.equal(all.unpaid, 900);
  assert.equal(all.points, all.full - 900, 'the normal points are all still there');
  assert.equal(all.max_points, all.points, 'so it reads as finished');
  assert.equal(all.boost, 0);
  const legit = row('legit');
  assert.equal(legit.mine, 900, 'really played it, really paid');
  const half = row('half');
  assert.equal(half.mine + half.unpaid, 900);
  assert.ok(half.mine > 0 && half.unpaid > 0);

  const extra = await memberBoosts(db, ['all', 'legit', 'half']);
  assert.equal(extra.get('all'), 900, 'once, on PS4');
  assert.equal(extra.get('legit'), 900);
  for (const who of ['all', 'legit', 'half']) {
    const m = d.prepare('SELECT raw_points AS r, points AS p FROM members WHERE psn_account_id = ?').get(who);
    const sumOf = d.prepare('SELECT SUM(points) AS s FROM member_games WHERE psn_account_id = ?').get(who).s;
    assert.equal(m.r, sumOf);
    assert.equal(m.p, applyCompletion(m.r, 100, extra.get(who)));
  }
  assert.equal((await settleLocalRarity(db, ['NPWR1', 'NPWR5'])).trophies, 0);

  const game = { max_points: 5000, boost: 900, time_hours: 93.3 };
  assert.match(timeCell(game, all), /No boost<\/b><small>Auto popped/);
  assert.match(timeCell(game, legit), /\+900/);
  assert.match(timeCell(game, half), new RegExp(`\\+${half.boost}<`));
});

test('every place that adds up a member\'s points takes auto pops off', async () => {
  const read = (f) => readFile(new URL(`../${f}`, import.meta.url), 'utf8');
  for (const f of ['jobs/rescore.mjs', 'jobs/lib/settle.mjs', 'jobs/scan.mjs']) {
    assert.match(await read(f), /points -= unpaid\.get\(/, f);
  }
  assert.match(await read('worker/src/live.mjs'), /popped\.has\(id\) \? boostOn\(id\)/);
});

test('an update says what the boost did, at full price', () => {
  const d = explainDelta({
    earnedRaw: 300, earnedBoost: 200, rawBefore: 1000, rawAfter: 1300,
    completionBefore: 50, completionAfter: 60, boostBefore: 400, boostAfter: 600,
  });
  assert.equal(d.earned, 50 + 200);
  assert.equal(d.backlog, 70);
  assert.equal(d.drift, 0);
  assert.equal(d.net, d.earned + d.backlog + d.drift);
});
