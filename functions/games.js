/**
 * The index. GET /games
 *
 * EVERY GAME ANYBODY HERE OWNS, which is roughly twenty-six thousand of them
 * and climbing every time somebody new runs a scan. This is the page that turns
 * "Games" in the header from grey text into a door, and it exists mostly to be
 * a way in to /game/<id> — a list nobody can reach is a list nobody has.
 *
 * NO COUNT(*), ANYWHERE. Counting twenty-six thousand rows to print "of 520"
 * reads twenty-six thousand rows, on every view, to produce a number that
 * changes twice a day. So the pager fetches one row more than it shows and the
 * existence of that row is the whole of "is there a next page" — the same trick
 * the hunter page uses while searching, applied here permanently.
 *
 * SEARCH IS THE EXPENSIVE ONE and it happens ON SUBMIT. A LIKE '%x%' cannot use
 * the title index, so a search reads the table. That is affordable once per
 * search and ruinous once per keystroke, which is why this is a form with a
 * button and not an input with a listener.
 */

import {
  page, html, esc, n, closingState, closingLabel, isUrgent, deadTitle, DAY_MS,
  secureUrl, numberedPager, pagesOf, trophyGlyph, PLATFORMS, PLATFORM_SQL,
} from './_lib/page.js';
import { titleMatchSql, titleContains } from '../shared/search.mjs';
import { gameHours, timeState } from '../shared/times.mjs';

const PER_PAGE = 50;

/**
 * `tab: false` works from a link and has no button. Closing soon has a row of
 * covers of its own at the top of the page, and "See all" on it lands here.
 * "Most trophies" went on 31 December: nobody could say what it was for.
 */
const SORTS = {
  owned: { label: 'Popular', sql: 'g.local_started DESC, g.max_points DESC, g.title ASC' },
  points: { label: 'Points', sql: 'g.max_points DESC, g.title ASC' },
  title: { label: 'A to Z', sql: 'g.title ASC' },
  /**
   * Deadlines first, everything without one after.
   *
   * SQLite sorts NULL before everything, so a plain `closes_at ASC` would open
   * on twenty-six thousand games that are not closing, followed eventually by
   * the few that are. The CASE puts the dated rows on top.
   */
  closing: {
    label: 'Closing soon',
    tab: false,
    sql: 'CASE WHEN g.closes_at IS NULL THEN 1 ELSE 0 END, g.closes_at ASC, g.title ASC',
  },
};

/**
 * OWNED HERE, not points.
 *
 * Opening on the most valuable games shows the same wall of thousand-trophy
 * shovelware every time, because that is what pays. Opening on what this server
 * actually plays makes the first screen recognisable — the games in the Discord
 * — and that is the difference between an index and a database dump.
 */
const DEFAULT_SORT = 'owned';

/**
 * `local_started > 0` is a floor, not a filter of convenience.
 *
 * The games table collects everything PSN mentions while scanning a library,
 * including titles nobody here has ever launched. Those are real rows and the
 * dice are allowed to reach them, but they have no business on page one of a
 * list called "what we play" — and they arrive with no icon and no owner, so
 * they render as a grey band with a name in it.
 */
/**
 * Games with no DLC, for somebody who does not want to buy anything to finish.
 *
 * NOT A STORED COLUMN. `idx_trophies_group` is partial and holds only trophies
 * that belong to a DLC pack, so asking it once per game is one short hop.
 * MEASURED 31 December on the live database: 74ms against 8ms without.
 */
const NO_DLC = `AND NOT EXISTS (SELECT 1 FROM trophies t
                      WHERE t.np_comm_id = g.np_comm_id
                        AND t.group_id IS NOT NULL AND t.group_id <> 'default')`;

/** Which games are on the list. The page and its page count share it, so they agree. */
const whereSql = (search, payOnly, plat, noDlc) => `WHERE g.local_started > 0
     ${payOnly ? 'AND g.max_points > 0' : ''}
     ${plat ? PLATFORM_SQL : ''}
     ${noDlc ? NO_DLC : ''}
     ${search ? `AND ${titleMatchSql('g.')}` : ''}`;

const countSql = (...filters) => `SELECT COUNT(*) AS c FROM games g ${whereSql(...filters)}`;

/**
 * `dead_trophies` is what tells a wholly-gone game from a partly-broken one.
 *
 * DERIVED, NOT STORED. A column would need a migration and could drift out of
 * step with the trophies it describes; this counts them, so it cannot. The
 * subquery reads `idx_trophies_dead`, which is PARTIAL: it holds only rows
 * where unobtainable = 1, so it walks dozens rather than a million.
 *
 * LEFT JOIN, so a game with nothing flagged still appears, with a null count.
 */
const listSql = (order, search, payOnly, plat, noDlc) => `
  SELECT g.np_comm_id, g.title, g.platform, g.icon_url, g.trophy_count,
         g.max_points, g.estimated, g.unobtainable, g.unobtainable_note,
         g.closes_at, g.local_started, d.dead AS dead_trophies
    FROM games g
    LEFT JOIN (SELECT np_comm_id, COUNT(*) AS dead
                 FROM trophies WHERE unobtainable = 1
                GROUP BY np_comm_id) d ON d.np_comm_id = g.np_comm_id
   ${whereSql(search, payOnly, plat, noDlc)}
   ORDER BY ${order}
   LIMIT ? OFFSET ?`;

/*
 * SEARCH NO LONGER NEEDS THE SPECIAL CHARACTERS TYPED. PrimalxFear, 14
 * November: "if you search Far Cry 6 you cannot find the game". The term and
 * the stored title now go through the same normaliser, so the (R) in
 * `Far Cry(R) 6` stops being something a member has to know about. The
 * fragment and its two arguments live in shared/search.mjs.
 */

/**
 * The next few deadlines, for the row of covers.
 *
 * A dozen are asked for and four are shown, because LEGO 2K Drive has a PS4 list
 * and a PS5 list and closing twice on the same day is one piece of news.
 */
const CLOSING = `
  SELECT np_comm_id, title, platform, icon_url, closes_at
    FROM games
   WHERE closes_at > ? AND unobtainable = 0 AND local_started > 0
   ORDER BY closes_at ASC
   LIMIT 12`;

/**
 * What the rows show beyond the games table: each cup, how many DLC packs, and
 * how many people here finished it.
 *
 * ONLY FOR THE FIFTY ON THE PAGE, by primary key, in two small queries. The
 * owners are counted exactly the way /game/<id> counts them, so 55/69 here is
 * 55/69 there.
 */
const cupsSql = (count) => `
  SELECT np_comm_id,
         SUM(type = 'platinum') AS p, SUM(type = 'gold') AS g,
         SUM(type = 'silver') AS s, SUM(type = 'bronze') AS b,
         COUNT(DISTINCT CASE WHEN group_id <> 'default' THEN group_id END) AS dlc
    FROM trophies
   WHERE np_comm_id IN (${Array(count).fill('?').join(',')})
   GROUP BY np_comm_id`;

const ownersSql = (count) => `
  SELECT mg.np_comm_id, COUNT(*) AS owned, SUM(mg.progress = 100) AS finished
    FROM member_games mg
    JOIN members m ON m.psn_account_id = mg.psn_account_id
   WHERE m.rank IS NOT NULL
     AND mg.np_comm_id IN (${Array(count).fill('?').join(',')})
   GROUP BY mg.np_comm_id`;

/** How long each game takes. Its own query, so the page survives a push before the migrate. */
export const timesSql = (count) => `
  SELECT np_comm_id, max_points, boost, time_hours, time_typed, time_idle
    FROM games WHERE np_comm_id IN (${Array(count).fill('?').join(',')})`;

/** A query that costs a detail, never the page, when it fails. */
const rowsOf = async (query) => {
  try {
    return (await query.all()).results ?? [];
  } catch {
    return [];
  }
};

const daysLeft = (at) => {
  const d = Math.max(1, Math.ceil((Number(at) - Date.now()) / DAY_MS));
  return `${n(d)} ${d === 1 ? 'day' : 'days'}`;
};

/**
 * What is wrong with a game, if anything: the class for its row and the chip on
 * it. GOLD WHEN SOME OF IT IS GONE, RED WHEN ALL OF IT IS. JFL__Leon's point was
 * that XDefiant and WWE 2K24 looked identical while one of them was entirely
 * dead, and Martin's was that it has to be as loud on a cover as it is in a row.
 *
 * The mod's reason rides along as a `title`. A phone cannot see that, which is
 * fine only because the game page prints it in full, one tap away.
 */
export function trouble(g) {
  const state = closingState(g);
  if (state === 'closing') {
    return {
      row: '',
      chip: `<span class="gchip${isUrgent(g.closes_at) ? ' hot' : ''}" title="${esc(
        closingLabel(g.closes_at),
      )}"><span>${daysLeft(g.closes_at)}</span></span>`,
    };
  }
  if (state !== 'dead') return { row: '', chip: '' };

  const dead = Number(g.dead_trophies || 0);
  const whole = Number(g.trophy_count) > 0 && dead >= Number(g.trophy_count);
  const words = whole
    ? 'Unobtainable'
    : `${dead ? n(dead) : 'Some'} unobtainable`;
  return {
    row: whole ? ' all' : ' some',
    chip: `<span class="gchip ${whole ? 'all' : 'some'}" title="${esc(
      deadTitle(g),
    )}"><span>${words}</span></span>`,
  };
}

const METALS = [['p', 'Platinum'], ['g', 'Gold'], ['s', 'Silver'], ['b', 'Bronze']];

export const consoleTag = (platform, dlc = 0) =>
  platform
    ? `<span class="gtag">${esc(platform)}${dlc ? `<i> &middot; ${n(dlc)} DLC</i>` : ''}</span>`
    : '';

/**
 * The stopwatch: a plus for a boosted game, a pause sign for an idle one, hollow
 * with a question mark when nobody has given us a time. Drawn and approved on
 * 1 January 2027, see claude/time-boost-look.md. The shapes are cut out of the
 * face rather than painted on it, so they are right on any row colour.
 */
const WATCH_TOP = 'M12 1h8v4h-2v3h-4V5h-2zM24.2 6.2l3.4 3.2-2.3 2.4-3.4-3.2z';
const WATCH_FACE = 'M16 7a12 12 0 1 0 0 24 12 12 0 0 0 0-24z';
const WATCH = {
  boost: `${WATCH_FACE}M14 12.5h4v4.5h4.5v4H18v4.5h-4V21H9.5v-4H14z`,
  idle: `${WATCH_FACE}M10.6 13.5h4v11h-4zM17.4 13.5h4v11h-4z`,
  popped: `${WATCH_FACE}M10.6 13.5h4v11h-4zM17.4 13.5h4v11h-4z`,
  'none yet': `${WATCH_FACE}m0 3.4a8.6 8.6 0 1 1 0 17.2 8.6 8.6 0 0 1 0-17.2z`,
};
const stopwatch = (state) =>
  `<svg width="36" height="36" viewBox="0 0 32 32" aria-hidden="true"><path fill="currentColor" fill-rule="evenodd" d="${
    WATCH_TOP}${WATCH[state]}"/>${
    state === 'none yet' ? '<text x="16" y="24.3" text-anchor="middle" fill="currentColor">?</text>' : ''
  }</svg>`;

/**
 * The Time cell. Empty for a game we know is quick, because there is nothing to say.
 *
 * `mine` is one hunter's row, on their own page. Somebody who auto popped the lot gets
 * the pause sign and the reason, because +1,900 there would promise points they have not
 * got. Popped some of it, and it says what they can still have.
 */
export function timeCell(t, mine = null) {
  let state = t ? timeState(t) : null;
  if (!state) return '<span class="tm"></span>';
  const popped = state === 'boost' && Number(mine?.unpaid) > 0;
  if (popped && !(Number(mine.boost) > 0)) state = 'popped';
  else if (popped) t = { ...t, boost: mine.boost };
  const words = {
    boost: () => {
      const hours = gameHours(t);
      return `<b>+${n(t.boost)}</b>${hours ? `<small>${n(Math.round(hours))} hours</small>` : ''}`;
    },
    idle: () => '<b>No boost</b><small>Idle game</small>',
    popped: () => '<b>No boost</b><small>Auto popped</small>',
    'none yet': () => '<b class="q">No time yet</b>',
  }[state]();
  return `<span class="tm ${state === 'boost' ? 'on' : 'off'}">${stopwatch(state)}<span>${words}</span></span>`;
}

/**
 * One game. The same markup is a slanted row or a cover, and which one is a
 * class on the page, so the switch asks the server for nothing.
 */
function gameRow(g, cups, own, times = null) {
  const { row, chip } = trouble(g);
  const dlc = cups ? Number(cups.dlc) || 0 : null;
  const owned = own ? Number(own.owned) || 0 : null;

  return `<li class="game${row}">
    <span class="cv">${
      g.icon_url
        ? `<img src="${esc(secureUrl(g.icon_url))}" alt="" loading="lazy" width="320" height="176">`
        : ''
    }</span>
    <span class="ti">${consoleTag(g.platform, dlc)}<a href="/game/${encodeURIComponent(
      g.np_comm_id,
    )}">${esc(g.title)}</a>${chip}</span>
    <span class="gcups">${
      cups
        ? METALS.map(
            ([k, label]) =>
              `<span class="${k}${Number(cups[k]) ? '' : ' none'}" title="${label}">${trophyGlyph()}${n(
                cups[k],
              )}</span>`,
          ).join('')
        : ''
    }</span>
    <span class="num tot">${n(g.trophy_count)}</span>
    <span class="num dlc${dlc ? '' : ' zero'}">${
      dlc === null ? '' : `${n(dlc)}<i> DLC</i>`
    }</span>
    <span class="num fin">${
      owned === null
        ? ''
        : `<b>${n(own.finished)}</b><span class="sl of-all">/</span><i class="o"> of </i><span class="of-all">${n(
            owned,
          )}</span><i class="cw"> finished it</i><i class="ph"> done</i>`
    }</span>
    ${times ? timeCell(times.get(g.np_comm_id)) : ''}
    <span class="pts">${
      Number(g.estimated) === 1 ? '<small class="est">est</small>' : ''
    }${n(g.max_points)}<small class="p">pts</small></span>
  </li>`;
}

/** The row of covers at the top: what to play before it is gone. */
function closingSoon(rows, moreHref) {
  const best = new Map();
  for (const g of rows) {
    const key = String(g.title).toLowerCase();
    const had = best.get(key);
    if (!had || (!String(had.platform).includes('PS5') && String(g.platform).includes('PS5'))) {
      best.set(key, g);
    }
  }
  const games = [...best.values()];
  if (!games.length) return '';

  const date = (at) =>
    new Date(Number(at)).toLocaleDateString('en-GB', {
      day: 'numeric',
      month: 'short',
      ...(Number(at) - Date.now() > 300 * DAY_MS ? { year: 'numeric' } : {}),
    });

  return `<div class="gsoonhead"><h2 class="gh2">Closing soon</h2>${
    games.length > 4 ? `<a class="gmore" href="${esc(moreHref)}">See all</a>` : ''
  }</div>
    <ul class="gsoon">${games
      .slice(0, 4)
      .map(
        (g) => `<li><a href="/game/${encodeURIComponent(g.np_comm_id)}">
        <span class="im">${
          g.icon_url ? `<img src="${esc(secureUrl(g.icon_url))}" alt="" width="320" height="176">` : ''
        }<span class="left${isUrgent(g.closes_at) ? ' hot' : ''}"><span>${daysLeft(
          g.closes_at,
        )}</span></span></span>
        <span class="nm">${consoleTag(g.platform)}<b>${esc(g.title)}</b></span>
        <small>Closes ${esc(date(g.closes_at))}</small></a></li>`,
      )
      .join('')}</ul>`;
}

const LIST_ICON =
  '<svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true"><path fill="currentColor" d="M0 1h16v3H0zM0 6.5h16v3H0zM0 12h16v3H0z"/></svg>';
const COVERS_ICON =
  '<svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true"><path fill="currentColor" d="M0 1h7v6H0zM9 1h7v6H9zM0 9h7v6H0zM9 9h7v6H9z"/></svg>';

/**
 * List or covers. Leon asked for both and worried it would be costly; it is one
 * class swapped in the browser, over markup that is already there.
 *
 * The script runs BEFORE the list is drawn, so somebody who picked covers last
 * time never sees the list flash first. Browser storage can throw, so every
 * touch of it is wrapped, and the worst case is starting on the list.
 */
export const VIEW_SWITCH = `<div class="ggrp gview" id="gview" role="group" aria-label="Show as" hidden>
    <button type="button" class="gopt"><span>${LIST_ICON}List</span></button>
    <button type="button" class="gopt"><span>${COVERS_ICON}Covers</span></button>
  </div>
  <script>
  (function(){
    var root=document.documentElement,box=document.getElementById('gview'),b=box.querySelectorAll('button');
    function show(covers){
      root.classList.toggle('gcovers',covers);
      for(var i=0;i<2;i++){
        var on=(i===1)===covers;
        b[i].classList.toggle('on',on);b[i].setAttribute('aria-pressed',on);
      }
    }
    function pick(covers){
      return function(){show(covers);try{localStorage.setItem('gamesview',covers?'covers':'list');}catch(e){}};
    }
    b[0].addEventListener('click',pick(false));b[1].addEventListener('click',pick(true));
    var was='';try{was=localStorage.getItem('gamesview')||'';}catch(e){}
    show(was==='covers');box.hidden=false;
  })();
  </script>`;

/**
 * How many games the index lists, as the nightly rescore last counted them.
 *
 * STILL NO COUNT(*) HERE, for the reason at the top of this file. The rescore
 * counts once a night and leaves the answer in `kv` as `games_listed`; this
 * reads that one row. It can be a day stale, which is why the pager never
 * trusts it past what the page itself can see: if there is a next page, there
 * is a next page, whatever last night said.
 */
async function listedCount(env, payOnly) {
  // Two literals rather than a bind: the key comes from a boolean, never from
  // the URL, and `prepare(...).first()` is the shape every other read here uses.
  const row = await env.DB.prepare(
    payOnly
      ? "SELECT value FROM kv WHERE key = 'games_listed_paid'"
      : "SELECT value FROM kv WHERE key = 'games_listed'",
  )
    .first()
    .catch(() => null);
  const count = Number(JSON.parse(row?.value ?? 'null'));
  return Number.isFinite(count) && count > 0 ? count : null;
}

function pager({ sort, q, pageNo, hasNext, pages, keep }) {
  const tail = Object.entries({ q, ...keep })
    .filter(([, v]) => v)
    .map(([k, v]) => `&${k}=${encodeURIComponent(v)}`)
    .join('');
  return numberedPager({
    pageNo,
    pages,
    hasNext,
    href: (p) => `/games?sort=${sort}&page=${p}${tail}#list`,
    action: '/games',
    hidden: { sort, q, ...keep },
  });
}

export async function onRequestGet({ env, request }) {
  const url = new URL(request.url);
  const sort = SORTS[url.searchParams.get('sort')] ? url.searchParams.get('sort') : DEFAULT_SORT;
  const pageNo = Math.max(1, Math.floor(Number(url.searchParams.get('page')) || 1));
  const q = String(url.searchParams.get('q') || '').trim().slice(0, 60);
  /**
   * HIDDEN BY DEFAULT HERE, and only here. This page is for finding something
   * worth playing, and two thirds of the index is My Name is Mayo. A profile
   * is somebody's own library and defaults the other way - see the hunter
   * page, where quietly hiding most of their games would read as a bug.
   */
  const payOnly = url.searchParams.get('pays') !== 'all';

  /**
   * `pl`, NOT `plat`. The hunter page already spends `plat` on the platform
   * tabs inside "deal the cards", and two separate controls sharing one
   * parameter would mean picking PS3 for the dice silently emptied the table
   * underneath it. Same name on both pages for the list, so a link works
   * wherever it is pasted.
   */
  const platKey = PLATFORMS[url.searchParams.get('pl')] ? url.searchParams.get('pl') : null;
  const plat = platKey ? PLATFORMS[platKey].match : null;
  const noDlc = url.searchParams.get('dlc') === 'none';
  const offset = (pageNo - 1) * PER_PAGE;

  /** What rides along with every link and form, or it would quietly switch off. */
  const keep = {
    ...(payOnly ? {} : { pays: 'all' }),
    ...(platKey ? { pl: platKey } : {}),
    ...(noDlc ? { dlc: 'none' } : {}),
  };

  // Bound in the order the fragments appear: the search LIKE, then the
  // platform LIKE, then the window.
  const filters = [...(q ? titleContains(q) : []), ...(plat ? [plat] : [])];
  const args = [...filters, PER_PAGE + 1, offset];

  const list = async (paying) => (await env.DB.prepare(
    listSql(SORTS[sort].sql, !!q, paying, plat, noDlc),
  )
    .bind(...args)
    .all()).results ?? [];
  let fetched = await list(payOnly);

  /**
   * A SEARCH THAT FINDS NOTHING LOOKS IN THE 0 POINT GAMES TOO. Martin, 2 January 2027,
   * on Taco Master: "i cant even find it". Three people here have finished it and this
   * page said nobody owned it. Browsing still hides them.
   */
  const onlyZero = Boolean(q && payOnly && pageNo === 1 && !fetched.length && (fetched = await list(false)).length);
  if (onlyZero) keep.pays = 'all';

  const hasNext = fetched.length > PER_PAGE;
  const games = fetched.slice(0, PER_PAGE);

  const ids = games.map((g) => g.np_comm_id);
  // The covers at the top are for somebody arriving, not for page nine or a search.
  const front = pageNo === 1 && !q && sort !== 'closing';

  // The total when browsing is counted overnight. A search, a console or No DLC is
  // counted here instead, see pagesOf().
  const narrowed = Boolean(q || plat || noDlc);
  const [counted, cupRows, ownRows, closing, timeRows] = await Promise.all([
    narrowed ? null : listedCount(env, payOnly),
    ids.length ? rowsOf(env.DB.prepare(cupsSql(ids.length)).bind(...ids)) : [],
    ids.length ? rowsOf(env.DB.prepare(ownersSql(ids.length)).bind(...ids)) : [],
    front ? rowsOf(env.DB.prepare(CLOSING).bind(Date.now())) : [],
    ids.length ? rowsOf(env.DB.prepare(timesSql(ids.length)).bind(...ids)) : [],
  ]);
  const times = timeRows.length ? new Map(timeRows.map((r) => [r.np_comm_id, r])) : null;
  const cups = new Map(cupRows.map((r) => [r.np_comm_id, r]));
  const own = new Map(ownRows.map((r) => [r.np_comm_id, r]));

  let pages = counted ? Math.max(1, Math.ceil(counted / PER_PAGE)) : null;
  // Last night's count is only a guide. The page in hand overrules it.
  if (pages !== null && (hasNext ? pages <= pageNo : pages < pageNo)) {
    pages = hasNext ? null : pageNo;
  }
  if (narrowed) {
    pages = await pagesOf(env, countSql(!!q, payOnly && !onlyZero, plat, noDlc), filters,
      { pageNo, hasNext, perPage: PER_PAGE });
  }

  /** Every link on this page keeps the sort, the search and the filters. */
  const href = (over = {}) => {
    const o = { sort, q, ...keep, ...over };
    const bits = [`sort=${o.sort}`];
    for (const k of ['q', 'pays', 'pl', 'dlc']) {
      if (o[k]) bits.push(`${k}=${encodeURIComponent(o[k])}`);
    }
    return `/games?${bits.join('&')}#list`;
  };

  const consoles = [[null, 'All'], ...Object.entries(PLATFORMS).map(([k, p]) => [k, p.label])]
    .map(
      ([key, label]) =>
        `<a class="gtab${key === platKey ? ' on' : ''}" href="${esc(href({ pl: key }))}"${
          key === platKey ? ' aria-current="true"' : ''
        }><span>${esc(label)}</span></a>`,
    )
    .join('');

  const sorts = Object.entries(SORTS)
    .filter(([, s]) => s.tab !== false)
    .map(
      ([key, s]) =>
        `<a class="gopt${key === sort ? ' on' : ''}" href="${esc(href({ sort: key }))}"${
          key === sort ? ' aria-current="true"' : ''
        }><span>${esc(s.label)}</span></a>`,
    )
    .join('');

  // Not a sort, so it stands a little apart from them: those rearrange the list
  // and this one changes which list it is.
  const dlcBox = `<a class="gopt filter apart${noDlc ? ' on' : ''}" href="${esc(
    href({ dlc: noDlc ? null : 'none' }),
  )}"><span>No DLC</span></a>`;

  const paysLine = onlyZero || (q && !games.length) ? '' : `${
    counted ? `${n(counted)} games${payOnly ? ' worth points' : ''}. ` : ''
  }<a href="${esc(href({ pays: payOnly ? 'all' : null }))}">${
    payOnly ? 'Show the 0 point ones too' : 'Hide the 0 point ones'
  }</a>`;

  const body = `
    <section class="gtop">
      <h1 class="gh1">Games</h1>
      <form class="who-am-i" method="get" action="/games" role="search">
        <input type="search" name="q" value="${esc(q)}" placeholder="Find a game"
               aria-label="Find a game" maxlength="60" enterkeyhint="search">
        ${Object.entries({ sort, ...keep })
          .map(([k, v]) => `<input type="hidden" name="${esc(k)}" value="${esc(v)}">`)
          .join('')}
        <button type="submit" class="cut go"><span>Find</span></button>
      </form>
    </section>

    ${
      q
        ? `<p class="gfound">Showing${onlyZero ? ' 0 point' : ''} games matching <b>${esc(q)}</b>.
             <a href="${esc(href({ q: '' }))}">Clear</a></p>`
        : ''
    }

    ${front ? closingSoon(closing, href({ sort: 'closing' })) : ''}

    <div class="gstrip" id="list">
      <nav class="ggrp" aria-label="Console">${consoles}</nav>
      <div class="gopts"><nav class="ggrp" aria-label="Sort by">${sorts}${dlcBox}</nav>${VIEW_SWITCH}</div>
    </div>

    ${
      games.length
        ? `<div class="ghead${times ? ' timed' : ''}" aria-hidden="true"><span></span><span>Game</span><span class="wide">Trophies</span><span
              class="wide">Total</span><span class="wide">DLC</span><span>Finished</span>${times ? '<span class="tm">Time</span>' : ''}<span>Points</span></div>
           <ul class="games2${times ? ' timed' : ''}">${games
             .map((g) => gameRow(g, cups.get(g.np_comm_id), own.get(g.np_comm_id), times))
             .join('')}</ul>`
        : `<p class="gnone">${
            q
              ? `No games matching <b>${esc(q)}</b>. Only games somebody here owns are listed.`
              : 'No games on this page.'
          }</p>`
    }
    <div class="gfoot"><span>${paysLine}</span>${pager({ sort, q, pageNo, hasNext, pages, keep })}</div>`;

  return html(
    page({
      title: 'Games · Platinum Intel',
      description: 'Every game the Platinum Intel hunters own, and what finishing each one pays.',
      here: 'games',
      alive: true,
      body,
    }),
  );
}
