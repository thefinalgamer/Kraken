import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, stat } from 'node:fs/promises';
import { BOARDS, boardTabs } from '../functions/_lib/page.js';
import { CONSOLES } from '../jobs/lib/consoles.mjs';

/**
 * /leaderboard/ps5, /ps4, /ps3 and /vita, rendered against fake rows.
 *
 * Martin, 30 December: "its going to be leaderboard but only ps5 games".
 */
const mod = await import('../functions/leaderboard/[console].js');
const allTime = await import('../functions/leaderboard.js');

const rows = Array.from({ length: 40 }, (_, i) => ({
  rank: i + 1, prev_rank: i === 1 ? 4 : null, psn_online_id: `hunter${i + 1}`, country: 'GB',
  avatar_url: null, points: 9000 - i, completion: 92.419, trophies: 15888, projects: 385,
  completed: 326, supporter_months: 0,
}));

const render = async (console_, results = rows) => {
  const asked = [];
  const env = {
    DB: { prepare: (sql) => ({ bind: (...args) => { asked.push({ sql, args }); return { all: async () => ({ results }) }; } }) },
  };
  const res = await mod.onRequestGet({ env, params: { console: console_ } });
  return { res, out: await res.text(), asked };
};

test('each console board asks one question, for its own console', async () => {
  for (const c of CONSOLES) {
    const { res, out, asked } = await render(c.toLowerCase());
    assert.equal(res.status, 200);
    assert.equal(asked.length, 1, 'one query, like All-time');
    assert.deepEqual(asked[0].args, [c]);
    assert.match(out, new RegExp(`<title>${c} leaderboard`));
    assert.match(out, /<b>40<\/b> hunters/);
    assert.ok(out.includes('15,888') && out.includes('326 / 385') && out.includes('92.41%'));
    assert.match(out, /class="who-am-i boardfind"/, 'and the find box works here too');
  }
});

test('the tabs and the job agree on which consoles there are', () => {
  assert.deepEqual(BOARDS.filter((b) => b.console).map((b) => b.label), CONSOLES);
  for (const b of BOARDS.filter((x) => x.console)) {
    assert.equal(b.href, `/leaderboard/${b.key}`);
  }
});

test('a console nobody made a board for is a 404, and never reaches the database', async () => {
  for (const c of ['xbox', 'season', 'all', "ps5' OR 1=1", undefined]) {
    const { res, asked } = await render(c);
    assert.equal(res.status, 404, String(c));
    assert.equal(asked.length, 0);
  }
});

test('streamers keeps a file of its own, so the console route never sees it', async () => {
  assert.ok(await stat(new URL('../functions/leaderboard/streamers.js', import.meta.url)));
});

test('tiers come from this board, on the cap and in words', async () => {
  const { out } = await render('ps5');
  assert.match(out, />PS5 tier<\/th>/, 'the heading says whose tier');
  const colours = { '#5fc0f0': 'Platinum', '#f0c419': 'Gold', '#b9bbbe': 'Silver', '#e07b39': 'Bronze' };
  const badge = (name) => {
    const row = out.split('<tr ').find((x) => x.includes(`>${name}<`));
    const word = row.match(/class="tw hide-s">(\w+)</)[1];
    assert.equal(colours[row.match(/--c:(#\w+)/)[1]], word, 'the cap and the word agree');
    return word;
  };
  assert.deepEqual(badge('hunter1'), 'Platinum');
  assert.deepEqual(badge('hunter4'), 'Gold', 'top ten percent of forty');
  assert.deepEqual(badge('hunter5'), 'Silver');
  assert.deepEqual(badge('hunter14'), 'Silver', 'top third');
  assert.deepEqual(badge('hunter15'), 'Bronze');
});

test('the slanted rows are still a table, and still sort by position', async () => {
  const env = { DB: { prepare: () => ({ all: async () => ({ results: rows }) }) } };
  const out = await (await allTime.onRequestGet({ env })).text();
  assert.match(out, /class="tablewrap slants"/);
  assert.match(out, />Tier<\/th>/, 'no console named on All-time');
  // Laid out with grid, which stops a browser announcing it as a table, so the
  // roles say so out loud.
  const heads = [...out.matchAll(/<th role="columnheader"/g)].length;
  const first = out.slice(out.indexOf('<tbody'), out.indexOf('</tr>', out.indexOf('<tbody')));
  assert.equal([...first.matchAll(/<td role="cell"/g)].length, heads, 'a cell under every heading');
  // Without the number, "10th" sorts before "2nd".
  assert.match(out, /class="rank" data-v="10">10th</);
});

test('only the board you are on is lit, and the consoles all match', () => {
  for (const b of BOARDS.filter((x) => x.href)) {
    const out = boardTabs(b.key);
    assert.equal((out.match(/aria-current="page"/g) ?? []).length, 1);
    assert.equal((out.match(/class="gtab(?: word)? on"/g) ?? []).length, 1);
    assert.match(out, new RegExp(`on" href="${b.href}"`));
  }
  assert.equal((boardTabs('all').match(/class="gtab"/g) ?? []).length, CONSOLES.length);
});

test('there is no explainer under a console board', async () => {
  // Martin, on the mock-up: "no line under".
  const { out } = await render('ps4');
  const after = out.slice(out.indexOf('</table>'), out.indexOf('class="credit"'));
  assert.ok(!/<footer|bragging/i.test(after));
});

test('a hostile PSN name cannot inject markup here either', async () => {
  const { out } = await render('ps3', [{ ...rows[0], psn_online_id: '<img src=x onerror=alert(1)>' }]);
  assert.ok(out.includes('&lt;img') && !out.includes('<img src=x'));
  assert.match(out, /<b>1<\/b> hunter</);
});

test('an empty board says so', async () => {
  const { out } = await render('ps3', []);
  assert.match(out, /Nobody has any PS3 points yet/);
});

test('the heading font is ours, and it is really there', async () => {
  const { out } = await render('ps5');
  const files = [...out.matchAll(/url\((\/fonts\/[^)]+)\)/g)].map((m) => m[1]);
  assert.equal(files.length, 2);
  for (const f of files) {
    const head = (await readFile(new URL(`../public${f}`, import.meta.url))).subarray(0, 4).toString();
    assert.equal(head, 'wOF2', f);
  }
  assert.ok(!out.includes('fonts.googleapis'), 'no visitor is sent to Google for a heading');
});

test('the tabs share no class with the dice, whose deck has its own spacing', () => {
  // They did, for an hour: the dice's 14px gap pushed PS4 and PS3 apart.
  assert.ok(!/class="[^"]*\bdeck\b/.test(boardTabs('ps5')));
});

test('nothing that leans has an outline, because a slanted hairline goes jagged', async () => {
  const { out } = await render('ps5');
  const css = out.slice(out.indexOf('<style>'), out.indexOf('</style>')).replace(/\/\*[\s\S]*?\*\//g, '');
  const leaning = [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)]
    .filter(([, sel]) => /\.(gtab|gopt|tierb|cut)\b/.test(sel));
  assert.ok(leaning.length > 5);
  for (const [, sel, body] of leaning) {
    assert.ok(!/(^|;)\s*border(-\w+)?:(?!0;)/.test(body), `${sel.trim()} draws a border`);
  }
});
