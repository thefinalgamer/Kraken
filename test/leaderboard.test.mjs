import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

/**
 * The board page, rendered against fake rows.
 *
 * No database and no network: onRequestGet() takes its env as an argument, so a
 * four-line stub stands in for D1. That keeps these fast enough to run on every
 * deploy, which is the only reason they will still be running in six months.
 *
 * The two that matter most are the last ones. A PSN online ID is attacker-
 * controlled text from Sony that we paste into HTML, and an avatar URL goes
 * straight into an attribute. Both are escaped, and both are pinned here.
 */
const mod = await import('../functions/leaderboard.js');

const fakeEnv = (rows) => ({ DB: { prepare: () => ({ all: async () => ({ results: rows }) }) } });
const render = async (rows) => {
  const res = await mod.onRequestGet({ env: fakeEnv(rows) });
  return { res, out: await res.text() };
};

const members = [
  { rank:1, prev_rank:2, psn_online_id:'Pelziowo', country:'PL', avatar_url:null, points:1204551, completion:41.09, platinum:1210, gold:900, silver:2100, bronze:11000, projects:15411, completed:9002 },
  { rank:2, prev_rank:1, psn_online_id:'N7_Maxxi', country:'DE', avatar_url:null, points:693771, completion:74.5, platinum:129, gold:400, silver:900, bronze:3000, projects:350, completed:301 },
  { rank:3, prev_rank:3, psn_online_id:'th3finalgamer--', country:'GB', avatar_url:null, points:123210, completion:74.996, platinum:88, gold:200, silver:500, bronze:1800, projects:297, completed:138 },
  { rank:4, prev_rank:9, psn_online_id:'JFL_Leon', country:'AU', avatar_url:null, points:99210, completion:61.21, platinum:60, gold:150, silver:400, bronze:1200, projects:132, completed:118 },
];

test('the board renders every hunter, cached and escaped', async () => {
  const { res, out } = await render(members);

  assert.equal(res.status, 200);
  assert.match(res.headers.get('Content-Type'), /text\/html/);
  assert.match(res.headers.get('Cache-Control'), /max-age=300/);

  for (const m of members) assert.ok(out.includes(m.psn_online_id), `${m.psn_online_id} missing`);
  assert.ok(out.includes('🇬🇧') && out.includes('🇵🇱'), 'country flags');
  assert.ok(out.includes('>1st<') && out.includes('>4th<'), 'ordinals');
  assert.match(out, /Pelziowo[\s\S]{0,400}Platinum/, 'first place is Platinum');
  assert.ok(out.includes('▲5'), 'Leon climbed 5');
  assert.ok(out.includes('▼1'), 'Maxxi fell 1');
  assert.ok(out.includes('1,204,551'), 'points are grouped');
  assert.ok(out.includes('data-v="1204551"'), 'numeric sort key present');
  const table = out.slice(out.indexOf('<table'), out.indexOf('</table>'));
  assert.equal((table.match(/>Platinum</g) || []).length, 1, 'exactly one Platinum');
});

test('percentages are floored, never rounded up', async () => {
  // 74.996% must print 74.99%. Rounding shows somebody a milestone they have
  // not reached, and disagrees with the number Discord shows them.
  const { out } = await render(members);
  assert.ok(out.includes('74.99%'));
  assert.ok(!out.includes('75.00%'));
});

test('a hostile PSN name cannot inject markup', async () => {
  const { out } = await render([{ ...members[0], psn_online_id: '<img src=x onerror=alert(1)>' }]);
  assert.ok(out.includes('&lt;img'), 'escaped');
  assert.ok(!out.includes('<img src=x'), 'not rendered as a tag');
});

test('a hostile avatar url cannot break out of its attribute', async () => {
  const { out } = await render([{ ...members[0], avatar_url: '" onerror="alert(1)' }]);
  assert.ok(!out.includes('onerror="alert'));
});

test('an empty board says so rather than rendering nothing', async () => {
  const { out } = await render([]);
  assert.ok(out.includes('Nobody has finished a scan yet'));
});

/**
 * The bioluminescence at the foot of the page.
 *
 * DETERMINISM IS THE POINT. These responses sit in Cloudflare's edge cache, and
 * a page whose HTML differs on every request is one that can never be diffed,
 * compared or trusted. Math.random would have looked identical in a screenshot
 * and been wrong in a way nothing would ever have caught.
 */
test('the deep is decorative, deterministic and out of the way', async () => {
  const a = await render(members);
  const b = await render(members);
  assert.equal(a.out, b.out, 'two renders of the same data are byte-identical');

  assert.ok(a.out.includes('<div class="deep" aria-hidden="true">'), 'the layer exists');
  assert.ok(a.out.includes('aria-hidden="true"'), 'and is hidden from screen readers');
  assert.equal((a.out.match(/<i style="--sz:/g) || []).length, 44, 'forty-four motes');

  // It must never sit in front of a word or eat a click.
  assert.ok(a.out.includes('pointer-events:none'), 'cannot intercept clicks');
  assert.ok(a.out.includes('prefers-reduced-motion:reduce'), 'motion can be turned off');
});

test('the Discord link is real, external and safe', async () => {
  const { out } = await render(members);
  assert.ok(out.includes('https://discord.com/invite/gdSqDYrXaH'), 'the invite');
  assert.ok(out.includes('rel="noopener noreferrer"'), 'no window.opener handle back to us');

  // Every page in NAV exists now. This used to assert that Contested was a
  // label rather than a link that 404s; it is a real page, so the assertion is
  // inverted rather than deleted — the rule being protected is "the header
  // never contains a link that goes nowhere", in either direction.
  assert.ok(out.includes('href="/games"'), 'Games is built and linked');
  assert.ok(out.includes('href="/contested"'), 'and so is Contested');
  assert.ok(!out.includes('title="Coming soon"'), 'nothing in the header is a placeholder');
});

test('the logo is the artwork, not an emoji, with a simpler favicon of its own', async () => {
  const { out } = await render(members);
  assert.ok(out.includes('<img src="/logo-mark.png" alt="" width="69" height="58">'), 'header mark');
  assert.ok(out.includes('<link rel="icon" href="/icon.png"'), 'favicon');
  assert.ok(!out.includes('🐙'), 'the placeholder emoji is gone');

  // width and height are on the tag on purpose: without them the header jumps
  // when the image lands, which is the cheapest layout shift there is to avoid.
  assert.ok(out.includes('width="118" height="38"'), 'the lettering too');
});

test('trophies drift up with the light, but only a few', async () => {
  const { out } = await render(members);
  assert.equal((out.match(/<i style="--sz:/g) || []).length, 44, 'motes');
  assert.equal((out.match(/<b style="--sz:/g) || []).length, 6, 'trophies');
  // The joke only works if you catch it. Twenty would read as clip art.
});

test('the site says plainly that it is not Sony', async () => {
  const { out } = await render(members);
  assert.match(out, /not affiliated with,[\s\S]*endorsed by or connected to Sony or PlayStation/);
});

test('the page is headed Leaderboards and offers the boards as tabs', async () => {
  const { out } = await render(members);
  assert.match(out, /<h1>Leaderboards<\/h1>/, 'plural, because there are three');
  assert.match(
    out,
    /<a class="slash first on" href="\/leaderboard" aria-current="page"><span>All-time<\/span><\/a>/,
    'this one, marked',
  );
  assert.match(
    out,
    /<a class="slash wide" href="\/leaderboard\/streamers"><span>Streamers<\/span><\/a>/,
    'built now, so a link',
  );
  assert.match(out, /<span class="slash last soon"><span>Seasonal <i>soon<\/i>/, 'still a tease');
});

test('an unbuilt board is never a link', async () => {
  // A dead handle on a door is worse than a note saying the door is coming.
  const { out } = await render(members);
  assert.ok(!out.includes('href="/leaderboard/season"'), 'Seasonal has no route yet');
});

test('the tabs come from one array, so the two boards cannot disagree', async () => {
  /**
   * They lived in leaderboard.js while there was one board. The second board
   * would have been a copy, and the copy is the thing that eventually says
   * "soon" about a page that shipped a month ago. Same reasoning as NAV.
   */
  const src = readFileSync(
    fileURLToPath(new URL('../functions/leaderboard.js', import.meta.url)), 'utf8',
  );
  const streamers = readFileSync(
    fileURLToPath(new URL('../functions/leaderboard/streamers.js', import.meta.url)), 'utf8',
  );

  for (const [name, file] of [['leaderboard.js', src], ['streamers.js', streamers]]) {
    assert.match(file, /boardTabs\(/, `${name} calls the shared helper`);
    assert.ok(
      !/const BOARDS = \[/.test(file),
      `${name} does not keep its own copy of the board list`,
    );
  }
});

test('only the hunter count survives from the old stats line', async () => {
  // The points total and the platinum total were sums nobody asked for; the
  // headcount is the one that says how big this place is.
  const { out } = await render(members);
  assert.match(out, /<b>4<\/b> hunters/, 'the headcount stays');
  assert.ok(!out.includes('platinums between them'), 'the rest is gone');
  assert.ok(!out.includes('points ·'), 'including the points sum');
});

/** A page with the ordinary footer. The boards and the front page have the box. */
const faqPage = async () => {
  const { onRequestGet } = await import('../functions/faq.js');
  return (await onRequestGet({ env: {}, request: new Request('https://x.test/faq') })).text();
};

test('the footer carries the studio and the coffee link, safely', async () => {
  const out = await faqPage();

  assert.ok(out.includes('href="https://happysquidstudios.com"'), 'the studio');
  assert.ok(out.includes('href="https://ko-fi.com/happysquidstudios"'), 'the coffee');

  // Both leave the site, so both need noopener — without it the page we open
  // gets a handle on ours through window.opener and can navigate it away.
  const by = out.slice(out.indexOf('class="by"'), out.indexOf('class="end"'));
  assert.equal(
    (by.match(/rel="noopener noreferrer"/g) || []).length,
    2,
    'every outbound link in the credit is protected',
  );
  assert.equal((by.match(/target="_blank"/g) || []).length, 2);
});

test('the small footer button never says what supporting gets you', async () => {
  // The star is a thank-you sent afterwards, not a product on sale. A footer
  // advertising it would turn the board into a shop, which is the one thing it
  // cannot survive being. Martin chose to show the stars in the Keep it alive
  // box, so this holds the ordinary footer to it and not the box.
  const out = await faqPage();
  const by = out.slice(out.indexOf('class="by"'), out.indexOf('class="end"'));
  for (const word of ['star', 'badge', 'supporter', 'perk', 'reward']) {
    assert.ok(!by.toLowerCase().includes(word), `the credit line mentions "${word}"`);
  }
});

test('every board ends with the Keep it alive box, once', async () => {
  // Martin: "it needs to follow the same keept it alive banner at the bottom".
  const db = { all: async () => ({ results: [] }), first: async () => null };
  const env = { DB: { prepare: () => ({ ...db, bind: () => db }) } };
  for (const [file, params] of [
    ['../functions/leaderboard.js', {}],
    ['../functions/leaderboard/[console].js', { console: 'ps4' }],
    ['../functions/leaderboard/streamers.js', {}],
  ]) {
    const { onRequestGet } = await import(file);
    const page = await (await onRequestGet({ env, params, request: new Request('https://x.test/') })).text();
    assert.equal([...page.matchAll(/<section class="alive">/g)].length, 1, file);
    assert.ok(!page.includes('<a class="kofi"'), `${file} does not ask twice`);
  }
  const other = await faqPage();
  assert.ok(other.includes('<a class="kofi"'), 'other pages keep the small button');
  assert.ok(!other.includes('<section class="alive">'));
});
