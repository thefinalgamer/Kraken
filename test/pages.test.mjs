/**
 * Page numbers on filtered lists. Martin, 2 January 2027: "things like ps5 only show
 * page 1 and 2 nothing more". Runs the real pages on a real SQLite.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { pagesOf } from '../functions/_lib/page.js';
import { onRequestGet as games } from '../functions/games.js';
import { onRequestGet as contested } from '../functions/contested.js';
import { onRequestGet as hunter } from '../functions/hunter/[name].js';

let DatabaseSync = null;
try { ({ DatabaseSync } = await import('node:sqlite')); } catch { /* skipped below */ }
const needsSqlite = { skip: !DatabaseSync && 'this Node has no SQLite' };

/** 330 PS5 games that pay, 120 PS4 that pay, 60 PS5 that do not. */
function env() {
  const d = new DatabaseSync(':memory:');
  d.exec(`CREATE TABLE games (np_comm_id TEXT, title TEXT, title_search TEXT, platform TEXT, icon_url TEXT,
      trophy_count INT, max_points INT, estimated INT, unobtainable INT DEFAULT 0, unobtainable_note TEXT,
      closes_at INT, local_started INT);
    CREATE TABLE trophies (np_comm_id TEXT, trophy_id INT, type TEXT, points INT, local_earned INT,
      unobtainable INT DEFAULT 0, group_id TEXT);`);
  const add = d.prepare(`INSERT INTO games (np_comm_id, title, title_search, platform, trophy_count, max_points, estimated, local_started)
    VALUES (?,?,?,?,10,?,0,5)`);
  const plat = d.prepare("INSERT INTO trophies VALUES (?,0,'platinum',50,1,0,'default')");
  for (let i = 0; i < 510; i++) {
    const ps5 = i < 330 || i >= 450;
    add.run(`N${i}`, `Game ${i}`, `game ${i}`, ps5 ? 'PS5' : 'PS4', i < 450 ? 500 : 0);
    plat.run(`N${i}`);
  }
  const asked = [];
  return { asked, DB: { prepare: (sql) => ({ bind: (...a) => {
    const all = async () => ({ results: d.prepare(sql).all(...a) });
    return { all, first: async () => { asked.push(sql); return d.prepare(sql).get(...a) ?? null; } };
  }, first: async () => null }) } };
}
const open = async (page, e, url) => (await page({ env: e, request: new Request(`https://x.test${url}`) })).text();
const strip = (out) => {
  const nav = out.slice(out.indexOf('<nav class="pager"'));
  return nav.slice(0, nav.indexOf('</nav>'));
};
const last = (out) => Number(/Page \d+ of (\d+)/.exec(strip(out))?.[1]);

test('a console, a search and No DLC all know their last page', needsSqlite, async () => {
  assert.equal(last(await open(games, env(), '/games?pl=ps5')), 7, '330 that pay, fifty a page');
  assert.equal(last(await open(games, env(), '/games?pl=ps5&pays=all')), 8);
  assert.equal(last(await open(games, env(), '/games?pl=ps4')), 3);
  assert.equal(last(await open(games, env(), '/games?q=game')), 9);
  assert.equal(last(await open(games, env(), '/games?dlc=none')), 9);
  const out = await open(games, env(), '/games?pl=ps5');
  assert.match(strip(out), /href="[^"]*page=7[^"]*pl=ps5/, 'and the link keeps the console');
});

test('the last page has no next, and never asks for a count', needsSqlite, async () => {
  const e = env();
  const out = strip(await open(games, e, '/games?pl=ps5&page=7'));
  assert.ok(!out.includes('Next page'));
  assert.ok(!e.asked.some((sql) => sql.includes('COUNT(*) AS c FROM games')));
});

test('Contested has one too, on every console', needsSqlite, async () => {
  const all = last(await open(contested, env(), '/contested'));
  const ps5 = last(await open(contested, env(), '/contested?pl=ps5'));
  assert.ok(all > ps5 && ps5 > 2, `${all} and ${ps5}`);
});

test('a count that fails goes back to what is certain', async () => {
  const broken = { DB: { prepare: () => { throw new Error('down'); } } };
  assert.equal(await pagesOf(broken, '', [], { pageNo: 2, hasNext: true, perPage: 50 }), null);
  assert.equal(await pagesOf(broken, '', [], { pageNo: 2, hasNext: false, perPage: 50 }), 2);
  assert.equal(typeof hunter, 'function');
});
