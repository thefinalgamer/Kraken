/**
 * The trophy pop, as its own browser source. GET /overlay/<name>/pop
 *
 * SEPARATE FROM THE BAR ON PURPOSE. Martin: "i would like that on its own
 * source so people can place it where every they like". A streamer's layout is
 * theirs, the bar wants an edge and the pop wants a corner, and welding the two
 * together would mean anybody who liked one and not the other got neither.
 *
 * It shows nothing almost all of the time. That is the correct behaviour for a
 * transparent box sitting over somebody's gameplay: it is empty until a trophy
 * lands, then it is loud for eight seconds, then it is empty again.
 *
 * HOW IT KNOWS. `member_trophies` (migration 016) records when each trophy was
 * earned, written by the scan. This asks for anything newer than the marker in
 * `members.overlay_seen_at` (migration 018), shows the newest, and moves the
 * marker past it so it cannot pop twice.
 *
 * WHICH MEANS IT FIRES WHEN THE SCAN RUNS, not the instant the console chimes.
 * Until PSN is polled live for people who are streaming, a trophy pops when
 * their update goes through. That is a smaller feature than it will eventually
 * be, and it is honest: nothing here can hurt the board, because nothing here
 * talks to PSN.
 */

import { esc, n, mendQuery, ordinal, tierFor, TIER } from '../../_lib/page.js';
import { applyCompletion, boostWithin, displayBanked, withEarnerCounted } from '../../../shared/scoring.mjs';
import { LIVE_STALE_MS } from '../../../shared/on-stream.mjs';

/**
 * TEN SECONDS, and the number is doing two jobs.
 *
 * It is how often the card can appear, and it is also the heartbeat that drives
 * the live poll: every refresh rings the Worker, which checks PSN if that
 * member is streaming and if ten seconds have passed. So the overlay being on
 * screen is what makes the polling happen, and closing OBS is what stops it.
 * Nothing runs at three in the morning for somebody who is asleep.
 *
 * The cost is one request every ten seconds per person actually streaming,
 * which is a rounding error against Cloudflare's daily allowance, and the work
 * behind it is gated four separate ways in live.mjs.
 */
const REFRESH = 10;

/**
 * AND SIXTY WHEN WE KNOW THEY ARE NOT ON AIR.
 *
 * Martin, 16 September, reading the D1 bill: *"i wounder if we can detect
 * people being live, if it comes back False can we not force close or stop
 * respoening to the overlay till its picked up for live only"*. He is right,
 * and the numbers are stark: OBS keeps a browser source running whether or not
 * the scene is on air, so somebody who leaves it open all day was ringing this
 * page 8,640 times a day and the Worker another 8,640, for nothing.
 *
 * WE ONLY SLOW DOWN WHEN WE ACTUALLY KNOW. A member with a linked channel that
 * Twitch says is dark is a fact. A member with no channel linked is not: the
 * overlay has always worked for anybody with an account, and guessing "not
 * live" at them would leave their pop frozen with no way to find out why. They
 * keep the ten seconds.
 *
 * SIXTY, NOT FIVE MINUTES, and the reason is the data rather than the bill:
 * the Twitch check only runs every five minutes, so a page refreshing faster
 * than that is asking a question whose answer cannot have changed yet. A
 * minute means a stream is picked up within a minute of us finding out.
 */
const IDLE_REFRESH = 60;

/** Twitch says dark, and Twitch was asked recently enough to be believed. */
const knownOffAir = (member, now = Date.now()) =>
  Boolean(String(member?.twitch_login ?? '').trim()) &&
  !(Number(member?.live_since) > 0 && Number(member?.live_checked_at) > now - LIVE_STALE_MS);

/**
 * Nothing older than half an hour is worth announcing.
 *
 * Somebody plays offline all evening, syncs at midnight, and forty trophies
 * land at once. Without a ceiling the overlay would work through them one
 * every twenty seconds for a quarter of an hour, long after anybody watching
 * had gone. The marker still moves past all of them, so the backlog is skipped
 * rather than queued.
 */
const FRESH_MS = 30 * 60 * 1000;

const MEMBER = `
  SELECT psn_account_id, psn_online_id, completion, points, raw_points, overlay_seen_at,
         last_update_at, twitch_login, live_since, live_checked_at
    FROM members
   WHERE psn_online_id = ? COLLATE NOCASE
     AND rank IS NOT NULL
   LIMIT 1`;

/**
 * The newest trophy this overlay has not shown.
 *
 * Reads idx_member_trophies_recent, so it is one row rather than a walk
 * through everything they have ever earned.
 */
const NEWEST = `
  SELECT t.*, mt.np_comm_id, mt.trophy_id, mt.earned_at,
         g.title AS game, g.local_started
    FROM member_trophies mt
    JOIN trophies t ON t.np_comm_id = mt.np_comm_id AND t.trophy_id = mt.trophy_id
    LEFT JOIN games g ON g.np_comm_id = mt.np_comm_id
   WHERE mt.psn_account_id = ?
     AND mt.earned_at > ?
   ORDER BY mt.earned_at DESC, t.type = 'platinum' DESC
   LIMIT 1`;

/** Trophies earned since their last update, up to this one and without it. */
const SINCE = `
  SELECT COALESCE(SUM(t.points), 0) AS points, COALESCE(SUM(t.boost), 0) AS boost
    FROM member_trophies mt
    JOIN trophies t ON t.np_comm_id = mt.np_comm_id AND t.trophy_id = mt.trophy_id
   WHERE mt.psn_account_id = ?1
     AND mt.earned_at > ?2 AND mt.earned_at <= ?3
     AND NOT (mt.np_comm_id = ?4 AND mt.trophy_id = ?5)`;

/** How many people are above them without this trophy, and with it. */
const ABOVE = `
  SELECT SUM(points > ?1) AS before, SUM(points > ?2) AS after, COUNT(*) AS others
    FROM members
   WHERE rank IS NOT NULL AND psn_account_id <> ?3`;

/**
 * THE PLACE THIS TROPHY WON, or null if it did not win one.
 *
 * It used to print prev_rank and rank, which are where they were before and after
 * their last UPDATE. So one good update put "3rd to 2nd" on every trophy for the
 * rest of the stream. Martin, 1 January: it "shows a new rank if they push to a new
 * one", and now that is what it means.
 *
 * Their saved total, plus everything since their last update, with and without this
 * trophy, each put through the board's own multiplier. Same sum as the live gap on
 * the bar. One small read of the board per trophy, not per refresh.
 */
async function climbFor(env, member, row, paid) {
  const raw = Number(member.raw_points);
  if (!Number.isFinite(raw) || member.raw_points == null || !(paid > 0)) return null;
  try {
    const at = Number(row.earned_at);
    const counted = Number(member.last_update_at) >= at;
    const since = counted
      ? null
      : await env.DB.prepare(SINCE)
          .bind(member.psn_account_id, Number(member.last_update_at) || 0, at, row.np_comm_id, row.trophy_id)
          .first();
    const without = counted ? raw - paid : raw + (Number(since?.points) || 0);
    // The time boost in the total, and in this trophy, is paid whole.
    const mine = Number(row.boost) || 0;
    const held = boostWithin(raw, member.points, member.completion);
    const extra = counted ? held - mine : held + (Number(since?.boost) || 0);
    const was = applyCompletion(without, member.completion, extra);
    const now = applyCompletion(without + paid, member.completion, extra + mine);
    const r = await env.DB.prepare(ABOVE).bind(was, now, member.psn_account_id).first();
    const from = Number(r?.before) + 1;
    const to = Number(r?.after) + 1;
    return from > to ? { from, to, total: Number(r.others) + 1 } : null;
  } catch {
    return null;
  }
}

/**
 * Where the frames live, and how many there are. See tools/trophy-frames.py.
 *
 * NOT UNDER /overlay/. They were, and they were invisible, because a Pages
 * Function beats a static file on the same path: a request for
 * /overlay/gold.png went to the /overlay/<name> route, which looked for a
 * hunter called "gold.png", found nobody and served an empty bar. The image
 * never existed as far as the browser was concerned, so the pop had a hole
 * where the trophy goes.
 *
 * Anything static this feature needs lives OUTSIDE the route's own prefix.
 */
const FRAMES = 72;
const FRAME = 104;
const METALS = { platinum: 'plat', gold: 'gold', silver: 'silver', bronze: 'bronze' };

/**
 * THE LOGO PLAYS THE TROPHY IN. Martin, 1 January, and the order is his: the
 * controller and the cup pull out a little, come back in to the line, the line takes
 * the colour of the trophy, leans, and opens like doors with the trophy behind it.
 * Then the card opens out of that.
 *
 * It is on screen for about a second and only with a trophy. The bar still carries
 * no logo ("i dont want it to be OH LET ME BRAND YOUR CHANNEL").
 *
 * EVERYTHING RUNS ON ONE CLOCK. Each part has the same duration and its moments are
 * written in seconds, so the test loop cannot drift apart, and there is no script in
 * a browser source. It has to end before the refresh, ten seconds in.
 */
const CLOCK = 8.4;
const at = (sec) => `${((sec / CLOCK) * 100).toFixed(2)}%`;
/** [seconds, css, how it eases on the way to the NEXT moment] */
const moments = (name, list) =>
  `@keyframes ${name}{${list
    .map(([t, css, ease]) => `${at(t)}{${css}${ease ? `;animation-timing-function:${ease}` : ''}}`)
    .join('')}}`;
const OUT = 'cubic-bezier(.2,.7,.3,1)';
const IN = 'cubic-bezier(.6,0,.9,.4)';
const BOTH = 'cubic-bezier(.6,0,.3,1)';

/** The block the logo and the trophy sit in, and the widest the card can be. */
const LOGO = 74 / 264;
const NAME_W = 277;
const GAIN_W = 112;

const grow = (name, width) =>
  moments(name, [
    [0, 'width:0'], [1.95, 'width:0', OUT], [2.42, `width:${width}px`],
    [7.45, `width:${width}px`, BOTH], [7.82, 'width:0'], [CLOCK, 'width:0'],
  ]);

const KEYFRAMES = [
  moments('popin', [
    [0, 'opacity:1;transform:skewX(-14deg) scale(0)', 'cubic-bezier(.2,1.5,.4,1)'],
    [0.3, 'opacity:1;transform:skewX(-14deg)'],
    [0.94, 'opacity:1;transform:skewX(-14deg)'],
    [0.97, 'opacity:1;transform:skewX(-14deg) scale(1.09)', OUT],
    [1.15, 'opacity:1;transform:skewX(-14deg)'],
    [7.82, 'opacity:1;transform:skewX(-14deg)', IN],
    [8.1, 'opacity:0;transform:skewX(-14deg) scale(0)'],
    [CLOCK, 'opacity:0;transform:skewX(-14deg) scale(0)'],
  ]),
  ...[['lefthalf', -1], ['righthalf', 1]].map(([name, way]) =>
    moments(name, [
      [0, 'transform:none'], [0.45, 'transform:none', OUT],
      [0.75, `transform:translateX(${40 * way}px)`], [0.79, `transform:translateX(${40 * way}px)`, IN],
      [0.95, `transform:translateX(${-150 * way}px)`], [CLOCK, `transform:translateX(${-150 * way}px)`],
    ])),
  moments('line', [
    [0, 'background-position:0 0;transform:none;opacity:1'],
    [0.95, 'background-position:0 0;transform:scaleX(1.5);opacity:1', OUT],
    [1.05, 'background-position:0 0;transform:none;opacity:1', BOTH],
    [1.32, 'background-position:0 100%;transform:none;opacity:1', BOTH],
    [1.42, 'background-position:0 100%;transform:scaleY(1.5) skewX(-14deg);opacity:1'],
    [1.43, 'background-position:0 100%;transform:scaleY(1.5) skewX(-14deg);opacity:0'],
    [CLOCK, 'background-position:0 100%;transform:none;opacity:0'],
  ]),
  moments('reveal', [
    [0, 'clip-path:inset(0 50%)'], [1.42, 'clip-path:inset(0 50%)', BOTH],
    [1.7, 'clip-path:inset(0 0)'], [CLOCK, 'clip-path:inset(0 0)'],
  ]),
  ...[['leftdoor', -1], ['rightdoor', 1]].map(([name, way]) =>
    moments(name, [
      [0, 'transform:none;opacity:0'], [1.41, 'transform:none;opacity:0'],
      [1.42, 'transform:none;opacity:1', BOTH],
      [1.7, `transform:translateX(${62 * way}px);opacity:1`],
      [1.71, `transform:translateX(${62 * way}px);opacity:0`],
      [CLOCK, 'transform:none;opacity:0'],
    ])),
  grow('edge', 15), grow('name', NAME_W + 3), grow('gain', GAIN_W + 3),
].join('\n');

const STYLES = `
@font-face{font-family:"Saira Semi Condensed";font-weight:700;src:url(/fonts/saira-semi-condensed-latin-700-normal.woff2) format("woff2")}
@font-face{font-family:"Saira Semi Condensed";font-weight:800;src:url(/fonts/saira-semi-condensed-latin-800-normal.woff2) format("woff2")}
:root{
  /* WHITE, like the bar. Same reason: this sits over whatever the game is
     doing, not over a page, and grey text vanishes into a bright scene. */
  --ink:#ffffff; --soft:#c3d2d4; --up:#20b899;
  --plat:#5fc0f0; --gold:#f0c419; --silver:#b9bbbe; --bronze:#e07b39;
}
*{box-sizing:border-box}
html,body{margin:0;background:transparent;overflow:hidden}
body{
  font:700 15px/1.2 "Saira Semi Condensed","Inter",system-ui,"Segoe UI",Roboto,sans-serif;
  color:var(--ink);-webkit-font-smoothing:antialiased;user-select:none;
}
/* CENTRED IN THE BOX PEOPLE WERE TOLD TO MAKE, 560 by 140, so the card opens both
   ways. Everything on it has to fit inside that or OBS cuts it off.
   NO BACKTICKS IN THESE COMMENTS: the stylesheet is a template literal and a stray
   one ends it mid sentence. That has cost a build twice. */
.stage{position:fixed;left:0;top:14px;width:560px;height:112px;display:flex;justify-content:center}
.pop{display:flex;height:112px;animation:popin ${CLOCK}s linear 1 forwards}
.pop i,.pop b,.pop em{font-style:normal;display:block}
.pop .hub,.pop .hub *,.pop .edge,.pop .body,.pop .gain{animation-duration:${CLOCK}s;animation-timing-function:linear;animation-fill-mode:both}
/* Test mode loops, because you cannot position something you can only see once. */
.pop.demo,.pop.demo .hub *,.pop.demo .edge,.pop.demo .body,.pop.demo .gain{animation-iteration-count:infinite}
.hub{position:relative;width:118px;flex:none;overflow:hidden;background:#14252a}
.logo{position:absolute;left:50%;top:50%;width:313px;height:264px;
  transform:translate(-50%,-50%) skewX(14deg) scale(${LOGO.toFixed(4)})}
/* A window each side of the line, so a half slides in behind it and is gone. */
.win{position:absolute;top:0;height:264px;overflow:hidden}
.win.l{left:-90px;width:237px}
.win.r{left:165px;width:238px}
.win i{position:absolute;top:0;width:313px;height:264px;background:url(/logo-mark.png) 0 0/313px 264px no-repeat}
.win.l i{left:90px;clip-path:inset(0 171px 0 0);animation-name:lefthalf}
.win.r i{left:-165px;clip-path:inset(0 0 0 170px);animation-name:righthalf}
/* Half white, half metal, and twice as tall as the line: sliding it is the colour
   running up. */
.line{position:absolute;left:147px;top:0;width:18px;height:264px;animation-name:line;
  background:linear-gradient(#fff 50%,var(--metal) 50%) 0 0/100% 200%}
.show{position:absolute;inset:0;display:grid;place-items:center;animation-name:reveal;
  background:color-mix(in srgb,var(--metal) 28%,#14252a)}
.door{position:absolute;top:0;bottom:0;left:50%;width:6px;margin-left:-3px;background:var(--metal)}
.door.l{animation-name:leftdoor}
.door.r{animation-name:rightdoor}
/* SEVENTY TWO REAL RENDERS, stepped through. Not a spinning icon: every frame is
   the cup lit and rasterised from an actual angle, which is why it stays sharp
   while it turns. tools/trophy-frames.py builds them. */
.turn{transform:skewX(14deg)}
.show .cup{
  display:block;width:${FRAME}px;height:${FRAME}px;background-repeat:no-repeat;
  background-size:${FRAME * FRAMES}px ${FRAME}px;
  /* TWENTY FRAMES A SECOND. It was thirty six frames over six seconds, which
     is six a second, and it read as a stutter rather than a turn. Frame rate is
     count times speed, so both changed: twice the frames in half the time. */
  animation:turn 3.6s steps(${FRAMES}) infinite;
}
@keyframes turn{ to{ background-position:-${FRAME * FRAMES}px 0 } }
/* These three open out of the trophy. Each keeps its gap inside its own width, so
   nothing shows while they are shut. */
.edge,.body,.gain{flex:none;overflow:hidden}
.edge{animation-name:edge}
.edge i{width:12px;height:100%;background:var(--metal)}
.body{animation-name:name}
.body>div{width:${NAME_W}px;height:100%;margin-left:3px;background:#101f23;display:flex;align-items:center}
.body>div>div{width:100%;transform:skewX(14deg);padding:0 26px 0 24px}
.name{font-weight:800;font-size:25px;line-height:1.08;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
/* A long one gets two lines rather than three dots. */
.name.long{font-size:20px;white-space:normal;display:-webkit-box!important;-webkit-line-clamp:2;-webkit-box-orient:vertical}
.game{color:var(--soft);font-size:15px;margin-top:4px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.gain{animation-name:gain}
.gain>div{width:${GAIN_W}px;height:100%;margin-left:3px;background:var(--up);color:#06211b;display:flex;align-items:center;justify-content:center}
.gain>div>div{transform:skewX(14deg);text-align:center}
.gain b{font-weight:800;font-size:31px;line-height:1;font-variant-numeric:tabular-nums}
.gain em{font-size:14px;line-height:1;margin-top:5px;letter-spacing:.04em;text-transform:uppercase}
/* The rarity, when there were no points to show. NOT the teal: teal is what you
   gained, and this is the reason you gained nothing. */
.gain.none>div{background:#2a474d;color:var(--ink)}
.gain.none b{font-size:26px}
/* THE RANK LINE, only when this trophy moved them up. It is the reason any of this
   is worth building: every overlay on Twitch can show a trophy, and this is the
   only one that can say somebody got overtaken. */
.climb{display:flex;align-items:center;gap:8px;margin-top:7px;font-weight:800;font-size:20px;line-height:1}
.climb s{color:#8fa5aa;text-decoration-thickness:2px}
.climb u{width:0;height:0;border:5px solid transparent;border-left-color:#8fa5aa;margin-right:-5px}
.climb span{color:color-mix(in srgb,var(--tier) 85%,#fff)}
${KEYFRAMES}
`;

const doc = (body, refresh) => `<!doctype html>
<html lang="en"><head>
<meta charset="utf-8">
${refresh ? `<meta http-equiv="refresh" content="${refresh}">` : ''}
<title>pop</title>
<style>${STYLES}</style>
</head><body>${body}</body></html>`;

/** Empty, and never cached, so the next refresh asks again. */
const nothing = (refresh = REFRESH) =>
  new Response(doc('', refresh), {
    headers: {
      'content-type': 'text/html;charset=utf-8',
      'cache-control': 'no-store',
      'referrer-policy': 'no-referrer',
      'x-content-type-options': 'nosniff',
    },
  });

/** Past this many letters the name drops to two smaller lines. */
const LONG = 21;

function card({ metal, name, game, points, rate, climb, demo }) {
  const slug = METALS[metal] ?? 'bronze';
  return `<div class="stage"><div class="pop${demo ? ' demo' : ''}" style="--metal:var(--${slug})">
    <div class="edge"><i></i></div>
    <div class="hub">
      <div class="logo"><div class="win l"><i></i></div><div class="win r"><i></i></div><div class="line"></div></div>
      <div class="show"><div class="turn"><i class="cup" style="background-image:url(/trophy/${slug}.png)"></i></div></div>
      <i class="door l"></i><i class="door r"></i>
    </div>
    <div class="body"><div><div>
      <b class="name${[...String(name)].length > LONG ? ' long' : ''}">${esc(name)}</b>
      ${game ? `<em class="game">${esc(game)}</em>` : ''}
      ${
        climb
          ? `<div class="climb" style="--tier:${
              TIER[tierFor(climb.to, climb.total)].color
            }"><s>${ordinal(climb.from)}</s><u></u><span>${ordinal(climb.to)}</span></div>`
          : ''
      }
    </div></div></div>
      ${
        /**
         * A ZERO IS A FACT, NOT AN EMPTY SPACE.
         *
         * Leon popped one on stream and the card came up with the trophy and
         * nothing where the points go. Nothing was wrong: a trophy half the
         * world already has pays nothing here by design, and one worth a single
         * raw point floors to zero once his completion multiplies it. But an
         * empty slot cannot say either of those, so in front of an audience it
         * reads as the overlay being broken.
         *
         * So when there are no points to show, the card shows the REASON there
         * are none, which is the rarity. "48.2% have this" is a fact about the
         * trophy rather than a nought against somebody's name, and it is the
         * more interesting half of why it paid nothing anyway.
         */
        points > 0
          ? `<div class="gain"><div><div><b>+${n(points)}</b><em>points</em></div></div></div>`
          : Number.isFinite(Number(rate)) && Number(rate) > 0
            ? `<div class="gain none"><div><div><b>${Number(rate).toFixed(1)}%</b><em>have it</em></div></div></div>`
            : ''
      }
  </div></div>`;
}

/**
 * SAME SEATBELT AS THE BAR, and for the same reason: a Pages Function that
 * throws hands a browser source Cloudflare's error page, which has no refresh
 * on it and therefore stays on the stream until somebody notices. An empty pop
 * is this page's normal state -- it is empty almost all of the time -- so a
 * failure simply looks like a quiet minute. See the bar's wrapper.
 */
export async function onRequestGet(context) {
  try {
    return await render(context);
  } catch (err) {
    console.error('pop failed, showing nothing:', err?.message ?? err);
    return nothing();
  }
}

async function render({ env, request, params, waitUntil }) {
  const url = mendQuery(new URL(request.url));
  const name = decodeURIComponent(params.name ?? '');

  /**
   * TEST MODE, because you cannot place a box you can only see once every few
   * hours. `?test=gold` loops a fake card forever so the source can be dragged
   * into position, and it says TEST on it so nobody watching thinks somebody
   * just earned something called Test.
   */
  const test = url.searchParams.get('test');
  if (test) {
    const metal = Object.keys(METALS).includes(test) ? test : 'gold';
    return new Response(
      doc(
        card({
          metal,
          name: 'Test trophy',
          game: 'Drag me where you want me',
          points: 412,
          climb: { from: 3, to: 2, total: 90 },
          demo: true,
        }),
        // No refresh in test mode. The loop is doing the work and a reload
        // would just restart it mid animation.
        0,
      ),
      {
        headers: {
          'content-type': 'text/html;charset=utf-8',
          'cache-control': 'no-store',
          'referrer-policy': 'no-referrer',
        },
      },
    );
  }

  const member = await env.DB.prepare(MEMBER).bind(name).first().catch(() => null);
  if (!member) return nothing();

  /**
   * RING THE BELL, DO NOT WAIT FOR THE DOOR.
   *
   * This asks the Worker to check PSN for new trophies. The page does not wait
   * for the answer and could not use it if it did: whatever the poll writes is
   * read by the next refresh, ten seconds from now. A page that waited on Sony
   * would be a browser source that goes blank whenever Sony is slow.
   *
   * The Worker decides whether to do anything at all, because that is where
   * the credential and the brakes live. From here it is one fire and forget
   * request that nobody looks at.
   */
  /**
   * THE PAGES SIDE AND THE WORKER SIDE HAVE DIFFERENT ENVIRONMENTS, and that
   * caught this out. `WORKER_BASE_URL` is declared in wrangler.toml, which
   * configures the Worker; this file runs on Pages, which never sees it. The
   * variable was simply undefined in production and the doorbell rang nowhere.
   *
   * The address is public and non-secret, so it defaults here rather than
   * becoming another thing to set in another dashboard. The override still
   * works for anybody running a copy of this somewhere else.
   */
  /**
   * OFF AIR, SO STOP ASKING. No doorbell -- the Worker's poll refuses anything
   * that is not live, so that request could only ever be answered "no" -- no
   * trophy read, no marker write, and the next refresh is a minute away rather
   * than ten seconds. One query, then nothing.
   */
  if (knownOffAir(member)) return nothing(IDLE_REFRESH);

  const worker = env.WORKER_BASE_URL || 'https://platinum-intel.martinleewilkinson1992.workers.dev';
  if (worker && typeof waitUntil === 'function') {
    waitUntil(
      fetch(`${worker}/poll/${encodeURIComponent(member.psn_online_id)}`, {
        headers: { 'user-agent': 'kraken-overlay' },
      }).catch(() => {}),
    );
  }

  const now = Date.now();

  /**
   * A FIRST RUN SHOWS NOTHING, and sets the marker to now.
   *
   * The alternative is that adding the source fires their most recent
   * platinum, which might be from March, at an audience with no idea what they
   * are looking at.
   */
  if (member.overlay_seen_at == null) {
    await env.DB.prepare('UPDATE members SET overlay_seen_at = ? WHERE psn_account_id = ?')
      .bind(now, member.psn_account_id)
      .run()
      .catch(() => {});
    return nothing();
  }

  /**
   * The whole read is wrapped, because migration 016 and 018 may not have run
   * on a given database yet and an overlay is the last place that should
   * become a stack trace. Same seatbelt the flags have.
   */
  let row = null;
  try {
    row = await env.DB.prepare(NEWEST)
      .bind(member.psn_account_id, Number(member.overlay_seen_at) || 0)
      .first();
  } catch {
    return nothing();
  }
  if (!row) return nothing();

  // Move the marker whether or not this one is fresh enough to show, so a
  // backlog is skipped rather than played out one card at a time.
  await env.DB.prepare('UPDATE members SET overlay_seen_at = ? WHERE psn_account_id = ?')
    .bind(Number(row.earned_at), member.psn_account_id)
    .run()
    .catch(() => {});

  if (now - Number(row.earned_at) > FRESH_MS) return nothing();

  /**
   * PRICED WITH THEM COUNTED, which is what every other surface will say
   * about it a few minutes from now. The poll writes the row the moment
   * the trophy pops and cannot re-run the local rarity settle, so until
   * their scan lands `trophies.points` is still the price from when they
   * did NOT have it. Leon's Sailor of the Merchant Alliance popped at
   * +604 and settled at 510 on his own page -- see withEarnerCounted().
   *
   * `last_update_at` is the cheap, exact test for whether the settle has
   * already happened: a scan is the only thing that moves it, and a scan
   * is the only thing that counts the trophy.
   */
  const paid = Number(member.last_update_at) >= Number(row.earned_at)
    ? Number(row.points) || 0
    : withEarnerCounted(row.points, row.local_earned, row.local_started, row.boost);
  const climb = await climbFor(env, member, row, paid);

  return new Response(
    doc(
      card({
        metal: String(row.type ?? '').toLowerCase(),
        name: row.name || `Trophy #${row.trophy_id}`,
        game: row.game,
        points: displayBanked(paid, member.completion, row.boost),
        rate: row.earned_rate,
        climb,
      }),
      REFRESH,
    ),
    {
      headers: {
        'content-type': 'text/html;charset=utf-8',
        // NEVER CACHED. A cached pop is either a celebration nobody sees or the
        // same one twice, and this endpoint writes on the way through.
        'cache-control': 'no-store',
        'referrer-policy': 'no-referrer',
        'x-content-type-options': 'nosniff',
      },
    },
  );
}
