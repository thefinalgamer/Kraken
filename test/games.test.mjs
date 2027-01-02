import test from 'node:test';
import assert from 'node:assert/strict';
import { bodyOf } from './helpers.mjs';

/**
 * The games index, rendered against fake rows.
 *
 * The two that matter are the pager and the sort whitelist. The pager never
 * counts — it asks for one row more than it shows — and getting that wrong is
 * silent: the page still renders, it just reads twenty-six thousand rows to do
 * it. So the stub records what LIMIT it was handed.
 */
const mod = await import('../functions/games.js');

const DAY = 86400000;

const ROWS = [
  { np_comm_id: 'NPWR1', title: 'Bloodborne', platform: 'PS4', icon_url: 'https://x.test/b.png',
    trophy_count: 40, max_points: 4200, estimated: 0, unobtainable: 0, unobtainable_note: null,
    closes_at: null, local_started: 12 },
  { np_comm_id: 'NPWR2', title: 'Sea of Thieves', platform: 'PS5', icon_url: null,
    trophy_count: 100, max_points: 9000, estimated: 0, unobtainable: 0, unobtainable_note: 'MP',
    closes_at: Date.now() + 9 * DAY, local_started: 4 },
  { np_comm_id: 'NPWR3', title: 'Neverwinter', platform: 'PS4', icon_url: null,
    trophy_count: 70, max_points: 38522, estimated: 1, unobtainable: 1,
    unobtainable_note: 'Servers closed', closes_at: null, local_started: 1 },
];

let lastSql = '';
let lastBind = [];
let lastCountSql = '';
let sides = [];

/**
 * `listed` is the nightly count the rescore leaves in kv. It is read with
 * `.first()` and no bind, so it is routed before `lastSql` records anything:
 * lastSql is the LIST query and the assertions below are about that.
 */
const fakeEnv = (rows, listed = null, { cups = [], owned = [], closing = [], broken = false } = {}) => ({
  DB: {
    prepare(sql) {
      if (sql.includes('FROM kv')) {
        lastCountSql = sql;
        return { first: async () => (listed === null ? null : { value: JSON.stringify(listed) }) };
      }
      // The three side queries. Routed before lastSql records anything, for the
      // same reason as the count: the assertions below are about the LIST.
      const side = sql.includes('OFFSET')
        ? null
        : sql.includes('FROM member_games')
          ? owned
          : sql.includes('FROM trophies')
            ? cups
            : closing;
      if (side) {
        sides.push(sql);
        return {
          bind: (...args) => ({
            all: async () => {
              if (args.length > 100) throw new Error('too many SQL variables');
              if (broken) throw new Error('no such table');
              return { results: side };
            },
          }),
        };
      }
      lastSql = sql;
      return {
        bind: (...args) => {
          lastBind = args;
          return { all: async () => ({ results: rows }) };
        },
      };
    },
  },
});

const render = async (rows = ROWS, query = '', listed = null, more = {}) => {
  sides = [];
  const res = await mod.onRequestGet({
    env: fakeEnv(rows, listed, more),
    request: new Request(`https://kraken.test/games${query}`),
  });
  return { res, out: await res.text() };
};

test('the index lists games and links every one of them', async () => {
  const { res, out } = await render();

  assert.equal(res.status, 200);
  assert.match(res.headers.get('Cache-Control'), /max-age=300/);

  for (const g of ROWS) {
    assert.ok(out.includes(g.title), `${g.title} missing`);
    assert.ok(
      out.includes(`href="/game/${g.np_comm_id}"`),
      `${g.title} is not a link — an index nobody can click through is a list`,
    );
  }
  assert.ok(out.includes('38,522'), 'points are grouped');
});

test('the pager asks for one more row than it shows and never counts', async () => {
  await render();
  /**
   * The rule is "never count the RESULT SET", not "never write the word COUNT".
   * Counting 26,000 games to print "of 520" reads 26,000 rows on every view;
   * that is what this guards. The one COUNT allowed is over `trophies WHERE
   * unobtainable = 1`, which is served by a PARTIAL index holding only flagged
   * rows: dozens of them, and it is what tells a wholly dead game from a
   * partly broken one.
   */
  assert.ok(!/COUNT\([\s\S]{0,80}FROM games/i.test(lastSql), 'never counts the games table');
  const counts = lastSql.match(/COUNT\(/g) || [];
  assert.ok(counts.length <= 1, `expected at most the flagged-trophy count, saw ${counts.length}`);
  if (counts.length) {
    assert.match(lastSql, /COUNT\(\*\) AS dead\s*\n?\s*FROM trophies WHERE unobtainable = 1/,
      'and the only one is the partial-index count');
  }
  assert.equal(lastBind[0], 51, 'fifty shown, fifty-one asked for');
  assert.equal(lastBind[1], 0, 'first page starts at zero');
});

test('page 3 offsets by a hundred', async () => {
  await render(ROWS, '?page=3');
  assert.equal(lastBind[1], 100);
});

test('a short page shows no Next link', async () => {
  const { out } = await render(ROWS);
  assert.ok(!out.includes('rel="next"'), 'three rows is not a full page');
});

test('a full page plus one shows Next but claims no total', async () => {
  const many = Array.from({ length: 51 }, (_, i) => ({ ...ROWS[0], np_comm_id: `N${i}` }));
  const { out } = await render(many);
  assert.ok(out.includes('rel="next"'), 'there is a next page');
  assert.match(out, /<span class="pn on" aria-current="page">1<\/span>/, 'and it says which page this is');
  assert.ok(!/Page 1 of/.test(out), 'but never "of N" when nothing has counted it');
  // Count the game links, not <tr> — the header is a row too, and counting it
  // was this assertion failing for a reason that had nothing to do with paging.
  assert.equal(
    (out.match(/href="\/game\/N\d+"/g) || []).length,
    50,
    'the fifty-first row is fetched to prove Next exists, and never rendered',
  );
});

test('the sort whitelist is a whitelist', async () => {
  await render(ROWS, '?sort=closing');
  // No button for it any more. "See all" on the covers at the top lands on it.
  assert.match(lastSql, /closes_at ASC/);
  assert.match(lastSql, /CASE WHEN g\.closes_at IS NULL THEN 1/, 'undated games sort last');

  await render(ROWS, '?sort=" OR 1=1--');
  assert.match(lastSql, /g\.local_started DESC/, 'falls back to the default');
  assert.ok(!lastSql.includes('OR 1=1'));
});

test('search escapes LIKE wildcards', async () => {
  /*
   * REWRITTEN 14 NOVEMBER 2026, migration 043. Search now compares the
   * normalised key rather than the raw title, so there are two bound terms:
   * the key, and the raw title for the fallback arm that only fires on a
   * database where the backfill has not run yet.
   *
   * The rule being protected is unchanged. Somebody searching "100%" must not
   * match every game in the index, and now it cannot happen on either arm: the
   * key has no percent sign left in it at all, and the raw arm still escapes.
   */
  await render(ROWS, '?q=100%25');
  assert.equal(lastBind[0], '%100%', 'the key keeps no wildcard to escape');
  assert.equal(lastBind[1], '%100\\%%', 'and the raw fallback still escapes it');
  assert.match(lastSql, /LIKE \? ESCAPE/);
  assert.match(lastSql, /title_search LIKE/, 'the key is what is matched');
});

test('search is capped and trimmed', async () => {
  await render(ROWS, `?q=${encodeURIComponent(' ' + 'a'.repeat(200))}`);
  assert.equal(lastBind[0].length, 60 + 2, 'sixty characters plus the two wildcards');
});

test('only games somebody here owns are listed', async () => {
  await render();
  assert.match(lastSql, /local_started > 0/);
});

test('a closing game says how long is left, brighter inside a month', async () => {
  const later = { ...ROWS[1], np_comm_id: 'LATER', title: 'Later', closes_at: Date.now() + 70 * DAY };
  const { out } = await render([ROWS[1], later]);
  assert.match(out, /class="gchip hot"[^>]*><span>9 days</, 'nine days is urgent');
  assert.match(out, /class="gchip"[^>]*><span>70 days</, 'seventy is not');
});

test('a broken game colours its whole row, and a healthy one stays plain', async () => {
  // Assert on the ROW, not on the stylesheet, which is inlined into every page.
  const { out } = await render();
  assert.match(out, /<li class="game some">[\s\S]{0,900}Neverwinter/, 'flagged');
  assert.match(out, /<li class="game">[\s\S]{0,900}Bloodborne/, 'no deadline, no colour');
});

test('an empty search says so', async () => {
  const { out } = await render([], '?q=zzzz');
  assert.ok(out.includes('No games matching'));
});

test('a search that only matches 0 point games shows them instead of saying nobody owns one', async () => {
  const taco = { ...ROWS[0], np_comm_id: 'TACO', title: 'Taco Master', max_points: 0 };
  const env = fakeEnv([taco]);
  const asked = [];
  const prepare = env.DB.prepare;
  env.DB.prepare = (sql) => {
    if (!sql.includes('OFFSET')) return prepare(sql);
    asked.push(sql);
    const paying = sql.includes('g.max_points > 0');
    return { bind: () => ({ all: async () => ({ results: paying ? [] : [taco] }) }) };
  };
  const res = await mod.onRequestGet({ env, request: new Request('https://x.test/games?q=taco+master') });
  const out = await res.text();
  assert.equal(asked.length, 2);
  assert.match(out, /Showing 0 point games matching <b>taco master/);
  assert.match(out, /<li class="game">[\s\S]{0,900}Taco Master/);
  assert.ok(!out.includes('No games matching'));
  assert.ok(!out.includes('Show the 0 point ones too'));

  // Browsing still hides them, and never asks twice.
  asked.length = 0;
  await mod.onRequestGet({ env, request: new Request('https://x.test/games') });
  assert.equal(asked.length, 1);
});

test('a hostile game title cannot inject markup', async () => {
  const { out } = await render([{ ...ROWS[0], title: '<img src=x onerror=alert(1)>' }]);
  assert.ok(out.includes('&lt;img'));
  assert.ok(!out.includes('<img src=x'));
});

test('a hostile icon url cannot break out of its attribute', async () => {
  const { out } = await render([{ ...ROWS[0], icon_url: '" onerror="alert(1)' }]);
  assert.ok(!out.includes('onerror="alert'));
});

test('a wholly dead game gets a red mark, a partly broken one stays brass', async () => {
  /**
   * JFL__Leon's screenshot: XDefiant and WWE 2K24 side by side in the index,
   * identical warning marks, and one of them was entirely unearnable. In a list
   * of forty games the colour is the only thing separating "skip four of these"
   * from "do not start this at all".
   */
  const rows = [
    { ...ROWS[0], np_comm_id: 'DEAD', title: 'XDefiant', trophy_count: 13,
      unobtainable: 1, unobtainable_note: 'Servers closed 4 June 2025', dead_trophies: 13 },
    { ...ROWS[0], np_comm_id: 'PART', title: 'WWE 2K24', trophy_count: 52,
      unobtainable: 1, unobtainable_note: '4 trophies unobtainable', dead_trophies: 4 },
  ];
  const { out } = await render(rows);

  assert.match(out, /<li class="game all">[\s\S]{0,600}XDefiant[\s\S]{0,300}class="gchip all"[^>]*><span>Unobtainable</);
  assert.match(out, /<li class="game some">[\s\S]{0,600}WWE 2K24[\s\S]{0,300}class="gchip some"[^>]*><span>4 /);
  assert.equal((out.match(/class="game all"/g) || []).length, 1, 'exactly one of them');
});

test('a game with no flagged trophies is never called whole', async () => {
  // dead_trophies is null when nothing is flagged, and null >= trophy_count
  // must not come out true.
  const { out } = await render([
    { ...ROWS[0], unobtainable: 1, unobtainable_note: 'flagged by hand',
      trophy_count: 40, dead_trophies: null },
  ]);
  assert.match(out, /class="gchip some"[^>]*><span>Some /, 'still marked');
  assert.ok(!out.includes('class="game all"'), 'but not as wholly gone');
});

test('the flagged count is derived, never a stored column', async () => {
  // A column would need a migration and could drift from the trophies it
  // describes. The subquery reads the PARTIAL index, so it walks flagged rows
  // only: dozens, not a million.
  await render();
  assert.match(lastSql, /FROM trophies WHERE unobtainable = 1/, 'counted from the index');
  assert.match(lastSql, /LEFT JOIN/, 'and joined, so an unflagged game still lists');
});

// ---------------------------------------------------------- page numbers ---

const many = Array.from({ length: 51 }, (_, i) => ({ ...ROWS[0], np_comm_id: `N${i}` }));

test('with last night\'s count, it numbers the pages and offers a jump', async () => {
  // Shinlight, 22 September: "add pagination so we can navigate between pages
  // more quickly". 1,040 games at fifty a page is 21 pages.
  const { out } = await render(many, '?page=6', 1040);
  assert.match(out, /Page 6 of 21/);
  assert.match(out, /href="\/games\?sort=owned&amp;page=21#list"/, 'straight to the last page');
  assert.match(out, /href="\/games\?sort=owned&amp;page=1#list"/, 'and the first');
  assert.match(out, /href="\/games\?sort=owned&amp;page=8#list"/, 'two either side');
  assert.ok(!/page=12#/.test(out), 'but not every page in between');
  assert.match(out, /<form class="jump" method="get" action="\/games">/);
  assert.match(out, /name="sort" value="owned"/, 'the jump keeps the sort');
});

test('a stale count never hides a page that exists', async () => {
  // Last night said 100 games (2 pages); tonight there is a full page 3 and more.
  const { out } = await render(many, '?page=3', 100);
  assert.ok(out.includes('rel="next"'));
  assert.ok(!/Page 3 of 2/.test(out));
});

test('a search never uses the count', async () => {
  const { out } = await render(many, '?q=blood', 5000);
  assert.ok(!/ of \d/.test(out.slice(out.indexOf('class="pager"'))), 'no total while searching');
});

/* ---- 3 October: hiding the shovelware ---- */

test('the index hides games that pay nothing, and says so', async () => {
  /**
   * `max_points = 0` is a verdict, not a gap: every trophy in the game is
   * earned by more than half the players in the world, so the curve pays
   * nothing and there is no hard trophy anywhere to earn the floor. That is
   * 16,655 of about 26,000 rows - My Name is Mayo and its friends.
   *
   * Martin, 26 August, when the scoring was settled: "it's the easy trophies on
   * the easy shovelware that should be worth nothing at all." So the filter
   * needs no new column and no hand-kept list of games somebody disliked.
   */
  const { out } = await render();

  assert.ok(lastSql.includes('g.max_points > 0'), lastSql);
  assert.ok(lastCountSql.includes('games_listed_paid'), 'and the page numbers count the same set');
  assert.match(out, /href="[^"]*pays=all[^"]*">Show the 0 point ones too</, 'and offers the way out');
});

test('pays=all turns it off and the link flips back', async () => {
  const { out } = await render(ROWS, '?pays=all');

  assert.ok(!lastSql.includes('g.max_points > 0'), lastSql);
  assert.ok(lastCountSql.includes("'games_listed'"), 'the full count comes back too');
  assert.match(out, />Hide the 0 point ones</);
});

test('every link on the page carries the filter with it', async () => {
  // A sort, a page or a cleared search that silently re-hid two thirds of the
  // index would be the filter fighting the person using it.
  const { out } = await render(ROWS, '?pays=all&q=mayo');

  assert.ok(!/href="\/games\?sort=[a-z]+(#list)?"/.test(out), 'no bare sort link');
  assert.match(out, /pays=all/, 'it is on the links');
  assert.match(out, /name="pays" value="all"/, 'and on the search form');
});

test('one sort and one console are lit, and nothing else', async () => {
  const body = bodyOf((await render()).out);
  assert.equal((body.match(/class="gtab on"/g) ?? []).length, 1, 'one console');
  assert.equal((body.match(/class="gopt on"/g) ?? []).length, 1, 'one sort');
  assert.ok(!/class="gopt filter apart on"/.test(body), 'No DLC starts off');
});

/* ---- 31 December: the redesign ---- */

const CUPS = [{ np_comm_id: 'NPWR1', p: 1, g: 2, s: 0, b: 37, dlc: 3 }];
const OWNED = [{ np_comm_id: 'NPWR1', owned: 69, finished: 55 }];

test('a row shows its cups, its DLC and finished out of owned', async () => {
  const { out } = await render(ROWS, '', null, { cups: CUPS, owned: OWNED });
  const row = bodyOf(out).split('<li class="game').find((r) => r.includes('Bloodborne'));
  const bare = row.replace(/<svg[\s\S]*?<\/svg>/g, '');
  assert.match(bare, /class="b" title="Bronze">37</);
  assert.match(bare, /class="s none" title="Silver">0</, 'none is there, and faint');
  assert.match(bare, /class="num dlc">3</);
  assert.match(bare, /<b>55<\/b>[\s\S]{0,120}69</);
});

test('owners are counted the way the game page counts them', async () => {
  // Or the list says 55/69 and the page behind it says something else.
  await render();
  const sql = sides.find((s) => s.includes('FROM member_games'));
  assert.match(sql, /m\.rank IS NOT NULL/);
  assert.match(sql, /mg\.progress = 100/);
});

test('the extras can fail without taking the page down', async () => {
  const { res, out } = await render(ROWS, '', null, { broken: true });
  assert.equal(res.status, 200);
  assert.ok(out.includes('Bloodborne') && out.includes('4,200'));
});

test('No DLC narrows the list, says it is on, and rides along', async () => {
  const { out } = await render(many, '?dlc=none&pl=ps4', 5000);
  assert.match(lastSql, /NOT EXISTS[\s\S]*group_id <> 'default'/);
  assert.match(out, /class="gopt filter apart on"/);
  assert.match(out, /name="dlc" value="none"/, 'on the search form');
  assert.match(out, /page=2&amp;pl=ps4&amp;dlc=none#list"/, 'and on the pager');
  assert.ok(!out.includes('5,000 games'), 'last night counted a different list');

  await render();
  assert.ok(!lastSql.includes('NOT EXISTS'), 'and it is off until asked for');
});

const SOON = ['PS4', 'PS5'].map((platform, i) => ({
  np_comm_id: `S${i}`, title: 'LEGO 2K Drive', platform, icon_url: null, closes_at: Date.now() + 20 * DAY,
}));

test('closing soon shows a game once, on PS5 when there is one', async () => {
  const { out } = await render(ROWS, '', null, { closing: SOON });
  const strip = bodyOf(out).split('class="gsoon"')[1].split('</ul>')[0];
  assert.equal((strip.match(/<li>/g) || []).length, 1);
  assert.ok(strip.includes('/game/S1'));
  assert.match(strip, /20 days/);
});

test('closing soon stays out of the way of a search and of later pages', async () => {
  for (const query of ['?q=lego', '?page=2']) {
    const { out } = await render(ROWS, query, null, { closing: SOON });
    assert.ok(!bodyOf(out).includes('Closing soon'), query);
  }
});

test('list or covers is one set of markup, switched in the browser', async () => {
  const body = bodyOf((await render()).out);
  assert.equal((body.match(/href="\/game\/NPWR1"/g) || []).length, 1, 'each game is on the page once');
  assert.ok(body.indexOf('id="gview"') < body.indexOf('class="games2"'), 'decided before the list draws');
  assert.match(body, /try\{localStorage/, 'and storage that throws costs nothing');
});

/* ---- 7 October: Leon wants his PS3 games on their own ---- */

test('a platform narrows the list and binds what it matches', async () => {
  /**
   * JFL__Leon: "can we have a filter for platform? So if I want ps3 games only
   * listed got example".
   *
   * `games.platform` is free text and a game can hold more than one - Energy
   * Cycle is stored as "PSVITA,PS4" - so this is a leading-wildcard LIKE and
   * no index will ever help it. MEASURED FIRST, 7 October: 26,343 games listed,
   * and the D1 console counted all four platforms over every one of them in
   * 22ms. One LIKE is cheaper than that, so it stays a scan.
   */
  await render(ROWS, '?pl=ps3');

  assert.ok(lastSql.includes("g.platform LIKE '%' || ? || '%'"), lastSql);
  assert.ok(lastBind.includes('PS3'), 'bound, never pasted into the query');
});

test('vita is stored as PSVITA and matched as PSVITA', async () => {
  // The one label that is not its own match string.
  await render(ROWS, '?pl=vita');
  assert.ok(lastBind.includes('PSVITA'), lastBind.join());
});

test('a platform nobody has heard of is simply no filter', async () => {
  await render(ROWS, '?pl=dreamcast');
  assert.ok(!lastSql.includes('g.platform LIKE'), 'the whitelist is a whitelist');
});

test('a platform page stops claiming a page count', async () => {
  // Nothing counts the platforms overnight, and four more kv keys to save one
  // page number is not a trade worth making.
  const { out } = await render(ROWS, '?pl=ps3', 520);
  assert.ok(!/of 527/.test(out), 'last night\'s total describes a different list');
});

test('the platform rides along with the sort, the search and the pays filter', async () => {
  const { out } = await render(ROWS, '?pl=ps3&pays=all&q=mayo');
  assert.match(out, /pl=ps3/, 'on the links');
  assert.match(out, /name="pl" value="ps3"/, 'and on the search form');
  assert.match(out, /pays=all/, 'without losing the other one');
});

/** Leon, 31 December: "gone" could mean anything, "unobtainable" cannot. */
test('a label never says gone, it says unobtainable', async () => {
  const { readFileSync } = await import('node:fs');
  for (const f of ['games.js', 'game/[id].js', 'hunter/[name].js', 'contested.js']) {
    const src = readFileSync(new URL('../functions/' + f, import.meta.url), 'utf8');
    assert.doesNotMatch(src, /(\} gone[`<]|>Gone<|already gone)/, f);
  }
});
