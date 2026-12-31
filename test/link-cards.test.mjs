import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { splitStatements } from '../jobs/lib/migrations.mjs';
import { drawCards, photograph, wantedCards } from '../jobs/lib/cards.mjs';
import { closingCard, consolesOf, hunterCard } from '../shared/cards.mjs';

/** THE PICTURE DISCORD SHOWS WITH A LINK, against a real SQLite database. */
let DatabaseSync = null;
try {
  ({ DatabaseSync } = await import('node:sqlite'));
} catch {
  DatabaseSync = null;
}
const needsSqlite = { skip: DatabaseSync ? false : 'node:sqlite needs Node 22.5 or newer' };
const read = (p) => readFile(new URL(p, import.meta.url), 'utf8');
const DAY = 86400000;
const NOW = Date.now();

async function open() {
  const d = new DatabaseSync(':memory:');
  d.exec(`
    CREATE TABLE members (psn_account_id TEXT, psn_online_id TEXT, avatar_url TEXT, rank INTEGER, points INTEGER,
      platinum INTEGER, gold INTEGER, silver INTEGER, bronze INTEGER, last_update_at INTEGER);
    CREATE TABLE games (np_comm_id TEXT, title TEXT, platform TEXT, icon_url TEXT, max_points INTEGER,
      closes_at INTEGER, unobtainable INTEGER, local_started INTEGER);
    CREATE TABLE trophies (np_comm_id TEXT, type TEXT, local_earned INTEGER);`);
  for (const f of ['046-member-consoles', '047-link-cards']) {
    for (const s of splitStatements(await read(`../migrations/${f}.sql`))) d.exec(s);
  }
  const who = d.prepare('INSERT INTO members VALUES (?,?,?,?,?,1,2,3,4,1)');
  who.run('a1', 'JFL__Leon', 'http://img/leon.png', 1, 900);
  who.run('a2', 'Pelziowo', 'http://img/pel.png', 2, 800);
  who.run('a3', 'Unranked', null, null, 0);
  const board = d.prepare('INSERT INTO member_consoles (psn_account_id, console, rank) VALUES (?,?,?)');
  board.run('a1', 'PS4', 2);
  board.run('a1', 'PS5', 1);
  board.run('a2', 'PS4', 1);
  const game = d.prepare("INSERT INTO games VALUES (?,?,'PS5','http://img/g.png',1341,?,?,?)");
  game.run('G1', 'New World', NOW + 27.5 * DAY, 0, 10);
  game.run('G2', 'Closed already', NOW - DAY, 0, 10);
  game.run('G3', 'Nobody has it', NOW + DAY, 0, 0);
  game.run('G4', 'Gone anyway', NOW + DAY, 1, 5);
  game.run('G5', 'Never closes', null, 0, 5);
  d.prepare("INSERT INTO trophies VALUES ('G1','platinum',6)").run();
  const shot = [];
  return {
    d, shot,
    async query(sql, p = []) { return d.prepare(sql).all(...p).map((r) => ({ ...r })); },
    async run(sql, p = []) { d.prepare(sql).run(...p); },
    keys: () => d.prepare('SELECT key, stamp FROM link_cards ORDER BY key').all().map((r) => ({ ...r })),
    opts: (more = {}) => ({
      now: NOW, log: () => {}, getPicture: async () => 'data:image/png;base64,AA',
      shoot: async (html) => { shot.push(html); return Buffer.from('JPG'); }, ...more,
    }),
  };
}

test('every ranked hunter and every game with an end date, nobody else', needsSqlite, async () => {
  const db = await open();
  assert.deepEqual((await wantedCards(db, { now: NOW })).map((c) => c.key), ['hunter:a1', 'hunter:a2', 'game:G1']);
});

test('nothing is drawn twice until something on it changes', needsSqlite, async () => {
  const db = await open();
  assert.deepEqual(await drawCards(db, db.opts()), { drawn: 3, same: 0, failed: 0, removed: 0 });
  assert.deepEqual(await drawCards(db, db.opts()), { drawn: 0, same: 3, failed: 0, removed: 0 });
  const before = db.keys();
  db.d.exec("UPDATE members SET points = 850 WHERE psn_account_id = 'a2'");
  assert.equal((await drawCards(db, db.opts())).drawn, 1);
  const after = db.keys();
  assert.notEqual(before[2].stamp, after[2].stamp, 'a new address, so Discord fetches it');
  assert.equal(before[1].stamp, after[1].stamp);
  assert.equal((await drawCards(db, db.opts({ now: NOW + DAY }))).drawn, 1, 'the countdown moves every night');
});

test('one hunter\'s scan draws one picture and clears nobody else\'s', needsSqlite, async () => {
  const db = await open();
  await drawCards(db, db.opts());
  db.d.exec("UPDATE members SET points = points + 1; UPDATE members SET rank = NULL WHERE psn_account_id = 'a1'");
  assert.deepEqual(await drawCards(db, db.opts({ accountId: 'a2' })), { drawn: 1, same: 0, failed: 0, removed: 0 });
  assert.equal(db.keys().length, 3);
  assert.equal((await drawCards(db, db.opts())).removed, 1, 'the nightly pass clears somebody who left');
});

test('a picture server having a bad day never costs a good picture', needsSqlite, async () => {
  const db = await open();
  const down = async () => { throw new Error('503'); };
  assert.equal((await drawCards(db, db.opts({ getPicture: down }))).drawn, 3, 'the first one is drawn without it');
  db.d.exec('UPDATE members SET points = points + 1');
  assert.equal((await drawCards(db, db.opts({ getPicture: down }))).drawn, 3, 'still down: the score moves on anyway');
  assert.equal((await drawCards(db, db.opts())).drawn, 3, 'and has another go');
  const good = db.keys();
  db.d.exec('UPDATE members SET points = points + 1');
  assert.equal((await drawCards(db, db.opts({ getPicture: down }))).failed, 2);
  assert.deepEqual(db.keys(), good, 'the old ones are kept');
});

test('no Chrome stops quietly after one try', needsSqlite, async () => {
  const db = await open();
  const said = [];
  const out = await drawCards(db, db.opts({ shoot: (h) => photograph(h, { chromes: ['no-such-browser'] }), log: (s) => said.push(s) }));
  assert.equal(out.drawn, 0);
  assert.equal(said.length, 1);
  assert.match(said[0], /no Chrome/);
});

const ASSETS = { font: 'F', mark: 'M', word: 'W', picture: null };
const LEON = { psn_online_id: 'JFL__Leon', rank: 25, points: 238188, platinum: 324, gold: 1, silver: 2, bronze: 3 };

test('the hunter picture says what their page says', () => {
  const out = hunterCard(LEON, 89, [{ console: 'PS5', rank: 103, total: 120 }], ASSETS);
  for (const x of ['JFL__Leon', '238,188', '25th', '103rd', 'PS5', '#b9bbbe']) assert.ok(out.includes(x), x);
  assert.ok(!/\bborder(?:-\w+)?:/.test(out), 'nothing leaning has an outline');
});

test('a closing game counts down, and is only red all over in its last month', () => {
  const g = { title: 'New World', platform: 'PS5', max_points: 1341, local_started: 10, platted: 6 };
  const soon = closingCard({ ...g, closes_at: NOW + 27.5 * DAY }, ASSETS, NOW);
  assert.match(soon, /class="q hot"/);
  assert.ok(soon.includes('>28<') && soon.includes('days left') && soon.includes('4 of 10 still in it'));
  assert.doesNotMatch(closingCard({ ...g, closes_at: NOW + 90 * DAY }, ASSETS, NOW), /class="q hot"/);
  assert.ok(closingCard({ ...g, closes_at: NOW + 0.5 * DAY }, ASSETS, NOW).includes('>day left<'));
  assert.equal(consolesOf('PS3,PSVITA,PS4'), 'PS3 / Vita / PS4');
});

test('a hostile name is only ever text', () => {
  assert.ok(!hunterCard({ ...LEON, psn_online_id: '<script>x' }, 89, [], ASSETS).includes('<script>x'));
});

/* ---- the website's half ---- */
const { onRequestGet } = await import('../functions/card/[[path]].js');
const { linkCard, page } = await import('../functions/_lib/page.js');
const ask = async (path, first) => {
  const bound = [];
  const res = await onRequestGet({
    env: { DB: { prepare: (sql) => ({ bind: (v) => { bound.push([sql, v]); return { first }; } }) } },
    params: { path }, request: new Request('https://x.test/card/a'),
  });
  return { res, bound };
};

test('the picture comes back as a picture', async () => {
  const { res, bound } = await ask(['hunter', 'JFL__Leon.jpg'], async () => ({ image: btoa('JPG') }));
  assert.equal(res.headers.get('content-type'), 'image/jpeg');
  assert.equal(await res.text(), 'JPG');
  assert.equal(bound[0][1], 'JFL__Leon');
});

test('no picture, no table or a silly address all give the ordinary one', async () => {
  for (const [path, first] of [
    [['hunter', 'Nobody.jpg'], async () => null],
    [['game', 'G1.jpg'], async () => { throw new Error('no such table: link_cards'); }],
    [['nonsense', 'x.jpg'], async () => ({ image: 'AA' })],
    [['hunter', '%E0%A4%A.jpg'], async () => ({ image: 'AA' })],
    [undefined, async () => null],
  ]) {
    const { res } = await ask(path, first);
    assert.equal(res.status, 302, String(path));
    assert.equal(res.headers.get('location'), 'https://x.test/og.png?v=2');
  }
});

test('a page points at its picture, or at the ordinary one', async () => {
  const env = (first) => ({ DB: { prepare: () => ({ bind: () => ({ first }) }) } });
  const card = await linkCard(env(async () => ({ stamp: 'abc' })), 'hunter:a1', 'hunter/JFL__Leon');
  assert.equal(card, '/card/hunter/JFL__Leon.jpg?v=abc');
  assert.match(page({ title: 'x', body: '', card }), /og:image" content="https:\/\/platinumintel\.co\.uk\/card\/hunter\/JFL__Leon\.jpg\?v=abc"/);
  const none = await linkCard(env(async () => { throw new Error('no such table'); }), 'k', 'p');
  assert.match(page({ title: 'x', body: '', card: none }), /og:image" content="[^"]*\/og\.png\?v=2"/);
});
