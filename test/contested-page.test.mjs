import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { bodyOf } from './helpers.mjs';
import { localMultiplier } from '../shared/scoring.mjs';
import { CONTESTED_MIN_OWNERS } from '../shared/contested.mjs';

/**
 * The contested PAGE. `contested.test.mjs` next door covers the shared module
 * and the Discord card; this covers /contested on the website.
 *
 * THE FIRST TEST IS THE IMPORTANT ONE. This page copies its definition from
 * shared/contested.mjs rather than importing the SQL — it needs extra columns
 * in the SELECT — so the two can drift. If they do, members get one answer from
 * `/contested` in Discord and a different one on the site, and neither looks
 * wrong on its own. So every WHERE and ORDER BY term is compared, not eyeballed.
 */
const mod = await import('../functions/contested.js');

const DAY = 86400000;

const GAMES = [
  // Nine own it, three finished — the middling case, mid-table.
  { np_comm_id: 'NPWR_ELDEN', title: 'Elden Ring', platform: 'PS5', icon_url: null,
    trophy_count: 42, max_points: 8400, estimated: 0, local_started: 9,
    unobtainable: 0, unobtainable_note: null, closes_at: null,
    platted_here: 3, plat_points: 279, plat_rate: 2.4 },
  // Nobody here has finished it at all.
  { np_comm_id: 'NPWR_WALL', title: 'Ghost Runner', platform: 'PS4', icon_url: null,
    trophy_count: 30, max_points: 3000, estimated: 0, local_started: 5,
    unobtainable: 0, unobtainable_note: null, closes_at: null,
    platted_here: 0, plat_points: 140, plat_rate: 0.9 },
  // Closing in six days. Must outrank both, whatever its ratio.
  { np_comm_id: 'NPWR_CLOCK', title: 'Sea of Thieves', platform: 'PS5', icon_url: null,
    trophy_count: 100, max_points: 9000, estimated: 0, local_started: 4,
    unobtainable: 0, unobtainable_note: null, closes_at: Date.now() + 6 * DAY,
    platted_here: 3, plat_points: 88, plat_rate: 8.7 },
];

const NEAR = [
  { np_comm_id: 'NPWR_ELDEN', progress: 94, psn_online_id: 'JFL__Leon' },
  { np_comm_id: 'NPWR_ELDEN', progress: 61, psn_online_id: 'Snolib' },
  { np_comm_id: 'NPWR_CLOCK', progress: 40, psn_online_id: 'th3finalgamer--' },
  // NPWR_WALL deliberately has nobody, to exercise the empty branch.
];

let lastSql = '';
let lastBind = [];
let lastNearBind = [];
let lastNearSql = '';

const sqls = { list: '', closing: '', close: '' };

const CLOSING = [GAMES[2]];
const LIST = GAMES.slice(0, 2);

const fakeEnv = ({ games = LIST, near = NEAR, closing = CLOSING, close = [], broken = false } = {}) => ({
  DB: {
    prepare(sql) {
      const answer = (rows) => ({
        all: async () => {
          if (broken) throw new Error('D1 fell over');
          return { results: rows };
        },
      });
      return {
        bind: (...args) => {
          if (args.length > 100) throw new Error('too many SQL variables');
          if (sql.includes('ROW_NUMBER()')) {
            lastNearSql = sql;
            lastNearBind = args;
            return answer(near);
          }
          if (sql.includes('g.closes_at > ?')) {
            sqls.closing = sql;
            return answer(closing);
          }
          if (sql.includes('t.local_earned = 0')) {
            sqls.close = sql;
            return answer(close);
          }
          lastSql = sql;
          lastBind = args;
          return { all: async () => ({ results: games }) };
        },
      };
    },
  },
});

const render = async (opts, query = '') => {
  const res = await mod.onRequestGet({
    env: fakeEnv(opts),
    request: new Request(`https://kraken.test/contested${query}`),
  });
  return { res, out: await res.text() };
};

/**
 * The inlined stylesheet, on its own.
 *
 * The CSS assertions below have to look INSIDE <style>, which is the exact
 * opposite of every other test in this repo — bodyOf() exists to keep copy
 * assertions out of the stylesheet, and these need only the stylesheet.
 */
const STYLE = await (async () => {
  const { out } = await render();
  return out.slice(out.indexOf('<style'), out.indexOf('</style>'));
})();

/** Whitespace-insensitive, so two SQL strings compare as logic not layout. */
const norm = (s) => s.replace(/\s+/g, ' ').trim();

test('the definition matches shared/contested.mjs exactly', async () => {
  const canonical = await readFile(new URL('../shared/contested.mjs', import.meta.url), 'utf8');
  const canonSql = norm(canonical.slice(canonical.indexOf('SELECT g.np_comm_id')));

  await render();

  for (const clause of [
    'g.local_started >= ?',
    't.local_earned < g.local_started',
    'g.max_points > 0',
    'g.unobtainable = 0',
    "t.np_comm_id = g.np_comm_id AND t.type = 'platinum'",
  ]) {
    assert.ok(canonSql.includes(clause), `canonical has: ${clause}`);
    for (const [name, sql] of Object.entries({ ...sqls, list: lastSql })) {
      assert.ok(norm(sql).includes(clause), `${name} is missing: ${clause}`);
    }
  }

  const orderOf = (sql) => norm(sql.slice(sql.indexOf('ORDER BY'), sql.indexOf('LIMIT')));
  assert.equal(orderOf(norm(lastSql)), orderOf(canonSql), 'the ORDER BY must be identical');
  assert.equal(orderOf(norm(sqls.closing)), orderOf(canonSql), 'and the deadlines run soonest first');
});

test('the minimum owner count comes from the shared module, not a literal', async () => {
  // A contest needs a crowd, and the threshold is a definition rather than a
  // page-level preference. Hard-coding 3 here is how the two drift apart.
  await render();
  assert.equal(lastBind[0], CONTESTED_MIN_OWNERS);
});

test('what is running out comes first, big and red in its last month', async () => {
  /**
   * Martin, 31 December: "the most important thing is we are showing things that
   * have a time limit that's about to pass to the red state".
   */
  const later = { ...GAMES[2], np_comm_id: 'NPWR_LATER', title: 'Later Game', closes_at: Date.now() + 70 * DAY };
  const { out } = await render({ closing: [GAMES[2], later] });
  const body = bodyOf(out);

  assert.ok(body.indexOf('Running out of time') < body.indexOf('id="list"'), 'above the list');
  assert.match(body, /<li class="rcard big urgent">[\s\S]{0,300}class="left hot"[^>]*><span>6 days<[\s\S]{0,400}Sea of Thieves/);
  assert.match(body, /<li class="rcard">[\s\S]{0,300}class="left"[^>]*><span>70 days<[\s\S]{0,400}Later Game/, 'seventy days is not red yet');
  assert.match(body, /<li class="rcard">[\s\S]{0,300}Elden Ring/, 'no deadline, no countdown');
});

test('two games in their last month are both big, and a far one still leads', async () => {
  const two = [GAMES[2], { ...GAMES[2], np_comm_id: 'B', closes_at: Date.now() + 20 * DAY }];
  assert.equal((bodyOf((await render({ closing: two })).out).match(/class="rcard big urgent"/g) || []).length, 2);
  const far = [{ ...GAMES[2], closes_at: Date.now() + 90 * DAY }];
  assert.match(bodyOf((await render({ closing: far })).out), /class="rcard big"/, 'big, not red');
});

test('no tab or sort moves the deadlines, and they are never listed twice', async () => {
  const { out } = await render(undefined, '?sort=points&pl=ps3');
  assert.ok(bodyOf(out).includes('Sea of Thieves'));
  assert.ok(!sqls.closing.includes('g.platform LIKE'));
  assert.match(lastSql, /g\.closes_at IS NULL/);
  assert.match(lastSql, /g\.platform LIKE/);
  assert.match(lastSql, /ORDER BY t\.points DESC/);
  assert.equal(lastBind[1], 'PS3', 'bound, never pasted in');
});

test('nothing closing means no section, and page two is only the list', async () => {
  assert.ok(!bodyOf((await render({ closing: [] })).out).includes('Running out of time'));
  const two = bodyOf((await render({ close: [GAMES[1]] }, '?page=2')).out);
  assert.ok(!two.includes('Running out of time') && !two.includes('So close'));
});

test('so close names who is nearest to a platinum nobody here has', async () => {
  const near = [{ np_comm_id: 'NPWR_WALL', progress: 97, psn_online_id: 'OneCheesyBloke' }];
  const body = bodyOf((await render({ close: [GAMES[1]], near })).out);
  const strip = body.split('So close')[1].split('</ul>')[0];
  assert.match(strip, /97%/);
  assert.match(strip, /href="\/hunter\/OneCheesyBloke"/);
  // Somebody has to be in front, or there is nothing to say.
  assert.ok(!bodyOf((await render({ close: [GAMES[1]], near: [] })).out).includes('So close'));
});

test('the sort and the console are whitelists', async () => {
  await render(undefined, '?sort=" OR 1=1--&pl=constructor');
  assert.ok(!lastSql.includes('OR 1=1') && !lastSql.includes('g.platform LIKE'));
  assert.match(lastSql, /ORDER BY CASE WHEN g\.closes_at/);
  await render(undefined, '?sort=toString');
  assert.match(lastSql, /ORDER BY CASE WHEN g\.closes_at/);
});

test('the extras can fail without taking the page down', async () => {
  const { res, out } = await render({ broken: true });
  assert.equal(res.status, 200);
  assert.ok(out.includes('Elden Ring'));
});

test('the multiplier is the one the scoring applies, computed not reimplemented', async () => {
  const { out } = await render();
  const body = bodyOf(out);

  const expected = localMultiplier(3, 9);
  assert.ok(body.includes(`&times;${expected.toFixed(2)}`), `expected ×${expected.toFixed(2)}`);

  // Two decimals always. ×1.00 and ×1.40 are different situations, and rounding
  // both to "×1" would flatten the only figure here that moves week to week.
  assert.match(body, /&times;3 bonus/, 'the cap is the one that reads as a whole number');
});

test('the race is named, and an empty one keeps its shape', async () => {
  const { out } = await render();
  const body = bodyOf(out);

  // "Six of nine are stuck" is a statistic. "Six of nine, and Leon is on 94%"
  // is a race — that difference is the reason this page exists.
  assert.ok(body.includes('JFL__Leon'), 'the leader is named');
  assert.ok(body.includes('94%'), 'with how far along they are');
  assert.ok(body.indexOf('JFL__Leon') < body.indexOf('Snolib'), 'and who is chasing them, in order');
  assert.ok(body.includes('href="/hunter/JFL__Leon"'), 'and it links through');

  // Three lanes whoever is in them, so a game nobody has started keeps its shape.
  const wall = body.split('<li class="rcard').find((c) => c.includes('Ghost Runner'));
  assert.equal((wall.match(/<li><\/li>/g) || []).length, 3, 'empty lanes, not a gap');
});

test('the closest lookup is one query for the whole page, scoped to its rows', async () => {
  // Twenty-five round trips to name twenty-five people would cost more in
  // latency than the entire rest of the page costs in rows.
  await render();
  assert.deepEqual(
    [...lastNearBind].sort(),
    ['NPWR_CLOCK', 'NPWR_ELDEN', 'NPWR_WALL'],
    'exactly the ids on this page, and nothing else',
  );
});

test('the closest query excludes people who have finished, and the unranked', async () => {
  /**
   * This asserted `!lastSql.includes('member_games')`, which tested the FAKE's
   * routing and would have passed with no exclusion at all. Assert the query.
   *
   * Somebody at 100% has finished and is not part of the contest, whatever the
   * platinum row says about them; a member mid-first-scan is not somebody you
   * are racing yet, which is the same rule every other list on the site uses.
   */
  await render();
  assert.match(lastNearSql, /mg\.progress < 100/, 'finishers are out');
  assert.match(lastNearSql, /m\.rank IS NOT NULL/, 'and so is anybody unranked');
  assert.match(lastNearSql, /PARTITION BY mg\.np_comm_id\s+ORDER BY mg\.progress DESC/, 'the leader comes first');
  assert.match(lastNearSql, /lane <= 3/, 'and three is a race');
});

test('the pager asks for one more row than it shows and never counts', async () => {
  await render();
  assert.ok(!lastSql.includes('COUNT('), 'no COUNT(*) — that reads the whole join');
  assert.equal(lastBind[1], 25, 'twenty-four shown, twenty-five asked for');
  assert.equal(lastBind[2], 0, 'first page starts at zero');

  await render(undefined, '?page=3');
  assert.equal(lastBind[2], 48, 'page 3 offsets by forty-eight');
});

test('a full page plus one shows Next but claims no total', async () => {
  const many = Array.from({ length: 25 }, (_, i) => ({ ...GAMES[0], np_comm_id: `N${i}` }));
  const { out } = await render({ games: many });
  const body = bodyOf(out);
  assert.ok(body.includes('rel="next"'), 'there is a next page');
  assert.ok(!/Page 1 of/.test(body), 'but never "of N" — nothing counted it');
  assert.equal(
    (body.match(/href="\/game\/N\d+"/g) || []).length,
    24,
    'the twenty-fifth row proves Next exists and is never rendered',
  );
});

test('an empty board says so', async () => {
  const { out } = await render({ games: [] });
  assert.ok(out.includes('Nothing is contested right now'));
});

test('a hostile game title cannot inject markup', async () => {
  const { out } = await render({ games: [{ ...GAMES[0], title: '<img src=x onerror=alert(1)>' }] });
  assert.ok(out.includes('&lt;img'));
  assert.ok(!out.includes('<img src=x'));
});

test('a hostile PSN id cannot break out of the closest link', async () => {
  const { out } = await render({
    near: [{ np_comm_id: 'NPWR_ELDEN', progress: 90, psn_online_id: '"><script>alert(1)</script>' }],
  });
  assert.ok(!out.includes('<script>alert(1)'));
});

test('a clock is red at both ends, never the teal accent', () => {
  /**
   * It was amber and TEAL once. Teal is what this site uses for done, earned,
   * yours and good, so a teal deadline made people read it as "do I have this?".
   */
  assert.match(STYLE, /\.rcard \.left\{[^}]*background:#8e3f3c/, 'further out is the deep red');
  assert.match(STYLE, /\.rcard \.left\.hot\{background:#e5342c\}/, 'inside a month is the bright one');
});

test('no page copy uses an em dash', async () => {
  /**
   * Martin: "thats a dead give away AI Slop". The site is written in his voice
   * and an em dash is not in it. This checks the RENDERED page rather than the
   * source, so a comment can still use one and a sentence a member reads cannot.
   */
  const { out } = await render();
  const body = bodyOf(out).replace(/<style[\s\S]*?<\/style>/g, '');
  assert.ok(!body.includes('—'), 'no em dash reaches the page');
});
