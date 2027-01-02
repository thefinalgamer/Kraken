/**
 * One hunter's game list. GET /hunter/<psn online id>
 *
 * THE SITE COMPUTES NOTHING — the rule from index.js applies here word for
 * word. `mg.points` is what the bot decided this member's copy of this game is
 * worth, `g.max_points` is what a full completion would pay, and the "worth
 * finishing" column is the subtraction of two stored numbers, not a scoring
 * decision. Nothing on this page re-prices anything.
 *
 * PAGINATED SERVER-SIDE, and that is a cost decision rather than a design one.
 * MRTheChez has 1,512 projects. D1 bills on rows read, so rendering his whole
 * library on every view would read fifteen hundred rows to show fifty, and the
 * board page next door reads sixty-four. Fifty at a time keeps a hunter page
 * roughly as cheap as the board, and every distinct URL — page and sort — sits
 * in the edge cache for five minutes on top of that.
 *
 * The total for the pager comes from `members.projects`, which the bot already
 * maintains. A COUNT(*) would read every one of their rows to produce a number
 * we are already storing, which is the exact thing this file is avoiding.
 */

import {
  page, html, lost, linkCard, esc, n, pct, flag, ordinal, tierFor, TIER, BOARDS, trophyGlyph,
  gameHref, supporterStar, barShade, secureUrl, numberedPager, pagesOf, PLATFORM_SQL,
  FILL_IN_JS,
} from '../_lib/page.js';
import { matchNames, MATCH_NAMES_JS, PICK_JS } from '../_lib/names.js';
import { whoIs } from '../_lib/board.js';
import { topRow } from '../index.js';
import { trouble, consoleTag, VIEW_SWITCH, timesSql, timeCell } from '../games.js';
import { titleMatchSql, titleContains } from '../../shared/search.mjs';
import { parseRivals, MAX_RIVALS } from '../../shared/rivals.mjs';
import { displayBanked } from '../../shared/scoring.mjs';
import { earnedBoostSql, ownValueSql, unpaidBoostSql } from '../../shared/times.mjs';
import {
  goalStatus, fmt as goalFmt, amount as goalAmount, rateAmount as goalRateAmount, MAX_FINISHED_SHOWN,
} from '../../shared/goals.mjs';

const PER_PAGE = 50;

/**
 * Their goals, set with /goal in Discord. Newest first; the page splits them
 * into running and finished. Thirty is far more than anybody will have and
 * stops a table nobody prunes from growing the page forever.
 */
const GOALS = `
  SELECT id, kind, target, start_value, created_at, deadline_at,
         reached_at, ended_at, final_value
    FROM goals
   WHERE psn_account_id = ?
   ORDER BY created_at DESC
   LIMIT 30`;

// How far back the history goes. Somebody running /update daily for a year
// would otherwise put 365 rows into one page. The newest 200 is more than
// anybody will read and keeps the query the same size for everyone.
const HISTORY = 200;

/**
 * Sorts, as a whitelist.
 *
 * The key from the query string picks a fragment from this object and is never
 * interpolated into SQL itself. That is deliberate: the moment a user-supplied
 * string reaches an ORDER BY clause you have handed them the database.
 */
const SORTS = {
  /**
   * LAST PLAYED means last PLAYED.
   *
   * This sorted on `last_earned_at` — the date of the last trophy — which is a
   * different thing and produced a visibly wrong list: Wilko had Suikoden at
   * the top having not touched it in sixteen months, because that was when its
   * last trophy popped, while a game he had played that week sat further down
   * for the crime of not paying out.
   *
   * `last_played_at` is PSN's own `lastUpdatedDateTime` for the title, which is
   * exactly the field PSNProfiles sorts by. The COALESCE is for rows scanned
   * before we stored it.
   */
  played: {
    label: 'Last played',
    sql: 'COALESCE(mg.last_played_at, mg.last_earned_at, 0) DESC, g.title ASC',
  },
  points: { label: 'Points', sql: 'mg.points DESC, g.title ASC' },
  worth: { label: 'Worth finishing', sql: '(g.max_points - mg.points) DESC, g.title ASC' },
  progress: { label: 'Progress', sql: 'mg.progress DESC, mg.points DESC' },
  title: { label: 'A to Z', sql: 'g.title ASC' },
};
// LAST PLAYED, not points. Opening on the biggest scores shows the same five
// games at the top of every hunter forever; opening on what they touched most
// recently is the only ordering that changes when they play, which is the
// question anybody landing on a profile is actually asking.
const DEFAULT_SORT = 'played';

const MEMBER = `
  SELECT psn_account_id, psn_online_id, country, avatar_url, rank, prev_rank,
         points, reported_points, completion, platinum, gold, silver, bronze,
         projects, completed, last_update_at, supporter_months, rivals
    FROM members
   WHERE psn_online_id = ? COLLATE NOCASE
     AND rank IS NOT NULL
   LIMIT 1`;

/**
 * Where they stand on the PS5, PS4 and PS3 boards, for the chips by their name.
 *
 * `total` is counted per console because that is what a tier there is a share
 * of. No row means no points on that console, and so no chip.
 */
const CONSOLE_RANKS = `
  SELECT c.console, c.rank,
         (SELECT COUNT(*) FROM member_consoles x WHERE x.console = c.console) AS total
    FROM member_consoles c
   WHERE c.psn_account_id = ?`;

const TOTAL = `SELECT COUNT(*) AS c FROM members WHERE rank IS NOT NULL AND last_update_at IS NOT NULL`;

/**
 * Every name on the board, for the compare box to finish as you type.
 *
 * Martin: "its more for people to go th3fi... and th3finalgamer-- should come
 * up and for leon JFL and he should come up". Nobody types an underscore-heavy
 * PSN id correctly first time, and a comparison that silently finds nobody
 * looks like the feature is broken rather than like a typo.
 *
 * ONE COLUMN, ONE ROW PER MEMBER, and at seventy-odd members that is fewer rows
 * than the fifty games rendered underneath it. Ordered by rank so an empty box
 * opens on the top of the board rather than on whoever is alphabetically first.
 *
 * The LIMIT is not for today, it is for the day this list is not small. A
 * datalist is the right tool at seventy names and the wrong one at five
 * thousand, and the cap means the page degrades to a plain text box instead of
 * quietly shipping a hundred kilobytes of options.
 */
const NAMES = `
  SELECT psn_online_id, rank FROM members
   WHERE rank IS NOT NULL AND last_update_at IS NOT NULL
   ORDER BY rank ASC
   LIMIT 400`;

/**
 * The hunters somebody is watching. Set in Discord with /rivals, read here.
 *
 * PUBLIC, AND THAT WAS A DECISION. The Discord reply is ephemeral, which made
 * it easy to assume the list was secret; it never was, it was just unbuilt.
 * Showing it on a page anybody can open means Snolib can see he is being
 * chased, and that is the point — a rivalry nobody knows about is just maths.
 * The wording in the bot was changed to match, because a footer promising
 * privacy that the website does not keep is worse than no footer at all.
 *
 * At most MAX_RIVALS ids, so the IN list is five placeholders at the very
 * worst and the query is a primary-key lookup of five rows. It is bounded by
 * construction rather than by a LIMIT.
 *
 * `rank IS NOT NULL` matches every other query on this site: somebody who has
 * left the board or never finished a scan cannot be ranked against, so they
 * quietly drop out of the list rather than rendering as a blank row.
 */
const rivalsSql = (count) => `
  SELECT psn_account_id, psn_online_id, avatar_url, rank, points, supporter_months
    FROM members
   WHERE psn_account_id IN (${Array.from({ length: count }, () => '?').join(',')})
     AND rank IS NOT NULL
   ORDER BY rank ASC`;

/**
 * Their score, backwards.
 *
 * NOTHING RECORDS A POINTS TOTAL PER DAY, and nothing needs to. Every finished
 * update already stores `d_points` — how much the score moved that time —
 * along with the three-way split of where the movement came from. So the curve
 * is reconstructed by taking the number the member is showing NOW and walking
 * the deltas backwards, which has two properties worth having: it needs no new
 * table and no new writes, and it reaches back to the very first scan instead
 * of starting from the day somebody thought to record it.
 *
 * ANCHORED AT THE RIGHT-HAND EDGE, deliberately. The last point on the graph is
 * `reported_points` — the number on their card — so the chart cannot end
 * somewhere Discord disagrees with. Any arithmetic error accumulates backwards
 * into the distant past, where it is cosmetic, rather than forwards into the
 * figure people check.
 */
const UPDATES = `
  SELECT id, started_at, finished_at, d_points,
         points_earned, points_backlog, points_drift
    FROM updates
   WHERE psn_account_id = ?
     AND status = 'done'
     AND finished_at IS NOT NULL
   ORDER BY id DESC
   LIMIT ?`;

/**
 * @param order  a fragment from SORTS, never a user string
 * @param search whether a title filter is being applied
 *
 * SEARCH IS A REAL QUERY, AND IT IS THE EXPENSIVE ONE ON THIS PAGE. Filtering
 * only the fifty rows already on screen would be a lie — a member with 1,512
 * games searching "batman" would be told there is no Batman because it is on
 * page nine. So it filters the whole library, which means reading every one of
 * their rows instead of fifty.
 *
 * That is affordable BECAUSE IT HAPPENS ON SUBMIT. A search-as-you-type box
 * turns one word into ten of these queries, none of them cacheable, because
 * every keystroke is a different URL. Fifteen thousand rows read to find one
 * game. The form posts on Enter and that is not an oversight.
 *
 * LIKE is escaped: a member typing "100%" would otherwise match everything,
 * because % is LIKE's own wildcard.
 */
/**
 * Trophies this member earned in front of an audience, per game.
 *
 * ONE QUERY FOR THE WHOLE PAGE, keyed on the member, which is the leading
 * column of the log's primary key, so it reads their rows and nobody else's.
 * The log only goes back as far as migration 016 and only fills while people
 * stream, so this is hundreds of rows at most rather than a history of
 * everything.
 */
const ON_STREAM = `
  SELECT np_comm_id, COUNT(*) AS live
    FROM member_trophies
   WHERE psn_account_id = ? AND on_stream = 1
   GROUP BY np_comm_id`;

/**
 * What they mean to play next. See migration 030.
 *
 * The list itself is three columns; everything worth reading is what sits
 * beside it. `local_started` and the finished count are the figures that turn a
 * list of names into a reason to care about any of them, and they are the
 * column no other trophy site has.
 */
const WISHLIST = `
  SELECT w.np_comm_id, g.title, g.platform, g.icon_url, g.max_points,
         g.local_started, g.unobtainable, g.closes_at,
         (SELECT COUNT(*) FROM member_games x
           WHERE x.np_comm_id = g.np_comm_id AND x.progress = 100) AS finished_here,
         (SELECT mg.progress FROM member_games mg
           WHERE mg.np_comm_id = g.np_comm_id
             AND mg.psn_account_id = w.psn_account_id) AS my_progress
    FROM wishlist w
    JOIN games g ON g.np_comm_id = w.np_comm_id
   WHERE w.psn_account_id = ?
   ORDER BY w.added_at DESC
   LIMIT 12`;

/**
 * COMPARING TWO HUNTERS. MRTheChez asked for this, and the shape of the ask
 * mattered more than the feature: he did not want a scoreboard, he wanted to
 * know which of the games he already owns somebody else has got further into.
 *
 * PUBLIC, on the hunter's own page, behind ?vs=. Martin's call. There is no
 * login, so a separate page would have meant typing two names to see something
 * you can already see one of; opening it from the page you are already on means
 * one name, and the address is shareable, which is the whole point of putting it
 * in the URL rather than in a script.
 *
 * ONLY ON SUBMIT, exactly like the search box, and for exactly the same reason:
 * the pair of queries below reads two libraries instead of fifty rows. Nobody
 * pays for that unless they asked a question.
 */
const VS_MEMBER = `
  SELECT psn_account_id, psn_online_id, country, avatar_url, rank,
         points, reported_points, completion, platinum, gold, silver, bronze,
         projects, completed, supporter_months
    FROM members
   WHERE psn_online_id = ? COLLATE NOCASE
     AND rank IS NOT NULL
   LIMIT 1`;

/**
 * How many rows, and why this is NOT a cost decision.
 *
 * Martin assumed showing everything would be expensive. It is not, and the
 * reason is worth writing down: both queries below end in ORDER BY on a
 * computed expression, which no index can serve, so SQLite has to produce and
 * sort every matching row before the LIMIT applies. LIMIT 12 reads exactly what
 * LIMIT 5000 reads. The limit buys nothing back from the database.
 *
 * What it buys is an ANSWER. Twelve rows ordered by what is still on the table
 * says "here is what to go and do"; four hundred says "here is your library
 * again, sorted differently". So the short list is the default and the whole
 * thing is one click away, because the expensive half is already paid for by
 * the time we know how many there are.
 *
 * Measured, gzipped, on the real renderer: 18 rows is 31.3KB and 600 rows is
 * 40.1KB. Game rows are near-identical markup and compression eats them.
 *
 * The ceiling is not about bytes either. It is images: every row is an icon
 * request to PSN's CDN, lazy-loaded, so only what somebody scrolls past is
 * actually fetched. Four hundred is past where anybody is still reading.
 */
const VS_ROWS = 12;
const VS_ALL = 400;

/**
 * Shared games where the other hunter is further along.
 *
 * ORDERED BY WHAT IS LEFT ON THE TABLE, not by the size of the gap. "They are
 * 90% to your 10%" on a game worth nothing is a fact; "they have finished the
 * one you are eleven thousand points short on" is a plan. The subtraction is of
 * two stored numbers, same as everywhere else on this page.
 */
const VS_AHEAD = `
  SELECT g.np_comm_id, g.title, g.platform, g.icon_url, ${ownValueSql('mine')}, g.trophy_count,
         ${earnedBoostSql('mine')} AS my_boost,
         mine.points AS my_points, mine.progress AS my_progress,
         mine.earned_total AS my_trophies,
         them.points AS their_points, them.progress AS their_progress,
         them.earned_total AS their_trophies
    FROM member_games mine
    JOIN member_games them
      ON them.np_comm_id = mine.np_comm_id
     AND them.psn_account_id = ?
    JOIN games g ON g.np_comm_id = mine.np_comm_id
   WHERE mine.psn_account_id = ?
     AND them.progress > mine.progress
   ORDER BY (g.max_points - mine.points) DESC, g.title ASC
   LIMIT ?`;

/**
 * Games the other hunter has that this one has never touched.
 *
 * `max_points > 0` because a game no trophy in which is hard for anybody is not
 * a suggestion, it is noise, and this list is short enough that one wasted row
 * is a tenth of it.
 */
const VS_THEIRS = `
  SELECT g.np_comm_id, g.title, g.platform, g.icon_url, g.max_points, g.boost, g.trophy_count,
         them.points AS their_points, them.progress AS their_progress,
         them.earned_total AS their_trophies
    FROM member_games them
    JOIN games g ON g.np_comm_id = them.np_comm_id
   WHERE them.psn_account_id = ?
     AND g.max_points > 0
     AND NOT EXISTS (SELECT 1 FROM member_games mine
                      WHERE mine.psn_account_id = ?
                        AND mine.np_comm_id = them.np_comm_id)
   ORDER BY g.max_points DESC, g.title ASC
   LIMIT ?`;

/**
 * Games in the index this hunter has never played, matching what was searched.
 *
 * Martin: *"if i type in call of duty showing call of duty game i havent played
 * that are in our system? like you may like these or add these to the
 * collection"*. The library search answers "what have I got"; this answers the
 * question people were actually typing into it, which is "what is missing".
 *
 * ONLY ON SUBMIT, and only with a search term. It is a LIKE over the whole
 * games table -- the same class of scan the library search already pays for,
 * on the same click, and never on a page nobody asked for.
 *
 * `max_points > 0` for the reason VS_THEIRS gives: a game nothing in which is
 * hard for anybody is not a suggestion, it is noise, and a five row list cannot
 * afford one.
 */
const MISSING = `
  SELECT g.np_comm_id, g.title, g.platform, g.icon_url, g.max_points,
         g.trophy_count, g.local_started
    FROM games g
   WHERE ${titleMatchSql('g.')}
     AND g.max_points > 0
     AND NOT EXISTS (SELECT 1 FROM member_games mg
                      WHERE mg.psn_account_id = ?
                        AND mg.np_comm_id = g.np_comm_id)
   ORDER BY g.max_points DESC, g.title ASC
   LIMIT ?`;

/** How many of those to show. Enough to be worth reading, short enough to skim. */
const MISSING_ROWS = 5;

/** One game in this library that is worth nothing, if there is one. */
const ANY_ZERO = `
  SELECT 1 AS zero FROM member_games mg
    JOIN games g ON g.np_comm_id = mg.np_comm_id
   WHERE mg.psn_account_id = ? AND NOT COALESCE(g.max_points > 0, 0)
   LIMIT 1`;

/** Which of their games are listed. The page and its page count share it. */
const gamesWhere = (search, payOnly, listPlat) => `WHERE mg.psn_account_id = ?
     ${payOnly ? 'AND g.max_points > 0' : ''}
     ${listPlat ? PLATFORM_SQL : ''}
     ${search ? `AND ${titleMatchSql('g.')}` : ''}`;

const gamesCountSql = (...filters) => `
  SELECT COUNT(*) AS c FROM member_games mg JOIN games g ON g.np_comm_id = mg.np_comm_id
   ${gamesWhere(...filters)}`;

const gamesSql = (order, search, payOnly, listPlat) => `
  SELECT g.np_comm_id, g.title, g.platform, g.icon_url, ${ownValueSql()},
         g.unobtainable, g.unobtainable_note, g.closes_at, g.trophy_count,
         ${unpaidBoostSql()} AS unpaid, ${earnedBoostSql()} AS my_boost, mg.points, mg.progress, mg.earned_total, mg.earned_platinum,
         mg.earned_gold, mg.earned_silver, mg.earned_bronze,
         mg.last_played_at, mg.last_earned_at,
         -- Derived rather than stored, so it cannot drift from the trophies it
         -- describes. Reads idx_trophies_dead, which is PARTIAL: dozens of rows
         -- rather than a million, so it costs less than one page of games.
         d.dead AS dead_trophies
    FROM member_games mg
    JOIN games g ON g.np_comm_id = mg.np_comm_id
    LEFT JOIN (SELECT np_comm_id, COUNT(*) AS dead
                 FROM trophies WHERE unobtainable = 1
                GROUP BY np_comm_id) d ON d.np_comm_id = g.np_comm_id
   ${gamesWhere(search, payOnly, listPlat)}
   ORDER BY ${order}
   LIMIT ? OFFSET ?`;

/**
 * "What should I play?" — three from the backlog, two from the whole index.
 *
 * COST, because this is the one feature on the site that cannot be cached.
 * A random picker that sits in the edge cache for five minutes gives everybody
 * the same three games and returns the same three when you click again, which
 * is not a picker, it is a list. So every roll is real queries, and the two
 * expensive ways to write this had to be avoided:
 *
 *   1. `ORDER BY RANDOM()` over the games table reads all 26,000 rows, every
 *      click, forever. The version below jumps to a random rowid and takes the
 *      first row at or after it, which reads a handful.
 *
 *   2. Their backlog IS `ORDER BY RANDOM()`, over their own rows only — up to
 *      1,500 for the biggest library here, which is what the search box already
 *      costs and happens far less often. Doing it properly would need a COUNT
 *      first, so it would be two queries to save one scan of a small table.
 *
 * At every member rolling five times a day that is a rounding error beside the
 * 78 million rows the bot already reads daily.
 */
const BACKLOG_PICKS = 3;
const WILDCARD_PICKS = 2;

/**
 * Games they own, have not finished, and would gain points for finishing.
 *
 * `max_points > mg.points` is doing real work: without it the picker cheerfully
 * suggests shovelware worth nothing, which is exactly the advice this board
 * exists to stop people taking.
 */
/**
 * Platforms you can narrow a deal to.
 *
 * A WHITELIST, and for the same reason the sort keys are one: the value goes
 * into a bound parameter, never into the SQL, and only these four keys can
 * reach it at all.
 *
 * MATCHED WITH LIKE, not equals, because PSN joins platforms for a cross-gen
 * title: a game released on both comes back as "PS4,PS5" in one column. An
 * exact match would hide every cross-gen game from both filters, which is a
 * silent wrong answer rather than a visible one. None of these four is a
 * substring of another, so a contains-match cannot collide.
 *
 * This is the ONLY filter, deliberately. Difficulty and time-to-platinum are
 * what people ask for next; Sony publishes neither, and inventing them means a
 * data-entry job for the mods that would sit half empty for years. Platform is
 * the one that is costing real slots: a deal that hands somebody four PS3 games
 * has wasted itself if the PS3 is in a cupboard.
 */
const PLATFORMS = {
  ps5: { label: 'PS5', match: 'PS5' },
  ps4: { label: 'PS4', match: 'PS4' },
  ps3: { label: 'PS3', match: 'PS3' },
  vita: { label: 'Vita', match: 'PSVITA' },
};

const rollBacklogSql = (plat) => `
  SELECT g.np_comm_id, g.title, g.platform, g.icon_url, ${ownValueSql()},
         g.trophy_count, g.unobtainable, g.closes_at, mg.points, mg.progress,
         ${earnedBoostSql()} AS my_boost
    FROM member_games mg
    JOIN games g ON g.np_comm_id = mg.np_comm_id
   WHERE mg.psn_account_id = ?
     AND mg.progress < 100
     AND g.unobtainable = 0
     AND g.max_points > mg.points
     ${plat ? "AND g.platform LIKE '%' || ? || '%'" : ''}
   ORDER BY RANDOM()
   LIMIT ?`;

/**
 * One wildcard from the whole index.
 *
 * The rowid jump is the trick that makes this affordable: pick a number, take
 * the first qualifying row after it. `ORDER BY rowid` then `LIMIT 1` stops as
 * soon as it finds one instead of sorting the table.
 *
 * Run once per wildcard rather than LIMIT 2, because two rows next to each
 * other in rowid order are usually two editions of the same game.
 */
const rollWildSql = (plat) => `
  SELECT np_comm_id, title, platform, icon_url, max_points, boost, trophy_count,
         unobtainable, closes_at, local_started
    FROM games
   WHERE rowid >= ?
     AND max_points > 0
     AND unobtainable = 0
     AND title IS NOT NULL AND TRIM(title) <> ''
     ${plat ? "AND platform LIKE '%' || ? || '%'" : ''}
     AND NOT EXISTS (
           SELECT 1 FROM member_games mg
            WHERE mg.psn_account_id = ? AND mg.np_comm_id = games.np_comm_id)
   ORDER BY rowid
   LIMIT 1`;

const MAX_ROWID = `SELECT MAX(rowid) AS m FROM games`;

/*
 * SEARCH NO LONGER NEEDS THE SPECIAL CHARACTERS TYPED. The term and the stored
 * title go through the same normaliser, so searching "far cry 6" finds
 * `Far Cry(R) 6` and "marvels spider man" finds `Marvel's Spider-Man`. The
 * fragment and its arguments live in shared/search.mjs; migration 043 has the
 * numbers behind it.
 */

/** "3 days ago". Coarse on purpose — nobody needs the minute they last played. */
function ago(ms) {
  const t = Number(ms);
  if (!t) return '';
  const days = Math.floor((Date.now() - t) / 86400000);
  if (days <= 0) return 'today';
  if (days === 1) return 'yesterday';
  if (days < 30) return `${days} days ago`;
  const months = Math.floor(days / 30);
  if (months < 24) return `${months} month${months === 1 ? '' : 's'} ago`;
  return `${Math.max(2, Math.floor(days / 365))} years ago`;
}

const DAY_MS = 86400000;
const RECENT_DAYS = 30;

/**
 * The movements behind the points, newest first, and what the last month came to.
 *
 * `rows` arrive newest first. Walking them back from the anchor gives the total
 * after each update with no second query and no stored history.
 *
 * THIRTY DAYS, NOT ALL TIME. The old boxes added up everything since the first
 * scan, and that window includes every change to the scoring itself, so Martin's
 * page said "+410,579 from the server" beside a total of 190,644. Nobody could
 * read that. A month is recent enough to be about playing.
 *
 * THE OLDEST UPDATE IS LEFT OUT. A first scan banks a whole library at once: it
 * is where the history starts, not something that happened during it.
 */
function history(rows, anchorPoints, now = Date.now()) {
  const recent = { all: 0, earned: 0, completion: 0, others: 0 };
  let v = Number(anchorPoints) || 0;

  const moves = (rows ?? []).slice(0, -1).map((r) => {
    const move = {
      at: Number(r.finished_at),
      after: v,
      all: Number(r.d_points) || 0,
      earned: Number(r.points_earned) || 0,
      completion: Number(r.points_backlog) || 0,
      others: Number(r.points_drift) || 0,
    };
    v -= move.all;
    if (move.at >= now - RECENT_DAYS * DAY_MS) {
      for (const k of Object.keys(recent)) recent[k] += move[k];
    }
    return move;
  });

  return { moves, recent };
}

/** +12,400 in green, a minus in red, a plain 0. */
const delta = (v, cls = '') => {
  const x = Math.round(Number(v) || 0);
  const way = x > 0 ? ' up' : x < 0 ? ' dn' : '';
  return `<span class="${`${cls}${way}`.trim()}">${x > 0 ? '+' : x < 0 ? '\u2212' : ''}${n(Math.abs(x))}</span>`;
};

/**
 * Two wildcards, drawn one at a time.
 *
 * WRAPS AROUND. A jump near the end of the table can land past the last
 * qualifying row and come back empty — so a miss retries from rowid 0, which is
 * the same query and always finds something. Without it the picker would
 * silently show one wildcard instead of two, roughly whenever the dice landed
 * high, and nobody would ever work out why.
 */
async function wildcards(env, accountId, count, plat = null) {
  const top = await env.DB.prepare(MAX_ROWID).first();
  const max = Number(top?.m) || 0;
  if (!max) return [];

  const sql = rollWildSql(plat);
  // The bound values in the order the clauses appear: rowid, then the platform
  // if there is one, then the account for the NOT EXISTS.
  const args = (from) => (plat ? [from, plat, accountId] : [from, accountId]);

  const picked = [];
  const seen = new Set();

  for (let i = 0; i < count * 3 && picked.length < count; i++) {
    const from = Math.floor(Math.random() * max);
    let row = await env.DB.prepare(sql).bind(...args(from)).first();
    if (!row) row = await env.DB.prepare(sql).bind(...args(0)).first();
    if (row && !seen.has(row.np_comm_id)) {
      seen.add(row.np_comm_id);
      picked.push(row);
    }
  }
  return picked;
}

/**
 * One dealt card.
 *
 * REPLACED THE DICE, and the reason is what the die could not do: it showed
 * twenty blank faces and revealed nothing until it stopped, so the whole wait
 * was spent on an object with no information on it. A card lands face down,
 * holds, and turns over to show the game itself. The suspense is the point of a
 * reveal, and this is the only version of it where the waiting means anything.
 *
 * NO JAVASCRIPT. This site has never shipped a byte of it and this feature did
 * not earn the first one. The whole sequence, deal to hold to rattle to turn,
 * is animation-delay arithmetic keyed off --i and --last. See the keyframes in
 * page.js.
 *
 * Same rows the roll always read: nothing new is fetched to draw this.
 */
function dealCard(g, { mine, who, completion, i }) {
  const max = displayBanked(g.max_points, completion, g.boost);
  const got = displayBanked(g.points, completion, g.my_boost);
  const left = Math.max(0, max - got);
  const count = Number(g.trophy_count) || 0;
  const owners = Number(g.local_started) || 0;

  /**
   * What is LEFT for a game they own, the whole game for one they do not, because
   * those are different numbers. Both already through the completion multiplier, so
   * the card promises what the update will actually pay.
   */
  return `<li class="slot" style="--i:${i}">
    <div class="dcard">
      <div class="dface dback"><img src="/logo-mark.png" alt="" width="313" height="264"></div>
      <div class="dface dfront${mine ? '' : ' wild'}">
        <span class="dcover">${
          g.icon_url
            ? `<img src="${esc(secureUrl(g.icon_url))}" alt="" loading="lazy" width="320" height="320">`
            : ''
        }</span><span class="dpool"><span>${mine ? 'Backlog' : 'Wildcard'}</span></span>
        <span class="dbody">
          <a class="dt" href="${esc(gameHref(g.np_comm_id, who))}">${esc(g.title)}</a>
          <span class="dmeta">${consoleTag(g.platform)}${
            count ? `${n(count)} ${count === 1 ? 'trophy' : 'trophies'}` : ''
          }${trouble(g).chip}</span>
          <span class="dpay"><b>${n(mine ? left : max)}</b> points${mine ? ' left' : ''}</span>
          ${
            mine
              ? progressBar(g.progress, barShade(g))
              : `<span class="downs">${
                  owners
                    ? `<b>${n(owners)}</b> here ${owners === 1 ? 'owns' : 'own'} it`
                    : 'Nobody here owns it'
                }</span>`
          }
        </span>
      </div>
    </div>
  </li>`;
}

const METALS = [['p', 'Platinum'], ['g', 'Gold'], ['s', 'Silver'], ['b', 'Bronze']];

const cap1 = (t) => t.charAt(0).toUpperCase() + t.slice(1);

const clamp = (v) => Math.max(0, Math.min(100, Number(v) || 0));

const coverPic = (g) =>
  `<span class="cv">${
    g.icon_url
      ? `<img src="${esc(secureUrl(g.icon_url))}" alt="" loading="lazy" width="320" height="176">`
      : ''
  }</span>`;

/**
 * The progress bar.
 *
 * IT FILLS TO `progress` AND NOTHING ELSE. PSN's percentage is weighted and the
 * trophy counts are not, so a bar cut up by metal would end somewhere other than
 * the number printed on it.
 *
 * A short bar has no room for its own number, so under 30% the number sits just
 * past the end of the fill instead of on top of it.
 *
 * @param live  the share of the fill earned in front of an audience, 0 to 1
 */
function progressBar(progress, shade, live = 0) {
  const w = clamp(progress);
  const short = w < 30;
  return `<span class="pb ${shade}${short ? ' lo' : ''}"><i style="width:${w}%">${
    live > 0 ? `<u class="onair" style="width:${(Math.min(1, live) * 100).toFixed(2)}%"></u>` : ''
  }</i><b${short ? ` style="padding-left:calc(${w}% + 9px)"` : ''}>${w}%</b></span>`;
}

/**
 * One game in the library. The same markup is a slanted row or a cover, like the
 * games list, and the switch only swaps a class.
 *
 * DONE IS THE WHOLE CARD. Martin: "the only thing i wish is for the whole game
 * card to be highlighted if its 100% done".
 *
 * DONE ENTIRELY ON STREAM IS PURPLE INSTEAD. Martin: "if someone has dont it 100% on
 * stream it should stay purple". Every trophy, so one earned off air leaves it teal
 * and the bar still shows how much of it was live.
 *
 * AND DONE MEANS NO WARNINGS. "Closes in 28 days" over a game somebody finished a
 * year ago is a deadline for nobody. An unfinished one keeps its mark and its
 * colour, the same ones the games list uses, with the mod's note on hover and in
 * full on the game page.
 *
 * BANKED, NOT RAW: both numbers go through the hunter's completion, and the time boost
 * inside them does not: it is paid whole, so the stopwatch says the same to everybody. The stored pair
 * is the game's price list, identical for anybody with the same trophies.
 */
function gameRow(g, who, completion, live = 0, times = null) {
  const done = Number(g.progress) === 100;
  const aired = done && live > 0 && live >= (Number(g.earned_total) || 0);
  const { row, chip } = done ? { row: ` full${aired ? ' aired' : ''}`, chip: '' } : trouble(g);
  const max = displayBanked(g.max_points, completion, g.boost);
  const got = displayBanked(g.points, completion, g.my_boost);
  const last = g.last_played_at || g.last_earned_at;
  const earned = Number(g.earned_total) || 0;
  const cups = [g.earned_platinum, g.earned_gold, g.earned_silver, g.earned_bronze];

  return `<li class="game${row}">
    ${coverPic(g)}
    <span class="ti"><span class="t1"><a href="${esc(gameHref(g.np_comm_id, who))}">${esc(
      g.title,
    )}</a>${consoleTag(g.platform)}</span><small>${chip}${last ? cap1(ago(last)) : ''}${
      live > 0 ? ` <em class="livecount">${n(live)} live</em>` : ''
    }</small></span>
    <span class="gcups">${METALS.map(
      ([k, label], i) =>
        `<span class="${k}${Number(cups[i]) ? '' : ' none'}" title="${label}">${trophyGlyph()}${n(
          cups[i],
        )}</span>`,
    ).join('')}</span>
    ${progressBar(g.progress, barShade(g), earned ? live / earned : 0)}
    <span class="num fin">${n(earned)}<span class="of-all">/${n(g.trophy_count)}</span></span>
    ${times ? timeCell(times.get(g.np_comm_id), g) : ''}
    <span class="pts">${n(got)}${max > got ? `<small>of ${n(max)}</small>` : ''}</span>
  </li>`;
}

/**
 * A game this hunter has not got, under a search of their library.
 *
 * NO `?as=` ON THE LINK. The game page would read it as "show me their trophies in
 * this" and have to answer that they do not own it. The price is undiluted for the
 * same reason: there is no completion of theirs to apply.
 */
function missingRow(g) {
  const owners = Number(g.local_started) || 0;
  const { row, chip } = trouble(g);
  return `<li class="game${row}">
    ${coverPic(g)}
    <span class="ti"><span class="t1"><a href="${esc(gameHref(g.np_comm_id))}">${esc(
      g.title,
    )}</a>${consoleTag(g.platform)}</span><small>${chip}${
      owners ? `${n(owners)} of us own it` : 'Nobody here owns it'
    }</small></span>
    <span class="pts">${n(g.max_points)}</span>
  </li>`;
}

/** Something on the list of what to play next. Always covers, never rows. */
function wishCard(g, who) {
  const owners = Number(g.local_started) || 0;
  const mine = clamp(g.my_progress);
  const { row, chip } = mine === 100 ? { row: ' full', chip: '' } : trouble(g);
  return `<li class="game${row}">
    ${coverPic(g)}
    <span class="ti"><a href="${esc(gameHref(g.np_comm_id, who))}">${esc(g.title)}</a>${consoleTag(
      g.platform,
    )}${chip}</span>
    <span class="num fin">${
      owners ? `<b>${n(g.finished_here)}/${n(owners)}</b> finished it` : 'Nobody here owns it'
    }${mine ? ` &middot; <b>${mine}%</b> done` : ''}</span>
    <span class="pts">${n(g.max_points)}<small class="p">pts</small></span>
  </li>`;
}

/* ---------------------------------------------------------- head to head */

/** One half of the banner. */
function vsSide(x, total, side) {
  const tier = TIER[tierFor(x.rank, total)];
  const country = flag(x.country);
  return `<div class="side ${side}"><div>
    ${
      x.avatar_url
        ? `<img src="${esc(secureUrl(x.avatar_url))}" alt="" width="148" height="148">`
        : '<span class="noav"></span>'
    }
    <div class="who1"><a href="/hunter/${encodeURIComponent(x.psn_online_id)}">${
      country ? `${country} ` : ''
    }${esc(x.psn_online_id)}</a>${supporterStar(x.supporter_months)}
      <p style="--c:${tier.color}">${ordinal(x.rank)} <small>${tier.name}</small></p></div>
  </div></div>`;
}

/**
 * Where the two of them stand on each console board.
 *
 * Martin, 1 January: the rank colours stay, the words and anything marking who is
 * ahead do not ("the colours show them for what it is"). A console neither of them
 * has played is left out, and so is the whole strip if that is all of them.
 */
function vsConsoles(me, them, mine, theirs) {
  const at = (rows, label) => rows.find((r) => r.console === label && r.rank);
  const place = (r) =>
    r
      ? `<b style="--c:${TIER[tierFor(r.rank, r.total)].color}">${ordinal(r.rank)}</b>`
      : '<b class="no">none</b>';
  const words = (x, r) =>
    `${x.psn_online_id} ${r ? `${ordinal(r.rank)}, ${TIER[tierFor(r.rank, r.total)].name}` : 'none'}`;
  const boxes = BOARDS.filter((b) => b.console)
    .map((b) => {
      const l = at(mine, b.label);
      const r = at(theirs, b.label);
      if (!l && !r) return '';
      return `<a href="${b.href}" aria-label="${esc(
        `${b.label}: ${words(me, l)}. ${words(them, r)}`,
      )}"><span>${place(l)}<i>${esc(b.label)}</i>${place(r)}</span></a>`;
    })
    .join('');
  return boxes ? `<nav class="vcon" aria-label="Places on the console boards">${boxes}</nav>` : '';
}

/**
 * One figure, pulled both ways from the middle. The longer bar is always full, so
 * the shorter one says how far off they are.
 */
function tug(label, mine, theirs, fmt = n) {
  const a = Number(mine) || 0;
  const b = Number(theirs) || 0;
  const top = Math.max(a, b) || 1;
  const w = (v) => `${((v / top) * 100).toFixed(1)}%`;
  return `<div class="tg"><b class="${a >= b ? 'w' : ''}">${fmt(a)}</b><div class="l"><i style="width:${w(
    a,
  )}"></i></div><span>${label}</span><div><i style="width:${w(b)}"></i></div><b class="${
    b >= a ? 'w' : ''
  }">${fmt(b)}</b></div>`;
}

/**
 * One game in the comparison.
 *
 * PROGRESS AND TROPHIES ARE COMPARED, POINTS NEVER ARE. The board multiplies every
 * game by the hunter's own completion, so the same trophies pay two people
 * differently, and two point totals side by side would read as a scoring bug. The
 * one number on the right is what is still there for whoever is behind, at THEIR
 * completion.
 *
 * `bars` is [[side, progress, trophies], ...]. This hunter is always teal and always
 * first, whichever of them is ahead, so the eye learns it once.
 *
 * Every row opens the game with both names, in the same order as this page.
 */
function vsRow(g, bars, left, word, href) {
  return `<li class="game${bars.length === 1 ? ' one' : ''}">
    ${coverPic(g)}
    <span class="ti"><a href="${esc(href)}">${esc(g.title)}</a>${consoleTag(g.platform)}</span>
    <span class="two">${bars
      .map(
        ([side, progress, trophies]) =>
          `${progressBar(progress, side)}<em>${n(trophies)}/${n(g.trophy_count)}</em>`,
      )
      .join('')}</span>
    <span class="pts">${n(left)}<small>${word}</small></span>
  </li>`;
}

/**
 * The whole comparison, on a page of its own.
 *
 * THREE LISTS, one at a time: where they lead, where this hunter leads, and what only
 * they have. The middle one is the same question as the first asked from the other
 * chair, so it is the same query with the two names swapped, which is why its rows
 * arrive with `my_` meaning the OTHER hunter.
 */
function versusPage({ me, them, mine, other, total, ahead, behind, theirs, tab, all, link, box }) {
  const A = esc(me.psn_online_id);
  const B = esc(them.psn_online_id);
  const room = (g, points, completion) =>
    Math.max(0, displayBanked(g.max_points, completion, g.boost) -
      displayBanked(points ?? 0, completion, points ? g.my_boost : 0));
  const open = (g) => gameHref(g.np_comm_id, me.psn_online_id, them.psn_online_id);

  const lists = [
    {
      key: 'ahead', label: `${B} leads`, rows: ahead,
      none: `Nothing. On every game they both have, ${A} is level or ahead.`,
      row: (g) => vsRow(g, [
        ['mine', g.my_progress, g.my_trophies], ['them', g.their_progress, g.their_trophies],
      ], room(g, g.my_points, me.completion), 'left', open(g)),
    },
    {
      key: 'behind', label: `${A} leads`, rows: behind,
      none: `Nothing. On every game they both have, ${B} is level or ahead.`,
      row: (g) => vsRow(g, [
        ['mine', g.their_progress, g.their_trophies], ['them', g.my_progress, g.my_trophies],
      ], room(g, g.my_points, them.completion), 'left', open(g)),
    },
    {
      key: 'theirs', label: `Only ${B} has`, rows: theirs,
      none: `Nothing worth points that ${A} has not played.`,
      row: (g) => vsRow(g, [['them', g.their_progress, g.their_trophies]],
        room(g, 0, me.completion), 'to earn', open(g)),
    },
  ];

  const cups = (x) => ['platinum', 'gold', 'silver', 'bronze'].reduce((t, k) => t + (Number(x[k]) || 0), 0);
  const count = (rows) => (rows.length > VS_ALL ? `${n(VS_ALL)}+` : n(rows.length));

  return `
    <div class="gstrip vtop"><a class="gopt" href="/hunter/${encodeURIComponent(
      me.psn_online_id,
    )}"><span>Back to <b>${A}</b></span></a>${box}</div>

    <section class="clash" aria-label="${A} against ${B}">${vsSide(me, total, 'l')}${vsSide(
      them, total, 'r',
    )}<div class="vsm" aria-hidden="true"><span>VS</span></div></section>
    ${vsConsoles(me, them, mine, other)}

    <section class="tug">${tug('Points', me.points, them.points)}${tug(
      'Completion', me.completion, them.completion, pct,
    )}${tug('Platinums', me.platinum, them.platinum)}${tug(
      'Finished', me.completed, them.completed,
    )}${tug('Trophies', cups(me), cups(them))}</section>

    <div class="ptabset">
    <nav class="gstrip vt" id="tabs" aria-label="Which games"><div class="ggrp">${lists
      .map(
        (l) =>
          `<a class="gtab word${l.key === tab ? ' on' : ''}" data-tab="${l.key}" href="${esc(
            link({ show: l.key }),
          )}#tabs"${l.key === tab ? ' aria-current="true"' : ''}><span>${l.label} <em>${count(
            l.rows,
          )}</em></span></a>`,
      )
      .join('')}</div></nav>
    ${lists
      .map((l) => {
        const shown = l.rows.slice(0, all ? VS_ALL : VS_ROWS);
        return `<section class="vlist" data-panel="${l.key}"${l.key === tab ? '' : ' hidden'}>${
          shown.length
            ? `<div class="ghead" aria-hidden="true"><span></span><span>Game</span><span>Progress</span><span>Points</span></div>
               <ul class="games2">${shown.map(l.row).join('')}</ul>${
                 l.rows.length > shown.length && !all
                   ? `<a class="vmore" href="${esc(link({ show: l.key, all: '1' }))}#tabs"><span>Show ${
                       l.rows.length > VS_ALL ? 'more' : `all ${n(l.rows.length)}`
                     }</span></a>`
                   : ''
               }`
            : `<p class="gnone">${l.none}</p>`
        }</section>`;
      })
      .join('')}
    </div>
    ${TAB_JS}`;
}

/**
 * TABS THAT WORK WITHOUT THIS. Every tab is a link that opens the page on that tab.
 * With the script a click swaps what is showing and leaves the scroll where it was,
 * and the address still changes, so a tab can be pasted to somebody.
 */
/**
 * "That's me" on a page nobody has claimed on this device, "Not me" on your own, and
 * nothing at all on everybody else's once you have said who you are.
 */
const meJs = (who) => `<script>
  (function(){
    var who=${JSON.stringify(who).replace(/</g, '\\u003c')},b=document.getElementById('pme'),now=me.get();
    function say(){now=me.get();b.hidden=!!now&&now.n!==who.n;b.classList.toggle('quiet',!!now);b.firstChild.textContent=now?'Not me':'That\\u2019s me';}
    /* Your own page has just been read from the database, so the header may as well know. */
    if(now&&now.n===who.n)me.set(who);
    say();
    b.addEventListener('click',function(){me.set(now?null:who);say();});
  })();
  </script>`;

const TAB_JS = `<script>
  (function(){
    var set=document.querySelector('.ptabset');if(!set)return;
    var tabs=set.querySelectorAll('[data-tab]'),panels=set.querySelectorAll('[data-panel]');
    set.addEventListener('click',function(e){
      var t=e.target.closest&&e.target.closest('[data-tab]');
      if(!t||e.metaKey||e.ctrlKey||e.shiftKey||e.button)return;
      e.preventDefault();
      tabs.forEach(function(x){var on=x===t;x.classList.toggle('on',on);
        if(on)x.setAttribute('aria-current','true');else x.removeAttribute('aria-current');});
      panels.forEach(function(p){p.hidden=p.dataset.panel!==t.dataset.tab;});
      try{history.replaceState(null,'',t.href);}catch(x){}
    });
  })();
  </script>`;

/**
 * Previous / Next.
 *
 * One extra row is fetched and its existence is "is there a next page". A search or a
 * filter is only counted when there is one, see pagesOf().
 */
function pager(name, sort, q, pageNo, pages, hasNext, payOnly, platKey) {
  const path = `/hunter/${encodeURIComponent(name)}`;
  const tail = (q ? `&q=${encodeURIComponent(q)}` : '') + (payOnly ? '&pays=1' : '')
    + (platKey ? `&pl=${platKey}` : '');
  return numberedPager({
    pageNo,
    pages,
    hasNext,
    href: (p) => `${path}?sort=${sort}&page=${p}${tail}#tabs`,
    action: path,
    hidden: { sort, q, ...(payOnly ? { pays: '1' } : {}), ...(platKey ? { pl: platKey } : {}) },
  });
}


/* ------------------------------------------------------------------ goals */

const DATE = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });
const day = (ms) => (ms ? DATE.format(new Date(Number(ms))) : '');

/**
 * One goal, as a row: how far through on the cap, then what it is, a bar, and the
 * numbers. The four things PrimalxFear's own card had are all still here: start,
 * current, goal, and how long is left.
 *
 * TWO BARS WHEN THERE IS A DATE, AND THEY MEAN DIFFERENT THINGS. The thick one is how
 * far through the goal they are and the thin one is how far through the TIME they
 * are. The gap between those two is the whole story.
 */
function goalCard(g, m) {
  const s = goalStatus(g, m);
  if (!s.title) return '';
  const cap =
    s.state === 'reached' ? 'Done' : s.state === 'missed' ? 'Missed' : `${Math.floor(s.percent)}%`;
  const now = s.state === 'missed' ? 'ended on' : 'now';
  // The shared formatter leaves the sign off a percentage, for the bot's columns.
  const fig = (v) => `${goalFmt(g.kind, v)}${g.kind === 'completion' ? '%' : ''}`.replace('%%', '%');

  const left =
    s.state === 'reached'
      ? `Started at <b>${fig(s.start)}</b>`
      : `Started at <b>${fig(s.start)}</b>, ${now} <b>${fig(s.current)}</b>`;

  let right;
  if (s.state === 'reached') {
    right = s.reachedAt ? `Got there on <b>${day(s.reachedAt)}</b>` : 'Got there';
  } else if (s.state === 'missed') {
    right = `Ran out of time on <b>${day(s.deadline)}</b>`;
  } else {
    const per =
      s.neededPerDay !== null
        ? `, needs ${esc(goalRateAmount(g.kind, s.neededPerDay))} a day`
        : s.actualPerDay !== null && s.actualPerDay > 0
          ? `, ${esc(goalRateAmount(g.kind, s.actualPerDay))} a day lately`
          : '';
    right = `<b>${esc(goalAmount(g.kind, s.remaining))}</b> to go${per}`;
  }

  const time =
    s.state === 'active' && s.deadline
      ? `<span class="gtime"><i style="width:${(s.timeRatio * 100).toFixed(1)}%"></i></span>
         <p><span><b>${n(s.daysLeft)}</b> day${s.daysLeft === 1 ? '' : 's'} left, by ${day(
           s.deadline,
         )}</span>${
           s.pace === 'on'
             ? '<span class="gok">On pace</span>'
             : s.pace === 'behind'
               ? '<span class="gbad">Behind</span>'
               : ''
         }</p>`
      : '';

  const w = s.state === 'reached' ? 100 : clamp(s.percent);
  return `<li class="gl1 ${s.state}"><div class="cap"><span>${cap}</span></div><div class="bx"><div>
      <h3>${esc(s.title).replace('.00%', '%')}</h3>
      <span class="pb ${s.state === 'reached' ? 'ok' : 'goal'}"><i style="width:${w.toFixed(1)}%"></i></span>
      <p><span>${left}</span><span>${right}</span></p>
      ${time}</div></div></li>`;
}

/**
 * Running goals first, then the finished ones, newest first and capped so a long
 * history does not bury the ones still going.
 *
 * ALWAYS A TAB, EVEN EMPTY. The empty state is where the command gets taught, and the
 * person looking at it has just gone looking for the thing.
 */
function goalsPanel(rows, m) {
  const withState = rows.map((g) => ({ g, state: goalStatus(g, m).state }));
  const running = withState.filter((x) => x.state === 'active');
  const finished = withState.filter((x) => x.state !== 'active').slice(0, MAX_FINISHED_SHOWN);
  const who = esc(m.psn_online_id);

  return {
    count: running.length,
    body: rows.length
      ? `<ul class="gls">${[...running, ...finished].map(({ g }) => goalCard(g, m)).join('')}</ul>
         <p class="pnote">Set one with <code>/goal</code> in Discord.</p>`
      : `<p class="pnote teach">${who} has no goals yet. Set one with <code>/goal</code> in Discord:
           200,000 points by the end of the month, 80% completion by New Year, a 500th platinum.</p>`,
  };
}

const TABS = ['games', 'rivals', 'goals', 'next', 'points'];
const VS_TABS = ['ahead', 'behind', 'theirs'];

/** For the page when a name is wrong: enough of everybody to draw a row for the near ones. */
const EVERYBODY = `
  SELECT rank, psn_online_id, country, avatar_url, points, supporter_months
    FROM members WHERE rank IS NOT NULL ORDER BY rank`;

export async function onRequestGet({ params, env, request }) {
  const name = decodeURIComponent(params.name || '');
  const url = new URL(request.url);

  const sort = SORTS[url.searchParams.get('sort')] ? url.searchParams.get('sort') : DEFAULT_SORT;
  const pageNo = Math.max(1, Math.floor(Number(url.searchParams.get('page')) || 1));
  // 60 characters is longer than any game anybody is looking for, and it caps
  // what a bored person can put into a LIKE pattern.
  const q = String(url.searchParams.get('q') || '').trim().slice(0, 60);
  /**
   * SHOWN BY DEFAULT HERE, unlike the index. This is somebody's own library,
   * and silently hiding two thirds of it is how a feature gets reported as a
   * missing game. The pill is there for anybody who wants only what scored.
   */
  const payOnly = url.searchParams.get('pays') === '1';

  /**
   * `pl` is the TABLE's platform, and `plat` stays the dice's.
   *
   * Two separate controls on one page, so two parameters. Sharing one would
   * mean dealing yourself a PS3 card silently emptied the library underneath
   * it, which is the sort of thing that gets reported as a missing game.
   */
  const listPlatKey = PLATFORMS[url.searchParams.get('pl')] ? url.searchParams.get('pl') : null;
  const listPlat = listPlatKey ? PLATFORMS[listPlatKey].match : null;
  const rolling = url.searchParams.has('roll');

  // PSN online ids top out at sixteen characters. Forty is generous and still
  // caps what an idle person can put through a lookup.
  const vsName = String(url.searchParams.get('vs') || '').trim().slice(0, 40);
  // The long version of a comparison. Costs no extra rows read, so it is a
  // display switch rather than a second, heavier feature.
  const vsAll = url.searchParams.has('all');
  const vsTab = VS_TABS.includes(url.searchParams.get('show')) ? url.searchParams.get('show') : 'ahead';
  const tab = TABS.includes(url.searchParams.get('tab')) ? url.searchParams.get('tab') : 'games';

  /**
   * Which platform this deal is narrowed to, or null for all of them.
   *
   * A key from the whitelist and nothing else. An unknown value is treated as
   * no filter rather than as an error: somebody editing the URL by hand should
   * get a normal deal, not a broken page.
   */
  const platKey = PLATFORMS[url.searchParams.get('plat')] ? url.searchParams.get('plat') : null;
  const plat = platKey ? PLATFORMS[platKey].match : null;

  const m = await env.DB.prepare(MEMBER).bind(name).first();
  if (!m) {
    /* Whoever they probably meant. A nicety, so a failed read just leaves it out. */
    const board = await env.DB.prepare(EVERYBODY).all().then((r) => r?.results ?? []).catch(() => []);
    const close = matchNames(name, board.map((r) => r.psn_online_id), true)
      .slice(0, 3)
      .map((id) => board.find((r) => r.psn_online_id === id));
    return html(
      page({
        title: 'Not found \u00b7 Platinum Intel',
        alive: true,
        body: lost({
          title: 'Not on the board',
          note: `No hunter called <b>${esc(name)}</b> is on the board.`,
          join: true,
          extra: close.length
            ? `<div class="maybe"><h2>Did you mean</h2><div class="tablewrap slants lead"><table role="table" aria-label="Did you mean"><tbody role="rowgroup">${close
                .map((r) => topRow(r, board.length))
                .join('')}</tbody></table></div></div>`
            : '',
        }),
      }),
      { status: 404, maxAge: 60 },
    );
  }

  const totalRow = await env.DB.prepare(TOTAL).first();
  const total = Number(totalRow?.c) || 0;
  // A comparison is not one hunter's page, so it does not wear one hunter's picture.
  const card = vsName
    ? undefined
    : await linkCard(env, `hunter:${m.psn_account_id}`, `hunter/${encodeURIComponent(m.psn_online_id)}`);

  /**
   * Wrapped, because a decoration must never be able to take the page down.
   * No names means a plain text box, which is exactly what there was before.
   */
  const { results: allNames = [] } = await env.DB.prepare(NAMES)
    .all()
    .catch(() => ({ results: [] }));

  // Wrapped for the same reason: chips are decoration, the page is not.
  const ranksOf = (id) =>
    env.DB.prepare(CONSOLE_RANKS).bind(id).all().then((r) => r?.results ?? []).catch(() => []);
  const consoleRanks = await ranksOf(m.psn_account_id);

  /**
   * WHO TO COMPARE WITH. A plain form, so it works by typing with no script; the
   * script finishes the name in grey and lists who it could be. The hunter whose page this is is left out,
   * because comparing somebody with themselves is refused a moment later anyway.
   */
  const others = allNames.filter((r) => r.psn_online_id !== m.psn_online_id);
  const otherNames = others.map((r) => r.psn_online_id);
  const vsBox = (words) => `<form class="gcmp pcmp" method="get" action="/hunter/${encodeURIComponent(
    m.psn_online_id,
  )}">
      <input type="text" id="vsname" name="vs" required maxlength="40" placeholder="${words}"
             aria-label="Compare with another hunter" autocomplete="off" autocapitalize="off"
             spellcheck="false" enterkeyhint="go">
      <button type="submit" class="cut"><span>VS</span></button>
    </form>${
      others.length
        ? `<script>(function(){${FILL_IN_JS}
    ${MATCH_NAMES_JS}
    ${PICK_JS}
    var people=${JSON.stringify(
      others.map((r) => [r.psn_online_id, r.rank ? ordinal(r.rank) : '']),
    ).replace(/</g, '\\u003c')},q=document.getElementById('vsname');
    fillIn(q,function(){return people.map(function(p){return p[0];});});pickFrom(q,people);})();</script>`
        : ''
    }`;

  /**
   * THE COMPARISON IS ITS OWN PAGE, so nothing below it is read for one.
   *
   * THREE THINGS CAN GO WRONG and each of them says so in a sentence on the profile
   * rather than 404ing: the name is nobody, the name is this hunter, or the name is
   * somebody with no library.
   */
  let vsMiss = '';
  if (vsName) {
    /**
     * As typed first, then the nearest name on the board. jfl_leon is JFL__Leon and
     * "leon" is too. This hunter is not in the running, so half of their own name does
     * not come back as "that is the same hunter".
     */
    let them = await env.DB.prepare(VS_MEMBER).bind(vsName).first();
    if (!them) {
      const [close] = matchNames(vsName, otherNames, true);
      if (close) them = await env.DB.prepare(VS_MEMBER).bind(close).first();
      else if (matchNames(vsName, [m.psn_online_id], true).length) them = m;
    }
    if (!them) {
      vsMiss = `No hunter called <b>${esc(vsName)}</b> is on the board.`;
    } else if (them.psn_account_id === m.psn_account_id) {
      vsMiss = 'That is the same hunter. Pick somebody else to compare against.';
    } else {
      const rows = (sql, ...ids) =>
        env.DB.prepare(sql).bind(...ids, VS_ALL + 1).all().then((r) => r?.results ?? []);
      const [ahead, behind, theirs, other] = await Promise.all([
        rows(VS_AHEAD, them.psn_account_id, m.psn_account_id),
        rows(VS_AHEAD, m.psn_account_id, them.psn_account_id),
        rows(VS_THEIRS, them.psn_account_id, m.psn_account_id),
        ranksOf(them.psn_account_id),
      ]);
      const link = (over) =>
        `/hunter/${encodeURIComponent(m.psn_online_id)}?${new URLSearchParams({
          vs: them.psn_online_id, ...over,
        })}`;
      return html(
        page({
          title: `${m.psn_online_id} vs ${them.psn_online_id} \u00b7 Platinum Intel`,
          description: `${m.psn_online_id} against ${them.psn_online_id} on Platinum Intel, game by game.`,
          alive: true,
          body: versusPage({
            me: m, them, mine: consoleRanks, other, total, ahead, behind, theirs, tab: vsTab, all: vsAll, link,
            box: vsBox('Someone else'),
          }),
        }),
      );
    }
  }

  const projects = Number(m.projects) || 0;
  // Page count is known when browsing, because members.projects is stored. That is
  // their whole library, so a search or a filter is counted below, see pagesOf().
  const narrowed = Boolean(q || payOnly || listPlat);
  let pages = narrowed ? null : Math.max(1, Math.ceil(projects / PER_PAGE));
  const shownPage = pages ? Math.min(pageNo, pages) : pageNo;
  const offset = (shownPage - 1) * PER_PAGE;

  // One extra row, purely so Next knows whether it exists.
  // Bound in the order the fragments appear in the query.
  const filters = [m.psn_account_id, ...(q ? titleContains(q) : []), ...(listPlat ? [listPlat] : [])];
  const args = [...filters, PER_PAGE + 1, offset];

  /**
   * IS THERE ANYTHING TO HIDE. Martin pressed the button on his own page and nothing
   * happened, because all 315 of his games pay. A button that cannot do anything reads
   * as broken, so it is only drawn for a library with a 0 point game in it, or while it
   * is switched on. Stops at the first one it finds. If the question fails, show it.
   */
  const hasZero = payOnly || Boolean(await (async () =>
    env.DB.prepare(ANY_ZERO).bind(m.psn_account_id).first())().catch(() => true));

  const { results: fetched = [] } = await env.DB.prepare(gamesSql(SORTS[sort].sql, !!q, payOnly, listPlat))
    .bind(...args)
    .all();

  const hasNext = fetched.length > PER_PAGE;
  const games = fetched.slice(0, PER_PAGE);
  if (narrowed) {
    pages = await pagesOf(env, gamesCountSql(!!q, payOnly, listPlat), filters,
      { pageNo: shownPage, hasNext, perPage: PER_PAGE });
  }

  /**
   * THE STOPWATCH. Martin: "if i look at MY GAMES there is no icon so very misleading".
   * Its own query, like the games list, so a database without migration 048 loses the
   * column and not the page.
   */
  const { results: timeRows = [] } = games.length
    ? await env.DB.prepare(timesSql(games.length))
        .bind(...games.map((g) => g.np_comm_id))
        .all()
        .catch(() => ({ results: [] }))
    : { results: [] };
  const times = timeRows.length ? new Map(timeRows.map((r) => [r.np_comm_id, r])) : null;

  /**
   * ...and what the search found that is NOT theirs. Only while searching, and
   * wrapped: a suggestion list is the last thing on the page that should be
   * able to take the page down with it.
   */
  const { results: missingRows = [] } = q
    ? await env.DB.prepare(MISSING)
        .bind(...titleContains(q), m.psn_account_id, MISSING_ROWS + 1)
        .all()
        .catch(() => ({ results: [] }))
    : { results: [] };
  const missing = missingRows.slice(0, MISSING_ROWS);
  const missingMore = missingRows.length > MISSING_ROWS;

  /**
   * Wrapped, because `on_stream` arrives in migration 024. One un-run migration
   * costs the purple, never the page.
   */
  const { results: liveRows = [] } = await env.DB.prepare(ON_STREAM)
    .bind(m.psn_account_id)
    .all()
    .catch(() => ({ results: [] }));

  const onStream = new Map(liveRows.map((r) => [r.np_comm_id, Number(r.live) || 0]));

  /**
   * EVERYTHING ABOVE THE TABLE LOADS ON EVERY PAGE, and a search too.
   *
   * History, rivals, goals and the list used to ride page 1 only, on the
   * reasoning that page 6 is somebody reading the table. But the blocks
   * themselves still drew, empty: page 2 said "Rivals 0 of 5" and "Playing
   * next 0" about somebody with rivals and a list, and Goals and the
   * From-trophies split simply vanished. Shinlight, 22 September: "All data
   * related to the new functionality is missing when you navigate to the second
   * page". A header that changes with the page number reads as broken data.
   * The page is edge-cached for five minutes, so the few extra rows cost nothing.
   */
  const { results: updates = [] } =
    await env.DB.prepare(UPDATES).bind(m.psn_account_id, HISTORY).all();

  const { moves, recent } = history(updates, m.reported_points ?? m.points);

  /**
   * Rivals, on every page (see above).
   *
   * parseRivals never throws. A column mangled by an older build renders as no
   * rivals at all, which is the correct failure: a decoration on a page must
   * not be able to take the page down.
   */
  const rivalIds = parseRivals(m.rivals);
  const { results: rivals = [] } = rivalIds.length
    ? await env.DB.prepare(rivalsSql(rivalIds.length)).bind(...rivalIds).all()
    : { results: [] };

  /**
   * Goals, on every page. Wrapped, because the table arrives in migration 037:
   * no table means `null`, which hides the block rather than claiming somebody
   * has no goals, and never costs the page.
   */
  const goalRows = await env.DB.prepare(GOALS)
    .bind(m.psn_account_id)
    .all()
    .then((r) => r.results ?? [])
    .catch(() => null);

  /**
   * The list of what they mean to play next, on every page.
   *
   * Wrapped, because the table arrives in migration 030. An empty list is a
   * panel that teaches the command; a thrown query is no hunter page at all.
   */
  const { results: wishes = [] } = await env.DB.prepare(WISHLIST)
    .bind(m.psn_account_id)
    .all()
    .catch(() => ({ results: [] }));

  // Only when asked. Nobody pays for the dice unless somebody rolls them.
  const [backlogPicks, wildPicks] = rolling
    ? await Promise.all([
        env.DB.prepare(rollBacklogSql(plat))
          .bind(...(plat
            ? [m.psn_account_id, plat, BACKLOG_PICKS]
            : [m.psn_account_id, BACKLOG_PICKS]))
          .all()
          .then((r) => r.results ?? []),
        wildcards(env, m.psn_account_id, WILDCARD_PICKS, plat),
      ])
    : [[], []];

  const country = flag(m.country);

  /** Every link on the games list keeps the sort, the search and the filter. */
  const gamesHref = (over = {}) => {
    const o = { sort, q, pays: payOnly ? '1' : null, pl: listPlatKey, ...over };
    const bits = [`sort=${o.sort}`];
    if (o.q) bits.push(`q=${encodeURIComponent(o.q)}`);
    if (o.pays) bits.push(`pays=${o.pays}`);
    if (o.pl) bits.push(`pl=${o.pl}`);
    return `/hunter/${encodeURIComponent(m.psn_online_id)}?${bits.join('&')}`;
  };

  const opt = (on, href, words, extra = '') =>
    `<a class="gopt${extra}${on ? ' on' : ''}" href="${esc(href)}#tabs"${
      on ? ' aria-current="true"' : ''
    }><span>${words}</span></a>`;

  const consoles = [[null, 'All'], ...Object.entries(PLATFORMS).map(([k, p]) => [k, p.label])]
    .map(([k, label]) => opt(k === listPlatKey, gamesHref({ pl: k }), label))
    .join('');

  // Hiding the 0 point games is not a sort, so it stands a little apart: those rearrange the
  // library and this one changes what is in it.
  const sorts =
    Object.entries(SORTS)
      .map(([key, x]) => opt(key === sort, gamesHref({ sort: key }), esc(x.label)))
      .join('') +
    (hasZero ? opt(payOnly, gamesHref({ pays: payOnly ? null : '1' }), 'Hide 0 point games', ' filter apart') : '');

  const gamesPanel = `
    <div class="gstrip pbar2"><nav class="ggrp pcon" aria-label="Console">${consoles}</nav>
      <form class="gcmp plook" method="get" action="/hunter/${encodeURIComponent(
        m.psn_online_id,
      )}#tabs" role="search">
        <input type="search" name="q" value="${esc(q)}" placeholder="Search these games"
               aria-label="Search this library" maxlength="60" enterkeyhint="search">
        <input type="hidden" name="sort" value="${esc(sort)}">
        ${payOnly ? '<input type="hidden" name="pays" value="1">' : ''}
        ${listPlatKey ? `<input type="hidden" name="pl" value="${listPlatKey}">` : ''}
        <button type="submit" class="cut"><span>Find</span></button>
      </form></div>
    <div class="gstrip"><nav class="ggrp psort" aria-label="Sort by">${sorts}</nav>${VIEW_SWITCH}</div>
    ${
      q
        ? `<p class="gfound psaid">Showing games matching <b>${esc(q)}</b>.
             <a href="${esc(gamesHref({ q: '' }))}#tabs">Clear</a></p>`
        : ''
    }
    ${
      games.length
        ? `<div class="lib"><div class="ghead${times ? ' timed' : ''}" aria-hidden="true"><span></span><span>Game</span><span
              class="wide">Trophies</span><span>Progress</span><span class="fin"></span>${
                times ? '<span class="tm">Time</span>' : ''
              }<span>Points</span></div>
           <ul class="games2${times ? ' timed' : ''}">${games
             .map((g) =>
               gameRow(g, m.psn_online_id, m.completion, onStream.get(g.np_comm_id) ?? 0, times),
             )
             .join('')}</ul></div>
           <div class="gfoot"><span></span>${pager(
             m.psn_online_id, sort, q, shownPage, pages, hasNext, payOnly, listPlatKey,
           )}</div>`
        : `<p class="gnone">${
            q ? `No games matching <b>${esc(q)}</b> in this library.` : 'No games on this page.'
          }</p>`
    }
    ${
      /**
       * WHAT THE SEARCH FOUND THAT IS NOT THEIRS. Under the results rather than mixed
       * into them: every row above is a fact about this hunter, and these are not.
       */
      missing.length
        ? `<section class="mlist"><h2 class="gh2">Not in this library</h2>
             <ul class="games2">${missing.map((g) => missingRow(g)).join('')}</ul>
             ${missingMore ? '<p class="pnote">There are more. Narrow the search to see them.</p>' : ''}
           </section>`
        : ''
    }`;

  /**
   * The rivals, and the hunter among them.
   *
   * SORTED BY RANK, NEVER BY GAP. Sorting by the gap would reshuffle the list every
   * time anybody played, and the use of it is glancing and knowing where people sit.
   *
   * EVERY GAP IS MEASURED FROM THE HUNTER WHOSE PAGE THIS IS, not from whoever is
   * reading. The site has no idea who is looking.
   */
  const mine = Number(m.points) || 0;
  const rivalRows = [...rivals, m]
    .filter((r) => r && r.rank)
    .sort((a, b) => a.rank - b.rank)
    .map((r) => {
      const isMe = r.psn_account_id === m.psn_account_id;
      const gap = (Number(r.points) || 0) - mine;
      const tail = isMe
        ? ''
        : gap === 0
          ? 'Level'
          : `${n(Math.abs(gap))} <small>${gap > 0 ? 'ahead' : 'behind'}</small>`;
      return `<li class="owner${isMe ? ' me' : ''}" style="--c:${TIER[tierFor(r.rank, total)].color}">
        <span class="cap"><span>${ordinal(r.rank)}</span></span>
        <span class="whom">${
          r.avatar_url
            ? `<img class="av" src="${esc(secureUrl(r.avatar_url))}" alt="" loading="lazy" width="44" height="44">`
            : '<span class="av"></span>'
        }<a class="who" href="/hunter/${encodeURIComponent(r.psn_online_id)}">${esc(
          r.psn_online_id,
        )}</a>${supporterStar(r.supporter_months)}</span>
        <span class="pts">${n(r.points)}</span>
        <span class="gap${gap > 0 ? ' up' : ''}">${tail}</span></li>`;
    })
    .join('');

  // EVERY EMPTY TAB TEACHES ITS COMMAND. Martin, having watched people use the site:
  // "most people dont know about rivals since its not on there unless you set it".
  const rivalsPanel = rivals.length
    ? `<ul class="owners">${rivalRows}</ul>
       <p class="pnote">Up to ${MAX_RIVALS}. Pick yours with <code>/rivals</code> in Discord.</p>`
    : `<p class="pnote teach">${esc(m.psn_online_id)} has no rivals yet. Add up to ${MAX_RIVALS}
         with <code>/rivals add</code> in Discord and they show here with how far ahead or behind
         each one is.</p>`;

  const nextPanel = wishes.length
    ? `<ul class="games2">${wishes.map((g) => wishCard(g, m.psn_online_id)).join('')}</ul>
       <p class="pnote flush">Add to yours with <code>/wishlist</code> in Discord.</p>`
    : `<p class="pnote teach">Nothing lined up yet. Add games with <code>/wishlist add</code> in
         Discord and each one shows what it pays on this board and how many of us have
         finished it.</p>`;

  /**
   * "EVERYONE ELSE" IS NAMED CAREFULLY. `points_drift` is every re-pricing of trophies
   * already held: other people starting and finishing the same games, plus the monthly
   * worldwide rarity. The completion figure is almost always nothing, so it only gets
   * a box or a column when it is something, and then the boxes still add up.
   */
  const anyCompletion = moves.some((x) => Math.round(x.completion) !== 0);
  const box = (v, words) => `<div><span>${delta(v, 'big')}${words}</span></div>`;
  const moveRow = (x) => `<li class="owner"><span class="cap"><span>${esc(
    new Date(x.at).toLocaleDateString('en-GB', {
      day: 'numeric', month: 'short', timeZone: 'Europe/London',
      ...(Date.now() - x.at > 300 * DAY_MS ? { year: '2-digit' } : {}),
    }),
  )}</span></span>${delta(x.all, 'chg')}${delta(x.earned, 'n2')}${
    anyCompletion ? delta(x.completion, 'n2') : ''
  }${delta(x.others, 'n2')}<span class="pts">${n(Math.round(x.after))}</span></li>`;
  const MOVES_SHOWN = 20;

  const pointsPanel = moves.length
    ? `<h2 class="gh2">Last ${RECENT_DAYS} days</h2>
       <div class="p30">${box(recent.all, 'overall')}${box(recent.earned, 'their trophies')}${
         Math.round(recent.completion) !== 0 ? box(recent.completion, 'their completion') : ''
       }${box(recent.others, 'everyone else')}</div>
       <h2 class="gh2">Every update</h2>
       <div class="upd${anyCompletion ? ' five' : ''}"><div class="ownhead" aria-hidden="true"><span></span><span>Change</span><span>Trophies</span>${
         anyCompletion ? '<span>Completion</span>' : ''
       }<span>Everyone else</span><span>Points</span></div>
       <ul class="owners">${moves.slice(0, MOVES_SHOWN).map(moveRow).join('')}</ul>${
         moves.length > MOVES_SHOWN
           ? `<details class="older"><summary class="vmore"><span>Show the older ones</span></summary>
              <ul class="owners">${moves.slice(MOVES_SHOWN).map(moveRow).join('')}</ul></details>`
           : ''
       }</div>`
    : '<p class="pnote teach">Nothing to show until the second update.</p>';

  // No goals table means no tab, rather than claiming somebody has none.
  const goals = goalRows === null ? null : goalsPanel(goalRows, m);

  const panels = [
    ['games', 'Games', null, gamesPanel, ''],
    ['rivals', 'Rivals', rivals.length, rivalsPanel, 'riv'],
    goals && ['goals', 'Goals', goals.count, goals.body, ''],
    ['next', 'Playing next', wishes.length, nextPanel, 'gcovers nxt'],
    ['points', 'Points', null, pointsPanel, ''],
  ].filter(Boolean);
  const here = panels.some(([k]) => k === tab) ? tab : 'games';

  /** Where they sit on each console, newest first, in the metal they hold there. */
  const ranks = BOARDS.filter((b) => b.console)
    .map((b) => {
      const r = consoleRanks.find((x) => x.console === b.label);
      if (!r?.rank) return '';
      const { name: metal, color } = TIER[tierFor(r.rank, r.total)];
      const words = `${b.label} ${metal}, ${ordinal(r.rank)} of ${n(r.total)}`;
      return `<a href="${b.href}" style="--c:${color}" title="${esc(words)}" aria-label="${esc(
        words,
      )}"><span>${ordinal(r.rank)}<small>${esc(b.label)}</small></span></a>`;
    })
    .join('');
  const overall = TIER[tierFor(m.rank, total)];

  /**
   * The dice.
   *
   * The link carries a throwaway number so the browser treats every click as a
   * new address. The response is no-store as well, but a browser that has just
   * been handed the identical URL will happily not ask at all, and "click again
   * for the same three games" is the one behaviour this feature cannot have.
   */
  const rollHref = `/hunter/${encodeURIComponent(m.psn_online_id)}?roll=${Date.now() % 100000}${
    platKey ? `&plat=${platKey}` : ''
  }#tabs`;

  /**
   * A chip per platform, each one its own deal.
   *
   * Every chip carries a fresh roll value, because changing the platform IS a
   * new deal: leaving the old one on screen under a different filter would show
   * five games that do not match the chip now lit.
   */
  const platHref = (key) =>
    `/hunter/${encodeURIComponent(m.psn_online_id)}?roll=${(Date.now() + 1) % 100000}${
      key ? `&plat=${key}` : ''
    }#tabs`;

  const platChips =
    `<nav class="ggrp" aria-label="Deal from">` +
    `<a class="gopt${platKey ? '' : ' on'}" href="${esc(platHref(null))}"><span>All</span></a>` +
    Object.entries(PLATFORMS)
      .map(
        ([key, p]) =>
          `<a class="gopt${key === platKey ? ' on' : ''}" href="${esc(platHref(key))}"><span>${esc(
            p.label,
          )}</span></a>`,
      )
      .join('') +
    `</nav>`;

  /**
   * "THEIR backlog", never "yours".
   *
   * The site has no idea who is reading it — there is no login until Phase 4 —
   * so a roll on somebody else's page draws from THEIR library, which is
   * correct behaviour said wrongly: "From your backlog" on Leon's page was a
   * flat lie to anybody who was not Leon. Naming the hunter is true on every
   * page including your own, and costs nothing.
   */
  const whose = esc(m.psn_online_id);

  /**
   * ONE DECK, NOT TWO LISTS.
   *
   * The backlog picks and the wildcards used to be two labelled lists stacked
   * on top of each other. Dealt, they have to be a single row or it stops being
   * one gesture and becomes two smaller ones. Which pool a card came from is
   * still said, on the card, where it belongs: the chip reads Backlog or
   * Wildcard and the accent follows it.
   *
   * --last is what lets every card fly in from the same place. A card is
   * translated relative to its OWN box, so a fixed offset would start all five
   * the same distance right of their own slot and slide them in parallel;
   * (last - i) columns of travel starts them all at the last slot instead,
   * which is what being dealt from one hand looks like.
   */
  const picks = [
    ...backlogPicks.map((g) => ({ g, mine: true })),
    ...wildPicks.map((g) => ({ g, mine: false })),
  ];

  const rollBlock = rolling
    ? `<section class="deal">
         <div class="gstrip dhead"><h2 class="gh2">What should <span>${whose}</span> play?</h2>${platChips}</div>
         ${
           picks.length
             ? `<ul class="deck" style="--last:${picks.length - 1}">${picks
                 .map(({ g, mine }, i) =>
                   dealCard(g, {
                     mine,
                     who: mine ? m.psn_online_id : '',
                     completion: m.completion,
                     i,
                   }),
                 )
                 .join('')}</ul>`
             : platKey
               ? `<p class="gfound psaid">Nothing on <b>${esc(PLATFORMS[platKey].label)}</b> to deal.
                    ${whose} either has none left worth finishing there, or none at all.
                    <a href="${esc(platHref(null))}">Deal from everything</a></p>`
               : `<p class="gfound psaid">Nothing unfinished worth points, which is its own kind of answer.</p>`
         }
       </section>`
    : '';

  /**
   * The invitation. A deck rather than a die, so the button and the thing it
   * does are the same object.
   */
  const cardMark =
    '<span class="dmark" aria-hidden="true"><svg viewBox="0 0 24 24" fill="none">' +
    '<rect x="2.6" y="5.4" width="10.4" height="14.2" rx="2" stroke="currentColor" stroke-width="1.8"/>' +
    '<path d="M7.6 3.4h9.2a2.4 2.4 0 0 1 2.4 2.4v10.4" stroke="currentColor" stroke-width="1.8" ' +
    'stroke-linecap="round"/></svg></span>';

  const rollLink = `<a class="gopt pdeal" href="${esc(rollHref)}"><span>${cardMark}${
    rolling ? 'Deal again' : 'Deal the cards'
  }</span></a>`;

  const body = `
    <section class="phero">
      <div class="pface">${
        m.avatar_url
          ? `<img src="${esc(secureUrl(m.avatar_url))}" alt="" width="240" height="240">`
          : ''
      }</div>
      <div class="pwho">
        <h1>${country ? `${country} ` : ''}<span>${esc(m.psn_online_id)}</span>${supporterStar(
          m.supporter_months,
        )}</h1>
        ${
          /**
           * THE OVERALL PLACE SITS WITH THE OVERALL POINTS, away from the consoles.
           * Martin: "to keep it clear what the 190k points is for and what that 31st
           * rank is for".
           */
          ''
        }<div class="pscore"><p class="gbig">${n(m.points)}<small>points</small></p>
          <a class="pover" href="/leaderboard" style="--c:${overall.color}" title="${
            overall.name
          }, ${ordinal(m.rank)} of ${n(total)}"><span>${ordinal(m.rank)}<small>overall</small></span></a></div>
        <div class="pcups"><div class="gcupbar">${METALS.map(
          ([k, label], i) =>
            `<span class="gcup ${k}" title="${label}"><span>${trophyGlyph()}${n(
              [m.platinum, m.gold, m.silver, m.bronze][i],
            )}</span></span>`,
        ).join('')}</div><button type="button" class="gopt pme" id="pme" hidden><span></span></button></div>
      </div>
      <div class="ptwo"><div><b>${pct(m.completion)}</b><span>completion</span></div>
        <div><b>${n(m.completed)}<i>/${n(projects)}</i></b><span>games finished</span></div></div>
    </section>

    ${ranks ? `<nav class="pranks" aria-label="Places on the console boards">${ranks}</nav>` : ''}

    <div class="ptabset">
    <div class="gstrip ptabs" id="tabs"><nav class="ggrp" aria-label="On this page">${panels
      .map(
        ([key, label, count]) =>
          `<a class="gtab word${key === here ? ' on' : ''}" data-tab="${key}" href="/hunter/${encodeURIComponent(
            m.psn_online_id,
          )}?tab=${key}#tabs"${key === here ? ' aria-current="true"' : ''}><span>${label}${
            count === null ? '' : ` <em>${n(count)}</em>`
          }</span></a>`,
      )
      .join('')}</nav><div class="pright">${rollLink}${vsBox('Compare with')}</div></div>
    ${vsMiss ? `<p class="gfound psaid">${vsMiss}</p>` : ''}

    ${rollBlock}

    ${panels
      .map(
        ([key, , , inside, cls]) =>
          `<section${cls ? ` class="${cls}"` : ''} data-panel="${key}"${
            key === here ? '' : ' hidden'
          }>${inside}</section>`,
      )
      .join('\n    ')}
    </div>
    ${TAB_JS}${meJs(whoIs(m, total))}`;

  return html(
    page({
      title: `${m.psn_online_id} · Platinum Intel`,
      description: `${m.psn_online_id} is ${ordinal(m.rank)} of ${total} on Platinum Intel with ${n(m.points)} points.`,
      card,
      alive: true,
      body,
    }),
    // A ROLL IS NEVER CACHED. Five minutes in the edge cache would hand every
    // member the same three games and return the same three when they click
    // again, which is a list wearing a dice emoji.
    rolling ? { maxAge: 0 } : undefined,
  );
}
