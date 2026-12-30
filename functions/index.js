/**
 * The front page. GET /
 *
 * WHAT THIS DELIBERATELY IS NOT: PSNProfiles. Those sites carry forums, guides,
 * news, sale round-ups and a wall of panels because they serve hundreds of
 * thousands of strangers who arrived from a search engine — the density is SEO
 * surface and ad inventory, not design. Every member here arrives from a Discord
 * link already knowing what this is, so copying that shape would produce a page
 * that looks busy and empty at once: most of the panels would have nothing to
 * put in them.
 *
 * What those sites cannot show is THIS SERVER. Who is stuck on what, who just
 * finished something at two in the morning, who turned up this week. That is the
 * whole page.
 *
 * FIVE SMALL QUERIES, each cached for five minutes at the edge, so the real cost
 * is a handful of reads per five minutes across everybody rather than per view.
 * And as everywhere else on this site: every number here is read, never
 * computed. "6 of 9 still in it" is two stored columns printed side by side.
 */

import {
  page, html, esc, n, flag, ordinal, NAV, tierFor, supporterStar,
  closingState, closingLabel, isUrgent,
  gameHref, chevron, odometer, secureUrl, TIER, FILL_IN_JS,
} from './_lib/page.js';
import { tierBadge } from './_lib/board.js';

const TOTALS = `
  SELECT COUNT(*)        AS hunters,
         SUM(points)     AS points,
         SUM(platinum)   AS platinum,
         SUM(projects)   AS projects,
         SUM(completed)  AS completed
    FROM members
   WHERE rank IS NOT NULL AND last_update_at IS NOT NULL`;

/**
 * EVERYBODY, not just the ten on show, because the search box at the top has to
 * know every name. It is one row per hunter behind a five minute cache, and the
 * ten are simply the first ten of it.
 */
const TOP = `
  SELECT rank, prev_rank, psn_online_id, country, avatar_url, points, completion
    FROM members
   WHERE rank IS NOT NULL AND last_update_at IS NOT NULL
   ORDER BY rank ASC
   LIMIT 2000`;

const TOP_SHOWN = 10;

/**
 * Where everybody sits on PS5, PS4 and PS3, for the card the search opens. Stored
 * positions, like everything here; the total is only how many people share a
 * board, which is what turns a position into a tier.
 */
const CONSOLES = `
  SELECT m.psn_online_id, c.console, c.rank,
         COUNT(*) OVER (PARTITION BY c.console) AS total
    FROM member_consoles c
    JOIN members m ON m.psn_account_id = c.psn_account_id
   WHERE c.rank IS NOT NULL AND m.rank IS NOT NULL`;

/** name -> "PS5|14th|silver,PS4|9th|gold", newest console first. */
function consolePlaces(rows) {
  const by = new Map();
  for (const label of ['PS5', 'PS4', 'PS3']) {
    for (const r of rows) {
      if (r.console !== label) continue;
      const place = [label, ordinal(r.rank), tierFor(r.rank, r.total)].join('|');
      by.set(r.psn_online_id, [...(by.get(r.psn_online_id) ?? []), place]);
    }
  }
  return by;
}

/**
 * Most contested — MIRRORED from shared/contested.mjs, not reinvented.
 *
 * That file is the canonical definition and the Discord `/contested` command
 * uses it. The site cannot import it without dragging the scoring module into
 * the Pages bundle, so the query is copied and the ordering left byte-identical.
 * If the definition ever changes it changes in both places; the comment in
 * contested.mjs is the one that explains WHY each exclusion is there.
 *
 * The multiplier is deliberately NOT computed here. The bot's version prices
 * the platinum; this one prints "6 of 9 still in it", which is two stored
 * numbers and cannot drift.
 */
const CONTESTED = `
  SELECT g.np_comm_id, g.title, g.platform, g.icon_url, g.local_started, g.unobtainable,
         g.closes_at, t.local_earned AS platted_here
    FROM games g
    JOIN trophies t
      ON t.np_comm_id = g.np_comm_id AND t.type = 'platinum'
   WHERE g.local_started >= 3
     AND t.local_earned < g.local_started
     AND g.max_points > 0
     AND g.unobtainable = 0
   ORDER BY CASE WHEN g.closes_at IS NOT NULL THEN 0 ELSE 1 END,
            g.closes_at ASC,
            (g.local_started + 0.5) / (t.local_earned + 0.5) DESC,
            g.local_started DESC,
            g.max_points DESC
   LIMIT 6`;
/* Six, matching the two feed panels beside it rather than the ten Discord's
   /contested shows. The ORDERING is what must stay byte-identical with
   shared/contested.mjs — how many of the same list you print is a layout
   choice, and four rows left a visible hole under a ten-row leaderboard. */

/**
 * Ordered by update_id rather than by a timestamp, so SQLite walks the
 * changelog's primary key backwards and stops after five matches instead of
 * scanning the table to sort it.
 */
/**
 * The two activity feeds, from one shape.
 *
 * `kind` RATHER THAN progress_to = 100, so the site and Discord agree on what
 * counts. The scan writes 'new' when a game appears in somebody's library for
 * the first time, 'completed' on the scan where progress crosses to 100, and
 * 'progress' for everything else — and Discord's cards are built from the same
 * column. Testing `progress_to = 100` instead would have quietly included a
 * game that was already finished before we ever saw it.
 *
 * SIXTY ROWS FETCHED TO SHOW FIVE, and that is not waste, it is the fix for a
 * real problem. A member's FIRST scan writes a 'new' row for every game they
 * own — fifteen hundred of them for MRTheChez — so a naive "six newest" would
 * be one person's library six times over on the day they joined, and again for
 * the next person to register. Keeping one row per UPDATE means a scan
 * contributes one line no matter how big it was, which is also how Discord
 * posts it. The rows walk the changelog's primary key backwards, so sixty costs
 * essentially what six did.
 */
const feedSql = (kind) => `
  SELECT c.title, c.np_comm_id, c.points_gained, c.update_id,
         m.psn_online_id, u.finished_at, g.icon_url
    FROM update_changelog c
    JOIN updates u ON u.id = c.update_id
    JOIN members m ON m.psn_account_id = u.psn_account_id
    LEFT JOIN games g ON g.np_comm_id = c.np_comm_id
   WHERE c.kind = ?
   ORDER BY c.update_id DESC
   LIMIT 60`;

/**
 * One row per update: the most valuable game in it.
 *
 * A scan where somebody starts six games is one event and gets one line. Which
 * of the six is a real choice — the biggest is the one worth reading, because
 * "started Elden Ring" says more than "started a shovelware quiz game they also
 * happened to install".
 */
function perUpdate(rows, limit = 5) {
  const best = new Map();
  for (const r of rows ?? []) {
    const seen = best.get(r.update_id);
    if (!seen || (Number(r.points_gained) || 0) > (Number(seen.points_gained) || 0)) {
      best.set(r.update_id, r);
    }
  }
  return [...best.values()].slice(0, limit);
}

const when = (ms) => {
  const t = Number(ms);
  if (!t) return '';
  const d = Math.floor((Date.now() - t) / 86400000);
  if (d <= 0) return 'today';
  if (d === 1) return 'yesterday';
  if (d < 30) return `${d} days ago`;
  const m = Math.floor(d / 30);
  return m < 24 ? `${m} month${m === 1 ? '' : 's'} ago` : `${Math.floor(d / 365)} years ago`;
};

const hunterLink = (name) => `/hunter/${encodeURIComponent(name)}`;

const avatar = (url, size = 26) =>
  url
    ? `<img class="av" src="${esc(secureUrl(url))}" alt="" loading="lazy" width="${size}" height="${size}">`
    : '<span class="av"></span>';

const cover = (url) =>
  url
    ? `<img class="cv" src="${esc(secureUrl(url))}" alt="" loading="lazy" width="320" height="180">`
    : '<span class="cv"></span>';

/** "PS3,PSVITA,PS4" is one shared list on three consoles. Say all of them. */
const consoleTag = (platform) => {
  const on = String(platform || '')
    .split(',')
    .map((x) => x.trim().replace('PSVITA', 'Vita'))
    .filter(Boolean);
  return on.length ? `<span class="con">${esc(on.join(' / '))}</span>` : '';
};

/**
 * The tier badge is back. It was cut once for squeezing names into "RobTha...",
 * and the row has the width for both now. On a phone the avatar goes instead.
 */
function topRow(m, total) {
  const country = flag(m.country);
  return `<li>
    <span class="pos">${ordinal(m.rank)}</span>
    ${avatar(m.avatar_url, 28)}
    <a class="who" href="${esc(hunterLink(m.psn_online_id))}">${
      country ? `${country} ` : ''
    }${esc(m.psn_online_id)}</a>
    ${tierBadge(tierFor(m.rank, total))}
    <span class="val">${n(m.points)}</span>
  </li>`;
}

const DISCORD = NAV.find((i) => i.key === 'discord').href;

/**
 * WHERE DO YOU RANK. The first thing on the page is the thing people came for.
 *
 * It finds hunters ON THIS BOARD and nobody else. PSNProfiles can look up all of
 * PSN because it scans all of PSN; here a name we do not know is somebody who
 * has not joined, so the answer is the door rather than an error.
 *
 * The names ride along in a datalist with everything the answer shows, so it is
 * instant and costs no request. NOTHING POINTS AT THAT LIST ON PURPOSE: with a
 * list attribute on the box, Chrome opens all of it down the side of the window
 * and swallows Enter. Same matching as the box on the leaderboards: exact, then
 * starts with, then contains. With no script the form lands on the leaderboard.
 */
const whoAmI = (all, total, places) => `<section class="door">
      <h1>Where do <em>you</em> rank?</h1>
      <form class="who-am-i" role="search" action="/leaderboard">
        <input type="text" id="who" placeholder="Type your PSN name" aria-label="Your PSN name"
          enterkeyhint="search" autocomplete="off" autocapitalize="off" spellcheck="false" maxlength="40">
        <datalist id="hunters">${all
          .map(
            (m) =>
              `<option value="${esc(m.psn_online_id)}" data-r="${ordinal(m.rank)}"` +
              ` data-t="${tierFor(m.rank, total)}" data-c="${esc((places.get(m.psn_online_id) ?? []).join(','))}"${
                m.avatar_url ? ` data-a="${esc(secureUrl(m.avatar_url))}"` : ''
              }>`,
          )
          .join('')}</datalist>
        <button type="submit" class="cut go"><span>Find me</span></button>
      </form>
      <div class="found" id="found" role="status" hidden></div>
      <template id="goarrow">${chevron('fwd')}</template>
      <div class="cuts">
        <a class="cut join" href="${esc(DISCORD)}" target="_blank" rel="noopener noreferrer"><span>Join on Discord</span></a>
        <a class="cut" href="/leaderboard"><span>Leaderboards</span></a>
      </div>
    </section>`;

/**
 * THE ONLY SCRIPT ON THE PAGE: the search answer and the stream arrows. Without
 * it both still show something true, the arrows just have nothing to do and stay
 * hidden. Written with textContent throughout, so a name is only ever text.
 */
const HOME_JS = `(function(){
  var f=document.querySelector('.who-am-i'),q=document.getElementById('who'),out=document.getElementById('found'),shown=null;
  ${FILL_IN_JS}
  var TIERS=${JSON.stringify(TIER)};
  function el(tag,cls,text){var x=document.createElement(tag);if(cls)x.className=cls;if(text)x.textContent=text;return x;}
  function add(to){for(var i=1;i<arguments.length;i++)to.appendChild(arguments[i]);return to;}
  function arrow(){return document.importNode(document.getElementById('goarrow').content,true);}
  function answer(o){
    var d=function(k){return o.getAttribute('data-'+k);},t=TIERS[d('t')],a=el('a'),pic;
    a.href='/hunter/'+encodeURIComponent(o.value);a.style.setProperty('--c',t.color);
    if(d('a')){pic=el('img');pic.alt='';pic.src=d('a');}else pic=el('span','noav');
    var line=el('span','line');
    d('c').split(',').filter(Boolean).forEach(function(x){
      var p=x.split('|'),chip=el('span','at');chip.style.setProperty('--c',TIERS[p[2]].color);
      add(line,add(chip,add(el('span'),el('b','',p[0]),document.createTextNode(' '+p[1]))));
    });
    return add(a,pic,add(el('span','whom'),el('b','',o.value),line),el('span','place',d('r')),arrow());
  }
  function miss(name){
    var a=el('a','miss');a.href=document.querySelector('.cut.join').href;a.target='_blank';a.rel='noopener noreferrer';
    return add(a,add(el('span','whom'),el('b','',name+' is not on the board yet'),
      el('span','','Join on Discord and find out where you land')),arrow());
  }
  if(q)fillIn(q,function(){return [].map.call(document.querySelectorAll('#hunters option'),function(o){return o.value;});});
  if(f)f.addEventListener('submit',function(e){
    e.preventDefault();
    var v=q.value.trim().toLowerCase();
    if(!v){out.hidden=true;return;}
    var all=[].slice.call(document.querySelectorAll('#hunters option')),hit=null,tests=[
      function(x){return x===v;},
      function(x){return x.indexOf(v)===0;},
      function(x){return x.indexOf(v)>-1;}];
    for(var i=0;i<3&&!hit;i++)for(var j=0;j<all.length&&!hit;j++)
      if(tests[i](all[j].value.toLowerCase()))hit=all[j];
    /* Enter once to see it, Enter again to go there. */
    if(hit&&!out.hidden&&shown===hit){location.href=out.firstChild.href;return;}
    shown=hit;out.hidden=false;out.textContent='';
    if(hit)q.value=hit.value;
    out.appendChild(hit?answer(hit):miss(q.value.trim()));
  });
  var stage=document.querySelector('.lvstage');
  if(!stage)return;
  var cards=[].slice.call(stage.querySelectorAll('.lv')),len=cards.length,cur=0,x0=null,swiped=false;
  var spots={'-2':'l2','-1':'l1','0':'p0','1':'r1','2':'r2'};
  function go(to){
    cur=(to+len)%len;
    cards.forEach(function(c,i){
      var d=(i-cur+len)%len;if(d>Math.floor(len/2))d-=len;
      c.className='lv '+(spots[d]||'off');
      if(d){c.tabIndex=-1;c.setAttribute('aria-hidden','true');}
      else{c.removeAttribute('tabindex');c.removeAttribute('aria-hidden');}
    });
  }
  cards.forEach(function(c,i){c.addEventListener('click',function(e){
    if(swiped||i!==cur){e.preventDefault();if(!swiped)go(i);}
    swiped=false;
  });});
  [].slice.call(stage.querySelectorAll('.lvgo')).forEach(function(b){
    b.hidden=false;
    b.addEventListener('click',function(){go(cur+Number(b.getAttribute('data-by')));});
  });
  if(len<2)return;
  stage.addEventListener('touchstart',function(e){x0=e.touches[0].clientX;swiped=false;},{passive:true});
  stage.addEventListener('touchend',function(e){
    if(x0===null)return;
    var by=e.changedTouches[0].clientX-x0;x0=null;
    if(Math.abs(by)>40){swiped=true;go(cur+(by<0?1:-1));setTimeout(function(){swiped=false;},400);}
  },{passive:true});
})();`;

/** Where card i sits when card 0 is in front. The script does the same sum. */
const SPOTS = { '-2': 'l2', '-1': 'l1', 0: 'p0', 1: 'r1', 2: 'r2' };
const spot = (i, len) => SPOTS[i > Math.floor(len / 2) ? i - len : i] ?? 'off';

/**
 * Who is on air, from the last Twitch check.
 *
 * `live_checked_at` is half the answer. `live_since` on its own would be a lie
 * the moment the five minute cron stopped: a stream that ended while the check
 * was broken would sit on the front page all week. A live answer that nobody
 * has confirmed for fifteen minutes is treated as no answer, which is the same
 * rule the overlay uses.
 *
 * NEWEST FIRST, NOT BIGGEST. Sorting by audience or by points would pin the same
 * person to the front forever and make this a second leaderboard. A stream that
 * just started is the news.
 */
const LIVE_STALE_MS = 15 * 60 * 1000;

const LIVE = `
  SELECT psn_online_id, avatar_url, twitch_login, rank, points,
         live_since, live_game, live_viewers, live_thumb, live_mature
    FROM members
   WHERE live_since IS NOT NULL
     AND twitch_login IS NOT NULL
     AND live_checked_at > ?
   ORDER BY live_since DESC
   LIMIT 12`;

/**
 * Who has a channel but is not on right now.
 *
 * THE EMPTY STATE IS THE POINT OF THIS QUERY. A "Live now" heading over
 * nothing is a dead zone, and hiding the section entirely means a visitor on a
 * quiet Tuesday never learns that people here stream at all. Naming the
 * regulars answers "come back when" without anybody having to say it.
 *
 * Reads the partial index from migration 019, so it is a handful of rows
 * whatever the board grows to. Ordered by position because with nobody live
 * there is no news to order by, and a stable list is better than a random one.
 */
const CHANNELS = `
  SELECT psn_online_id, avatar_url, twitch_login
    FROM members
   WHERE twitch_login IS NOT NULL
     AND live_since IS NULL
     AND rank IS NOT NULL
   ORDER BY rank ASC
   LIMIT 25`;

/**
 * Names shown before it turns into a count.
 *
 * Eight is about a line and a half. Seventy pins would be a wall, and the cap
 * has to live here rather than in the query so the page can say how many are
 * behind it: the query reads a few more than it shows for exactly that.
 *
 * Twenty five is where the reading stops. If this board ever has more than
 * twenty five streamers the number will say "24 more" and be wrong in a
 * direction nobody minds.
 */
const CHANNELS_SHOWN = 8;


/**
 * Who is on air, as cards rather than a list.
 *
 * IT WAS A LIST AND THE LIST WAS THE PROBLEM. A name and a dot is a fact about
 * a person; this is what is on their screen right now, how many people are
 * watching it, how long they have been at it, and where they sit on the board.
 * Martin, on the first version: "kinda lack lust, kinda beneath me, we have
 * done better".
 *
 * ALL OF IT COMES FROM THE SAME TWITCH RESPONSE the live check already makes,
 * so a card costs no more requests than the line did.
 *
 * RENDERED ONLY WHEN SOMEBODY IS LIVE. Seventy members and maybe three who
 * stream means an always-on panel would be an empty box most hours of the week,
 * and a dead zone at the top of a page is worse than no feature.
 *
 * Nobody appears here without having run /twitch themselves.
 */
function liveStrip(rows, channels = []) {
  /**
   * NOTHING AT ALL only when nobody on the board has connected a channel.
   * Otherwise the section stays, because a visitor on a quiet Tuesday should
   * still find out that people here stream, and because a heading that appears
   * and disappears is one nobody learns to look for.
   */
  if (!rows.length) {
    if (!channels.length) return '';
    return `<section class="live off">
      <div class="hd"><h2>Live now</h2></div>
      <div class="lvempty">
        <p class="lvnone">Nobody is streaming at the moment.</p>
        <div class="lvwho">${channels
          .slice(0, CHANNELS_SHOWN)
          .map(
            (m) => `<a href="https://twitch.tv/${esc(encodeURIComponent(m.twitch_login))}"
              target="_blank" rel="noopener noreferrer">
              ${avatar(m.avatar_url, 22)}<span>${esc(m.psn_online_id)}</span>
            </a>`,
          )
          .join('')}${
          channels.length > CHANNELS_SHOWN
            ? `<span class="lvrest">and ${n(channels.length - CHANNELS_SHOWN)} more</span>`
            : ''
        }</div>
        <p class="lvhint">These lot stream. They turn up here the moment they go on.</p>
      </div>
    </section>`;
  }

  const card = (m, i) => {
    const url = `https://twitch.tv/${encodeURIComponent(m.twitch_login)}`;
    const mins = Math.max(0, Math.floor((Date.now() - Number(m.live_since || 0)) / 60000));
    const hours = Math.floor(mins / 60);
    const uptime = hours ? `${hours}h ${mins % 60}m` : `${mins}m`;

    /**
     * NO PICTURE FOR A MATURE STREAM, and no picture is not the same as no
     * card. This is a frame of somebody else's broadcast hotlinked onto the
     * front of the site; Twitch's own flag is the only warning available, and
     * the honest response to it is to print the words and leave the picture
     * out rather than to hide that they are live.
     */
    const showThumb = m.live_thumb && Number(m.live_mature) !== 1;

    return `<a class="lv ${spot(i, rows.length)}"${
      i ? ' tabindex="-1" aria-hidden="true"' : ''
    } href="${esc(url)}" target="_blank" rel="noopener noreferrer">
      <span class="shot">
        ${
          showThumb
            ? `<img src="${esc(secureUrl(m.live_thumb))}" alt="" loading="lazy" width="640" height="360">`
            : '<span class="noshot"></span>'
        }
        <span class="tag">Live</span>
        ${
          m.live_viewers != null
            ? `<span class="watching">${n(m.live_viewers)} watching</span>`
            : ''
        }
        <span class="up">${esc(uptime)}</span>
      </span>
      <span class="meta">
        ${avatar(m.avatar_url, 40)}
        <span class="txt">
          <span class="nm">${esc(m.psn_online_id)}</span>
          <span class="gm">${m.live_game ? esc(m.live_game) : 'Streaming now'}</span>
        </span>
        ${
          /**
           * The one thing Twitch cannot put on this card. A stranger sees a
           * stream; a member sees the person sitting second on the board.
           */
          m.rank != null
            ? `<span class="pos"><b>${ordinal(m.rank)}</b>${n(m.points)}</span>`
            : ''
        }
      </span>
    </a>`;
  };

  /**
   * TUCKED BEHIND EACH OTHER, like PS5, PS4 and PS3 on the leaderboards, which is
   * where Martin asked for it from. One in front, two peeking out either side,
   * anybody past that waiting their turn. The arrows go round in a loop, so there
   * is no end to get stuck at, and they are hidden until the script that works
   * them is running.
   */
  const arrow = (dir, by, label) =>
    `<button type="button" class="lvgo ${dir}" data-by="${by}" aria-label="${label}" hidden>${chevron(dir)}</button>`;

  return `<section class="live">
      <div class="hd"><h2>Live now <small>${n(rows.length)} streaming</small></h2></div>
      <div class="lvstage">${rows.map(card).join('')}${
        rows.length > 1 ? arrow('back', -1, 'Previous stream') + arrow('fwd', 1, 'Next stream') : ''
      }</div>
    </section>`;
}

const tiles = (rows) =>
  `<ul class="tiles">${rows
    .map(
      (f) => `<li>
          ${cover(f.icon_url)}
          <a class="t" href="${esc(gameHref(f.np_comm_id))}">${esc(f.title)}</a>
          <span class="sub"><a href="${esc(hunterLink(f.psn_online_id))}">${esc(
            f.psn_online_id,
          )}</a> &middot; ${esc(when(f.finished_at))}</span>
        </li>`,
    )
    .join('')}</ul>`;

/** The four stars, with what earns each. The thresholds live in page.js. */
const STARS = [
  [1, 'Bronze', '1st month'],
  [3, 'Silver', '3 months'],
  [6, 'Gold', '6 months'],
  [12, 'Platinum', '1 year'],
];

const keepItAlive = () => `<section class="alive">
      <a class="all" href="https://ko-fi.com/happysquidstudios" target="_blank"
        rel="noopener noreferrer" aria-label="Buy us a coffee on Ko-fi"></a>
      <div class="say">
        <h2>Keep it alive!</h2>
        <p>Platinum Intel is free, and brought to you by <a href="https://happysquidstudios.com"
          target="_blank" rel="noopener noreferrer">Happy Squid Studios</a>. Chip in and you get a
          star next to your name.</p>
      </div>
      <ul>${STARS.map(
        ([months, name, when_]) => `<li>${supporterStar(months)}<b>${name}</b>${when_}</li>`,
      ).join('')}</ul>
      <span class="cut gold"><span>Buy us a coffee</span></span>
    </section>`;

export async function onRequestGet({ env }) {
  const [totals, top, contested, finishedRows, startedRows, liveRows, channelRows, consoleRows] = await Promise.all([
    env.DB.prepare(TOTALS).first(),
    env.DB.prepare(TOP).all(),
    env.DB.prepare(CONTESTED).all(),
    env.DB.prepare(feedSql('completed')).bind('completed').all(),
    env.DB.prepare(feedSql('new')).bind('new').all(),
    /**
     * Wrapped, because the twitch columns arrive in migration 019 and this page
     * must not go down on a database that has not run it yet. Same seatbelt the
     * flags have: one un-run migration disables one strip, not the front page.
     */
    env.DB.prepare(LIVE).bind(Date.now() - LIVE_STALE_MS).all().catch(() => ({ results: [] })),
    env.DB.prepare(CHANNELS).all().catch(() => ({ results: [] })),
    env.DB.prepare(CONSOLES).all().catch(() => ({ results: [] })),
  ]);

  const finished = perUpdate(finishedRows?.results);
  const started = perUpdate(startedRows?.results);

  const hunters = Number(totals?.hunters) || 0;
  const all = top?.results ?? [];
  const rows = all.slice(0, TOP_SHOWN);

  /**
   * The five headline figures, and the only numbers on the site that roll.
   *
   * They are the first thing on the page and they are the reason somebody stays
   * on it: a server with fourteen million points banked is a different place
   * from one with four hundred. A number that arrives already sitting there
   * states that; a number that lands states it.
   *
   * NOWHERE ELSE. Seventy-five leaderboard rows spinning at once is a slot
   * machine, and the trophy counts on a game page are reference rather than
   * news. Five, once, at the top.
   */
  const stat = (label, value) =>
    `<div><dt>${esc(label)}</dt><dd>${odometer(value)}</dd></div>`;

  const body = `<div class="home">
    ${whoAmI(all, hunters, consolePlaces(consoleRows?.results ?? []))}

    ${liveStrip(liveRows?.results ?? [], channelRows?.results ?? [])}

    <dl class="totals">
      ${stat('Hunters', hunters)}
      ${stat('Points banked', totals?.points)}
      ${stat('Platinums', totals?.platinum)}
      ${/*
         "Games owned", not "Games tracked", and "100% completions", not "Taken
         to 100%". Both figures are SUMS ACROSS MEMBERS: a game five people own
         counts five times, and a game five people finished counts five times.
         The old labels claimed 83,809 distinct games when the database holds
         about 26,000, and 70,301 games taken to 100% when it is 70,301
         completions of far fewer games.

         Counting distinct instead would mean COUNT(*) over the whole games
         table on every cache miss, to print a number nobody asked for. The
         honest fix was the label, not the query — the site prints stored
         numbers, so the words have to match what is stored.
      */ ''}
      ${stat('Games owned', totals?.projects)}
      ${stat('100% completions', totals?.completed)}
    </dl>

    <div class="cols">
      <section>
        <div class="hd"><h2>Leading the board</h2><a href="/leaderboard">All ${n(hunters)} hunters</a></div>
        ${
          rows.length
            ? `<ol class="box top">${rows.map((m) => topRow(m, hunters)).join('')}</ol>`
            : '<p class="empty">Nobody has finished a scan yet.</p>'
        }
      </section>

      <section>
        <div class="hd"><h2>Most contested</h2><a href="/contested">See them all</a></div>
        ${
          contested?.results?.length
            ? `<ul class="box cvs">${contested.results
                .map(
                  (g) => `<li>
                    ${cover(g.icon_url)}
                    <span class="gt">
                      <a class="who" href="${esc(gameHref(g.np_comm_id))}">${esc(g.title)}</a>
                      <span class="sub">${consoleTag(g.platform)}${n(
                        (Number(g.local_started) || 0) - (Number(g.platted_here) || 0),
                      )} of ${n(g.local_started)} still in it</span>
                    </span>${
                      closingState(g) === 'closing'
                        ? `<b class="closes${isUrgent(g.closes_at) ? '' : ' later'}">${esc(
                            closingLabel(g.closes_at),
                          )}</b>`
                        : ''
                    }
                  </li>`,
                )
                .join('')}</ul>`
            : '<p class="empty">Nothing contested right now.</p>'
        }
      </section>
    </div>

    <section>
      <div class="hd"><h2>Just completed</h2></div>
      ${finished.length ? tiles(finished) : '<p class="empty">Nothing completed yet.</p>'}
    </section>

    ${
      /*
       * WHAT PEOPLE HAVE JUST PICKED UP, which "Newest hunters" was not. What
       * somebody started this week changes every day and is the thing that makes
       * another member think "oh, I have that one too".
       */ ''
    }
    <section>
      <div class="hd"><h2>Just started</h2></div>
      ${started.length ? tiles(started) : '<p class="empty">Nobody has started anything new yet.</p>'}
    </section>

    ${keepItAlive()}
    </div>
    <script>${HOME_JS}</script>`;

  return html(
    page({
      title: 'Platinum Intel',
      /**
       * THIS IS THE UNFURL TEXT, so it is written for somebody who has not been
       * here before: what the place is and how big it is. The count comes from
       * the database on every render, which is why the card image itself
       * carries no numbers.
       *
       * IT NAMES NOBODY. A line about a particular member went in here and came
       * straight back out: putting somebody's name and a claim about them on the
       * front of a website is theirs to agree to, not ours to decide.
       */
      description:
        `${hunters} hunters, one Discord, and every trophy scored on how hard it was ` +
        'rather than how many you have.',
      here: 'home',
      credit: false,
      body,
    }),
  );
}
