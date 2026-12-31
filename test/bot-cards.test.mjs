import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import { webcrypto } from 'node:crypto';

/**
 * The bot, for real: a signed request goes in and Discord's reply comes out, against the real
 * schema. The other Worker tests read its source. These press the buttons.
 */
let DatabaseSync = null;
try {
  ({ DatabaseSync } = await import('node:sqlite'));
} catch {
  /* An older Node. Everything here is skipped. */
}
const needsSqlite = { skip: !DatabaseSync && 'this Node has no SQLite' };
const read = (f) => readFile(new URL(f, import.meta.url), 'utf8');
const { drawProfiles, wantedProfiles, drawCards } = await import('../jobs/lib/cards.mjs');
const { pct } = await import('../shared/ui.mjs');

async function open() {
  const d = new DatabaseSync(':memory:');
  d.exec('PRAGMA foreign_keys = OFF');
  const files = (await readdir(new URL('../migrations/', import.meta.url))).filter((f) => f.endsWith('.sql')).sort();
  for (const sql of [await read('../schema.sql'), ...(await Promise.all(files.map((f) => read(`../migrations/${f}`))))]) {
    try { d.exec(sql); } catch (err) { if (!/duplicate column|already exists/.test(err.message)) throw err; }
  }
  const put = (table, row) => d.prepare(
    `INSERT INTO ${table} (${Object.keys(row).join(',')}) VALUES (${Object.keys(row).map(() => '?').join(',')})`,
  ).run(...Object.values(row));
  const now = Date.now();
  for (const [i, name] of ['Leon', 'th3finalgamer--', 'Ziune'].entries()) {
    put('members', {
      discord_id: `d${i + 1}`, psn_account_id: `a${i + 1}`, psn_online_id: name, rank: i + 1, prev_rank: i + 1,
      points: 900 - i * 100, completion: 71.21, projects: 315, completed: 158, platinum: 216, gold: 9, silver: 2, bronze: 7,
      rarest_name: 'Los Santos Legend', rarest_rate: 0.1, rarest_game: 'Grand Theft Auto V',
      last_update_at: now, last_scan_ok: 1, registered_at: now,
    });
  }
  const games = [['N5', 'Grand Theft Auto V', 'PS5'], ['N4', 'Grand Theft Auto V', 'PS4'], ['S', 'Spyro 2', 'PS4'], ['B', 'Black Flag', 'PS5'], ['X', 'Older', 'PS3']];
  for (const [i, [id, title, platform]] of games.entries()) {
    put('games', { np_comm_id: id, title, platform, icon_url: `http://img/${id}.png`, refreshed_at: now });
    for (const a of ['a1', 'a2']) put('member_games', { psn_account_id: a, np_comm_id: id, progress: 100, points: 50 - i, last_played_at: now - i });
  }
  return {
    d,
    async query(sql, p = []) { return d.prepare(sql).all(...p).map((r) => ({ ...r })); },
    async one(sql, p = []) { return (await this.query(sql, p))[0] ?? null; },
    async run(sql, p = []) { d.prepare(sql).run(...p); },
    env: {
      prepare: (sql) => {
        const bound = (args) => ({
          all: async () => ({ results: d.prepare(sql).all(...args) }),
          first: async () => d.prepare(sql).get(...args) ?? null,
          run: async () => { d.prepare(sql).run(...args); return { meta: {} }; },
        });
        return { ...bound([]), bind: (...args) => bound(args) };
      },
    },
  };
}

const { default: worker } = await import('../worker/src/index.mjs');
const keys = await webcrypto.subtle.generateKey('Ed25519', true, ['sign', 'verify']);
const hex = (b) => Buffer.from(b).toString('hex');
const PUBLIC = hex(await webcrypto.subtle.exportKey('raw', keys.publicKey));

async function press(db, data, who = 'd2', busy = '') {
  const body = JSON.stringify({ type: data.name ? 2 : 3, token: 't', member: { user: { id: who }, roles: [], permissions: '0' }, data });
  const stamp = String(Math.floor(Date.now() / 1000));
  const signature = hex(await webcrypto.subtle.sign('Ed25519', keys.privateKey, Buffer.from(stamp + body)));
  const real = globalThis.fetch;
  globalThis.fetch = async (url) => new Response(JSON.stringify({ workflow_runs: busy && String(url).includes(busy) ? [{ status: 'in_progress' }] : [] }));
  try {
    const res = await worker.fetch(
      new Request('https://bot/', { method: 'POST', body, headers: { 'X-Signature-Ed25519': signature, 'X-Signature-Timestamp': stamp } }),
      { DB: db.env, DISCORD_PUBLIC_KEY: PUBLIC, DISCORD_GUILD_ID: '1', DISCORD_LEADERBOARD_CHANNEL_ID: '2' },
      { waitUntil: (p) => Promise.resolve(p).catch(() => {}) },
    );
    assert.equal(res.status, 200);
    return JSON.stringify((await res.json()).data);
  } finally {
    globalThis.fetch = real;
  }
}
const drawing = (db) => ({ log: assert.fail, getPicture: async (u) => u && 'data:,', shoot: async (h) => { db.html = h; return Buffer.from('J'); } });

test('View profile is the picture while it agrees with the board, and words when it does not', needsSqlite, async () => {
  const db = await open();
  const words = await press(db, { custom_id: 'profile:d2' });
  assert.match(words, /Rarest owned/);
  assert.match(words, /Grand Theft Auto V · PS5\\n.*Grand Theft Auto V · PS4/, 'told apart in words too');

  assert.deepEqual(await drawProfiles(db, drawing(db)), { drawn: 3, same: 0, failed: 0, removed: 0 });
  const pic = await press(db, { custom_id: 'profile:d2' });
  assert.match(pic, /card\/profile\/th3finalgamer--\.jpg\?v=2-800-/);
  assert.doesNotMatch(pic, /Rarest owned/);
  assert.match(pic, /"My rank"[\s\S]*leaderboard\?find=th3finalgamer--[\s\S]*hunter\/th3finalgamer--/);
  assert.match(await press(db, { custom_id: 'profile:d1' }), /"Their rank"[\s\S]*Who's near them/);

  db.d.exec("UPDATE members SET points = 801 WHERE discord_id = 'd2'");
  assert.match(await press(db, { custom_id: 'profile:d2' }), /Rarest owned/);
});

test('a game finished on two consoles takes one place', needsSqlite, async () => {
  const db = await open();
  const [card] = await wantedProfiles(db, { accountId: 'a2' });
  const { html } = card.html({ picture: 'P', mark: 'M', font: 'F', word: 'W' }, ['r', 'b', '1', '2', '3']);
  assert.deepEqual([...html.matchAll(/<img src="\d"><b>(.*?)<\/b>/g)].map((m) => m[1]), ['PS5 + PS4', 'PS4', 'PS5']);
  assert.match(html, /71\.21%/);
  assert.equal(pct(71.21), '71.21%', 'not 71.20');
  assert.equal(pct(99.999), '99.99%', 'and nobody is rounded up to finished');
  const none = (await wantedProfiles(db, { accountId: 'a3' }))[0].html({ picture: null, mark: 'M', font: 'F' }, [null]).html;
  assert.doesNotMatch(none, /Just finished<|Best game<|undefined|NaN/);
});

test('the two sets of pictures never clear each other out', needsSqlite, async () => {
  const db = await open();
  await drawProfiles(db, drawing(db));
  assert.equal((await drawCards(db, drawing(db))).removed, 0);
  assert.equal((await drawProfiles(db, drawing(db))).same, 3);
});

test('who is near me goes to the website, from the command and from old buttons', needsSqlite, async () => {
  const db = await open();
  for (const how of [{ name: 'leaderboard' }, { custom_id: 'lb:me' }, { custom_id: 'lb:top' }]) {
    const out = await press(db, how);
    assert.match(out, /You are \*\*2nd\*\* of 3/);
    assert.match(out, /leaderboard\?find=th3finalgamer--/);
  }
  assert.match(await press(db, { name: 'leaderboard' }, 'stranger'), /hunters on the board/);
  assert.match(await press(db, { custom_id: 'rank:d2' }), /leaderboard\?find=th3finalgamer--/);
});

test('/update waits with a picture: scanning, or in the queue', needsSqlite, async () => {
  const db = await open();
  assert.match(await press(db, { name: 'update' }), /wait-now\.jpg/);
  assert.match(await press(db, { name: 'update' }, 'd2', 'nightly.yml'), /wait-queue\.jpg[\s\S]*straight after/, 'behind the nightly job is not scanning');
  db.d.prepare("INSERT INTO updates (psn_account_id, status, started_at) VALUES ('a1','running',?)").run(Date.now());
  const queued = await press(db, { name: 'update' });
  assert.match(queued, /wait-queue\.jpg/);
  assert.match(queued, /\*\*2nd\*\* in line[\s\S]*Leon\*\* is scanning now/);
  db.d.exec("UPDATE members SET last_update_at = NULL WHERE discord_id = 'd3'");
  assert.match(await press(db, { name: 'update' }, 'd3'), /wait-(first|queue)\.jpg/);
  for (const kind of ['now', 'first', 'queue']) assert.ok((await readFile(new URL(`../public/wait-${kind}.jpg`, import.meta.url))).length > 5000);
});

test('a finished /update shows its picture to whoever ran it, or the words if Discord refuses', async () => {
  Object.assign(process.env, { DISCORD_BOT_TOKEN: 'x', DISCORD_APPLICATION_ID: 'app', DISCORD_UPDATES_CHANNEL_ID: '5', DISCORD_GUILD_ID: '1' });
  const { postUpdateResult } = await import('../jobs/lib/discord.mjs');
  const cups = { platinum: 1, gold: 1, silver: 1, bronze: 1, points: 100, completion: 50, completed: 1, projects: 2 };
  const result = {
    updateNo: 9, before: cups, after: { ...cups, points: 159 }, delta: { net: 59 }, gamesChanged: 0, durationSeconds: 3, changelog: [],
  };
  const real = globalThis.fetch;
  let refuse = false;
  let sent = [];
  globalThis.fetch = async (url, o) => {
    const form = o.body instanceof FormData;
    const toMe = String(url).includes('/webhooks/app/tok/');
    sent.push({ toMe, form, body: form ? o.body.get('payload_json') : o.body, auth: o.headers.Authorization });
    const ok = !(refuse && toMe && form);
    return { ok, status: ok ? 200 : 403, text: async () => 'no', json: async () => ({ id: 'm1', channel_id: '5' }) };
  };
  const go = async () => {
    sent = [];
    await postUpdateResult({
      member: { discord_id: 'd2', psn_online_id: 'th3finalgamer--' }, result, interactionToken: 'tok',
      draw: async () => ({ jpg: Buffer.from('J'), alt: 'up 59' }),
    });
    return sent.filter((s) => s.toMe);
  };
  try {
    const [mine, ...more] = await go();
    assert.equal(more.length, 0);
    assert.ok(mine.form && !mine.auth);
    assert.match(mine.body, /See the breakdown[\s\S]*channels\/1\/5\/m1/);
    refuse = true;
    const both = await go();
    assert.equal(both.length, 2);
    assert.match(both[1].body, /Update finished[\s\S]*\+59 points/);
  } finally {
    globalThis.fetch = real;
  }
});

test('the rarest this week: one each, ties by points, secrets without a name', needsSqlite, async () => {
  const { settleRarest } = await import('../jobs/lib/rarest.mjs');
  const db = await open();
  db.setState = (k, v) => db.run('INSERT OR REPLACE INTO kv (key, value, updated_at) VALUES (?,?,1)', [k, JSON.stringify(v)]);
  const now = Date.now();
  const trophy = (id, rate, points, hidden = 0) => db.run(
    "INSERT INTO trophies (np_comm_id, trophy_id, name, type, icon_url, hidden, earned_rate, points) VALUES ('S',?,?,'gold','i',?,?,?)",
    [id, `T${id}`, hidden, rate, points]);
  const got = (who, id, at = now - 1000) => db.run(
    "INSERT INTO member_trophies (psn_account_id, np_comm_id, trophy_id, earned_at) VALUES (?,'S',?,?)", [who, id, at]);
  await trophy(1, 0.1, 500); await trophy(2, 0.1, 700); await trophy(3, 0.1, 600, 1); await trophy(4, 5, 900); await trophy(5, 0, 999);
  await got('a1', 1); await got('a1', 2); await got('a1', 4); await got('a2', 3); await got('a2', 5);
  await got('a3', 2, now - 9 * 86400000); await got('a3', 4);
  assert.equal(await settleRarest(db, { now }), 3);
  const saved = JSON.parse((await db.one("SELECT value FROM kv WHERE key = 'rarest_week'")).value);
  assert.deepEqual(saved.map((r) => [r.hunter, r.trophy_id, r.name]), [['Leon', 2, 'T2'], ['th3finalgamer--', 3, null], ['Ziune', 4, 'T4']]);
  assert.ok(!JSON.stringify(saved).includes('T3'), 'not even in the saved copy');
});
