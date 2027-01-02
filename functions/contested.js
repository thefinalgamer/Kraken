/**
 * What the server is collectively stuck on. GET /contested
 *
 * The only page on this site that is about the SERVER rather than about a person
 * or a game. The leaderboard says who is winning; the games list says what
 * exists; this says what everybody is currently banging their head against.
 *
 * THE DEFINITION IS NOT INVENTED HERE. `shared/contested.mjs` is canonical and
 * the Discord `/contested` command uses it. Every WHERE and the default ORDER BY
 * below are copied from it, and test/contested-page.test.mjs compares them: if
 * the two ever disagree, members get one answer in the channel and a different
 * one on the site, and both look wrong.
 *
 * THE RACE, redrawn 31 December. "Six of nine are stuck on Elden Ring" is a
 * statistic; "Leon is on 94% and Snolib is catching him" is a race, so every game
 * shows its top three as bars. Martin on the mock-up: "really visually pleasing".
 *
 * WHAT IS RUNNING OUT COMES FIRST. Martin again: "the most important thing is we
 * are showing things that have a time limit that's about to pass to the red
 * state". So those games have a section of their own above everything, which no
 * tab or sort can move them out of, and a game inside its last month turns red.
 */

import {
  page, html, esc, n, gameHref, closingState, closingLabel, isUrgent, secureUrl,
  numberedPager, pagesOf, DAY_MS, PLATFORMS, PLATFORM_SQL,
} from './_lib/page.js';
import { localMultiplier } from '../shared/scoring.mjs';
import { CONTESTED_MIN_OWNERS } from '../shared/contested.mjs';

/** Two across, so an even number. Each card also costs a lookup for its race. */
const PER_PAGE = 24;

/** How many hunters are drawn on a card. */
export const LANES = 3;

/**
 * The hunter furthest along who has not finished.
 *
 * `rank IS NOT NULL` matches every other list on the site: a member
 * mid-first-scan is not somebody you are racing yet.
 */
const BEST = `(SELECT MAX(mg.progress) FROM member_games mg
                 JOIN members m ON m.psn_account_id = mg.psn_account_id
                WHERE mg.np_comm_id = g.np_comm_id AND mg.progress < 100
                  AND m.rank IS NOT NULL)`;

/** Copied from shared/contested.mjs, whole. A test holds the two together. */
const CANON = `CASE WHEN g.closes_at IS NOT NULL THEN 0 ELSE 1 END,
            g.closes_at ASC,
            (g.local_started + 0.5) / (t.local_earned + 0.5) DESC,
            g.local_started DESC,
            g.max_points DESC`;

/**
 * A whitelist: the key from the URL picks a fragment and never reaches the SQL.
 *
 * Closest is the dear one, because it asks about every game rather than the
 * twenty-four on the page. MEASURED 31 December: 49,000 rows and a quarter of a
 * second, only when somebody picks it, and then cached for five minutes.
 */
const SORTS = {
  stuck: { label: 'Most stuck', sql: CANON },
  closest: { label: 'Closest', sql: `${BEST} DESC, ${CANON}` },
  points: { label: 'Points', sql: `t.points DESC, ${CANON}` },
};
const DEFAULT_SORT = 'stuck';

/** Which games are contested. The page and its page count share it, so they agree. */
const fromSql = (extra) => `FROM games g
    JOIN trophies t
      ON t.np_comm_id = g.np_comm_id AND t.type = 'platinum'
   WHERE g.local_started >= ?
     AND t.local_earned < g.local_started
     AND g.max_points > 0
     AND g.unobtainable = 0
     ${extra}`;

/**
 * `extra` narrows the canonical list and never loosens it. All three uses are
 * literals in this file.
 */
const listSql = (extra, order) => `
  SELECT g.np_comm_id, g.title, g.platform, g.icon_url,
         g.estimated, g.local_started, g.unobtainable, g.closes_at,
         t.local_earned AS platted_here,
         t.points       AS plat_points
    ${fromSql(extra)}
   ORDER BY ${order}
   LIMIT ? OFFSET ?`;

/**
 * The front of the race in each game.
 *
 * ONE QUERY FOR THE WHOLE PAGE, not one per card. `progress < 100` is what makes
 * somebody still in it: a member on 100% has finished, whatever the platinum row
 * says about them. Nobody on nought is drawn either, because an empty lane says
 * the same thing without naming them.
 */
export const racersSql = (count) => `
  SELECT np_comm_id, progress, psn_online_id, avatar_url FROM (
    SELECT mg.np_comm_id, mg.progress, m.psn_online_id, m.avatar_url,
           ROW_NUMBER() OVER (PARTITION BY mg.np_comm_id
                              ORDER BY mg.progress DESC, mg.points DESC, m.rank ASC) AS lane
      FROM member_games mg
      JOIN members m ON m.psn_account_id = mg.psn_account_id
     WHERE mg.np_comm_id IN (${Array.from({ length: count }, () => '?').join(',')})
       AND mg.progress > 0 AND mg.progress < 100
       AND m.rank IS NOT NULL)
   WHERE lane <= ${LANES}
   ORDER BY np_comm_id, lane`;

const pctOf = (r) => Math.max(0, Math.min(99, Math.floor(Number(r.progress) || 0)));
const hunterHref = (name) => `/hunter/${encodeURIComponent(name)}`;
const consoleTag = (g) => (g.platform ? `<span class="gtag">${esc(g.platform)}</span>` : '');
const cover = (g) =>
  g.icon_url
    ? `<img src="${esc(secureUrl(g.icon_url))}" alt="" loading="lazy" width="320" height="176">`
    : '';

export const lane = (r) =>
  r
    ? `<li><i style="width:${pctOf(r)}%"></i><a href="${hunterHref(r.psn_online_id)}">${esc(
        r.psn_online_id,
      )}</a><b>${pctOf(r)}%</b></li>`
    : '<li></li>';

/**
 * One game. A deadline puts a countdown on the cover; the last month turns the
 * whole card red. `big` is for the top of the page.
 */
function card(g, racers = [], big = false) {
  const owners = Number(g.local_started) || 0;
  const done = Number(g.platted_here) || 0;
  const mult = localMultiplier(done, owners);
  const closing = closingState(g) === 'closing';
  const urgent = closing && isUrgent(g.closes_at);
  const days = Math.max(1, Math.ceil((Number(g.closes_at) - Date.now()) / DAY_MS));

  /**
   * Two decimals, never rounded to a whole number unless it is one. 1.00 and
   * 1.40 are completely different situations, and this is the only figure on the
   * site that moves because of what OTHER people did.
   */
  const bonus = `&times;${mult.toFixed(2).replace(/\.00$/, mult >= 3 ? '' : '.00')}`;

  return `<li class="rcard${big ? ' big' : ''}${urgent ? ' urgent' : ''}">
    <div class="pic">${cover(g)}${
      closing
        ? `<span class="left${urgent ? ' hot' : ''}" title="${esc(
            closingLabel(g.closes_at),
          )}"><span>${n(days)} ${days === 1 ? 'day' : 'days'}</span></span>`
        : ''
    }</div>
    <div class="rbody">
      <div class="rhead">
        <div class="rname"><a class="rgame" href="${esc(gameHref(g.np_comm_id))}">${esc(g.title)}</a>
          <p>${consoleTag(g)}<span><b>${n(done)}</b>/${n(owners)} got it</span>${
            closing
              ? `<span class="rdate">Closes ${esc(
                  new Date(Number(g.closes_at)).toLocaleDateString('en-GB', {
                    day: 'numeric', month: 'short',
                    ...(days > 300 ? { year: 'numeric' } : {}),
                  }),
                )}</span>`
              : ''
          }</p></div>
        <p class="rworth" title="What the platinum pays">${
          Number(g.estimated) === 1 ? '<small class="est">est</small>' : ''
        }${n(g.plat_points)}<small class="bonus${mult >= 3 ? ' max' : ''}"
          title="Every trophy in this game is worth ${bonus} while people here are still stuck on it">${bonus} bonus</small></p>
      </div>
      <ol class="lanes">${Array.from({ length: LANES }, (_, i) => lane(racers[i])).join('')}</ol>
    </div>
  </li>`;
}

/** Nobody here has the platinum, and somebody very nearly does. */
const closeCard = (g, r) => `<li><a class="gocover" href="${esc(gameHref(g.np_comm_id))}">
    <span class="im">${cover(g)}<span class="left near"><span>${pctOf(r)}%</span></span></span>
    <span class="nm">${consoleTag(g)}<b>${esc(g.title)}</b></span></a>
    <a class="nearest" href="${hunterHref(r.psn_online_id)}">${
      r.avatar_url
        ? `<img class="av" src="${esc(secureUrl(r.avatar_url))}" alt="" loading="lazy" width="26" height="26">`
        : '<span class="av"></span>'
    }${esc(r.psn_online_id)}</a></li>`;

export async function onRequestGet({ env, request }) {
  const url = new URL(request.url);
  const pageNo = Math.max(1, Math.floor(Number(url.searchParams.get('page')) || 1));
  const sort = Object.hasOwn(SORTS, url.searchParams.get('sort') ?? '')
    ? url.searchParams.get('sort')
    : DEFAULT_SORT;
  const platKey = Object.hasOwn(PLATFORMS, url.searchParams.get('pl') ?? '')
    ? url.searchParams.get('pl')
    : null;

  const ask = (extra, order, ...rest) =>
    env.DB.prepare(listSql(extra, order)).bind(CONTESTED_MIN_OWNERS, ...rest).all();
  /** A section that fails costs itself, never the page. */
  const optional = (query) => query.then((r) => r.results ?? [], () => []);

  // The two sections at the top are for somebody arriving. Page nine is not.
  const front = pageNo === 1;

  // One more than shown, so the existence of that row IS "is there a next
  // page". How many there are is only asked when there is one, see pagesOf().
  const extra = `AND g.closes_at IS NULL ${platKey ? PLATFORM_SQL : ''}`;
  const filters = platKey ? [PLATFORMS[platKey].match] : [];
  const [{ results: fetched = [] }, closing, near] = await Promise.all([
    ask(
      extra,
      SORTS[sort].sql,
      ...filters,
      PER_PAGE + 1,
      (pageNo - 1) * PER_PAGE,
    ),
    front ? optional(ask('AND g.closes_at > ?', CANON, Date.now(), PER_PAGE, 0)) : [],
    front
      ? optional(ask('AND g.closes_at IS NULL AND t.local_earned = 0', SORTS.closest.sql, 4, 0))
      : [],
  ]);

  const hasNext = fetched.length > PER_PAGE;
  const games = fetched.slice(0, PER_PAGE);
  const pages = await pagesOf(env, `SELECT COUNT(*) AS c ${fromSql(extra)}`,
    [CONTESTED_MIN_OWNERS, ...filters], { pageNo, hasNext, perPage: PER_PAGE });

  const racers = new Map();
  const ids = [...new Set([...games, ...closing, ...near].map((g) => g.np_comm_id))];
  if (ids.length) {
    for (const r of await optional(env.DB.prepare(racersSql(ids.length)).bind(...ids).all())) {
      if (!racers.has(r.np_comm_id)) racers.set(r.np_comm_id, []);
      racers.get(r.np_comm_id).push(r);
    }
  }
  const inFront = near.filter((g) => racers.has(g.np_comm_id));

  /** Every link keeps the sort and the console, and lands back on the list. */
  const href = (over = {}) => {
    const o = { sort, pl: platKey, page: 1, ...over };
    const q = new URLSearchParams();
    if (o.sort !== DEFAULT_SORT) q.set('sort', o.sort);
    if (o.pl) q.set('pl', o.pl);
    if (o.page > 1) q.set('page', o.page);
    const s = q.toString();
    return `/contested${s ? `?${s}` : ''}#list`;
  };
  const box = (kind, on, to, label) =>
    `<a class="${kind}${on ? ' on' : ''}" href="${esc(to)}"${
      on ? ' aria-current="true"' : ''
    }><span>${esc(label)}</span></a>`;

  const consoles = [[null, 'All'], ...Object.entries(PLATFORMS).map(([k, p]) => [k, p.label])]
    .map(([key, label]) => box('gtab', key === platKey, href({ pl: key }), label))
    .join('');
  const sorts = Object.entries(SORTS)
    .map(([key, s]) => box('gopt', key === sort, href({ sort: key }), s.label))
    .join('');

  const body = `
    <section class="gtop rtop"><h1 class="gh1">Contested</h1></section>

    ${
      closing.length
        ? `<h2 class="gh2">Running out of time</h2>
           <ul class="race end">${closing
             // The soonest is always the big one. So is anything else in its last
             // month, because two emergencies are two emergencies.
             .map((g, i) => card(g, racers.get(g.np_comm_id), i === 0 || isUrgent(g.closes_at)))
             .join('')}</ul>`
        : ''
    }
    ${
      inFront.length
        ? `<h2 class="gh2">So close</h2>
           <ul class="gsoon">${inFront
             .map((g) => closeCard(g, racers.get(g.np_comm_id)[0]))
             .join('')}</ul>`
        : ''
    }

    <div class="gstrip" id="list">
      <nav class="ggrp" aria-label="Console">${consoles}</nav>
      <div class="gopts"><nav class="ggrp" aria-label="Sort by">${sorts}</nav></div>
    </div>

    ${
      games.length
        ? `<ul class="race">${games.map((g) => card(g, racers.get(g.np_comm_id))).join('')}</ul>`
        : `<p class="gnone">${
            pageNo > 1
              ? 'No games on this page.'
              : `Nothing${platKey ? ` on ${esc(PLATFORMS[platKey].label)}` : ''} is contested right now.`
          }</p>`
    }
    <div class="gfoot rfoot">${numberedPager({
      pageNo, pages, hasNext, href: (p) => href({ page: p }), action: '/contested',
      hidden: { ...(sort === DEFAULT_SORT ? {} : { sort }), ...(platKey ? { pl: platKey } : {}) },
    })}</div>`;

  return html(
    page({
      title: 'Contested \u00b7 Platinum Intel',
      here: 'contested',
      description:
        'What the Platinum Intel hunters are collectively stuck on, who is closest to ' +
        'cracking each one, and which ones are about to close for good.',
      alive: true,
      body,
    }),
    // Five minutes, like every other list. The underlying numbers only move
    // when the nightly rescore runs.
    { maxAge: 300 },
  );
}
