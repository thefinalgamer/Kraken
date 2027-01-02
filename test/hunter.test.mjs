import test from 'node:test';
import assert from 'node:assert/strict';
import { displayBanked } from '../shared/scoring.mjs';
import { bodyOf } from './helpers.mjs';

/**
 * The hunter page, rendered against fake rows.
 *
 * The fake reads the SQL it is handed and answers accordingly, which is ugly
 * but keeps the tests honest: the page has to issue the queries it actually
 * issues, in the shape it actually issues them, or the stub returns nothing and
 * the assertions fail.
 *
 * The two that matter most are the sort whitelist and the search escaping.
 * Both take a string off the query string and put it near SQL, and both would
 * fail silently and totally rather than noisily.
 */
const mod = await import('../functions/hunter/[name].js');

const MEMBER = {
  psn_account_id: 'acc-1', psn_online_id: 'JFL__Leon', country: 'GB',
  avatar_url: 'https://example.test/a.png', rank: 27, prev_rank: 28,
  points: 186406, reported_points: 186406,
  completion: 87.45, platinum: 310, gold: 2041,
  silver: 2397, bronze: 6462, projects: 354, completed: 319,
  last_update_at: Date.now(),
};

const GAMES = [
  // Finished, platinum in → the GREEN bar.
  { np_comm_id: 'NPWR1', title: 'Bloodborne', platform: 'PS4', icon_url: 'https://x.test/b.png',
    max_points: 4200, unobtainable: 0, unobtainable_note: null, trophy_count: 40,
    points: 4200, progress: 100, earned_total: 40, earned_platinum: 1,
    last_earned_at: Date.now() - 86400000 },
  // Platinum in but not everything → the BLUE bar.
  { np_comm_id: 'NPWR2', title: 'Sea of Thieves', platform: 'PS5', icon_url: null,
    max_points: 9000, unobtainable: 1, unobtainable_note: 'Servers closed', trophy_count: 100,
    points: 1500, progress: 41, earned_total: 41, earned_platinum: 1,
    last_earned_at: Date.now() - 8 * 86400000 },
  // Finished, worth nothing → green bar, and a plain zero rather than a fraction.
  { np_comm_id: 'NPWR3', title: 'Bunny Mahjo', platform: 'PS4', icon_url: null,
    max_points: 0, unobtainable: 0, unobtainable_note: null, trophy_count: 30,
    points: 0, progress: 100, earned_total: 30, earned_platinum: 1, last_earned_at: null },
  // Started, no platinum → no bar at all.
  { np_comm_id: 'NPWR4', title: 'Neverwinter', platform: 'PS4', icon_url: null,
    max_points: 38522, unobtainable: 1, unobtainable_note: 'Servers closed', trophy_count: 70,
    points: 92, progress: 11, earned_total: 8, earned_platinum: 0,
    last_earned_at: Date.now() - 400 * 86400000 },
];

/**
 * Three updates, newest first, exactly as the query returns them.
 *
 * The deltas are deliberately not all positive: a member's score goes down when
 * they start something new, and a history that cannot go down is not a history
 * of this board.
 */
const DAY = 86400000;
const T0 = 1750000000000;
const UPDATES = [
  { id: 3, started_at: T0 + 20 * DAY, finished_at: T0 + 20 * DAY + 60000, d_points: 6406,
    points_earned: 8000, points_backlog: -1000, points_drift: -594 },
  { id: 2, started_at: T0 + 10 * DAY, finished_at: T0 + 10 * DAY + 60000, d_points: -2000,
    points_earned: 500, points_backlog: -2400, points_drift: -100 },
  { id: 1, started_at: T0, finished_at: T0 + 900000, d_points: 182000,
    points_earned: 182000, points_backlog: 0, points_drift: 0 },
];

/**
 * The other hunter, for the head to head panel.
 *
 * Higher points and LOWER completion than Leon on purpose. That pair is the
 * whole reason the panel refuses to compare points game by game: the multiplier
 * means the same trophies are worth different amounts to these two.
 */
const OTHER = {
  psn_account_id: 'acc-2', psn_online_id: 'MRTheChez', country: 'US',
  avatar_url: 'https://example.test/c.png', rank: 3,
  points: 194669, reported_points: 194669, completion: 62.1,
  projects: 1512, completed: 900, supporter_months: 0,
};

// A game they both own, where MRTheChez is done and Leon has barely started.
const VS_AHEAD_ROWS = [
  { np_comm_id: 'NPWR9', title: 'Elden Ring', platform: 'PS5', icon_url: null,
    max_points: 12000, trophy_count: 42,
    my_points: 900, my_progress: 18, my_trophies: 9,
    their_points: 12000, their_progress: 100, their_trophies: 42 },
];

// A game only MRTheChez has. No `my_` columns at all, which is what tells the
// row renderer to draw one bar instead of two.
const VS_THEIRS_ROWS = [
  { np_comm_id: 'NPWR8', title: 'Nioh 2', platform: 'PS4', icon_url: null,
    max_points: 8000, trophy_count: 70,
    their_points: 4000, their_progress: 55, their_trophies: 40 },
];

let lastGamesSql = '';
let lastBind = [];
let lastRivalBind = [];
let vsQueries = 0;

const fakeEnv = ({
  onStream = [], member = MEMBER, games = GAMES, updates = UPDATES, rivals = [],
  wishes = [], missing = [], goals = [], times = [], consoles = [], vsConsoles = [],
  vsMember = null, vsAhead = [], vsBehind = [], vsTheirs = [],
  names = [{ psn_online_id: 'JFL__Leon' }, { psn_online_id: 'MRTheChez' },
    { psn_online_id: 'th3finalgamer--' }] } = {}) => ({
  DB: {
    prepare(sql) {
      /**
       * COUNTED HERE, not inside `answer`.
       *
       * `prepare` below returns `{ ...answer([]), bind }`, so `answer` runs
       * twice for every query and a counter inside it reported six queries for
       * three. Counting on `prepare` counts what the page actually asked the
       * database for, which is the number the test is about.
       */
      if (
        (sql.includes('FROM members') &&
          !sql.includes('COUNT(*)') &&
          !sql.includes('rivals') &&
          // The datalist's name list is also `FROM members`, and counting it
          // here made three tests report an extra compare query on a page
          // nobody had asked to compare anything on.
          !sql.includes('ORDER BY rank ASC')) ||
        sql.includes('them.progress > mine.progress') ||
        // The search's "not in this library" list is also a NOT EXISTS, and it
        // is not a compare query -- it runs on a page nobody asked to compare
        // anything on.
        (sql.includes('NOT EXISTS') && !sql.includes('FROM games g'))
      ) {
        vsQueries += 1;
      }
      const answer = (args) => {
        // The stopwatch's own query. Nothing by default, which is a database before 048.
        if (sql.includes('time_hours')) {
          return { all: async () => ({ results: times }) };
        }
        if (sql.includes('FROM member_consoles')) {
          return {
            all: async () => {
              if (consoles instanceof Error) throw consoles;
              return { results: vsMember && args[0] === vsMember.psn_account_id ? vsConsoles : consoles };
            },
          };
        }
        if (sql.includes('psn_account_id IN (')) {
          lastRivalBind = args;
          return { all: async () => ({ results: rivals }) };
        }
        if (sql.includes('FROM members')) {
          if (sql.includes('COUNT(*)')) {
            return { first: async () => ({ c: 64 }), all: async () => ({ results: [] }) };
          }
          // The name list for the compare box's datalist. One column, so it is
          // told apart by what it selects rather than by what it is missing.
          if (sql.includes('ORDER BY rank ASC')) {
            return { all: async () => ({ results: names }) };
          }
          /**
           * BOTH member lookups are `FROM members WHERE psn_online_id = ?`, so
           * the compare lookup swallowed the page's own and every page 404'd.
           * `rivals` is in one column list and not the other, which is the only
           * honest thing to split them on here.
           */
          if (!sql.includes('rivals')) {
            return {
              first: async () => vsMember,
              all: async () => ({ results: vsMember ? [vsMember] : [] }),
            };
          }
          return { first: async () => member, all: async () => ({ results: member ? [member] : [] }) };
        }
        if (sql.includes('them.progress > mine.progress')) {
          // One query, asked twice with the names swapped. The first id bound is `them`.
          return { all: async () => ({ results: args[0] === 'acc-1' ? vsBehind : vsAhead }) };
        }
        if (sql.includes('FROM games g')) {
          return { all: async () => ({ results: missing }) };
        }
        if (sql.includes('NOT EXISTS')) {
          return { all: async () => ({ results: vsTheirs }) };
        }
        // Asked before the library, and falling through would overwrite `lastGamesSql`.
        if (sql.includes('AS zero')) {
          return { first: async () => (games.some((g) => !g.max_points) ? { zero: 1 } : null) };
        }
        if (sql.includes('FROM updates')) {
          return { first: async () => updates[0], all: async () => ({ results: updates }) };
        }
        /**
         * The live counts read the trophy log, and they run AFTER the library
         * query. Letting them fall through here overwrote `lastGamesSql`, and
         * five sort and paging tests started failing with a complaint about a
         * query that had nothing to do with sorting.
         */
        if (sql.includes('FROM member_trophies')) {
          return { all: async () => ({ results: onStream }) };
        }
        /**
         * The wishlist, routed for the same reason: it runs after the library
         * query and falling through here overwrote `lastGamesSql`, so eight
         * sort, paging and bar tests failed complaining about a query that had
         * nothing to do with any of them.
         */
        if (sql.includes('FROM wishlist')) {
          return { all: async () => ({ results: wishes }) };
        }
        // Goals, routed for the same reason as the wishlist. `null` makes the
        // query throw, which is what a database without migration 037 does.
        if (sql.includes('FROM goals')) {
          return {
            all: async () => {
              if (goals === null) throw new Error('D1_ERROR: no such table: goals');
              return { results: goals };
            },
          };
        }
        lastGamesSql = sql;
        lastBind = args;
        return { first: async () => games[0], all: async () => ({ results: games }) };
      };
      return { ...answer([]), bind: (...args) => answer(args) };
    },
  },
});

/** The markup of one game, found by its title. */
const rowOf = (out, title) =>
  (out.includes('</head>') ? bodyOf(out) : out).split('<li class="game').slice(1).find((r) => r.includes(title)) ?? '';

/** One tab's worth of the page, by its key. */
const panelOf = (out, key) => {
  const body = bodyOf(out);
  const at = body.indexOf(`data-panel="${key}"`);
  if (at < 0) return '';
  const next = body.indexOf('data-panel="', at + 12);
  return body.slice(at, next < 0 ? body.indexOf('class="alive"') : next);
};

const render = async (name, query = '', opts) => {
  const res = await mod.onRequestGet({
    params: { name },
    env: fakeEnv(opts),
    request: new Request(`https://kraken.test/hunter/${name}${query}`),
  });
  return { res, out: await res.text() };
};

test('a hunter page shows who they are and what they own', async () => {
  const { res, out } = await render('JFL__Leon');

  assert.equal(res.status, 200);
  assert.ok(out.includes('JFL__Leon'), 'the name, with its underscores intact');
  assert.ok(out.includes('🇬🇧'), 'country flag');
  assert.ok(out.includes('27th'), 'rank as an ordinal');
  assert.ok(out.includes('186,406'), 'points, grouped');
  assert.ok(out.includes('87.45%'), 'completion, floored');
  assert.ok(out.includes('319') && out.includes('354'), 'finished / started');

  for (const g of GAMES) assert.ok(out.includes(g.title), `${g.title} missing`);
});

test('the four trophy counts are drawn, not fetched from Discord', async () => {
  const { out } = await render('JFL__Leon');

  for (const [cls, count] of [['p', '310'], ['g', '2,041'], ['s', '2,397'], ['b', '6,462']]) {
    assert.match(out, new RegExp(`class="gcup ${cls}"[^>]*><span><svg[\\s\\S]*?</svg>${count}<`), `${cls} cup`);
  }
  // A hotlink to Discord's CDN is four extra requests and a dependency that fails
  // silently on somebody else's schedule.
  assert.ok(!out.includes('cdn.discordapp.com'), 'nothing is fetched from Discord');
});

test('a finished game lights its whole card, and nothing else does', async () => {
  // Martin, on the mock-up: "the only thing i wish is for the whole game card to be
  // highlighted if its 100% done".
  const { out } = await render('JFL__Leon');

  assert.match(rowOf(out, 'Bloodborne'), /^ full"/);
  assert.match(rowOf(out, 'Bunny Mahjo'), /^ full"/, '100% worth nothing is still done');
  assert.ok(!/^ full"/.test(rowOf(out, 'Sea of Thieves')), 'a platinum is not 100%');
  assert.ok(!/^ full"/.test(rowOf(out, 'Neverwinter')));
});

test('a finished game drops its warning, because there is nothing left to hurry for', async () => {
  // "Closes in 28 days" sat on a game Martin had finished fifteen months before.
  const games = [
    { ...GAMES[0], title: 'Done And Closing', closes_at: Date.now() + 20 * DAY },
    { ...GAMES[0], title: 'Done And Dead', unobtainable: 1, unobtainable_note: 'Servers closed' },
    { ...GAMES[1], title: 'Not Done', progress: 60 },
  ];
  const { out } = await render('JFL__Leon', '', { games });
  assert.ok(!rowOf(out, 'Done And Closing').includes('gchip'));
  assert.ok(!rowOf(out, 'Done And Dead').includes('gchip'));
  assert.ok(rowOf(out, 'Not Done').includes('gchip some'), 'one still going keeps it');
});

test('a game with nothing earned gets the track colour, not a bronze', async () => {
  const untouched = [{ ...GAMES[3], title: 'Untouched', earned_total: 0, earned_bronze: 0,
    earned_silver: 0, earned_gold: 0, earned_platinum: 0, progress: 0 }];
  const { out } = await render('JFL__Leon', '', { games: untouched });
  assert.match(rowOf(out, 'Untouched'), /class="pb none lo"/, 'no trophy claimed');
});

test('the unobtainable note rides the mark, and never becomes a popup again', async () => {
  const row = rowOf((await render('JFL__Leon')).out, 'Neverwinter');

  /**
   * THE NOTE HAS LIVED IN FOUR PLACES. A `title`, then a popup that turned the table
   * into a scroll box, then a line under the title that pushed every row down, then
   * back to `title` on purpose. A good note is a bad row: it is longer than the game's
   * name. The game page prints it in full, which is what a phone needs.
   */
  assert.match(row, /^ some"/, 'the whole row wears it, like the games list');
  assert.match(
    row,
    /class="gchip some" title="Some trophies in this game can no longer be earned.\nServers closed"/,
    'the count leads, the mod keeps the second line',
  );
  assert.ok(!row.includes('<details'), 'no popup');
});

test('a wholly dead game says so before it says why', async () => {
  // GTA V and Fall Guys side by side: both dead, and only one of them opened with it.
  // The lead sentence is derived from the counts, so it is the same shape however the
  // flag got there.
  const dead = [{
    ...GAMES[1],
    title: 'Fall Guys',
    trophy_count: 35,
    dead_trophies: 35,
    unobtainable_note: 'Replaced with a free-to-play version and the old servers were cut off.',
  }];
  const row = rowOf((await render('JFL__Leon', '', { games: dead })).out, 'Fall Guys');

  assert.match(row, /^ all"/, 'red, not brass');
  assert.match(row, /title="All 35 trophies in this game can no longer be earned."/, 'the count, on its own');
  assert.ok(row.includes('Unobtainable'));
  // Leon asked for the reason to come off this one: where nothing can be earned, the
  // why changes nothing you would do, and the game page has it.
  assert.ok(!row.includes('Replaced with a free-to-play'), 'the reason stays off the red hover');
});

test('a generated count is not printed twice', async () => {
  /**
   * Flagging trophies one at a time writes the game a note that is itself a
   * count, which is where the good version of this sentence came from. Leading
   * with a derived count and then appending that stored one would read
   * "27 trophies can no longer be earned. 27 trophies can no longer be earned."
   */
  const dead = [{
    ...GAMES[1],
    title: 'Grand Theft Auto V',
    trophy_count: 59,
    dead_trophies: 27,
    unobtainable_note: '27 trophies can no longer be earned.',
  }];
  const body = bodyOf((await render('JFL__Leon', '', { games: dead })).out);

  assert.match(body, /title="27 trophies can no longer be earned."/, 'said once');
  assert.ok(!body.includes('earned.\n27 trophies'), 'and not echoed underneath itself');
});

test('points read as earned out of the full completion, like the backlog does', async () => {
  const { out } = await render('JFL__Leon');

  /**
   * BANKED, NOT RAW. Leon is at 87.45%, so Sea of Thieves stores 1,500 of 9,000 and
   * pays him 1,305 of 7,830. The stored pair is the game's price list, identical for
   * anybody holding the same trophies.
   */
  assert.ok(out.includes('1,305<small>of 7,830</small>'), 'Sea of Thieves, banked');
  assert.ok(out.includes('<span class="pts">3,654</span>'), 'a finished game says it once');
  assert.ok(!out.includes('1,500<small>'), 'never the raw pair');
  assert.ok(out.includes('<span class="pts">0</span>'), 'a zero is a zero');
  assert.ok(!out.includes('pays nothing'));
});

/**
 * The progress bar.
 *
 * WIDTH IS `progress` AND ONLY `progress`. The obvious version segments the bar
 * by trophies earned — a bronze stripe, then silver, then gold — but PSN's
 * progress percentage is weighted and the raw counts are not, so the stripes
 * would add up to a different width than the number printed next to them. A bar
 * arguing with its own label is worse than no bar.
 *
 * The COLOUR is the best trophy in the cabinet, so one bar answers both "how
 * far along" and "how far up" without either encoding lying about the other.
 */
test('the progress bar fills to the percentage and is coloured by the band', async () => {
  /**
   * THE BANDS, at their edges, because an off-by-one here is invisible.
   *
   * Bronze to 39, silver 40 to 69, gold 70 to 99, green at 100. Every row below
   * is deliberately loaded with trophies that would have won under the old
   * best-metal rule, so a revert would fail this rather than pass it quietly:
   * "Bronzey" holds a gold and is still bronze, because it is on 4%.
   */
  const games = [
    { ...GAMES[0], title: 'Green', progress: 100, earned_platinum: 0, earned_gold: 0 },
    { ...GAMES[0], title: 'GoldTop', progress: 99, earned_platinum: 0, earned_gold: 0 },
    { ...GAMES[0], title: 'GoldFloor', progress: 70, earned_platinum: 0, earned_gold: 0 },
    { ...GAMES[0], title: 'SilverTop', progress: 69, earned_platinum: 0, earned_gold: 0 },
    { ...GAMES[0], title: 'SilverFloor', progress: 40, earned_platinum: 0, earned_gold: 0 },
    { ...GAMES[0], title: 'BronzeTop', progress: 39, earned_platinum: 0, earned_gold: 0 },
    { ...GAMES[0], title: 'Bronzey', progress: 4, earned_platinum: 0, earned_gold: 9 },
  ];
  const { out } = await render('JFL__Leon', '', { games });

  assert.ok(out.includes('class="pb ok"><i style="width:100%"'), '100 is green');
  assert.ok(out.includes('class="pb g"><i style="width:99%"'), '99 is gold');
  assert.ok(out.includes('class="pb g"><i style="width:70%"'), '70 is gold');
  assert.ok(out.includes('class="pb s"><i style="width:69%"'), '69 is silver');
  assert.ok(out.includes('class="pb s"><i style="width:40%"'), '40 is silver');
  assert.ok(out.includes('class="pb b"><i style="width:39%"'), '39 is bronze');
  assert.ok(out.includes('class="pb b lo"><i style="width:4%"'), 'a gold at 4% is still bronze');
});

test('a platinum still beats the band, because no percentage can say it', async () => {
  /**
   * 84% with the plat in is a different thing from 84% without it, and the only
   * games where that happens are ones with DLC still outstanding. The band
   * cannot express it, so the platinum keeps its override. Green is 100 and
   * only 100.
   */
  const games = [
    { ...GAMES[0], title: 'PlatWithDlc', progress: 84, earned_platinum: 1 },
    { ...GAMES[0], title: 'PlatEarly', progress: 12, earned_platinum: 1 },
  ];
  const { out } = await render('JFL__Leon', '', { games });

  assert.ok(out.includes('class="pb p"><i style="width:84%"'), 'platinum, not gold');
  assert.ok(out.includes('class="pb p lo"><i style="width:12%"'), 'platinum, not bronze');
});

test('an untouched game takes the bare track, and one barely touched is bronze', async () => {
  const games = [
    { ...GAMES[0], title: 'Untouched', progress: 0, earned_total: 0, earned_platinum: 0,
      earned_gold: 0, earned_silver: 0, earned_bronze: 0 },
    // PSN's weighting can round a real trophy to nothing. It is still started.
    { ...GAMES[0], title: 'Rounded', progress: 0, earned_total: 1, earned_platinum: 0,
      earned_gold: 0, earned_silver: 0, earned_bronze: 1 },
  ];
  const { out } = await render('JFL__Leon', '', { games });

  assert.match(rowOf(out, 'Untouched'), /class="pb none/, 'nothing claimed');
  assert.match(rowOf(out, 'Rounded'), /class="pb b/, 'a trophy is a trophy');
});

test('a nonsense progress value cannot escape the bar', async () => {
  const games = [
    { ...GAMES[0], title: 'Broken', progress: 5000 },
    { ...GAMES[1], title: 'Negative', progress: -20 },
  ];
  const { out } = await render('JFL__Leon', '', { games });
  assert.ok(out.includes('style="width:100%"'), 'clamped at the top');
  assert.ok(out.includes('style="width:0%"'), 'clamped at the bottom');
  assert.ok(!out.includes('5000%'), 'and the label is clamped too');
});

test('worth finishing survives as a sort even without a column', async () => {
  await render('JFL__Leon', '?sort=worth');
  assert.ok(lastGamesSql.includes('(g.max_points - mg.points) DESC'), lastGamesSql);
});

test('the unobtainable flag and its note reach the page', async () => {
  const { out } = await render('JFL__Leon');
  assert.ok(rowOf(out, 'Sea of Thieves').includes('gchip some'), 'the gold tag');
  assert.ok(out.includes('Servers closed'), 'and the note on it');
});

test('sort is a whitelist, never interpolated', async () => {
  await render('JFL__Leon', '?sort=progress');
  assert.ok(lastGamesSql.includes('mg.progress DESC'), lastGamesSql);

  // The injection attempt falls back to the default rather than reaching SQL.
  await render('JFL__Leon', `?sort=${encodeURIComponent('title; DROP TABLE members;--')}`);
  assert.ok(!lastGamesSql.includes('DROP'), 'the string never reached the query');
  assert.ok(lastGamesSql.includes('mg.last_played_at'), 'fell back to the default sort');
});

test('the default sort is last played', async () => {
  // Opening on points shows the same five games at the top of every hunter
  // forever. Last played is the only ordering that moves when they play.
  await render('JFL__Leon');
  // last PLAYED, not last trophy earned. Sorting on last_earned_at put a game
  // Wilko had not touched in sixteen months above one he played that week,
  // because that was when its final trophy happened to pop.
  assert.ok(
    lastGamesSql.includes('COALESCE(mg.last_played_at, mg.last_earned_at, 0) DESC'),
    lastGamesSql,
  );
});

test('the platform is a tag and the trophy breakdown is on every row', async () => {
  const { out } = await render('JFL__Leon');
  assert.ok(rowOf(out, 'Sea of Thieves').includes('<span class="gtag">PS5</span>'));
  assert.ok(rowOf(out, 'Bloodborne').includes('<span class="gtag">PS4</span>'));

  assert.ok(rowOf(out, 'Bloodborne').includes('40<span class="of-all">/40</span>'), 'earned out of total');
  assert.ok(rowOf(out, 'Neverwinter').includes('8<span class="of-all">/70</span>'), 'and on an unfinished one');

  // Zero counts are dimmed rather than dropped, so the row shape never changes.
  assert.ok(out.includes('class="g none" title="Gold"'), 'a zero gold is greyed, not hidden');
});

test('search is bound, escaped, and only added when asked for', async () => {
  await render('JFL__Leon');
  assert.ok(!lastGamesSql.includes('LIKE'), 'no filter when not searching');

  await render('JFL__Leon', '?q=batman');
  // Migration 043 (14 November 2026): the comparison moved to the normalised
  // key, and binds the raw term beside it for the pre-backfill fallback arm.
  assert.ok(lastGamesSql.includes('g.title_search LIKE ? ESCAPE'), lastGamesSql);
  assert.equal(lastBind[1], '%batman%', 'bound as a parameter, not spliced in');
  assert.equal(lastBind[2], '%batman%', 'and the raw fallback beside it');

  // LIKE has its own wildcards. Somebody searching for "100%" must not match
  // their entire library, and "_" must not match any single character. The key
  // turns both into gaps before they reach SQL; the raw arm still escapes them.
  await render('JFL__Leon', `?q=${encodeURIComponent('100%_x')}`);
  assert.equal(lastBind[1], '%100 x%', 'the key has no wildcard left in it');
  assert.equal(lastBind[2], '%100\\%\\_x%', 'the raw fallback escapes both');
});

test('pages are 50 at a time and the offset follows the page number', async () => {
  // 51 is fetched, not 50: the extra row is how Next knows it exists without
  // a COUNT(*) over the whole library.
  await render('JFL__Leon', '?page=3');
  assert.deepEqual(lastBind, ['acc-1', 51, 100]);

  // 354 projects is 8 pages. Page 99 clamps to the last one rather than
  // querying past the end and showing an empty table.
  await render('JFL__Leon', '?page=99');
  assert.deepEqual(lastBind, ['acc-1', 51, 350]);

  // Nonsense clamps to the first page instead of producing NaN OFFSET.
  await render('JFL__Leon', '?page=-4');
  assert.deepEqual(lastBind, ['acc-1', 51, 0]);
});

test('an unknown hunter is a 404, not a crash', async () => {
  const { res, out } = await render('NobodyAtAll', '', { member: null });
  assert.equal(res.status, 404);
  assert.ok(out.includes('No hunter called'));
});

test('a hostile game title cannot inject markup', async () => {
  const nasty = [{ ...GAMES[0], title: '<script>alert(1)</script>', icon_url: '" onerror="alert(1)' }];
  const { out } = await render('JFL__Leon', '', { games: nasty });
  assert.ok(out.includes('&lt;script&gt;'), 'title escaped');
  assert.ok(!out.includes('<script>alert(1)</script>'), 'not rendered as a tag');
  assert.ok(!out.includes('onerror="alert(1)"'), 'attribute escaped');
});

test('a hostile search term cannot inject markup either', async () => {
  const { out } = await render('JFL__Leon', `?q=${encodeURIComponent('"><script>alert(1)</script>')}`);
  assert.ok(!out.includes('<script>alert(1)</script>'), 'echoed back escaped');
  assert.ok(out.includes('&lt;script&gt;'));
});

/**
 * The split.
 *
 * MEMBER reports 186,406 points, so the anchor is 186,406 and the deltas walk
 * backwards from it:
 *
 *   after update 3 = 186,406      (the anchor — must equal the card)
 *   after update 2 = 180,000      (186,406 − 6,406)
 *   after update 1 = 182,000      (180,000 − −2,000)
 *
 * There is no synthetic point at zero. Nobody was measured before their first
 * scan, and inventing one drew a climb that never happened.
 */
/** Three updates, all in the last month, on top of a first scan just before them. */
const RECENT = [
  { id: 4, finished_at: Date.now() - 2 * DAY, d_points: 900, points_earned: 1200, points_backlog: 0, points_drift: -300 },
  { id: 3, finished_at: Date.now() - 9 * DAY, d_points: -500, points_earned: 0, points_backlog: 0, points_drift: -500 },
  { id: 2, finished_at: Date.now() - 60 * DAY, d_points: 7000, points_earned: 7000, points_backlog: 0, points_drift: 0 },
  { id: 1, finished_at: Date.now() - 70 * DAY, d_points: 182000, points_earned: 182000, points_backlog: 0, points_drift: 0 },
];

test('the points boxes are the last 30 days, not everything ever', async () => {
  /**
   * All time put "+410,579 from the server" on a page with 190,644 points, because it
   * added up every change ever made to the scoring. Nobody could read that.
   */
  const { out } = await render('JFL__Leon', '?tab=points', { updates: RECENT });
  const p = panelOf(out, 'points');
  const boxes = p.slice(p.indexOf('class="p30"'), p.indexOf('Every update'));

  assert.ok(boxes.includes('+400</span>overall'));
  assert.ok(boxes.includes('+1,200</span>their trophies'));
  assert.ok(boxes.includes('\u2212800</span>everyone else'), 'a real minus');
  assert.ok(!boxes.includes('completion'), 'no box for something that did nothing');
});

test('completion gets a box and a column only when it moved something', async () => {
  const updates = [{ ...RECENT[0], points_backlog: -250 }, ...RECENT.slice(1)];
  const p = panelOf((await render('JFL__Leon', '?tab=points', { updates })).out, 'points');
  assert.ok(p.includes('\u2212250</span>their completion'));
  assert.ok(p.includes('<span>Completion</span>'));
});

test('the first scan is where the history starts, not movement in it', async () => {
  // A brand new hunter: 182,000 in one go last week, and one real update since.
  const updates = [
    { ...RECENT[0], finished_at: Date.now() - DAY },
    { ...RECENT[3], finished_at: Date.now() - 7 * DAY },
  ];
  const p = panelOf((await render('JFL__Leon', '?tab=points', { updates })).out, 'points');
  assert.ok(p.includes('+1,200</span>their trophies'));
  assert.ok(!p.includes('182,000'), 'the first scan is not counted');
});

test('what other people did is called everyone else, not the hunter', async () => {
  const p = panelOf((await render('JFL__Leon')).out, 'points');
  assert.ok(p.includes('everyone else'));
  assert.ok(!p.includes('your trophies'), 'the site has no idea who is reading');
});

test('there is no chart, and nothing left over from the one there was', async () => {
  const { out } = await render('JFL__Leon');
  assert.ok(!out.includes('data-points'), 'the chart is gone');
  assert.ok(!out.includes('viewBox="0 0 720'), 'and its geometry with it');
});

test('the numbers behind the split are still reachable', async () => {
  const { out } = await render('JFL__Leon');
  assert.ok(out.includes('Show the numbers'));
  assert.ok(out.includes('186,406'), 'the latest value is in the table');
});

test('a member with one update gets no split at all', async () => {
  const { out } = await render('JFL__Leon', '', { updates: [UPDATES[0]] });
  // The oldest update sets the baseline and is excluded, so with one update
  // every figure would be zero — three tiles saying nothing.
  assert.ok(!out.includes('From trophies'));
});

test('a brand new member with no updates does not crash', async () => {
  const { res, out } = await render('JFL__Leon', '', { updates: [] });
  assert.equal(res.status, 200);
  assert.ok(!out.includes('From trophies'));
  assert.ok(out.includes('Bloodborne'), 'the game list still renders');
});

test('the header is the same on every page and during a search', async () => {
  // Page 2 used to say "Rivals 0 of 5" about somebody with rivals. Shinlight, 22 September.
  const a = await render('JFL__Leon', '?page=2');
  assert.ok(panelOf(a.out, 'points').includes('Last 30 days'), 'page 2 has all of it');
  const b = await render('JFL__Leon', '?q=blood');
  assert.ok(panelOf(b.out, 'points').includes('Last 30 days'), 'and so does a search');
});


/**
 * The clock.
 *
 * The whole point of the feature, in Martin's words: "one icon says this is
 * already dead / one icon says ive got time to do this - this icon at a glance
 * people think oh ill do it". So the two states must never look alike, and a
 * game with a future date must NOT be marked dead.
 */
const DAYS = 86400000;

test('a closing game is an invitation, not a warning', async () => {
  const soon = [{ ...GAMES[1], title: 'Closing Soon', progress: 40, unobtainable: 0,
    unobtainable_note: null, closes_at: Date.now() + 12 * DAYS }];
  const row = rowOf((await render('JFL__Leon', '', { games: soon })).out, 'Closing Soon');

  assert.match(row, /class="gchip hot" title="closes in 12 days"><span>12 days</, 'red, and counting');
  assert.match(row, /^"/, 'the row itself is not coloured as broken');
  assert.ok(!row.includes('gone') && !row.includes('Unobtainable'));
});

test('near and far deadlines read differently', async () => {
  const far = [{ ...GAMES[1], title: 'Later', progress: 40, unobtainable: 0, unobtainable_note: null,
    closes_at: Date.now() + 200 * DAYS }];
  const row = rowOf((await render('JFL__Leon', '', { games: far })).out, 'Later');

  // Two hundred days away is a diary entry, not a panic.
  assert.ok(row.includes('class="gchip"') && !row.includes('gchip hot'), 'the quieter red');
  assert.match(row, /title="closes on \d+ \w+ \d{4}"/, 'a date, not a countdown');
});

test('a passed date is dead, and a mod flag beats any date', async () => {
  const expired = [{ ...GAMES[1], title: 'Expired', progress: 40, unobtainable: 0,
    unobtainable_note: null, closes_at: Date.now() - DAYS }];
  const a = rowOf((await render('JFL__Leon', '', { games: expired })).out, 'Expired');
  assert.match(a, /^ some"/, 'past its date is dead');
  assert.ok(!a.includes('closes in'), 'and has no countdown');

  // A mod has looked at the game; a date is a prediction typed weeks ago.
  const both = [{ ...GAMES[1], title: 'Broken', progress: 40, unobtainable: 1,
    unobtainable_note: 'Broken by a patch', closes_at: Date.now() + 90 * DAYS }];
  const b = rowOf((await render('JFL__Leon', '', { games: both })).out, 'Broken');
  assert.ok(b.includes('gchip some') && b.includes('Broken by a patch'), 'the human wins');
  assert.ok(!b.includes('closes in'), 'no countdown beside a closed door');
});

test('a game with no date carries no mark at all', async () => {
  const clean = [{ ...GAMES[0], title: 'Fine', unobtainable: 0,
    unobtainable_note: null, closes_at: null }];
  const { out } = await render('JFL__Leon', '', { games: clean });
  // Assert on the ELEMENT, not the class name: the stylesheet is inlined into
  // every page, so "flagwrap" appears whether or not any game uses it. This is
  // the same trap that let the invisible pip ship.
  assert.ok(!out.includes('<details class="flagwrap'), 'nothing to say, so nothing said');
  assert.ok(!out.includes('&#9888;') && !out.includes('&#8987;'), 'no marks');
});


test('the row says when it was last played, matching the sort', async () => {
  // The column and the ordering have to tell the same story about a row, or one
  // of them is lying. Both read last_played_at now.
  const g = [{ ...GAMES[0], title: 'Recent',
    last_played_at: Date.now() - 2 * 86400000,      // played this week
    last_earned_at: Date.now() - 480 * 86400000 }]; // last trophy ages ago
  const { out } = await render('JFL__Leon', '', { games: g });
  assert.ok(out.includes('2 days ago'), 'shows when it was played');
  assert.ok(!out.includes('1 years ago'), 'not when it last paid out');
});


/**
 * The dice.
 *
 * The costly mistakes are both invisible if you only look at the page: an
 * ORDER BY RANDOM() over 26,000 games, and a random picker sitting in a cache.
 * So these assert on the QUERIES and the HEADERS, not on which games came back.
 */
const rollEnv = (opts = {}) => {
  const seen = { sqls: [] };
  const env = {
    DB: {
      prepare(sql) {
        seen.sqls.push(sql);
        const pick = () => ({
          first: async () => {
            if (sql.includes('MAX(rowid)')) return { m: 26000 };
            if (sql.includes('FROM members')) return sql.includes('COUNT(*)') ? { c: 64 } : MEMBER;
            if (sql.includes('FROM games\n   WHERE rowid')) return opts.wild ?? WILD;
            return MEMBER;
          },
          all: async () => ({
            results: sql.includes('FROM member_games mg')
              ? (sql.includes('RANDOM()') ? (opts.backlog ?? [GAMES[3]]) : GAMES)
              : sql.includes('FROM updates') ? UPDATES : [],
          }),
        });
        return { ...pick(), bind: () => pick() };
      },
    },
  };
  return { env, seen };
};

const WILD = { np_comm_id: 'W1', title: 'Wild One', platform: 'PS5', icon_url: null,
  max_points: 5000, trophy_count: 40, unobtainable: 0, closes_at: null, local_started: 2 };

const roll = async (opts) => {
  const { env, seen } = rollEnv(opts);
  const res = await mod.onRequestGet({
    params: { name: 'JFL__Leon' }, env,
    request: new Request('https://kraken.test/hunter/JFL__Leon?roll=123'),
  });
  return { res, out: await res.text(), seen };
};

test('nothing is dealt until somebody asks', async () => {
  const { out } = await render('JFL__Leon');
  assert.ok(out.includes('Deal the cards'), 'the invitation is there');
  assert.ok(!out.includes('What should'), 'but no cards were drawn');
  assert.ok(!bodyOf(out).includes('class="deck"'), 'and no deck rendered');
  const strip = bodyOf(out).split('id="tabs"')[1].split('data-panel=')[0];
  assert.ok(strip.includes('Deal the cards'), 'beside the tabs, so it shows on all of them');
});

test('a roll never touches a cache', async () => {
  const { res } = await roll();
  assert.match(res.headers.get('Cache-Control'), /no-store/);
  // Five minutes in the edge cache would hand everybody the same three games
  // and return the same three on the next click.
  assert.ok(!res.headers.get('Cache-Control').includes('max-age=300'));
});

test('wildcards jump to a rowid instead of sorting 26,000 games', async () => {
  const { seen } = await roll();
  const wild = seen.sqls.find((q) => q.includes('WHERE rowid >='));
  assert.ok(wild, 'the rowid jump is used');
  assert.ok(!wild.includes('ORDER BY RANDOM()'), 'never a full-table shuffle');
  assert.ok(wild.includes('ORDER BY rowid'), 'stops at the first match');
  assert.ok(seen.sqls.some((q) => q.includes('MAX(rowid)')), 'needs the ceiling');
});

test('the picker refuses to suggest junk or dead games', async () => {
  const { seen } = await roll();
  const backlog = seen.sqls.find((q) => q.includes('mg.progress < 100'));

  // Without this it cheerfully recommends shovelware worth nothing, which is
  // the exact advice this whole board exists to stop people taking.
  assert.ok(backlog.includes('g.max_points > mg.points'), 'must be worth finishing');
  assert.ok(backlog.includes('g.unobtainable = 0'), 'and still finishable');

  const wild = seen.sqls.find((q) => q.includes('WHERE rowid >='));
  assert.ok(wild.includes('max_points > 0'));
  assert.ok(wild.includes('unobtainable = 0'));
  assert.ok(wild.includes('NOT EXISTS'), 'and not something they already own');
});

test('a deal renders both pools and a way to deal again', async () => {
  const { out } = await roll();
  const body = bodyOf(out);

  // "THEIR backlog", never "yours". The site has no idea who is reading it, so
  // dealing on Leon's page draws Leon's games and must say so.
  assert.ok(body.includes('What should <span>JFL__Leon</span> play?'));
  assert.ok(!body.includes('your backlog'), 'never claims the reader owns them');

  // Which pool a card came from is said ON THE CARD now, not in a heading above
  // a separate list, because the deal has to read as one gesture.
  assert.ok(body.includes('>Backlog<'), 'the backlog chip');
  assert.ok(body.includes('>Wildcard<'), 'and the wildcard chip');
  assert.ok(body.includes('Wild One'), 'the wildcard itself');
  assert.equal(body.match(/Deal again/g).length, 1, 'one way to deal again, not two');
  assert.ok(!/It is a coin toss/.test(body), 'and no paragraph explaining it');
});

test('the deal is one deck, numbered so the animation can chain', async () => {
  /**
   * Every phase of the sequence is animation-delay arithmetic off --i and
   * --last: without them the cards all fly in from the same offset, land
   * together, and turn at once. The markup carrying them is not decoration.
   */
  const { out } = await roll();
  const body = bodyOf(out);

  const last = body.match(/class="deck" style="--last:(\d+)"/);
  assert.ok(last, 'the deck declares how many cards it holds');

  const slots = [...body.matchAll(/class="slot" style="--i:(\d+)"/g)].map((m) => Number(m[1]));
  assert.deepEqual(slots, [...slots.keys()], 'every card is numbered in order from zero');
  assert.equal(Number(last[1]), slots.length - 1, '--last is the index of the final card');
  assert.equal((body.match(/class="dcard"/g) || []).length, slots.length, 'one card per slot');
});

test('the deal still needs no JavaScript', async () => {
  /**
   * The card deal is four chained animations without a line of script, and it stays
   * that way. The page has small scripts now, for the tabs, the List and Covers switch
   * and finishing a name, and none of them may touch the cards.
   */
  const { out } = await roll();
  for (const [, code] of bodyOf(out).matchAll(/<script>([\s\S]*?)<\/script>/g)) {
    assert.ok(!/deck|dcard|slot|roll/.test(code), 'a script has reached into the deal');
  }
  assert.ok(!/<[^>]+\son[a-z]+="/i.test(bodyOf(out)), 'and no inline handlers');
});

test('every game title is a link to that game', async () => {
  // A library that cannot be clicked through is a screenshot. The game page
  // exists; the hunter page is the main way anybody reaches it.
  const { out } = await render();
  for (const g of GAMES) {
    // ?as= carries whose page you came from, so the game page can light up
    // THEIR earned trophies before there is any such thing as being signed in.
    assert.ok(
      out.includes(`href="/game/${g.np_comm_id}?as=JFL__Leon"`),
      `${g.title} is not a link to its page`,
    );
  }
});

/* ---------------------------------------------------------------------------
 * Rivals.
 *
 * Set in Discord, rendered here, and PUBLIC — anybody can open anybody's page
 * and read their watchlist. That was a deliberate choice rather than an
 * oversight, so the tests say so out loud: if this ever needs to become private
 * again, these are the assertions that have to be argued with first.
 * ------------------------------------------------------------------------ */

const RIVALS = [
  { psn_account_id: 'acc-2', psn_online_id: 'th3finalgamer--', avatar_url: null,
    rank: 32, points: 175881, supporter_months: 0 },
  { psn_account_id: 'acc-3', psn_online_id: 'Snolib', avatar_url: null,
    rank: 40, points: 99449, supporter_months: 0 },
];

const withRivals = (extra = {}) => ({
  member: { ...MEMBER, rivals: JSON.stringify(['acc-2', 'acc-3']) },
  rivals: RIVALS,
  ...extra,
});

test('rivals render, with the gap measured from the hunter whose page it is', async () => {
  const { out } = await render('JFL__Leon', '', withRivals());
  const p = panelOf(out, 'rivals');

  assert.ok(p.includes('th3finalgamer--') && p.includes('Snolib'));
  // Leon has 186,406 and th3finalgamer-- has 175,881, so 10,525 BEHIND Leon, even
  // though on th3finalgamer's own card Leon shows as ahead.
  assert.match(p, /10,525 <small>behind/, 'measured from Leon, not from the reader');
  assert.match(p, /86,957 <small>behind/, 'and Snolib the same way');
  assert.ok(!p.includes('ahead'), 'nobody here is ahead of Leon');
});

test('the hunter appears in their own rivals list, marked', async () => {
  const p = panelOf((await render('JFL__Leon', '', withRivals())).out, 'rivals');
  assert.match(p, /class="owner me"[\s\S]*?JFL__Leon/, 'their own row is lit');
  assert.ok(!/>you</i.test(p), 'the one word this page cannot honestly say');
});

test('rivals are ordered by rank, not by gap', async () => {
  // Rank order does not reshuffle when somebody plays. Leon is 27th, so he leads.
  const p = panelOf((await render('JFL__Leon', '', withRivals())).out, 'rivals');
  const order = [...p.matchAll(/class="cap"><span>(\d+)/g)].map((x) => Number(x[1]));
  assert.deepEqual(order, [27, 32, 40], 'ascending rank, hunter folded in');
});

test('a hunter with no rivals is told how to get some', async () => {
  // Martin, after watching people use the site: "most people dont know about rivals
  // since its not on there unless you set it in discord".
  const { out } = await render('JFL__Leon');
  assert.match(bodyOf(out), /data-tab="rivals"[^>]*><span>Rivals <em>0</, 'the tab is there to be found');
  const p = panelOf(out, 'rivals');
  assert.ok(p.includes('/rivals add') && p.includes('up to 5'), 'and says how to fill it');
  assert.ok(!p.includes('class="owner'), 'but no list of one pretending to be a board');
});

test('the tabs count what is behind them', async () => {
  const body = bodyOf((await render('JFL__Leon', '', withRivals())).out);
  assert.match(body, /Rivals <em>2</);
  assert.match(body, /Playing next <em>0</);
  assert.match(body, /Goals <em>0</);
});

test('a tab opens from its own address, and a junk one opens the games', async () => {
  const shown = (out) => [...bodyOf(out).matchAll(/data-panel="(\w+)"( hidden)?/g)].filter((x) => !x[2]).map((x) => x[1]);
  assert.deepEqual(shown((await render('JFL__Leon')).out), ['games']);
  assert.deepEqual(shown((await render('JFL__Leon', '?tab=rivals')).out), ['rivals']);
  assert.deepEqual(shown((await render('JFL__Leon', '?tab=%3Cscript%3E')).out), ['games']);
  // Goals need a table that may not be there yet. No table, no tab, still a page.
  assert.deepEqual(shown((await render('JFL__Leon', '?tab=goals', { goals: null })).out), ['games']);
});

test('a mangled rivals column renders a page, not an error', async () => {
  // The column is text written by an older build. A watchlist that cannot be
  // parsed must cost the page its panel and nothing else.
  const { res, out } = await render('JFL__Leon', '', {
    member: { ...MEMBER, rivals: '{not json at all' },
  });
  assert.equal(res.status, 200);
  assert.ok(out.includes('Bloodborne'), 'the library still renders');
  assert.ok(!panelOf(out, 'rivals').includes('class="owner'));
});

test('rivals are fetched by account id, on every page', async () => {
  await render('JFL__Leon', '', withRivals());
  assert.deepEqual(lastRivalBind, ['acc-2', 'acc-3'], 'ids, never names — people rename on PSN');

  /**
   * Every page, not just the first. Page 3 used to skip the query but still
   * draw the block, so it read "Rivals 0 of 5" about somebody with two.
   * Shinlight reported it on 22 September.
   */
  lastRivalBind = [];
  const p3 = await render('JFL__Leon', '?page=3', withRivals());
  assert.deepEqual(lastRivalBind, ['acc-2', 'acc-3'], 'page 3 shows the same rivals');
  assert.ok(!p3.out.includes('Rivals <em>0'), 'and never claims there are none');

  lastRivalBind = [];
  await render('JFL__Leon', '?q=blood', withRivals());
  assert.deepEqual(lastRivalBind, ['acc-2', 'acc-3'], 'and so does a search');
});

test('a hostile rival name cannot inject markup', async () => {
  const { out } = await render('JFL__Leon', '', withRivals({
    rivals: [{ ...RIVALS[0], psn_online_id: '<img src=x onerror=alert(1)>' }],
  }));
  assert.ok(out.includes('&lt;img'), 'escaped');
  assert.ok(!out.includes('<img src=x'), 'and not live');
});

test('every rival is a link through to their own page', async () => {
  const { out } = await render('JFL__Leon', '', withRivals());
  // A watchlist you cannot click through is a list of names.
  assert.ok(out.includes('href="/hunter/th3finalgamer--"'), 'and the dashes survive encoding');
  assert.ok(out.includes('href="/hunter/Snolib"'));
});

test('somebody above the hunter reads as ahead, in the other colour', async () => {
  const { out } = await render('JFL__Leon', '', withRivals({
    rivals: [{ ...RIVALS[0], psn_online_id: 'MRTheChez', rank: 3, points: 500000 }],
  }));
  const p = panelOf(out, 'rivals');
  assert.match(p, /class="gap up">313,594 <small>ahead/, 'the difference, said the right way round');
  assert.match(p, /<span>3rd<[\s\S]*<span>27th</, 'rank 3 sorts above rank 27');
});

/* ---------------------------------------------------------------------------
 * The platform filter.
 *
 * Martin dealt himself four PS3 games in a row. The picker was not broken: it
 * was drawing from a pool he could not act on, which wastes the deal just as
 * effectively.
 * ------------------------------------------------------------------------ */

const rollPlat = async (query) => {
  const { env, seen } = rollEnv();
  const res = await mod.onRequestGet({
    params: { name: 'JFL__Leon' }, env,
    request: new Request(`https://kraken.test/hunter/JFL__Leon${query}`),
  });
  return { out: await res.text(), seen };
};

test('a platform filter reaches both halves of the deal', async () => {
  // Filtering the backlog and leaving the wildcards unfiltered would hand back
  // three PS5 games and two of whatever, which looks like the filter is broken.
  const { seen } = await rollPlat('?roll=1&plat=ps5');
  const backlog = seen.sqls.find((q) => q.includes('mg.progress < 100'));
  const wild = seen.sqls.find((q) => q.includes('WHERE rowid >='));

  assert.match(backlog, /g\.platform LIKE '%' \|\| \? \|\| '%'/, 'the backlog is narrowed');
  assert.match(wild, /platform LIKE '%' \|\| \? \|\| '%'/, 'and so are the wildcards');
});

test('the platform is matched with LIKE, so cross-gen games survive', async () => {
  /**
   * PSN joins platforms for a cross-gen title: one column reading "PS4,PS5".
   * An exact match would hide every one of those from BOTH filters, which is a
   * silent wrong answer. None of the four whitelist values is a substring of
   * another, so a contains-match cannot collide.
   */
  const { seen } = await rollPlat('?roll=1&plat=ps4');
  const backlog = seen.sqls.find((q) => q.includes('mg.progress < 100'));
  assert.ok(!/platform = \?/.test(backlog), 'never an equals match');
});

test('an unfiltered deal adds no clause at all', async () => {
  // The filter is optional and must leave the original query untouched when it
  // is not set, or every deal pays for a LIKE nobody asked for.
  const { seen } = await rollPlat('?roll=1');
  const backlog = seen.sqls.find((q) => q.includes('mg.progress < 100'));
  assert.ok(!backlog.includes('platform LIKE'), 'no clause when no filter');
});

test('a junk platform is ignored rather than breaking the page', async () => {
  // Somebody editing the URL by hand should get a normal deal.
  const { out, seen } = await rollPlat('?roll=1&plat=" OR 1=1--');
  const backlog = seen.sqls.find((q) => q.includes('mg.progress < 100'));
  assert.ok(!backlog.includes('platform LIKE'), 'falls back to no filter');
  assert.ok(!backlog.includes('OR 1=1'), 'and the value never reaches the SQL');
  assert.ok(out.includes('What should <span>JFL__Leon</span> play?'), 'the page still deals');
});

test('the chips say which one is on, and every one is a fresh deal', async () => {
  const { out } = await rollPlat('?roll=1&plat=ps3');
  const body = bodyOf(out);
  const at = body.indexOf('aria-label="Deal from"');
  const row = body.slice(at, body.indexOf('</nav>', at));

  assert.match(row, /class="gopt on"[^>]*><span>PS3</, 'the chosen one is lit');
  assert.ok(row.includes('>All<'), 'and there is a way back to everything');
  for (const label of ['PS5', 'PS4', 'PS3', 'Vita']) {
    assert.ok(row.includes(`>${label}<`), `${label} chip missing`);
  }
  // Changing platform IS a new deal: leaving the old cards under a different
  // chip would show five games that do not match the filter now lit.
  assert.ok((row.match(/roll=/g) || []).length === 5, 'every chip carries its own roll');
});

test('the deal link keeps the filter you chose', async () => {
  // Otherwise "Deal again" quietly drops you back to everything.
  const { out } = await rollPlat('?roll=1&plat=ps5');
  const body = bodyOf(out);
  // The first version of this was /Deal again[\s\S]{0,80}|plat=ps5/, an
  // alternation: the left half matched on its own and the assertion passed
  // whether or not the filter survived at all.
  // Assert the anchors themselves. Slicing backwards from the words "Deal
  // again" landed inside the card icon's SVG, which is markup between the href
  // and the label and says nothing about either.
  assert.match(body, /<a class="gopt pdeal" href="[^"]*plat=ps5#tabs"/, 'the toolrow link keeps it');
});

test('a game finished entirely on stream is purple, and one trophy off air is not', async () => {
  const done = GAMES[0];
  const all = done.earned_total;
  const cls = async (live) => {
    const { out } = await render('JFL__Leon', '', { onStream: [{ np_comm_id: done.np_comm_id, live }] });
    assert.match(out, /\.game\.full\.aired\{--bar:/, 'the colour exists');
    const at = out.indexOf(`href="/game/${done.np_comm_id}?as=`);
    return out.slice(out.lastIndexOf('<li class="game', at), at).match(/class="([^"]*)"/)[1];
  };
  assert.equal(await cls(all), 'game full aired');
  assert.equal(await cls(all - 1), 'game full', 'nearly all of it is still teal');
  assert.equal(await cls(0), 'game full');
});

test('an empty filtered deal explains itself and offers a way out', async () => {
  // `null` would fall through `opts.wild ?? WILD` and hand back a game, so the
  // deal would not have been empty and this branch would never have run.
  const { env } = rollEnv({ backlog: [], wild: false });
  const res = await mod.onRequestGet({
    params: { name: 'JFL__Leon' }, env,
    request: new Request('https://kraken.test/hunter/JFL__Leon?roll=1&plat=vita'),
  });
  const body = bodyOf(await res.text());
  assert.ok(body.includes('Nothing on <b>Vita</b> to deal'), 'names the platform');
  assert.match(body, /Deal from everything/, 'and does not strand you there');
});

/* ---- head to head ---- */

const compare = (query, opts = {}) => {
  vsQueries = 0;
  return render('JFL__Leon', query, {
    vsMember: OTHER, vsAhead: VS_AHEAD_ROWS, vsTheirs: VS_THEIRS_ROWS, ...opts,
  });
};

test('nothing is compared until somebody asks', async () => {
  const { out } = await compare('');

  assert.equal(vsQueries, 0, 'no compare query runs on a plain page view');
  /**
   * bodyOf, NOT the whole document. The stylesheet is inlined into every page
   * and it contains a `.vshead` rule, so testing the raw output finds the CSS
   * and reports a panel that was never drawn.
   *
   * `vshead` is the two hunter cards, which only the real panel renders. The
   * words "Head to head" no longer work as a marker: they now also head the
   * invitation box that sits above the library.
   */
  assert.ok(!bodyOf(out).includes('class="clash"'), 'and no panel');
  // The way in is still on the page, though, or the feature does not exist.
  assert.ok(out.includes('name="vs"'), 'the compare box is there');
});

test('a comparison names both hunters and says who has more of what', async () => {
  const { out } = await compare('?vs=MRTheChez');
  const body = bodyOf(out);
  const clash = body.slice(body.indexOf('class="clash"'), body.indexOf('class="tug"'));

  assert.ok(clash.indexOf('JFL__Leon') < clash.indexOf('MRTheChez'), 'whose page it is comes first');
  assert.ok(clash.includes('3rd'), "the challenger's rank");
  // Points: Leon behind, so his bar is the short one and only theirs is lit.
  assert.match(body, /<b class="">186,406<\/b><div class="l"><i style="width:95.8%"><\/i><\/div><span>Points<\/span><div><i style="width:100.0%"><\/i><\/div><b class="w">194,669<\/b>/);
  assert.match(body, /<b class="w">87.45%<\/b>/, 'and he leads on completion');
  assert.ok(!body.includes('Bloodborne'), 'it is a page of its own, not a panel over the library');
});

test('a comparison shows both places on every console, in rank colours', async () => {
  const strip = async (consoles, vsConsoles) => {
    const body = bodyOf((await compare('?vs=MRTheChez', { consoles, vsConsoles })).out);
    return body.match(/<nav class="vcon"[\s\S]*?<\/nav>/)?.[0] ?? '';
  };
  const out = await strip(
    [{ console: 'PS3', rank: 4, total: 70 }, { console: 'PS5', rank: 27, total: 85 }],
    [{ console: 'PS5', rank: 47, total: 85 }],
  );
  assert.match(out, /--c:#b9bbbe">27th<\/b><i>PS5<\/i><b style="--c:#e07b39">47th</, 'silver against bronze');
  assert.match(out, />4th<\/b><i>PS3<\/i><b class="no">none</);
  assert.ok(out.indexOf('PS5') < out.indexOf('PS3'), 'newest first');
  assert.ok(!out.includes('PS4') && !out.includes('Vita'), 'neither has played it, so no box');
  assert.match(out, /aria-label="PS5: JFL__Leon 27th, Silver\. MRTheChez 47th, Bronze"/);
  assert.equal(await strip([], []), '', 'and no empty strip');
  assert.equal(await strip(new Error('no such table'), []), '', 'a missing table costs the strip, never the page');
});

test('the rows compare progress and trophies, never points', async () => {
  const { out } = await compare('?vs=MRTheChez');
  const row = rowOf(panelOf(out, 'ahead'), 'Elden Ring');

  assert.match(row, /class="pb mine lo"><i style="width:18%"[\s\S]*?<em>9\/42<\/em>/, 'this hunter first');
  assert.match(row, /class="pb them"><i style="width:100%"[\s\S]*?<em>42\/42<\/em>/, 'then the challenger');

  /**
   * ONE POINTS FIGURE, AND IT IS WHAT IS LEFT. The multiplier means the same trophies
   * pay these two differently, so two totals side by side would read as a scoring bug.
   * 12,000 less the 900 he has, at Leon's 87%.
   */
  assert.match(row, /class="pts">9,657<small>left</);
  assert.ok(row.includes('?as=JFL__Leon&amp;vs=MRTheChez'), 'and it opens on the same two people');
});

test('where this hunter leads is the same question from the other chair', async () => {
  // The same query with the names swapped, so `my_` is the OTHER hunter's here. Teal
  // still has to be the hunter whose page this is, or every bar on this tab lies.
  const { out } = await compare('?vs=MRTheChez&show=behind', {
    vsBehind: [{ ...VS_AHEAD_ROWS[0], title: 'Hollow Knight' }],
  });
  const p = panelOf(out, 'behind');
  assert.match(bodyOf(out), /class="gtab word on" data-tab="behind"[^>]*><span>JFL__Leon leads <em>1</);
  const row = rowOf(p, 'Hollow Knight');
  assert.match(row, /class="pb mine"><i style="width:100%"[\s\S]*?<em>42\/42<[\s\S]*class="pb them lo"><i style="width:18%"/);
  assert.match(row, /class="pts">6,882<small>left</, 'at the completion of whoever is behind, 62%');
});

test('games the hunter has never touched are offered, with one bar', async () => {
  const { out } = await compare('?vs=MRTheChez');
  const row = rowOf(panelOf(out, 'theirs'), 'Nioh 2');

  assert.match(row, /^ one"/);
  assert.ok(row.includes('<em>40/70</em>'), 'counted once, because there is only one of them');
  assert.ok(!row.includes('pb mine'), 'no bar for a library that has no row');
  assert.ok(row.includes('<small>to earn</small>'));
});

test('comparing somebody against themselves is refused politely', async () => {
  // Same account id as the page member. Names alone would not do: PSN ids are
  // matched NOCASE, so "jfl__leon" is the same hunter and must be caught too.
  const { out } = await compare('?vs=JFL__Leon', { vsMember: { ...MEMBER } });
  const body = bodyOf(out);

  assert.ok(body.includes('That is the same hunter'), 'says so');
  assert.ok(!body.includes('class="clash"'), 'and does not draw the panel');
});

test('a name typed roughly still finds the hunter', async () => {
  // Martin typed jfl_leon. The real name has two underscores and he was told nobody
  // was called that. The fake answers the lookup only for the exact name, like D1 does.
  const { env, bound } = (() => {
    const inner = fakeEnv({ vsMember: OTHER });
    const seen = [];
    return {
      bound: seen,
      env: { DB: { prepare(sql) {
        const q = inner.DB.prepare(sql);
        if (!/WHERE psn_online_id = \?/.test(sql) || sql.includes('rivals')) return q;
        return { ...q, bind: (typed) => { seen.push(typed);
          return { first: async () => (typed.toLowerCase() === 'mrthechez' ? OTHER : null) }; } };
      } } },
    };
  })();
  const get = async (vs) => {
    const res = await mod.onRequestGet({ params: { name: 'JFL__Leon' }, env,
      request: new Request(`https://kraken.test/hunter/JFL__Leon?vs=${vs}`) });
    return bodyOf(await res.text());
  };
  for (const typed of ['mr_the_chez', 'chez', 'mrtheches']) {
    assert.ok((await get(typed)).includes('class="clash"'), typed);
  }
  assert.ok(bound.includes('MRTheChez'), 'looked up again by the real name');
  assert.ok((await get('jfl_leon')).includes('That is the same hunter'), 'their own name, roughly');
  assert.ok((await get('zzzzz')).includes('No hunter called <b>zzzzz</b>'), 'and a stranger is still a stranger');
});

test('comparing against nobody says so and keeps the page', async () => {
  const { res, out } = await compare('?vs=Nobody', { vsMember: null });
  const body = bodyOf(out);

  assert.equal(res.status, 200, 'still the hunter page, not a 404');
  assert.ok(body.includes('No hunter called <b>Nobody</b>'), 'names what was typed');
  assert.ok(body.includes('Bloodborne'), 'the library is still underneath');
});

test('a hostile hunter name cannot inject markup through the compare box', async () => {
  const { out } = await compare('?vs=%3Cimg%20src%3Dx%20onerror%3Dalert(1)%3E', {
    vsMember: null,
  });
  /**
   * ESCAPED, NOT ABSENT. The string comes back on the page twice, in the
   * message and in the box it was typed into, and both times it has to read as
   * the text somebody typed rather than run as markup. So the assertion is that
   * no tag was built, not that the characters are gone.
   */
  assert.ok(!/<img[^>]*onerror/i.test(out), 'no tag is built from it');
  assert.ok(out.includes('&lt;img src=x onerror=alert(1)&gt;'), 'it is shown as text');
});

/**
 * THE LIMIT IS NOT A COST CONTROL, and these two tests are what stops somebody
 * later "optimising" it into one.
 *
 * Both compare queries end in ORDER BY on a computed expression, so every
 * matching row is produced and sorted before the LIMIT applies. Twelve rows
 * costs what four hundred costs. The short list is a readability decision and
 * the long one is a display switch, which is why `all=1` adds no query.
 */
const many = (n) =>
  Array.from({ length: n }, (_, i) => ({
    np_comm_id: `M${i}`, title: `Game ${i}`, platform: 'PS5', icon_url: null,
    max_points: 5000 - i, trophy_count: 40,
    my_points: 100, my_progress: 10, my_trophies: 4,
    their_points: 4000, their_progress: 90, their_trophies: 36,
  }));

test('a long comparison is cut to a readable list, with a way to see the rest', async () => {
  const { out } = await compare('?vs=MRTheChez', { vsAhead: many(60), vsTheirs: many(60) });

  assert.equal((panelOf(out, 'ahead').match(/<li class="game/g) || []).length, 12);
  assert.ok(bodyOf(out).includes('MRTheChez leads <em>60</em>'), 'the tab says how many there really are');
  assert.ok(panelOf(out, 'ahead').includes('Show all 60'), 'and a way through to the rest');
  assert.match(panelOf(out, 'theirs'), /href="[^"]*show=theirs&amp;all=1#tabs"/, 'a plain link, back to the same tab');
});

test('asking for all of it adds no queries, only rows', async () => {
  const { out } = await compare('?vs=MRTheChez&all=1', { vsAhead: many(60), vsTheirs: many(60) });

  assert.equal((panelOf(out, 'ahead').match(/<li class="game/g) || []).length, 60, 'everything the stub had');
  assert.equal(vsQueries, 4, 'the same four queries as the short version');
  assert.ok(!bodyOf(out).includes('Show all'), 'and nothing left to expand');
});

test('a comparison that fits shows no expander at all', async () => {
  const { out } = await compare('?vs=MRTheChez');
  assert.ok(!bodyOf(out).includes('Show all'), 'one spare row is how it knows');
});

test('a comparison is a lookup and three lists, and reads no library page', async () => {
  lastGamesSql = '';
  await compare('?vs=MRTheChez');
  // Who they are, where they lead, where this hunter leads, and what only they have.
  assert.equal(vsQueries, 4);
  assert.equal(lastGamesSql, '', 'nothing is fetched that the page will not show');
});

test('the compare box finishes a name as you type', async () => {
  /**
   * Martin: "its more for people to go th3fi... and th3finalgamer-- should come up".
   * Nobody types an underscore-heavy PSN id right first time. The browser's own list
   * drew a black column down the window, so this is the one the homepage uses.
   */
  const body = bodyOf((await render('JFL__Leon')).out);
  assert.match(body, /<input type="text" id="vsname" name="vs"/);
  assert.ok(body.includes('var people=[["MRTheChez",""],["th3finalgamer--",""]]'), 'including the awkward ones');
  assert.match(body, /pickFrom\(q,people\)/, 'and lists who it could be');
  assert.ok(!body.includes('<datalist'), 'not the browser list');
});

test('a hostile name cannot break out of the script it travels in', async () => {
  const { out } = await render('JFL__Leon', '', { names: [{ psn_online_id: '</script><b>x' }] });
  assert.ok(!out.includes('</script><b>x'));
});

test('the page can be claimed on this device, and a hostile name cannot use that', async () => {
  const { out } = await render('JFL__Leon');
  assert.match(bodyOf(out), /<button type="button" class="gopt pme" id="pme" hidden>/, 'hidden without the script');
  assert.match(out, /var who=\{"n":"JFL__Leon"/);
  const bad = await render('x', '', { member: { ...MEMBER, psn_online_id: '</script><b>x' } });
  assert.ok(!bad.out.includes('</script><b>x'));
});

test('a hunter is never offered as their own opponent', async () => {
  const body = bodyOf((await render('JFL__Leon')).out);
  const list = body.match(/var people=(\[.*?\]),q=/)[1];
  assert.ok(!list.includes('JFL__Leon'), 'the page owner is left out of their own list');
  assert.ok(list.includes('MRTheChez'), 'but everybody else is there');
});

test('no names means a plain box, not a broken page', async () => {
  // The query is wrapped: a decoration must never be able to take a page down.
  const { res, out } = await render('JFL__Leon', '', { names: [] });
  assert.equal(res.status, 200);
  assert.ok(!out.includes('<datalist'), 'no empty list element');
  assert.match(bodyOf(out), /name="vs"/, 'and the box still works by typing');
});

/* ---- what the search found that is NOT theirs ---- */

const MISSING_ROWS = [
  { np_comm_id: 'NPWRX1', title: 'Call of Duty®: Black Ops 4', platform: 'PS4',
    icon_url: null, max_points: 13974, trophy_count: 103, local_started: 6 },
  { np_comm_id: 'NPWRX2', title: 'Call of Duty®: WWII', platform: 'PS4',
    icon_url: null, max_points: 7000, trophy_count: 91, local_started: 0 },
];

test('a search also shows games in the index this hunter has never played', async () => {
  // Martin: "if i type in call of duty showing call of duty game i havent played that
  // are in our system?". The other half of the question they were already typing.
  const { out } = await render('JFL__Leon', '?q=call+of+duty', { missing: MISSING_ROWS });
  const body = bodyOf(out);

  assert.match(body, /Not in this library/);
  assert.ok(rowOf(out, 'Black Ops 4').includes('<span class="pts">13,974</span>'), 'what it pays, undiluted');
  assert.ok(rowOf(out, 'Black Ops 4').includes('6 of us own it'));
  assert.ok(rowOf(out, 'WWII').includes('Nobody here owns it'), 'and zero is a fact, not a blank');
});

test('those links open the game, not the game through a library that lacks it', async () => {
  const { out } = await render('JFL__Leon', '?q=call+of+duty', { missing: MISSING_ROWS });
  const hrefs = [...bodyOf(out).matchAll(/href="(\/game\/[^"]*)"/g)].map((m) => m[1]);
  const theirs = hrefs.filter((h) => h.includes('NPWRX'));
  assert.ok(theirs.length >= 1);
  assert.ok(!theirs.some((h) => h.includes('as=')), 'no ?as= — they do not own it');
});

test('no search, no suggestions, and no query for them either', async () => {
  const { out } = await render('JFL__Leon', '', { missing: MISSING_ROWS });
  assert.ok(!bodyOf(out).includes('Not in this library'));
});

test('a search that finds nothing missing says nothing at all', async () => {
  const { out } = await render('JFL__Leon', '?q=bloodborne', { missing: [] });
  assert.ok(!bodyOf(out).includes('Not in this library'));
});

test('page numbers: jump to any page of a library, not six clicks of Next', async () => {
  // Shinlight, 22 September: "currently you need to click to get to the end of
  // your list". 354 games at fifty a page is 8 pages.
  const { out } = await render('JFL__Leon', '?page=6&sort=played');
  assert.match(out, /Page 6 of 8/);
  assert.match(out, /href="\/hunter\/JFL__Leon\?sort=played&amp;page=1#tabs"/, 'first page');
  assert.match(out, /href="\/hunter\/JFL__Leon\?sort=played&amp;page=8#tabs"/, 'last page');
  assert.match(out, /<span class="pn on" aria-current="page">6<\/span>/, 'where you are');
  assert.match(out, /<form class="jump" method="get" action="\/hunter\/JFL__Leon">/, 'and a box to jump');
  assert.match(out, /name="sort" value="played"/, 'which keeps the sort');
});

/* ---- 3 October: the shovelware filter, defaulting the other way ---- */

test('a profile shows the whole library by default', async () => {
  /**
   * The index hides games that pay nothing; a profile does not. This is
   * somebody's own library, and quietly dropping two thirds of it is how a
   * feature gets reported as a missing game.
   */
  const { out } = await render('Pelzio');

  assert.ok(!lastGamesSql.includes('g.max_points > 0'), lastGamesSql);
  assert.match(out, />Hide 0 point games</, 'the box is there for anybody who wants it');
});

test('no button to hide 0 point games when there are none to hide', async () => {
  // Martin: "i have no clue what pays points does, nothing changes when i click it".
  const paying = GAMES.filter((g) => g.max_points > 0);
  assert.ok(!bodyOf((await render('JFL__Leon', '', { games: paying })).out).includes('Hide 0 point games'));
  assert.ok(bodyOf((await render('JFL__Leon', '?pays=1', { games: paying })).out).includes('Hide 0 point games'),
    'but always there while it is on, or it could not be switched off');
});

test('pays=1 narrows a profile to what actually scored', async () => {
  const { out } = await render('Pelzio', '?pays=1');

  assert.ok(lastGamesSql.includes('g.max_points > 0'), lastGamesSql);
  assert.match(out, /class="gopt filter apart on"/);
  // `projects` counts their whole library, so it cannot describe a filtered
  // one. Unknown, exactly as a search is.
  assert.ok(!/of \d+<\/span>/.test(out) || /pays=1/.test(out), 'and the links keep the filter');
});

test('a profile can be narrowed to one console too', async () => {
  // Same filter, same pills, same parameter name as the index, so a link works
  // wherever it is pasted.
  await render('Pelzio', '?pl=ps3');
  assert.ok(lastGamesSql.includes("g.platform LIKE '%' || ? || '%'"), lastGamesSql);
});

test('the dice keep their own platform tabs', async () => {
  /**
   * `plat` belongs to "deal the cards" and `pl` to the table. Sharing one would
   * mean dealing yourself a PS3 card silently emptied the library underneath
   * it, which is exactly the shape of thing that gets reported as a bug.
   */
  await render('Pelzio', '?plat=ps3');
  assert.ok(!lastGamesSql.includes('g.platform LIKE'), 'the dice do not filter the table');
});

// ------------------------------------------------------- the console chips ---

const CHIPS = [
  { console: 'PS3', rank: 4, total: 70 },
  { console: 'PS5', rank: 60, total: 85 },
  { console: 'PS4', rank: 20, total: 85 },
];

test('the overall place sits by the points, and the consoles have a row of their own', async () => {
  /**
   * Martin: "i would also have the overall board rank number next to the points and
   * keep the others on that row, to keep it clear what the 190k points is for".
   */
  const body = bodyOf((await render('JFL__Leon', '', { consoles: CHIPS })).out);
  const score = body.slice(body.indexOf('class="pscore"'), body.indexOf('class="gcupbar"'));
  assert.match(score, /186,406<small>points<[\s\S]*27th<small>overall</);
  assert.ok(!score.includes('PS5'));

  const row = body.slice(body.indexOf('class="pranks"'), body.indexOf('class="ptabset"'));
  assert.deepEqual(
    [...row.matchAll(/aria-label="(PS[^"]+)"/g)].map((m) => m[1]),
    ['PS5 Bronze, 60th of 85', 'PS4 Silver, 20th of 85', 'PS3 Gold, 4th of 70'],
    'newest first however the rows arrive, and the words are there for anybody who cannot see the colour',
  );
  assert.ok(row.includes('href="/leaderboard/ps5"'), 'and each opens its board');
  assert.ok(!row.includes('overall'));
});

test('no games on a console means no box, and no consoles means no empty row', async () => {
  const get = async (consoles) => bodyOf((await render('JFL__Leon', '', { consoles })).out);
  const boxes = (b) => (b.match(/href="\/leaderboard\/(ps\d|vita)"/g) ?? []).length;
  assert.equal(boxes(await get(CHIPS.slice(1))), 2);
  assert.ok(!(await get([])).includes('class="pranks"'));
  // A missing table costs the boxes, never the page.
  const broken = await get(new Error('no such table: member_consoles'));
  assert.ok(broken.includes('27th<small>overall') && !broken.includes('class="pranks"'));
});

test('a hunter\'s own games wear the stopwatch, and the boost is paid whole', async () => {
  // 2 January: "if i look at MY GAMES there is no icon so very misleading"
  const times = [
    { np_comm_id: GAMES[0].np_comm_id, max_points: 4000, boost: 1000, time_hours: 104, time_typed: null, time_idle: 0 },
    { np_comm_id: GAMES[1].np_comm_id, max_points: 400, boost: 0, time_hours: null, time_typed: null, time_idle: 0 },
  ];
  const body = (await render('Pelzio', '', { times })).out;
  assert.match(body, /<ul class="games2 timed">/);
  // "the points were not to be touched by peoples overall %"
  assert.ok(body.includes('<b>+1,000</b><small>104 hours</small>'));
  assert.match(body, /No time yet/);
  assert.ok(!(await render('Pelzio')).out.includes('class="tm'), 'and before the migrate there is no column at all');
});

test('completion takes its share of the rarity points and none of the boost', async () => {
  const g = { ...GAMES[0], progress: 50, max_points: 2000, points: 1300, boost: 1000, my_boost: 600 };
  const c = Math.floor(MEMBER.completion) / 100;
  const body = (await render('Pelzio', '', { games: [g] })).out;
  assert.ok(body.includes(`<span class="pts">${(Math.floor(700 * c) + 600).toLocaleString('en-GB')}<small>of ${
    (Math.floor(1000 * c) + 1000).toLocaleString('en-GB')}</small>`));
});
