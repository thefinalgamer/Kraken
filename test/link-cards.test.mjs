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

/* ---- the bot's messages ---- */
const { updateCard, gameCard } = await import('../shared/cards.mjs');
const { drawUpdate, drawGame } = await import('../jobs/lib/cards.mjs');
const { updateNotes, rankPicture, projectNotes } = await import('../shared/ui.mjs');
const words = (blocks) => JSON.stringify(blocks);

test('an update is teal going up, red going down and purple only for a stream', () => {
  const u = { name: 'Ziune', rank: 49, total: 89, points: 71221, completion: 32.649, net: -30, cups: { silver: 1, bronze: 3 } };
  const down = updateCard(u, ASSETS);
  for (const x of ['\u221230', '#e5342c', '49th', '71,221', '32.64%', '+3']) assert.ok(down.includes(x), x);
  assert.ok(!down.includes('#b07dff'));
  assert.match(updateCard({ ...u, net: 1818 }, ASSETS), /--c:#20b899"><b>\+1,818</);
  const live = updateCard({ ...u, net: 5, live: { count: 32, length: '8h 18m', cups: { gold: 10 } } }, ASSETS);
  assert.ok(live.includes('class="q air"') && live.includes('<b>32</b>') && live.includes('earned live') && live.includes('+10'));
  assert.ok(updateCard({ ...u, live: { count: 2, still: true, cups: {} } }, ASSETS).includes('live so far'), 'still on air');
});

test('a finished game says what was banked and what it is worth', () => {
  const g = { title: 'Nioh 3', platform: 'PS5', points: 3698, worth: 4156, owners: 6, done: 3 };
  const out = gameCard('completed', 'StinkyMinkie', g, ASSETS);
  for (const x of ['100%', '+3,698', 'of 4,156 points, 3rd here to finish it', 'StinkyMinkie']) assert.ok(out.includes(x), x);
  assert.ok(gameCard('completed', 'x', { ...g, points: 4156, done: 1 }, ASSETS).includes('>points, first here to finish it'));
  const fresh = gameCard('new', 'Pig', { ...g, done: 0, closes_at: NOW + 151.5 * DAY }, ASSETS, NOW);
  assert.ok(fresh.includes('NEW') && fresh.includes('152 days left') && fresh.includes('none of 6 have finished it'));
  assert.ok(!gameCard('new', 'x', { ...g, closes_at: NOW - DAY }, ASSETS, NOW).includes('days left'), 'already closed');
  assert.ok(!gameCard('new', '<script>x', g, ASSETS).includes('<script>x'));
});

const RESULT = {
  updateNo: 4782, gamesChanged: 1, changelog: [], delta: { net: -30, earned: 10, drift: -41 },
  before: { platinum: 0, gold: 0, silver: 1, bronze: 1, projects: 5, completed: 1, completion: 32.63 },
  after: { platinum: 0, gold: 0, silver: 2, bronze: 4, projects: 5, completed: 2, completion: 32.64 },
};
const WHO = { psn_account_id: 'a', psn_online_id: 'Ziune', discord_id: '1' };

test('the update picture is drawn from what the scan just saved', async () => {
  let html = '';
  const db = { one: async () => ({ rank: 49, points: 71221, completion: 32.64, total: 89 }), query: async () => [{ type: 'gold', n: 4 }] };
  const opts = { getPicture: async () => null, shoot: async (h) => { html = h; return Buffer.from('J'); } };
  const pic = await drawUpdate(db, WHO, RESULT, null, opts);
  assert.ok(html.includes('71,221') && html.includes('+3') && html.includes('finished'));
  assert.equal(pic.alt, 'Ziune, update 4782. 1 silver, 3 bronze. down 30 points to 71,221');
  const live = await drawUpdate(db, WHO, RESULT, { count: 4, durationMs: 29891000, from: 1, to: 2 }, opts);
  assert.match(live.alt, /finished streaming: 4 earned live in 8h 18m\. 4 gold/);
});

test('a picture that cannot be drawn is null, never an error', async () => {
  const bad = { getPicture: async () => null, shoot: async () => { throw new Error('no Chrome'); }, log: () => {} };
  assert.equal(await drawUpdate({ one: async () => ({}) }, WHO, RESULT, null, bad), null);
  assert.equal(await drawUpdate({ one: async () => { throw new Error('D1'); } }, WHO, RESULT, null, bad), null);
  assert.equal(await drawGame('new', WHO, { title: 'x' }, bad), null);
});

test('the words under an update say why, and never say it twice', () => {
  const why = (o) => words(updateNotes({ member: WHO, ...RESULT, ...o }));
  assert.match(why({}), /Why the drop\?.*Nothing was taken away/);
  assert.match(why({}), /changelog:4782/);
  assert.match(why({ delta: { net: 900, earned: 400, backlog: 500 } }), /Backlog payout: \+500/);
  assert.match(why({ delta: { net: -9, earned: 0, backlog: -9 }, grew: [{ title: 'GTA V', added: 3 }] }), /GTA V got new DLC trophies/);
  assert.match(why({ delta: { net: 5, earned: 0, drift: 5 } }), /too common to score/, 'they did earn something');
  assert.doesNotMatch(why({ delta: { net: 5, earned: 0, drift: 5 }, after: RESULT.before }), /too common to score/);
  assert.match(why({ gamesChanged: 0 }), /My rank/);
  assert.doesNotMatch(why({ gamesChanged: 0 }), /View changelog/);
});

test('My rank only shows the picture while it is still true', () => {
  const m = { psn_online_id: 'JFL__Leon', rank: 25, prev_rank: 24, points: 238188, completion: 89.24 };
  const out = words(rankPicture(m, { total: 89, above: { points: 238208, psn_online_id: 'Fear' }, below: { points: 233309, psn_online_id: 'crus' }, stamp: '25-238188-abc' }));
  assert.match(out, /card\/hunter\/JFL__Leon\.jpg\?v=25-238188-abc/);
  assert.match(out, /\*\*20\*\* behind Fear/);
  assert.match(out, /\*\*4,879\*\* ahead of crus/);
  for (const stamp of ['26-238188-abc', '25-238187-abc', 'abc', null]) assert.equal(rankPicture(m, { stamp }), null, String(stamp));
});

test('Discord gets the picture as an upload, and the text card if it says no', async () => {
  process.env.DISCORD_UPDATES_CHANNEL_ID = '123';
  process.env.DISCORD_BOT_TOKEN = 'x';
  process.env.DISCORD_COMPLETED_CHANNEL_ID = '456';
  const { postUpdateResult, postProjects } = await import('../jobs/lib/discord.mjs');
  const real = globalThis.fetch;
  const sent = [];
  let refuse = false;
  globalThis.fetch = async (url, o) => {
    const form = o.body instanceof FormData;
    sent.push({ form, body: form ? JSON.parse(o.body.get('payload_json')) : JSON.parse(o.body), file: form && o.body.get('files[0]'), type: o.headers['Content-Type'] });
    if (form && refuse) return { ok: false, status: 403, text: async () => '{"code":50013}' };
    return { ok: true, status: 200, json: async () => ({ id: '1' }) };
  };
  try {
    const draw = async () => ({ jpg: Buffer.from('JPG'), alt: 'what it says' });
    await postUpdateResult({ member: WHO, result: RESULT, draw });
    assert.equal(sent.length, 1);
    assert.equal(sent[0].type, undefined, 'the form sets its own, with the boundary in it');
    assert.equal(sent[0].file.name, 'card.jpg');
    assert.deepEqual(sent[0].body.attachments, [{ id: 0, filename: 'card.jpg' }]);
    assert.deepEqual(sent[0].body.components[0], { type: 12, items: [{ media: { url: 'attachment://card.jpg' }, description: 'what it says' }] });
    assert.doesNotMatch(words(sent[0].body), /Update No\. 4782[^·]*\\n\\n.*New projects/, 'not the old card as well');

    sent.length = 0; refuse = true;
    await postUpdateResult({ member: WHO, result: RESULT, draw });
    assert.deepEqual(sent.map((s) => s.form), [true, false]);
    assert.match(words(sent[1].body), /Ziune update finished/);

    sent.length = 0; refuse = false;
    await postUpdateResult({ member: WHO, result: RESULT, draw: async () => null });
    assert.deepEqual(sent.map((s) => s.form), [false], 'nothing drawn, the words go out');

    sent.length = 0;
    const games = ['A', 'B'].map((id, i) => ({ np_comm_id: id, title: `Game ${id}`, max_points: 100 - i, member_points: 50, completed_here: 1, local_started: 2 }));
    const db = { one: async () => ({ completion: 80 }), query: async () => games };
    await postProjects(db, WHO, { changelog: games.map((g) => ({ np_comm_id: g.np_comm_id, kind: 'completed', progress_to: 100 })) }, { draw });
    assert.equal(sent.length, 1);
    assert.ok(sent[0].form);
    assert.match(words(sent[0].body), /Also finished:.*Game B/);
    assert.match(words(sent[0].body), /gamecard:A/);
  } finally {
    globalThis.fetch = real;
  }
});

test('a mod warning goes under the picture', () => {
  const out = words(projectNotes(WHO, 'new', [{ np_comm_id: 'A', title: 'x', unobtainable: 1, unobtainable_note: 'Servers are off.' }]));
  assert.match(out, /cannot be earned.*Servers are off/);
});

/* ---- #contested, the message that stays put ---- */
const { drawContested } = await import('../jobs/lib/cards.mjs');
const { contestedCard } = await import('../shared/cards.mjs');
const STUCK = [
  { np_comm_id: 'N', title: 'New World', local_started: 10, platted_here: 6, multiplier: 1.2709, closes_at: NOW + 27.5 * DAY },
  { np_comm_id: 'L5', title: 'LEGO® 2K Drive', local_started: 13, platted_here: 5, multiplier: 1.57, closes_at: NOW + 151.5 * DAY },
  { np_comm_id: 'L4', title: 'LEGO® 2K Drive', local_started: 8, platted_here: 3, multiplier: 1.56, closes_at: NOW + 151.5 * DAY },
  ...Array.from({ length: 12 }, (_, i) => ({ np_comm_id: `G${i}`, title: `Game ${i}`, local_started: 11, platted_here: 0, multiplier: 3, closes_at: null })),
];

test('contested leads with what closes next, and counts a game and a person once', async () => {
  let html = '';
  let size = null;
  const asked = [];
  const db = { one: async (sql, p) => { asked.push(p); return { owners: 16, done: 6 }; } };
  const pic = await drawContested(db, STUCK, {
    now: NOW, getPicture: async () => null, shoot: async (h, s) => { html = h; size = s; return Buffer.from('J'); },
  });
  assert.deepEqual(asked, [['L5', 'L4']], 'only the double is looked up');
  const list = html.slice(html.indexOf('<div class="hd">'), html.indexOf('</ul>'));
  assert.equal((list.match(/<li/g) ?? []).length, 8, 'nine games with the big one');
  assert.equal((list.match(/LEGO/g) ?? []).length, 1);
  assert.match(list, /hero hot[\s\S]*28 days[\s\S]*New World[\s\S]*×1\.27[\s\S]*4 of 10 stuck/);
  assert.match(list, /152 days<\/em>10 of 16 stuck/);
  assert.match(list, /×3</, 'not 3.00');
  assert.deepEqual(size, { width: 800, height: 102 + 310 + 8 * 120 + 8 });
  assert.match(pic.alt, /^Contested\. New World, 4 of 10 stuck\. LEGO/);
  assert.ok(!/\bborder(?!-radius)(?:-\w+)?:/.test(html));
});

test('with nothing closing it leads with what we are most stuck on', () => {
  const { html, height } = contestedCard([{ title: 'Brawlhalla', owners: 14, stuck: 14, multiplier: 3 }], ASSETS, NOW);
  assert.match(html, /class="tab">14 stuck</);
  assert.doesNotMatch(html, /hero hot/);
  assert.equal(height, 420);
});

test('the contested message is edited, falls back to words, and is only reposted when gone', async () => {
  process.env.DISCORD_CONTESTED_CHANNEL_ID = '9';
  process.env.DISCORD_BOT_TOKEN = 'x';
  const { publishContested } = await import('../jobs/lib/discord.mjs');
  const real = globalThis.fetch;
  let sent = [];
  let answer = () => 200;
  globalThis.fetch = async (url, o) => {
    const form = o.body instanceof FormData;
    const call = `${o.method} ${form ? 'picture' : 'words'}`;
    sent.push({ call, body: JSON.parse(form ? o.body.get('payload_json') : o.body) });
    const status = answer(call);
    return { ok: status === 200, status, text: async () => 'no', json: async () => ({ id: 'new' }) };
  };
  const go = async (known) => {
    sent = [];
    const saved = [];
    await publishContested(STUCK, { get: async () => known, set: async (k, v) => saved.push(v) },
      { draw: async () => ({ jpg: Buffer.from('J'), alt: 'a' }) });
    return { calls: sent.map((s) => s.call), saved };
  };
  try {
    assert.deepEqual(await go('old'), { calls: ['PATCH picture'], saved: [] });
    assert.deepEqual(sent[0].body.attachments, [{ id: 0, filename: 'card.jpg' }]);
    answer = (c) => (c.endsWith('picture') ? 403 : 200);
    assert.deepEqual(await go('old'), { calls: ['PATCH picture', 'PATCH words'], saved: [] }, 'no second copy');
    assert.deepEqual(sent[1].body.attachments, [], 'and last night\'s picture is taken off it');
    assert.equal((words(sent[1].body).match(/own it/g) ?? []).length, 10, 'the words are still ten');
    answer = (c) => (c.startsWith('PATCH') ? 404 : 200);
    assert.deepEqual(await go('old'), { calls: ['PATCH picture', 'POST picture'], saved: ['new'] });
    answer = () => 200;
    assert.deepEqual(await go(null), { calls: ['POST picture'], saved: ['new'] });
  } finally {
    globalThis.fetch = real;
  }
});

/* ---- the leaderboard, the welcome and the week ---- */
const { drawBoard, drawHome, drawWeek } = await import('../jobs/lib/cards.mjs');
const { boardCards, weekCard } = await import('../shared/cards.mjs');
const crowd = (count) =>
  Array.from({ length: count }, (_, i) => ({ psn_online_id: `Hunter_${i + 1}`, points: 9000 - i, rank: i + 1, prev_rank: i + 1 }));
const still = { getPicture: async () => null, shoot: async () => Buffer.from('J') };

test('everybody is on the board once, on pictures all the same size, ten at most', () => {
  for (const count of [1, 4, 10, 11, 89, 136, 137, 181]) {
    const cards = boardCards(crowd(count), ASSETS);
    assert.ok(cards.length >= 1 && cards.length <= 10, `${count}: ${cards.length}`);
    assert.deepEqual(cards.flatMap((c) => c.members.map((m) => m.rank)), crowd(count).map((m) => m.rank));
    assert.equal(new Set(cards.map((c) => `${c.width}x${c.height}`)).size, 1);
    for (const m of cards.at(-1).members) assert.ok(cards.at(-1).html.includes(m.psn_online_id));
  }
  assert.equal(boardCards(crowd(89), ASSETS).length, 7);
  assert.deepEqual(boardCards(crowd(182), ASSETS), [], 'too many for one message, so it is words again');
});

test('a name with dashes in it stays on one line', () => {
  // th3finalgamer-- broke in two at the last dash.
  assert.match(boardCards(crowd(3), ASSETS)[0].html, /\.hero \.face~\.in h2\{white-space:nowrap\}/);
});

test('the week leaves out what did not happen', () => {
  const quiet = weekCard({ since: NOW - 7 * DAY, until: NOW, completed: 0, points: 40, joined: 0 }, ASSETS);
  assert.doesNotMatch(quiet.html, /undefined|NaN|class="hero|<li>/);
  assert.equal(quiet.height, 102 + 122);
  const both = weekCard({
    since: NOW - 7 * DAY, until: NOW, completed: 1, points: 40, joined: 1,
    climber: { onlineId: 'Leon', from: 3, to: 3, moved: 1, points: 40, topEarner: true },
  }, ASSETS);
  assert.match(both.html, /class="tab dark">\+40<[\s\S]*Leon[\s\S]*Biggest earner[\s\S]*Biggest climber[\s\S]*up 1</);
  assert.match(both.html, /<b>1<\/b>new face</);
});

test('the board becomes one message, stays pictures, and never leaves a second copy', async () => {
  Object.assign(process.env, { DISCORD_LEADERBOARD_CHANNEL_ID: '7', DISCORD_FAQ_CHANNEL_ID: '8', DISCORD_DIGEST_CHANNEL_ID: '6' });
  const { publishLeaderboard, publishHome, postWeeklyDigest } = await import('../jobs/lib/discord.mjs');
  const real = globalThis.fetch;
  let sent = [];
  let answer = () => 200;
  globalThis.fetch = async (url, o) => {
    const form = o.body instanceof FormData;
    const call = `${o.method} ${form ? 'picture' : 'words'} ${String(url).split('/messages')[1]}`;
    sent.push({ call, form, body: o.body ? JSON.parse(form ? o.body.get('payload_json') : o.body) : null, files: form ? [...o.body.keys()].length - 1 : 0 });
    const status = answer(call);
    return { ok: status < 300, status, text: async () => 'no', json: async () => ({ id: 'new' }) };
  };
  const kv = { board_message_ids: ['a', 'b', 'c', 'd'] };
  const store = { get: async (k, d) => kv[k] ?? d, set: async (k, v) => { kv[k] = v; } };
  const go = async (draw) => { sent = []; await publishLeaderboard(crowd(89), store, { draw }); return sent.map((s) => s.call); };
  const draw = (m) => drawBoard(m, still);
  try {
    // Refused before it ever worked: the four messages of words carry on.
    answer = (c) => (c.includes('picture') ? 403 : 200);
    assert.deepEqual(await go(draw), ['PATCH picture /a', 'PATCH words /a', 'PATCH words /b', 'PATCH words /c', 'PATCH words /d']);

    answer = () => 200;
    assert.deepEqual(await go(draw), ['PATCH picture /a', 'DELETE words /b', 'DELETE words /c', 'DELETE words /d']);
    assert.deepEqual(kv.board_message_ids, ['a']);
    const { body, files } = sent[0];
    assert.equal(files, 7);
    const shown = body.components.filter((c) => c.type === 12).map((c) => c.items[0].media.url.replace('attachment://', ''));
    assert.deepEqual(shown, body.attachments.map((a) => a.filename));
    assert.match(words(body), /Updated <t:\d+:R>/);

    // Already pictures: a night without Chrome, or a refusal, leaves them be.
    assert.deepEqual(await go(async () => null), []);
    answer = () => 500;
    assert.deepEqual(await go(draw), ['PATCH picture /a']);
    answer = (c) => (c.startsWith('PATCH') ? 404 : 200);
    assert.deepEqual(await go(draw), ['PATCH picture /a', 'POST picture ']);
    assert.deepEqual(kv.board_message_ids, ['new']);

    // The welcome keeps its dropdown either way.
    answer = () => 200;
    kv.home_message_id = 'h';
    for (const d of [(s) => drawHome(s, still), async () => null]) {
      sent = [];
      await publishHome({ members: 89, games: 1, trophies: 1, platinums: 1 }, store, { draw: d });
      assert.equal(sent.length, 1);
      assert.match(JSON.stringify(sent[0].body), /"custom_id":"faq/);
      assert.match(JSON.stringify(sent[0].body), /platinumintel\.co\.uk"/);
    }

    // A new week is a new message.
    const week = { range: 'x', since: NOW - 7 * DAY, until: NOW, completed: 1, points: 4, members: 1, joined: 0 };
    sent = [];
    await postWeeklyDigest(week, { draw: (d) => drawWeek(d, still) });
    await postWeeklyDigest(week, { draw: async () => null });
    assert.deepEqual(sent.map((s) => s.call), ['POST picture ', 'POST words ']);
  } finally {
    globalThis.fetch = real;
  }
});
