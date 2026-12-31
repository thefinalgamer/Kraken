import test from 'node:test';
import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';

/**
 * PAGES FOR THINGS THAT ARE NOT THERE. A wrong address was the browser's own blank
 * error; an unknown hunter or game was a line of small print in an empty box.
 */
const catchAll = await import('../functions/[[path]].js');
const hunter = await import('../functions/hunter/[name].js');
const game = await import('../functions/game/[id].js');
const allTime = await import('../functions/leaderboard.js');
const streamers = await import('../functions/leaderboard/streamers.js');

const visit = async (path, found = new Response('', { status: 404 })) => {
  const res = await catchAll.onRequestGet({
    request: new Request(`https://x.test${path}`), next: async () => found,
  });
  return { res, out: await res.text() };
};
const bodyOf = (out) => out.slice(out.indexOf('<section class="lost"'), out.indexOf('</section>', out.indexOf('<section class="lost"')));

test('a wrong address gets a page, still says 404, and leads somewhere', async () => {
  const { res, out } = await visit('/asdf');
  assert.equal(res.status, 404);
  assert.match(out, /<h1>Nothing here<\/h1>/);
  for (const way of ['/leaderboard', '/games', '/contested']) assert.ok(bodyOf(out).includes(`href="${way}"`), way);
  assert.ok(out.includes('<section class="alive">') && !out.includes('<a class="kofi"'), 'the same box as every other page');
  assert.match(out, /action="\/leaderboard" role="search">\s*<input type="text" name="find"/);
});

test('the homepage is never the 404 page', async () => {
  // Cloudflare sends "/" to the catch-all, not to index.js. It took the front page down once.
  const st = { all: async () => ({ results: [] }), first: async () => null };
  const res = await catchAll.onRequestGet({
    request: new Request('https://x.test/?x=1'), next: async () => new Response('', { status: 404 }),
    env: { DB: { prepare: () => ({ ...st, bind: () => st }) } }, params: {},
  });
  const out = await res.text();
  assert.equal(res.status, 200);
  assert.ok(out.includes('Where do <em>you</em> rank?') && !out.includes('Nothing here'));
});

test('a real file is handed over untouched', async () => {
  const file = new Response('PNG', { status: 200 });
  assert.equal((await visit('/new-picture.png', file)).out, 'PNG');
});

test('the api and the overlay are never given a web page', async () => {
  for (const p of ['/api', '/api/nope', '/overlay/a/b/c']) assert.equal((await visit(p)).out, '', p);
  assert.match((await visit('/apiary')).out, /Nothing here/, 'only those two');
});

test('every public file skips the function, so pictures stay free', async () => {
  const { version, include, exclude } = JSON.parse(await readFile(new URL('../public/_routes.json', import.meta.url), 'utf8'));
  assert.equal(version, 1);
  assert.deepEqual(include, ['/*']);
  assert.ok(include.length + exclude.length <= 100 && exclude.every((x) => x.startsWith('/') && x.length <= 100));
  for (const f of await readdir(new URL('../public/', import.meta.url), { withFileTypes: true })) {
    if (f.name.startsWith('_')) continue;
    const rule = f.isDirectory() ? `/${f.name}/*` : `/${f.name}`;
    assert.ok(exclude.includes(rule), `add ${rule} to public/_routes.json`);
  }
  for (const page of ['/', '/games', '/hunter/x', '/game/x', '/overlay/x', '/api/x', '/leaderboard/ps5']) {
    assert.ok(!exclude.some((x) => (x.endsWith('*') ? page.startsWith(x.slice(0, -1)) : x === page)), page);
  }
});

const people = ['JFL__Leon', 'Pelziowo', 'th3finalgamer--'].map((id, i) => ({
  rank: i + 1, psn_online_id: id, country: null, avatar_url: null, points: 900 - i, supporter_months: 0,
}));
const lostHunter = async (name, all = async () => ({ results: people })) => {
  const env = { DB: { prepare: () => ({ all, bind: () => ({ first: async () => null }) }) } };
  const res = await hunter.onRequestGet({
    env, params: { name: encodeURIComponent(name) }, request: new Request('https://x.test/hunter/x'),
  });
  return { res, body: bodyOf(await res.text()) };
};

test('a hunter spelled wrong is offered the one they meant', async () => {
  const { res, body } = await lostHunter('jfl_leon');
  assert.equal(res.status, 404);
  assert.match(body, /Did you mean/);
  assert.match(body, /href="\/hunter\/JFL__Leon"/);
  assert.ok(!body.includes('Pelziowo'));
});

test('a stranger is offered the way in, and nobody else', async () => {
  const { body } = await lostHunter('zzzzzz');
  assert.ok(!body.includes('Did you mean'));
  assert.match(body, /Join on Discord/);
});

test('the suggestions failing does not cost the page', async () => {
  const { res, body } = await lostHunter('jfl_leon', async () => { throw new Error('D1'); });
  assert.equal(res.status, 404);
  assert.match(body, /Not on the board/);
});

const lostGame = async (id) => {
  const env = { DB: { prepare: () => ({ bind: () => ({ first: async () => null }) }) } };
  const res = await game.onRequestGet({ env, params: { id: encodeURIComponent(id) }, request: new Request('https://x.test/game/x') });
  return bodyOf(await res.text());
};

test('a game nobody owns keeps the name in the search, but never a list number', async () => {
  assert.match(await lostGame('Bloodbourne'), /action="\/games"[^>]*>\s*<input type="text" name="q" value="Bloodbourne"/);
  assert.match(await lostGame('NPWR00000_00'), /name="q" value=""/);
});

test('whatever was typed cannot inject markup', async () => {
  const nasty = '"><script>alert(1)</script>';
  for (const body of [(await lostHunter(nasty)).body, await lostGame(nasty)]) {
    assert.ok(!body.includes('<script>'));
    assert.ok(body.includes('&lt;script&gt;'));
  }
});

test('no paragraph under any board', async () => {
  const row = { ...people[0], prev_rank: 1, live_trophies: 1, live_raw: 5, completion: 80, last_live_at: Date.now() };
  const st = { all: async () => ({ results: [row] }), first: async () => null };
  const env = { DB: { prepare: () => ({ ...st, bind: () => st }) } };
  for (const board of [allTime, streamers]) {
    const out = await (await board.onRequestGet({ env })).text();
    assert.ok(!/<footer|priced on how rare|same ones the all-time/.test(out.slice(out.indexOf('</table>'), out.indexOf('class="credit"'))));
  }
});
