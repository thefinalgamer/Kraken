/**
 * The stream overlay bar. GET /overlay/<psn online id>
 *
 * A browser source for OBS, not a page on the site. It has no header, no
 * footer, no navigation and no background: it is one line of numbers that sits
 * on top of somebody's gameplay.
 *
 * IT CARRIES NO BRANDING, AND THAT IS THE DESIGN. No mark, no server name, no
 * address. Martin's rule, and he is right about it:
 *
 *   "i dont want it to be OH LET ME BRAND YOUR CHANNEL"
 *
 * An overlay that advertises somebody else's Discord comes off the layout in a
 * week. This one earns its place by being useful to the streamer, and it gets
 * found the way these always get found: chat asks what the bar is and the
 * streamer answers. That is a better funnel than a logo, because the person
 * asking already wants it.
 *
 * THREE ZONES, and the middle is the only one that can be switched off:
 *
 *   left    the game on screen, from their own library, and this stream
 *   middle  ours: what the game has paid them and their position, overall and on
 *           the console they are playing
 *   right   their cabinet, which is what every other overlay shows
 *
 * THE LOOK IS MARTIN'S, 1 January, and most of it is what he turned down. Solid
 * blocks were "slapped on top": the bar is see-through and fades, "so it looked
 * apart of the game". The multiplier and the game's own cups went, because a viewer
 * had no way to know what they were.
 *
 * WHAT IT DOES NOT KNOW YET. "The game on screen" is really "the last game the
 * scan saw them play", so it moves when they run /update rather than when they
 * change disc. The live version of that needs PSN polled once a minute while
 * they stream, which is a later step and carries a real risk (see
 * claude/stream-overlay-spec.md). Everything here reads D1 and nothing else,
 * so this step cannot hurt the board.
 */

import { esc, n, barShade, mendQuery, secureUrl, tierFor, TIER } from '../_lib/page.js';
import { displayBanked, applyCompletion, boostWithin, withEarnerCounted } from '../../shared/scoring.mjs';
import { earnedBoostSql, ownValueSql } from '../../shared/times.mjs';

/**
 * How often OBS repaints it.
 *
 * A meta refresh rather than a script, because the whole site ships no
 * JavaScript and a browser source has no reason to be the exception. Sixty
 * seconds is well inside how often the numbers can actually change: the scan
 * runs nightly, and even the live version of this could only move once a
 * minute.
 */
const REFRESH = 60;

/**
 * A MINUTE WHEN TWITCH SAYS THEY ARE DARK. It was five, and five was too long.
 *
 * The bar is not empty off air -- it still shows rank, cabinet and the last
 * game, which is what somebody dragging it into a scene needs to see -- so it
 * keeps rendering rather than going blank.
 *
 * WHY IT CAME DOWN. Martin, 2 October: "my worry would be if the person does
 * /setgame off stream and is waiting for it to change before going live". He is
 * right, and it is the one case five minutes could not serve. A page only ever
 * finds out as often as it asks, and the page sitting on screen when somebody
 * types the command was loaded BEFORE the pin existed -- so it was carrying the
 * old five minute timer and nothing could shorten it after the fact. The fast
 * pin refresh below is always a lap behind for exactly that reason.
 *
 * WHAT IT COSTS, with the arithmetic out loud. A source left open all day goes
 * from 288 requests to 1,440. Ten of those is about 14,000 a day against
 * Cloudflare's 100,000, so the saving this was protecting is small change at
 * the size this board actually is, and being right is worth more than it.
 * One number to put back if that ever stops being true.
 *
 * ONLY WHEN WE KNOW. No linked channel means no evidence, and the overlay has
 * always worked for anybody with an account.
 */
const IDLE_REFRESH = 60;

/**
 * A PIN IS A PERSON ACTING, AND A PERSON WILL NOT WAIT FIVE MINUTES.
 *
 * The comment above says "everything on the bar changes when a scan runs, not
 * when a second passes". That is wrong, and Leon found it the hard way:
 *
 *   "i did /set game prestream nothing, then did it about 4 or 5 mins in again"
 *   "well im 9 minutes in and still nothing"
 *
 * /setgame changes the bar the moment somebody types it, and typing it BEFORE
 * going live is the normal way to use it. Which means the one moment a streamer
 * most wants this page to react is precisely the moment the off-air backoff had
 * put it on a five minute timer. Two cycles of that is Leon's nine minutes.
 *
 * So for fifteen minutes after a pin the page refreshes every ten seconds, is
 * not treated as off air, keeps ringing the doorbell that notices they have
 * gone live, and is not cached on the way. Fifteen minutes covers typing the
 * command, finding the right scene and actually going live.
 *
 * It was two minutes at ten seconds and thirteen more at sixty, which was too
 * clever by half: the sixty second tier put Leon right back where he started
 * the moment his two minutes were up.
 *
 * The cost is bounded by the pin: ninety requests each time somebody runs
 * /setgame. live_pin_at has been sitting in migration 027 unread since it was
 * added, for exactly this.
 */
const PIN_REFRESH = 10;
const PIN_GRACE_MS = 15 * 60 * 1000;

const pinnedWithin = (member, ms, now = Date.now()) =>
  Number(member?.live_pin_at) > 0 && Number(member.live_pin_at) > now - ms;

/** Twitch says dark, and Twitch was asked recently enough to be believed. */
const knownOffAir = (member, now = Date.now()) =>
  Boolean(String(member?.twitch_login ?? '').trim()) &&
  !(Number(member?.live_since) > 0 && Number(member?.live_checked_at) > now - LIVE_PLAY_MS);

const MEMBER = `
  SELECT psn_account_id, psn_online_id, rank, points, raw_points, completion,
         platinum, gold, silver, bronze, projects, completed, live_play,
         live_since, live_checked_at, twitch_login, live_pin, live_pin_at,
         last_update_at
    FROM members
   WHERE psn_online_id = ? COLLATE NOCASE
     AND rank IS NOT NULL
   LIMIT 1`;

/**
 * The one game they touched most recently.
 *
 * ONE ROW, and it has to stay one row. This runs every sixty seconds for as
 * long as somebody streams, so a version that reads their whole library would
 * cost more on its own than the rest of the site put together. Migration 017
 * adds the index this ORDER BY needs.
 */
const PLAYING = `
  SELECT g.np_comm_id, g.title, g.platform, g.icon_url, g.trophy_count,
         ${ownValueSql()}, g.local_started, g.unobtainable, ${earnedBoostSql()} AS my_boost,
         mg.points, mg.progress, mg.earned_total,
         mg.earned_platinum, mg.earned_gold, mg.earned_silver, mg.earned_bronze
    FROM member_games mg
    JOIN games g ON g.np_comm_id = mg.np_comm_id
   WHERE mg.psn_account_id = ?
   ORDER BY COALESCE(mg.last_played_at, mg.last_earned_at, 0) DESC
   LIMIT 1`;

/**
 * One named game, for when the live poll knows better than the scan does.
 *
 * LEFT JOIN, because somebody can be twenty minutes into a game the scan has
 * never seen. The row still renders: the title and the cover come from `games`,
 * and the numbers come from the poll rather than from `member_games`.
 */
const ONE_GAME = `
  SELECT g.np_comm_id, g.title, g.platform, g.icon_url, g.trophy_count,
         ${ownValueSql()}, g.local_started, g.unobtainable, ${earnedBoostSql()} AS my_boost,
         mg.points, mg.progress, mg.earned_total,
         mg.earned_platinum, mg.earned_gold, mg.earned_silver, mg.earned_bronze
    FROM games g
    LEFT JOIN member_games mg
      ON mg.np_comm_id = g.np_comm_id AND mg.psn_account_id = ?
   WHERE g.np_comm_id = ?
   LIMIT 1`;

/**
 * How long a live note is trusted.
 *
 * The poll only runs while somebody is streaming with the overlay up, so the
 * moment they stop, this stops being written. Fifteen minutes later the bar
 * quietly goes back to what the scan knows, rather than insisting forever that
 * they are still on the game they finished last night.
 */
const LIVE_PLAY_MS = 15 * 60 * 1000;

/**
 * What has landed during THIS stream: in this game, and in all of them.
 *
 * A COUNT, and one of the very few on this project. The usual objection is
 * scale: counting over `games` reads a 26,000 row table to print a number
 * nobody asked for. This reads a handful of rows through
 * idx_member_trophies_recent, scoped to one member and one evening, and there is
 * no stored figure to print instead because "since they went live" is a window
 * that only exists while they are live.
 */
const ON_STREAM = `
  SELECT COUNT(*) AS c, SUM(np_comm_id = ?) AS here FROM member_trophies
   WHERE psn_account_id = ?
     AND earned_at >= ?`;

/**
 * The same trophies with their prices, for "+64 pts".
 *
 * THREE ROWS A TROPHY, so it is only asked when the count has moved since the last
 * repaint. Somebody can earn three hundred in a night, and this page repaints every
 * ten seconds.
 */
const STREAM_PRICES = `
  SELECT t.*, mt.earned_at, g.local_started
    FROM member_trophies mt
    JOIN trophies t ON t.np_comm_id = mt.np_comm_id AND t.trophy_id = mt.trophy_id
    LEFT JOIN games g ON g.np_comm_id = mt.np_comm_id
   WHERE mt.psn_account_id = ?
     AND mt.earned_at >= ?
   ORDER BY mt.earned_at DESC
   LIMIT 500`;

/** Their place on one console's board, and how many are on it. */
const CONSOLE_PLACE = `
  SELECT c.rank,
         (SELECT COUNT(*) FROM member_consoles x WHERE x.console = c.console) AS total
    FROM member_consoles c
   WHERE c.psn_account_id = ? AND c.console = ?`;

/**
 * The console a game's points go on: the newest it names, the same rule as
 * jobs/lib/consoles.mjs. A list shared by PS3 and Vita is a PS3 game.
 */
const consoleOf = (platform) =>
  ['PS5', 'PS4', 'PS3', 'Vita'].find((c) =>
    String(platform ?? '').toUpperCase().includes(c.toUpperCase())) ?? null;

/** Ranked members, for the "of 70". Stored, never counted per request. */
const TOTAL = `
  SELECT COUNT(*) AS c FROM members
   WHERE rank IS NOT NULL AND last_update_at IS NOT NULL`;

/**
 * The person one place above them.
 *
 * "32nd of 71" says where you are. It does not say whether 31st is a thousand
 * points away or forty, which is the question anybody looking at their own rank
 * is actually asking, and the one that makes a stream chase something.
 *
 * One row, straight off the rank. Nothing is computed here beyond a
 * subtraction of two stored numbers.
 */
const AHEAD = `
  SELECT rank, points FROM members
   WHERE rank = ? AND rank IS NOT NULL
   LIMIT 1`;

const CUP = `<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
  <path d="M6 2h12v6a6 6 0 0 1-12 0V2z"/>
  <path d="M6 4H4a2 2 0 0 0-2 2v1a5 5 0 0 0 3.8 4.9l.5-2A3 3 0 0 1 4 7V6h2V4z"/>
  <path d="M18 4h2a2 2 0 0 1 2 2v1a5 5 0 0 1-3.8 4.9l-.5-2A3 3 0 0 0 20 7V6h-2V4z"/>
  <path d="M11 14h2v4h-2z"/><path d="M7 20h10v2H7z"/></svg>`;


/**
 * Games started against finished.
 *
 * THREE GREY RECTANGLES WERE UNREADABLE at overlay size. A controller inside a
 * ring says "games" instantly to anybody who has held a pad. Martin, holding
 * the PS5 card icon up against the old one: "i love this icon with controller
 * and ring around it i think it would make a much better icon".
 */
const PAD = `<svg viewBox="0 0 24 24" aria-hidden="true">
  <circle cx="12" cy="12" r="10.2" fill="none" stroke="var(--accent)" stroke-width="1.9"/>
  <path fill="currentColor" fill-rule="evenodd" d="M8.5 9.4h7c1.8 0 3.2 1.5 3.35 3.3l.2 2.2
    c.1 1.05-.65 1.9-1.65 1.9-.5 0-1-.22-1.32-.62l-1.2-1.48H9.12l-1.2 1.48
    c-.32.4-.82.62-1.32.62-1 0-1.75-.85-1.65-1.9l.2-2.2C5.3 10.9 6.7 9.4 8.5 9.4z
    M8.55 11.5a1 1 0 1 0 0 2 1 1 0 0 0 0-2z
    M15.45 11.5a1 1 0 1 0 0 2 1 1 0 0 0 0-2z"/>
</svg>`;

/** 1st, 2nd, 3rd, and the four teens that break the pattern. */
const ordinalMark = (v) => {
  const i = Math.abs(Math.floor(Number(v) || 0)) % 100;
  if (i >= 11 && i <= 13) return 'th';
  return { 1: 'st', 2: 'nd', 3: 'rd' }[i % 10] ?? 'th';
};

/** The most room a game's name gets, in pixels at full size. See responsive(). */
const TITLE_FULL = 285;

/** Its letters, against 19 for the numbers. It was 22 and the loudest thing on the bar. */
const TITLE_PX = 18;

/** Everything that happens when a trophy lands starts this long after the page loads. */
const START = 0.6;

const STYLES = `
@font-face{font-family:"Saira Semi Condensed";font-weight:700;src:url(/fonts/saira-semi-condensed-latin-700-normal.woff2) format("woff2")}
@font-face{font-family:"Saira Semi Condensed";font-weight:800;src:url(/fonts/saira-semi-condensed-latin-800-normal.woff2) format("woff2")}
:root{
  /* WHITE, NOT GREY. Martin: "the gray text is almost impossible to see with
     backgrounds so keep it white". He is right, and it is the one place on this
     project where the site's palette does not transfer: a page has a dark
     surface behind it and this has whatever the game is doing. Everything is
     white or near white now, and the hierarchy is carried by weight, size and a
     shadow instead of by fading text out. */
  --ink:#ffffff; --soft:#eaf2f0; --faint:#d3dedb;
  --accent:#2ccbaa; --brass:#f0c357;
  --plat:#5fc0f0; --gold:#f0c419; --silver:#d2d5d7; --bronze:#eb965f;
  /* PURPLE MEANS THIS STREAM. It is the one colour on this bar that belongs to
     Twitch rather than to PlayStation, which is the point: everything in it was
     earned while people were watching. */
  --live:#b98cff;
}
*{box-sizing:border-box}
html,body{margin:0;background:transparent}
body{
  /* SIZE IS A DIAL. Everything below is in em off this one number, so
     ?scale=125 makes the whole bar bigger without a single value being tuned
     by hand. People said the text was small; people also stream at 1080 and at
     1440, so one fixed size was never going to suit both. */
  font-size:calc(19px * var(--s, 1));font-weight:700;
  font-family:"Saira Semi Condensed","Inter",system-ui,"Segoe UI",Roboto,sans-serif;
  line-height:1;color:var(--ink);-webkit-font-smoothing:antialiased;user-select:none;
}
.bar{
  position:fixed;left:0;right:0;display:flex;align-items:center;
  height:calc(2.527em);padding:0 .5em 0 0;
  background:linear-gradient(180deg,rgba(8,16,15,.66) 0%,rgba(8,16,15,.92) 100%);
  /* IT FADES INTO THE GAME, and that is the whole look. Martin, on a version with
     solid blocks: the old one "was faded so it looked apart of the game not slapped on
     top". Nothing on this bar has a background of its own except the small console tag.
     The shadow does the heavy lifting over a bright game: every scrap of text sits on
     its own dark edge, so nothing depends on the panel behind it. */
  text-shadow:0 1px 2px rgba(0,0,0,.9), 0 0 6px rgba(0,0,0,.5);
}
.bar.bottom{bottom:0;box-shadow:0 -10px 26px rgba(0,0,0,.36)}
.bar.top{top:0;box-shadow:0 10px 26px rgba(0,0,0,.36)}
/* FLEX:NONE, AND THIS IS THE OVERLAP BUG.
   Every segment is white-space:nowrap, and a nowrap flex item that is allowed
   to shrink does not wrap and does not clip: it keeps its text at full width
   and slides it over its neighbour. So "00.0h" sat on top of the boost chip and
   the chase sat on top of the cabinet, and nothing anywhere reported a problem.
   Segments now hold their size and the bar sheds whole segments instead, in the
   order below. Clipping is the last resort rather than the first symptom. */
.zone{display:flex;align-items:center;min-width:0;flex:none}
.seg{flex:none}
.bar{overflow:hidden}
.zone.mid{margin:0 auto}
.spacer{flex:1}
.seg{display:flex;align-items:center;gap:.42em;padding:0 .7em;height:2.527em;white-space:nowrap;position:relative}
/* Thin and leaning, like everything on the site. */
.seg + .seg::before,.zone.mid .seg::before,.s-comp::before{content:"";position:absolute;left:0;top:.58em;bottom:.58em;width:2px;
  transform:skewX(-14deg);background:rgba(255,255,255,.2)}
.s-cab::before,.zone.mid .seg + .seg::before{display:none!important}
/* Flush to the edge and melting into the bar on its other side. */
.cover{width:4.2em;height:2.527em;flex:none;object-fit:cover;margin-left:-.7em;
  -webkit-mask-image:linear-gradient(90deg,#000 72%,transparent);mask-image:linear-gradient(90deg,#000 72%,transparent)}
.game{font-weight:800;font-size:${(TITLE_PX / 19).toFixed(3)}em;line-height:1.3;max-width:${(TITLE_FULL / TITLE_PX).toFixed(2)}em;overflow:hidden;text-overflow:ellipsis}
.plat-chip{font-size:.69em;padding:.32em .48em;background:rgba(255,255,255,.17);color:var(--ink)}
.num,.pctv,.rank,.gap,.pts,.con,.cups span,.tally{font-variant-numeric:tabular-nums}
.pctv{min-width:2.15em}
.s-comp .pctv{font-size:.895em;color:var(--soft)}

/* THE LEVEL BAR. Martin: "love the 10 slash bars thats smart". One block for every
   ten per cent, lit in the metal the site would use, and the one being worked on
   glows. */
.level{display:flex;gap:.16em;margin-left:.15em}
.lv-none{--a:#5ff5d6;--b:#1fc4a2;--g:44,203,170}
.lv-b{--a:#ffb27a;--b:#e8702a;--g:232,112,42}
.lv-s{--a:#ffffff;--b:#aeb6bd;--g:210,220,228}
.lv-g{--a:#ffe98a;--b:#f0b90e;--g:240,196,25}
.lv-p{--a:#b5e6ff;--b:#3aa9ea;--g:95,192,240}
.lv-ok{--a:#5ff5d6;--b:#1fc4a2;--g:44,203,170}
/* THE WAVE, on the lit ones only: "move up and down a little bit so the bar looks
   alive". TWO AND A HALF SECONDS ROUND, because four of them are one repaint on air,
   so the page reloading does not make them jump. */
.level>span.on{animation:wave 2.5s ease-in-out infinite;animation-delay:calc(var(--i) * .3s - 5s)}
@keyframes wave{0%,100%{transform:translateY(-.1em)}50%{transform:translateY(.1em)}}
.bk{display:block;position:relative;width:.63em;height:1.16em;overflow:hidden;transform:skewX(-14deg);background:rgba(255,255,255,.12)}
.bk i{position:absolute;left:0;top:0;bottom:0}
.bk .had{background:linear-gradient(180deg,var(--a),var(--b))}
.bk .live{background:linear-gradient(180deg,#d9bcff,#9a5cff)}
.full .bk{box-shadow:0 0 .47em rgba(var(--g),.7)}
.full.air .bk{box-shadow:0 0 .47em rgba(176,125,255,.75)}
.now .bk{animation:charge 2.5s ease-in-out infinite;--c:var(--g)}
.streaming .now .bk{--c:176,125,255}
@keyframes charge{
  0%,100%{box-shadow:0 0 .2em rgba(var(--c),.25);background-color:rgba(var(--c),.16)}
  50%{box-shadow:0 0 .6em rgba(var(--c),.8);background-color:rgba(var(--c),.46)}
}

/* A TROPHY LANDING. Only in a page that knows what it was showing ten seconds ago,
   see the was= note in render(). The blocks go off one after another, and if the
   trophy took them over a line the whole bar changes metal as they do. */
.up .bk i{animation:fill .8s cubic-bezier(.2,.7,.3,1) ${START}s backwards}
@keyframes fill{from{left:var(--l0);width:var(--w0)}}
.up .bk .before{background:linear-gradient(180deg,var(--a),var(--b));opacity:0;
  animation:before .01s linear calc(${START}s + var(--i) * .06s) backwards}
@keyframes before{from,to{opacity:1}}
.up .fresh.full .bk{animation:unlit .01s linear calc(${START}s + var(--i) * .06s) backwards}
.up .fresh.now .bk{animation-delay:calc(${START}s + var(--i) * .06s)}
@keyframes unlit{from,to{box-shadow:none}}
.up .on .bk::after{content:"";position:absolute;inset:0;background:#fff;opacity:0;
  animation:flash .45s ease-out calc(${START}s + var(--i) * .06s)}
@keyframes flash{from{opacity:1}to{opacity:0}}
.up .on .hop{display:block;animation:hop .35s ease-out calc(${START}s + var(--i) * .06s)}
@keyframes hop{from{transform:scaleY(1.4)}to{transform:none}}

/* NUMBERS ROLL OVER, like the counter in an old car. Martin, shown that against a
   bump: "b is much better". The hidden digit holds the width and the baseline. */
.dg{display:inline-block;position:relative;clip-path:inset(-.14em -.05em)}
.dg>s{visibility:hidden;text-decoration:none}
.dg>em{position:absolute;left:0;right:0;top:0;text-align:center;font-style:normal;transform:translateY(calc(var(--y) * -1.3em));
  animation:roll .85s cubic-bezier(.2,.7,.3,1) calc(${START}s + .12s + var(--o) * .12s) backwards}
.dg>em>q{position:absolute;left:0;right:0;top:calc(var(--k) * 1.3em);quotes:none}
@keyframes roll{from{transform:none}}
/* A number getting longer makes its own room, or there is a hole before it starts. */
.wider{display:inline-block;max-width:1em;animation:wider .4s ease-out ${START}s backwards}
@keyframes wider{from{max-width:0;opacity:0}}

.onstream{color:var(--live);font-weight:800}
.tally svg{width:.9em;height:.9em;margin:0 .25em 0 .2em;vertical-align:-.1em}
.won{color:var(--accent)}
.ic{width:.95em;height:.95em;flex:none}
.ic.pad{width:1.2em;height:1.2em}
.ic svg{width:100%;height:100%;display:block}
.cups{display:flex;align-items:center;gap:.8em}
.cups>span{display:flex;align-items:center;gap:.26em;font-weight:800}
.cups svg{width:.85em;height:.85em}
.c-plat{color:var(--plat)} .c-gold{color:var(--gold)}
.c-silv{color:var(--silver)} .c-bron{color:var(--bronze)}
.pts{font-weight:800}
.pts>b{font-size:1.158em;font-weight:800;color:var(--accent)}
.pts .max{color:var(--soft);font-weight:700;font-size:.895em;margin-left:.35em}
/* IN THE COLOUR OF THEIR TIER, like every place on the site. */
.rank{font-weight:800;font-size:1.47em;color:color-mix(in srgb,var(--t) 85%,#fff)}
.rank sup{font-size:1em;vertical-align:baseline}
.of{color:var(--soft);font-size:.895em}
/* HOW FAR TO THE NEXT ONE. "32nd of 71" says where you are and nothing about
   whether 31st is forty points away or four thousand, which is the only
   question anybody looks at their own rank to answer. */
.gap,.con{color:var(--soft);font-size:.895em}
.gap>b{color:var(--ink);font-weight:700}
/* Overtaken on points, not yet on the board. */
.gap.past>b{color:var(--accent);font-weight:800;text-transform:uppercase;letter-spacing:.04em}
.con{margin-left:.5em}
.con b{font-size:1.17em;font-weight:800;color:color-mix(in srgb,var(--t) 85%,#fff)}
.warn{color:var(--gold);font-weight:800}
.miss{padding:0 .9em;color:var(--soft)}
`;

/**
 * A number, or a number rolling over from the one it was.
 *
 * Rolls the way it moved, so the gap to the next place counts DOWN. Every digit goes
 * through the ones in between, the last one first. A new digit on the front rolls in
 * from nothing.
 */
function roll(now, was) {
  if (was == null || was === now) return n(now);
  const up = now > was;
  const a = [...n(was)].reverse();
  let order = 0;
  return [...n(now)]
    .reverse()
    .map((to, i) => {
      const from = a[i] ?? '';
      if (to === from) return to;
      // A comma that was not there before slides open with the digit in front of it.
      if (!/\d/.test(to)) return from ? to : `<span class="wider">${to}</span>`;
      const steps = [/\d/.test(from) ? from : '&nbsp;'];
      if (/\d/.test(from)) {
        for (let v = Number(from); v !== Number(to);) {
          v = (v + (up ? 1 : 9)) % 10;
          steps.push(v);
        }
      } else steps.push(to);
      const o = order;
      order += 1;
      return `<span class="dg${from ? '' : ' wider'}" style="--y:${steps.length - 1};--o:${o}"><s>${to}</s><em>${steps
        .map((d, k) => `<q style="--k:${k}">${d}</q>`)
        .join('')}</em></span>`;
    })
    .reverse()
    .join('');
}

/**
 * Ten blocks, one for every ten per cent.
 *
 * THE COLOUR CLIMBS: bronze, silver, gold, platinum if it is in, teal at 100.
 *
 * The rule itself lives in barShade so this bar and the two on the website
 * cannot disagree, which they already had: a finished game went green there
 * and stayed platinum here, and Leon has both open at once. A plain teal bar was
 * tried on 1 January and Martin turned it down: "people liked the bronze to silver to
 * gold to plat".
 *
 * NOT COLOURED BY TROPHY TYPE, still. That was the other obvious reading and it
 * cannot be honest: PSN's progress percentage is weighted and the trophy counts are
 * not, so the parts would add up to a different width than the number beside them.
 *
 * THE PURPLE END is the share of it that landed this stream. Trophy counts, not the
 * weighted percentage, so it is an approximation of a weighted thing. That is honest
 * enough because the lit width still equals the number printed beside it; only the
 * split inside it is by count.
 *
 * `was` is the same three figures ten seconds ago, when a trophy has just landed.
 */
function levelBar(now, was) {
  const part = (v, i) => Math.max(0, Math.min(1, (v - i * 10) / 10));
  const split = (x, i) => {
    const old = x.progress * (1 - (x.got > 0 ? Math.min(1, x.live / x.got) : 0));
    return [part(old, i), part(x.progress, i)];
  };
  const pc = (v) => `${Number((v * 100).toFixed(1))}%`;
  const turned = was && was.shade !== now.shade;

  const blocks = Array.from({ length: 10 }, (_, i) => {
    const [had, all] = split(now, i);
    const [had0, all0] = was ? split(was, i) : [had, all];
    const from = (l, w) => (was ? `;--l0:${pc(l)};--w0:${pc(w)}` : '');
    const cls = [
      all > 0 ? 'on' : '',
      all >= 1 ? 'full' : '',
      all >= 1 && had < 1 ? 'air' : '',
      // Not lit until its turn comes, or the glow gives the ending away.
      was && all > 0 && (all0 < 1 || turned) ? 'fresh' : '',
      all < 1 && now.progress < 100 && now.progress >= i * 10 ? 'now' : '',
    ].filter(Boolean).join(' ');
    return `<span${cls ? ` class="${cls}"` : ''} style="--i:${i}"><span class="hop"><span class="bk">${
      had > 0 || had0 > 0 ? `<i class="had" style="width:${pc(had)}${from(0, had0)}"></i>` : ''
    }${
      turned && had0 > 0 ? `<i class="before lv-${was.shade}" style="width:${pc(had0)}"></i>` : ''
    }${
      all > had || all0 > had0
        ? `<i class="live" style="left:${pc(had)};width:${pc(all - had)}${from(had0, all0 - had0)}"></i>`
        : ''
    }</span></span></span>`;
  }).join('');
  return `<span class="level lv-${now.shade}${now.live > 0 ? ' streaming' : ''}${was ? ' up' : ''}">${blocks}</span>`;
}

const progressOf = (g) => Math.max(0, Math.min(100, Math.round(Number(g?.progress) || 0)));

function leftZone(g, { points = '', stream = null, money = true, was = null } = {}) {
  if (!g) {
    return `<span class="zone"><span class="miss">Nothing scanned yet</span></span>`;
  }
  const total = Number(g.trophy_count) || 0;
  const got = Number(g.earned_total) || 0;
  const progress = progressOf(g);
  const label = consoleOf(g.platform) ?? g.platform;
  const level = { progress, got, live: stream?.here ?? 0, shade: barShade(g) };

  return `<span class="zone">
    <span class="seg">
      ${
        g.icon_url
          ? `<img class="cover" src="${esc(secureUrl(g.icon_url))}" alt="">`
          : '<span class="cover"></span>'
      }
      ${label ? `<span class="plat-chip">${esc(label)}</span>` : ''}
      <span class="game">${esc(g.title)}</span>
      ${Number(g.unobtainable) === 1 ? '<span class="warn" title="Flagged">&#9888;</span>' : ''}
    </span>
    <span class="seg">
      <span class="ic">${CUP}</span>
      <span class="num">${roll(got, was?.got)}/${n(total)}</span>
      ${levelBar(level, was && { progress: was.progress, got: was.got, live: was.here, shade: was.shade })}
      <span class="pctv">${roll(progress, was?.progress)}%</span>
    </span>
    ${points}
    ${
      /*
       * HOW THE STREAM IS GOING. Somebody who turns up an hour in cannot tell whether
       * it has been a great night or a dead one, and nothing on the bar said. Every
       * game counts, not only this one. Not drawn until there is something to say:
       * "+0" is a nought against somebody's name.
       *
       * The points are ours, so they go with the middle when it is switched off.
       */
      stream?.count > 0
        ? `<span class="seg s-stream"><span class="onstream">This stream</span><span class="tally">+${roll(
            stream.count, was?.count,
          )}${CUP}${
            money && stream.points > 0
              ? `<span class="won">+${roll(stream.points, was?.points ?? undefined)} pts</span>`
              : ''
          }</span></span>`
        : ''
    }
  </span>`;
}

/**
 * The points for the game moved LEFT, next to the game they belong to, and
 * they are still part of "ours": hiding the middle with ?mid=0 takes them with
 * it. Martin: "could we have the game points how much its worth on the left
 * hand side next to the time, still count it as the middle section so if people
 * hide our side of things it hides".
 */
function gamePoints(m, g, was = null) {
  if (!g) return '';
  const max = displayBanked(g.max_points, m.completion, g.boost);
  const got = displayBanked(g.points, m.completion, g.my_boost);
  /**
   * LABELLED, because two bare fractions side by side is a riddle.
   *
   * The bar reads "47/52" for trophies and then "213 of 253 pts" for points, and at
   * first nothing said which was which. Martin: "so its clear what thats for".
   */
  return `<span class="seg s-pts">
    <span class="pts"><b>${roll(got, was?.paid)}</b><span class="max">of ${n(max)} pts</span></span>
  </span>`;
}

/**
 * Ours: where they sit, how far the next place is, and where they sit on the console
 * they are playing.
 */
function midZone(m, total, ahead, points, place, was = null) {
  const shade = (rank, of) => TIER[tierFor(rank, of)].color;
  /**
   * ONE SEGMENT, NOT TWO. "31st" and the chase belong together.
   *
   * They were separate, which cost a divider and a helping of padding to say
   * one thing in two halves, and it meant the more useful half went first when
   * the bar ran out of room. Martin: "add rank 31st xxxx points to 30?"
   *
   * "OF 71" WENT WITH IT. It says how big the field is; the chase says what to
   * do about it, in the same space. On a bar where every pixel is contested,
   * the actionable half wins.
   */
  return `<span class="zone mid">
    <span class="seg">
      <span class="rank" style="--t:${shade(m.rank, total)}">${n(m.rank)}<sup>${ordinalMark(m.rank)}</sup></span>
      ${
        /**
         * The chase. Only when there is somebody to chase: first place gets
         * nothing rather than a "0 to 0th", and a member the rescore has not
         * placed yet gets nothing rather than a wrong number. With nobody
         * ahead the segment falls back to the field size, so the rank is never
         * left sitting on its own with no context at all.
         */
        ahead
          ? (() => {
              /**
               * THE RANK ITSELF DOES NOT MOVE, only the gap. Ranks are awarded
               * by the rescore and nothing else, so a bar that promoted somebody
               * to 30th before the board had would be the one number on this
               * project that is a claim rather than a reading.
               *
               * What it can say honestly is that the gap is gone. "PAST 30TH"
               * is true the moment it is, it is the most interesting thing that
               * happens on this bar all night, and it says plainly that the
               * next update is where it counts.
               */
              const gap = Number(ahead.points) - Number(points);
              return gap > 0
                ? `<span class="gap s-gap"><b>${roll(gap, was?.gap > 0 ? was.gap : undefined)}</b> to ${n(ahead.rank)}${ordinalMark(ahead.rank)}</span>`
                : `<span class="gap s-gap past"><b>past</b> ${n(ahead.rank)}${ordinalMark(ahead.rank)}</span>`;
            })()
          : `<span class="of">of ${n(total)}</span>`
      }
      ${
        place
          ? `<span class="con" style="--t:${shade(place.rank, place.total)}"><b>${n(place.rank)}${ordinalMark(
              place.rank,
            )}</b> on ${place.console}</span>`
          : ''
      }
    </span>
  </span>`;
}

/**
 * THE CABINET MOVES LIVE TOO, and it is the third time this exact complaint has
 * been made. JFL__Leon, 5 October: "dont know how it took me this long to
 * notice but these dont update live".
 *
 * He is right, and he was right the previous two times - the game's counts in
 * September, then the gap to the next rank a few days later. Both were the same
 * shape: half the bar seconds old, half of it from their last /update, with
 * nothing saying which. His four cups were a platinum, three golds, three
 * silvers and four bronzes behind - one session's worth.
 *
 * NOTHING IS INVENTED, and it is the same arithmetic the points already use:
 * their stored total, plus the difference the poll measured in the ONE game it
 * has fresh counts for. `cab` is null whenever there is no such game, and then
 * this prints exactly what it always printed.
 *
 * THE PERCENTAGE AND THE PAIR BESIDE IT MOVE TOO, since Leon asked on 2 January 2027.
 * The stream check works the percentage out with the board's own sum and leaves it in
 * the note, so this page still only prints a figure it was handed.
 */
function rightZone(m, cab, was = null) {
  const done = Number(m.completed) || 0;
  const started = Number(m.projects) || 0;
  const pc = Number(m.completion);
  const cup = (k, i) => `${CUP}<span>${roll(cab[k], was?.cab[i])}</span>`;
  return `<span class="zone">
    <span class="seg s-comp">
      <span class="ic pad">${PAD}</span>
      <span class="num">${n(done)}/${n(started)}</span>
      ${Number.isFinite(pc) && pc > 0 ? `<span class="pctv">${pc.toFixed(2)}%</span>` : ''}
    </span>
    <span class="seg s-cab">
      <span class="cups">
        <span class="c-plat">${cup('platinum', 0)}</span>
        <span class="c-gold">${cup('gold', 1)}</span>
        <span class="c-silv">${cup('silver', 2)}</span>
        <span class="c-bron">${cup('bronze', 3)}</span>
      </span>
    </span>
  </span>`;
}

/**
 * WHAT THE PAGE WAS SHOWING TEN SECONDS AGO, carried in its own address.
 *
 * A trophy landing has to look like one: the blocks light up and the numbers roll from
 * the old figure to the new. But every repaint is a fresh page with no script and no
 * memory, and OBS can have several of them open. So each page tells the next one what
 * it showed, in the address it refreshes to. No table, no write, and it cannot play
 * twice, because the page that plays it hands on the new numbers.
 *
 * Nothing here is trusted beyond moving digits from one to the other.
 */
const NOTE = /^([A-Z0-9_]{2,20})((?:~\d{1,9}){12})$/;
const SHADES = ['none', 'b', 's', 'g', 'p', 'ok'];

function readNote(raw) {
  const m = NOTE.exec(String(raw ?? ''));
  if (!m) return null;
  const [got, progress, shade, paid, here, count, points, gap, ...cab] = m[2].slice(1).split('~').map(Number);
  return { id: m[1], got, progress, shade: SHADES[shade] ?? 'none', paid, here, count, points, gap, cab };
}

const writeNote = (x) =>
  [x.id, x.got, x.progress, Math.max(0, SHADES.indexOf(x.shade)), x.paid, x.here, x.count, x.points,
    Math.max(0, x.gap), ...x.cab].join('~');

/**
 * WHAT THE BAR DROPS WHEN IT RUNS OUT OF ROOM.
 *
 * The scale dial made this unavoidable. Everything is sized in em, so
 * ?scale=150 asks for half again as much width, and JFL__Leon's bar wanted
 * 2,640 pixels of content inside a 1,920 pixel canvas. No arrangement of that
 * fits. Something has to go, and the only question is what and in what order.
 *
 * MEASURED, NOT GUESSED. The width of every letter in the font is below, so the
 * server knows how wide each part of THIS bar is before it is drawn. It used to be one
 * measured bar for everybody, and RobThanatos has 121,055 golds.
 *
 * BREAKPOINTS IN REAL PIXELS, computed here. A CSS media query cannot see --s:
 * `em` inside one means the browser's initial font size, not the page's. The
 * server knows the scale, so it does the arithmetic and emits plain pixel
 * breakpoints, which work in whatever Chromium your OBS happens to ship with
 * rather than only in the ones new enough for container queries.
 *
 * THE ORDER IS A JUDGEMENT AND IT WAS WRONG FIRST TIME. Value per pixel put the
 * cabinet third, because it is the biggest thing here and the same figures are on the
 * profile page. Martin, seeing it go: "the trophies need to be on the right
 * where they were!" The cabinet is the thing a viewer looks at. It is the last
 * structural drop now, not the third:
 *
 *   1. padding       nobody can see it go
 *   2. the console   27th on PS5, leaving the overall place
 *   3. 319/355       half of completion, keeping the percentage
 *   4. the title     clamped shorter, never removed
 *   5. completion    the percentage too
 *   6. the platform  on a PS3 stream it is half the reason anybody is watching
 *   7. this stream
 *   8. the chase     leaving the rank on its own
 *   9. the cabinet   last, and only on a canvas nobody streams at
 *  10. "of 3,548 pts"
 *
 * Never dropped: the game, the progress, the game points, and the rank.
 */
const TITLE_SHORT = 190;
const TITLE_TINY = 110;

/** Every printable letter of Saira Semi Condensed 800, in fiftieths of its size. */
const LETTERS =
  ';@GPHYP=AAFI?A?CMBKJLKMIMM??IIIGZNMHNJHMO?BNGYONLNMKJNM\\NLKBCBDC=IJDJICJJ==J=WJIJJCFCJIVIJGB>BH';

/** How wide some text is, at a size in pixels. A letter the font does not have is square. */
const wide = (text, px) =>
  [...String(text ?? '')].reduce((w, c) => {
    const i = c.charCodeAt(0) - 32;
    return w + (i >= 0 && i < LETTERS.length ? (LETTERS.charCodeAt(i) - 48) / 50 : c === '™' || c === '®' ? 0.6 : 1);
  }, 0) * px;

/** Two per cent, for the digits all being given the same width. */
const SLACK = 1.02;

function responsive(scale, { g, m, cab, stream, points, chase, place, mid }) {
  const PAD_X = 26.6;
  /** The same once the first step has tightened it: all that dropping a segment saves. */
  const TIGHT = 17.4;
  const GAP = 8;
  const title = (most) => Math.min(wide(g?.title, TITLE_PX), most);
  const label = consoleOf(g?.platform) ?? g?.platform;
  const chip = label ? wide(label, 13.1) + 12.6 + GAP : 0;
  const warn = Number(g?.unobtainable) === 1 ? 19 + GAP : 0;
  const comp = Number(m.completion) > 0 ? wide(`${Number(m.completion).toFixed(2)}%`, 17) + GAP : 0;
  const compNum = wide(`${n(m.completed)}/${n(m.projects)}`, 19) + GAP;
  const cups = ['platinum', 'gold', 'silver', 'bronze'].reduce((w, k) => w + wide(n(cab[k]), 19) + 21.1, 45.6);
  const streamW = stream?.count > 0
    ? GAP + wide(`This stream+${n(stream.count)}`, 19) + 26 +
      (mid && stream.points > 0 ? wide(`+${n(stream.points)} pts`, 19) : 0)
    : 0;
  const conW = place ? wide(`${place.rank}th on ${place.console}`, 18.5) + 8.5 + GAP : 0;
  const chaseW = mid && chase ? wide(chase, 17) + GAP : 0;

  const natural =
    (9.5 +
      (g
        ? PAD_X + 66.5 + GAP + chip + title(TITLE_FULL) + warn +
          PAD_X + 18 + GAP + wide(`${n(g.earned_total)}/${n(g.trophy_count)}`, 19) + GAP + 150 + GAP + 41 +
          (mid
            ? PAD_X + wide(n(points.got), 22) + wide(`of ${n(points.max)} pts`, 17) + 6
            : 0) +
          (streamW ? PAD_X + streamW : 0)
        : 170) +
      (mid ? PAD_X + wide(`${n(m.rank)}th`, 28) + chaseW + (chase ? 0 : 50) + conW : 0) +
      PAD_X + 22.8 + GAP + compNum + comp +
      PAD_X + cups) *
    SLACK;

  /**
   * FINE RUNGS. The first version had six big steps, so a bar eight pixels too wide
   * dropped a 181 pixel segment to find them. Every step is either small or has a small
   * one beneath it, so the bar sheds roughly what it is over by.
   */
  const segments = 2 + (mid ? 2 : 0) + (streamW ? 1 : 0) + 2;
  const steps = [
    [segments * 9, '.seg{padding:0 .46em}.cover{margin-left:-.46em}'],
    [conW, '.con{display:none}'],
    // The percentage is the number people read; the fraction beside it is the one
    // they can live without.
    [compNum, '.seg.s-comp .num{display:none}'],
    [title(TITLE_FULL) - title(TITLE_SHORT), `.game{max-width:${(TITLE_SHORT / TITLE_PX).toFixed(2)}em}`],
    [TIGHT + 22.8 + GAP + comp, '.seg.s-comp{display:none}'],
    [chip, '.plat-chip{display:none}'],
    [streamW ? TIGHT + streamW : 0, '.seg.s-stream{display:none}'],
    [chaseW, '.s-gap{display:none}'],
    /**
     * BELOW HERE IS A BAR NOBODY SHOULD BE ASKING FOR: 200 per cent on a 1280
     * canvas is a strip a tenth of the screen tall. It still has to degrade
     * rather than spill, because the scale is clamped at 200 and anything the
     * clamp allows is something somebody will type.
     */
    [title(TITLE_SHORT) - title(TITLE_TINY), `.game{max-width:${(TITLE_TINY / TITLE_PX).toFixed(2)}em}`],
    [TIGHT + cups, '.seg.s-cab{display:none}'],
    [mid && g ? wide(`of ${n(points.max)} pts`, 17) + 6 : 0, '.pts .max{display:none}'],
  ];

  let left = natural;
  const out = [];
  for (const [saves, rule] of steps) {
    if (saves <= 0) continue;
    // A little slack so a bar that only just fits is not left touching both
    // edges with nothing between the segments.
    out.push(`@media (max-width:${Math.round(left * scale) + 8}px){${rule}}`);
    left -= saves;
  }

  /**
   * THE FLOOR, once there is nothing sensible left to drop.
   *
   * Deleting another fact to win a few pixels is a bad trade, so the whole bar
   * shrinks instead, in three steps. Proportional rather than another rung, because at
   * this end the problem is that somebody has asked for a bar at double size on a canvas
   * two thirds the width. Each fires slightly BEFORE the sum thinks it is needed.
   */
  for (const [size, from] of [[17, 19], [15, 17], [13, 15]]) {
    out.push(
      `@media (max-width:${Math.round((left * from * scale) / 19 + 30 * scale)}px)` +
        `{body{font-size:calc(${size}px * var(--s, 1))}}`,
    );
  }

  return '\n' + out.join('\n');
}

/** A bare document. No shared page chrome, because this is not a page. */
const doc = (body, scale = 1, fit = '', refresh = REFRESH) => `<!doctype html>
<html lang="en"><head>
<meta charset="utf-8">
<meta http-equiv="refresh" content="${refresh}">
<title>overlay</title>
<style>${STYLES}</style>
<style>:root{--s:${scale}}${fit}</style>
</head><body>${body}</body></html>`;

/**
 * NOTHING GETS OUT OF HERE BUT AN OVERLAY.
 *
 * 13 September, on Leon's stream: the bar was replaced by a white Cloudflare
 * error page, full width, across the top of Sea of Thieves, and chat asked him
 * what was going on. Martin: *"a very embarrsing one ... i have zero clue"*.
 *
 * WHATEVER THREW IS NOT THE POINT. A Pages Function that throws hands the
 * browser source Cloudflare's own error page, and that page has no meta
 * refresh on it, so ONE bad second becomes a white banner that sits there for
 * the rest of the broadcast. The overlay cannot stop D1 having a moment; it
 * can stop that moment turning into a permanent thing on somebody's channel.
 *
 * So every path out of this file is an overlay page. A failure renders the
 * empty one -- transparent, nothing drawn -- and it carries the same sixty
 * second refresh as a good render, so the next tick repairs it by itself and
 * the streamer never touches OBS.
 *
 * NOT 500, EITHER. The status goes out as 200: some browser sources and
 * caches treat an error status as a reason to show their own message, which
 * is the thing this exists to prevent.
 */
/**
 * A FAILURE MUST RECOVER AT THE SPEED THE GOOD PAGE RUNS AT, and for three
 * weeks it did not. JFL__Leon, 9 October: "everytime he earns a trophy his
 * overlay is disapears he has to refresh".
 *
 * The empty page below has carried a refresh since 13 September, so a bad
 * second repairs itself. That was written when every overlay ran on sixty
 * seconds and the two matched. On 2 October the live bar went to TEN seconds,
 * and nobody moved this: the page that recovers became six times slower than
 * the page it recovers. One throw, and a streamer gets a full minute of
 * nothing - long enough that every single person would reach for refresh, and
 * Leon did.
 *
 * So the empty page now refreshes as fast as the bar it replaces. The gap is
 * one tick, which is a flicker, instead of a minute, which is a question in
 * chat.
 */
const FAIL_REFRESH = PIN_REFRESH;

/**
 * And write down WHY, because "it disappears sometimes" is not something
 * anybody can act on. Migration 041.
 *
 * KEPT RATHER THAN RETIRED, 1 December 2026. It was written as a temporary
 * hunt for Leon's vanishing bar and it caught nothing: empty after seven weeks
 * and something like two million renders. That is not a reason to delete it.
 * It writes only when this handler catches, which is never, so it costs
 * nothing standing here, and the day the overlay does start throwing the table
 * already exists instead of needing the fault reproduced first. 039's
 * panel_log was retired the same day precisely because it was the opposite: a
 * row a minute, forever, long after its question was answered.
 *
 * ONE ROW PER MEMBER PER MINUTE. This runs on a page that refreshes every ten
 * seconds, so without the primary key doing the throttling a single broken
 * overlay would write six rows a minute all night.
 *
 * IT CANNOT ITSELF THROW. It is running inside the handler whose whole job is
 * that nothing gets out of this file but an overlay.
 */
function noteFailure(env, name, err) {
  try {
    return env?.DB?.prepare(
      'INSERT OR IGNORE INTO overlay_errors (minute, name, message) VALUES (?,?,?)',
    )
      .bind(
        Math.floor(Date.now() / 60000),
        String(name ?? '').slice(0, 40),
        String(err?.message ?? err ?? '').slice(0, 300),
      )
      .run()
      .catch(() => {});
  } catch {
    return undefined;
  }
}

export async function onRequestGet(context) {
  try {
    return await render(context);
  } catch (err) {
    console.error('overlay failed, showing nothing:', err?.message ?? err);
    if (typeof context?.waitUntil === 'function') {
      context.waitUntil(noteFailure(context.env, context?.params?.name, err));
    }
    return new Response(doc('', 1, '', FAIL_REFRESH), {
      headers: {
        'content-type': 'text/html;charset=utf-8',
        'cache-control': 'no-store',
        'referrer-policy': 'no-referrer',
        'x-content-type-options': 'nosniff',
      },
    });
  }
}

async function render({ env, request, params, waitUntil }) {
  const url = mendQuery(new URL(request.url));
  const name = decodeURIComponent(params.name ?? '');

  // Whitelisted, never interpolated. `top` and `bottom` are the only two
  // answers and anything else is somebody guessing at a query string.
  const pos = url.searchParams.get('pos') === 'top' ? 'top' : 'bottom';
  // The middle is opt-out rather than opt-in: a member who has not read any of
  // this should still see the part that makes it ours.
  const showMid = url.searchParams.get('mid') !== '0';

  /**
   * ?scale=125 makes everything bigger.
   *
   * "text is very small" came back from more than one person, and the reason
   * one number cannot fix it is that people stream at 1080 and at 1440 with
   * layouts of every size. The whole bar is sized in em off one root value, so
   * this is a dial rather than a redesign, clamped so nobody can hand a
   * streamer a URL that draws a bar taller than their game.
   */
  const raw = url.searchParams.get('scale');
  /**
   * An ABSENT parameter is not a zero. `Number(null)` is 0, which is perfectly
   * finite, so the first version of this line clamped a plain URL with no
   * scale on it to the minimum and drew everybody's bar at 70 per cent.
   */
  const asked = raw == null || raw.trim() === '' ? NaN : Number(raw);
  const scale = Number.isFinite(asked) ? Math.min(200, Math.max(70, asked)) / 100 : 1;

  let member = await env.DB.prepare(MEMBER).bind(name).first().catch(() => null);
  if (!member) {
    /**
     * 404 WITH AN EMPTY BODY, not an error card.
     *
     * A wrong name in OBS must show nothing at all. A visible "no such hunter"
     * banner would sit across somebody's gameplay for a whole stream, and they
     * would not necessarily know where it came from.
     */
    return new Response(doc(''), {
      status: 404,
      headers: { 'content-type': 'text/html;charset=utf-8', 'cache-control': 'no-store' },
    });
  }

  /**
   * THE BAR RINGS THE DOORBELL TOO, and this is a bug fix rather than a tidy-up.
   *
   * The poll only ever ran when the TROPHY POP refreshed, so a streamer who
   * added the bar and not the pop was never polled at all. Their bar fell back
   * to whatever their last /update saw and stayed there for the whole broadcast.
   *
   * Martin found it on somebody else's stream: "this guy is playing on ps3 and
   * just synced, overlay hasnt updated and its showing an old ps5 game". He had
   * synced, so PSN knew. Nothing had asked PSN.
   *
   * It is also the quieter half of OBS's "shutdown source when not visible":
   * a pop sitting in a scene that is not on air stops refreshing, and took the
   * live data for the bar in the other scene down with it.
   *
   * FREE, because the poll has its own brakes. It refuses unless Twitch says
   * the member is live, refuses again inside ten seconds of the last one, and
   * stops entirely once the minute budget is spent. A second caller cannot
   * cost a second PSN call; it only means the poll happens when EITHER source
   * is on screen rather than one particular one.
   */
  /**
   * THE DOORBELL IS FOR PEOPLE WHO ARE ON AIR. The Worker's poll refuses
   * anybody Twitch says is dark, so ringing it for them is a request that can
   * only be answered "not live" -- and OBS keeps this page refreshing whether
   * or not the scene is live, all day, for everybody who ever added the bar.
   */
  // A pin inside the grace window overrides the backoff entirely. They are
  // about to go live, and the doorbell is what finds that out.
  const offAir = knownOffAir(member) && !pinnedWithin(member, PIN_GRACE_MS);
  const worker = env.WORKER_BASE_URL || 'https://platinum-intel.martinleewilkinson1992.workers.dev';
  if (!offAir && worker && typeof waitUntil === 'function') {
    waitUntil(
      fetch(`${worker}/poll/${encodeURIComponent(member.psn_online_id)}`, {
        headers: { 'user-agent': 'kraken-overlay' },
      }).catch(() => {}),
    );
  }

  /**
   * THE LIVE NOTE WINS WHEN IT IS FRESH.
   *
   * `live_play` is written by the poll every few seconds while they stream: the
   * game they last touched and PSN's own counts for it. The scan's row is the
   * fallback and stays the source of every number that turns into points.
   *
   * A note that fails to parse is a note that never existed. This is an
   * overlay on somebody's stream and there is no version of a broken JSON blob
   * that is worth an exception.
   */
  let live = null;
  try {
    const parsed = JSON.parse(member.live_play || 'null');
    if (parsed?.id && Date.now() - Number(parsed.at) < LIVE_PLAY_MS) live = parsed;
  } catch {
    live = null;
  }

  /**
   * THE PIN IS READ HERE, NOT WAITED FOR. Martin, 2 October: "once a person
   * /setgame change the game instantly, even if they aint playing that game.
   * only swap it if a trophy pops".
   *
   * It used to reach the bar only through the Worker's note, and `pollMember`
   * refuses anybody `isLive()` says is dark. So the normal way to use the
   * command - type it BEFORE going live - wrote a pin that nothing could act
   * on. Leon waited nine minutes and gave up; UncleUrbi waited forty-five and
   * re-ran it, which worked only because by then he was live. The grace window
   * above made the page refresh faster and fixed none of that, because the
   * refusal was at the other end.
   *
   * So the pin now beats the note, the poll, PSN's ordering and the live check
   * alike. It is a person stating what they are playing, and there is nothing
   * this page could learn from anywhere else that is better evidence than that.
   */
  const pin = String(member.live_pin ?? '').trim() || null;
  const showId = pin || (live ? live.id : null);

  let [playing, totals] = await Promise.all([
    showId
      ? env.DB.prepare(ONE_GAME).bind(member.psn_account_id, showId).first().catch(() => null)
      : env.DB.prepare(PLAYING).bind(member.psn_account_id).first().catch(() => null),
    env.DB.prepare(TOTAL).first().catch(() => null),
  ]);

  // A pin naming a game `games` has never heard of would leave the bar blank,
  // which is worse than the wrong game. /setgame checks their library before
  // it writes, so this is the belt to that braces.
  if (!playing && showId) {
    playing = await env.DB.prepare(PLAYING).bind(member.psn_account_id).first().catch(() => null);
  }

  /**
   * The scan's row, wearing the poll's numbers.
   *
   * Everything that is a COUNT comes from the live note, because it is seconds
   * old and the stored one is from their last update.
   *
   * AND NOW THE POINTS TOO, which is a change from how this read before.
   *
   * They used to stay exactly as the scan left them, on the grounds that a
   * price is the rescore's to decide and an overlay guessing at one would be
   * the single place on this project where a number is invented. That reasoning
   * was right about inventing and wrong about this: Martin watched Leon earn
   * two trophies, saw the count move and the points sit at 245 / 295 for ten
   * minutes, and called it a bug. He is right. A segment where half the numbers
   * are live and half are frozen, with nothing saying which, is worse than one
   * that is honestly stale all over.
   *
   * NOTHING IS INVENTED. `live.points` is written by the poll as a sum of the
   * `trophies.points` column over the trophies they hold, which is the same
   * arithmetic over the same stored prices that the scan itself does. The site
   * still computes no scoring; it prints a figure the Worker looked up.
   *
   * It is null until the poll has priced the game, so a game the board has
   * never scanned falls back to the scan's own number rather than to zero.
   */
  /**
   * A PINNED GAME PSN HAS NOT CAUGHT UP WITH CARRIES NO COUNTS.
   *
   * `/setgame` exists for the case where PSN's recently-played list does not
   * have the game near the top - that is the bug it fixes - so the poll can
   * write a note naming a game it has no fresh figures for, and it says so with
   * `counts: false`. Merging that would paint 0 / 52 over the scan's real
   * numbers, which is a worse lie than the wrong game was.
   *
   * The absence of the field means an older note, from before pins existed.
   * Those always carried counts, so only an explicit false opts out.
   */
  /**
   * AND THE NOTE'S COUNTS ONLY GO ON THE GAME THE NOTE WAS ABOUT.
   *
   * Now that a pin can name a game the poll has never written a note for, the
   * old test - "is there a note" - would paint one game's trophy counts onto
   * another game's row. Matching the id is the whole guard, and it also covers
   * a note that is merely stale by a game.
   */
  const shown = playing && live && live.counts !== false && live.id === playing.np_comm_id
    ? {
        ...playing,
        progress: live.progress,
        earned_total: live.platinum + live.gold + live.silver + live.bronze,
        earned_platinum: live.platinum,
        earned_gold: live.gold,
        earned_silver: live.silver,
        earned_bronze: live.bronze,
        points: Number.isFinite(live.points) ? live.points : playing.points,
        my_boost: Number.isFinite(live.points) && Number.isFinite(live.boost) ? live.boost : playing.my_boost,
      }
    : playing;

  /**
   * Their cabinet, plus whatever the poll has seen since the scan wrote it.
   *
   * SAME GUARD AS THE COUNTS AND THE POINTS: the note has to be about the game
   * being shown. A note about a different game would add one game's session to
   * another game's row and land the difference on their lifetime totals.
   *
   * CLAMPED AT ZERO because the scan can be AHEAD of the poll - they run
   * /update mid-session and `member_games` catches up while the note is still
   * the one from before it. Subtracting then would take trophies off somebody's
   * cabinet, which is the one direction this must never go.
   */
  const cabinet = (() => {
    if (!live || !playing || live.counts === false || live.id !== playing.np_comm_id) return null;
    const grew = (now, was) => Math.max(0, (Number(now) || 0) - (Number(was) || 0));
    return {
      platinum: (Number(member.platinum) || 0) + grew(live.platinum, playing.earned_platinum),
      gold: (Number(member.gold) || 0) + grew(live.gold, playing.earned_gold),
      silver: (Number(member.silver) || 0) + grew(live.silver, playing.earned_silver),
      bronze: (Number(member.bronze) || 0) + grew(live.bronze, playing.earned_bronze),
    };
  })();

  // Good until their next update, which is when the scan's own figure takes over.
  const liveCompletion = live && playing && live.id === playing.np_comm_id
    && Number.isFinite(live.completion)
    && live.rest?.upto === (Number(member.last_update_at) || 0)
    ? live.completion
    : member.completion;

  /**
   * THE CHASE MOVES LIVE TOO, and it is the same bug as the game points were.
   *
   * Martin, on the gold figure: "leons points to earn to the next rank never
   * moved untill he /update". He is right, and it is the exact complaint he
   * made about the game's points a few days earlier - "half the numbers are
   * live and half are frozen, with nothing saying which, is worse than one that
   * is honestly stale all over". The game segment was fixed then; the rank
   * segment was left behind, so the bar now updated the trophy that was earned
   * and not the one number that says what earning it was FOR.
   *
   * NOTHING IS INVENTED, and the arithmetic is the board's own. `members` holds
   * `raw_points`, the pre-multiplier sum. `playing.points` is what the scan
   * recorded for this game, in the same currency. `live.points` is what the
   * poll priced the same game at seconds ago, over the same stored
   * `trophies.points` column the scan and the rescore both sum.
   *
   * So: swap the game's stale share of the raw total for its live one, then run
   * the WHOLE thing through `applyCompletion` exactly as the rescore does.
   * Applying the multiplier to the total rather than to the difference matters:
   * it floors once, where the rescore floors once, so the figure on the bar is
   * the figure the next update will land on rather than one either side of it.
   *
   * Falls back to the stored total whenever any part is missing - a game the
   * board has never priced, a poll that has not run, a member mid-first-scan.
   */
  const livePoints = (() => {
    const stored = Number(member.points) || 0;
    const raw = Number(member.raw_points);
    // Same guard as the counts above: swapping one game's stale share of the
    // raw total for a DIFFERENT game's live one would be arithmetic on two
    // unrelated numbers. A pin the poll has no note for keeps the stored total.
    if (!live || !playing || live.id !== playing.np_comm_id) return stored;
    if (!Number.isFinite(raw) || !Number.isFinite(live.points)) return stored;
    const was = Number(playing.points) || 0;
    const now = Number(live.points) || 0;
    if (now === was) return stored;
    // The boost in each is paid whole, so it is swapped on its own.
    const wasBoost = Number(playing.my_boost) || 0;
    const nowBoost = Number.isFinite(live.boost) ? live.boost : wasBoost;
    return applyCompletion(
      raw - was + now, liveCompletion,
      boostWithin(raw, stored, member.completion) - wasBoost + nowBoost,
    );
  })();

  // From here on everything is banked and printed at the completion they are on now. A
  // game they just finished moves the pair beside it as well.
  const noted = live && playing && live.id === playing.np_comm_id && live.counts !== false;
  member = {
    ...member,
    completion: liveCompletion,
    completed: (Number(member.completed) || 0)
      + (noted && Number(live.progress) === 100 && Number(playing.progress ?? 0) < 100 ? 1 : 0),
    projects: (Number(member.projects) || 0) + (noted && playing.progress == null ? 1 : 0),
  };

  /**
   * Only while they are actually on air. Off stream there is no "tonight" to
   * count, and the query is skipped rather than returning a zero nobody asked
   * for.
   */
  const streaming = Number(member.live_since) > 0
    && Date.now() - (Number(member.live_checked_at) || 0) < LIVE_PLAY_MS;

  /**
   * SOMEBODY IS WATCHING THIS CHANGE: refresh fast and cache nothing.
   *
   * On air, or inside the fifteen minutes after a /setgame. Everybody else -
   * a source sitting in a scene nobody has looked at since Tuesday - keeps the
   * minute and the shared cache.
   */
  const quick = streaming || pinnedWithin(member, PIN_GRACE_MS);

  const note = readNote(url.searchParams.get('was'));

  let stream = null;
  if (streaming) {
    const since = Number(member.live_since);
    const c = await env.DB.prepare(ON_STREAM)
      .bind(shown?.np_comm_id ?? '', member.psn_account_id, since).first().catch(() => null);
    const count = Number(c?.c) || 0;
    // The same trophies cost the same, so a count that has not moved is not priced again.
    let points = note && note.count === count ? note.points : 0;
    if (count > 0 && !(note && note.count === count)) {
      try {
        const { results = [] } = await env.DB.prepare(STREAM_PRICES).bind(member.psn_account_id, since).all();
        // Each one banked on its own, so this is the sum of what the pops said.
        points = results.reduce((sum, t) => sum + displayBanked(
          Number(member.last_update_at) >= Number(t.earned_at)
            ? t.points
            : withEarnerCounted(t.points, t.local_earned, t.local_started, t.boost),
          member.completion,
          t.boost,
        ), 0);
      } catch {
        points = 0;
      }
    }
    stream = { here: Number(c?.here) || 0, count, points };
  }

  const on = consoleOf(shown?.platform);
  const [ahead, row] = await Promise.all([
    Number(member.rank) > 1
      ? env.DB.prepare(AHEAD).bind(Number(member.rank) - 1).first().catch(() => null)
      : null,
    showMid && on
      ? env.DB.prepare(CONSOLE_PLACE).bind(member.psn_account_id, on).first().catch(() => null)
      : null,
  ]);
  const place = Number(row?.rank) > 0 && Number(row?.total) > 0
    ? { rank: Number(row.rank), total: Number(row.total), console: on }
    : null;

  const cups = cabinet ?? {
    platinum: Number(member.platinum) || 0, gold: Number(member.gold) || 0,
    silver: Number(member.silver) || 0, bronze: Number(member.bronze) || 0,
  };
  const banked = (v, boost) => displayBanked(v, member.completion, boost);
  const figures = shown && {
    id: shown.np_comm_id,
    got: Number(shown.earned_total) || 0,
    progress: progressOf(shown),
    shade: barShade(shown),
    paid: banked(shown.points, shown.my_boost),
    here: stream?.here ?? 0,
    count: stream?.count ?? 0,
    points: stream?.points ?? 0,
    gap: ahead ? Math.round(Number(ahead.points) - livePoints) : 0,
    cab: [cups.platinum, cups.gold, cups.silver, cups.bronze],
  };
  // A TROPHY, AND NOTHING ELSE, is what sets it off. Somebody else's update moving the
  // gap is not a moment, and neither is changing game.
  const was = quick && note && figures && note.id === figures.id &&
    (figures.got > note.got || figures.count > note.count) ? note : null;

  const body = `<div class="bar ${pos}">
    ${leftZone(shown, { points: showMid ? gamePoints(member, shown, was) : '', stream, money: showMid, was })}
    ${showMid ? midZone(member, totals?.c ?? 0, ahead, livePoints, place, was) : '<span class="spacer"></span>'}
    ${rightZone(member, cups, was)}
  </div>`;

  /**
   * Where the next repaint goes: the same address, with a note of what this one showed.
   * Only while somebody is watching it change. Afterwards the note comes off again, or
   * one stale trophy would play on every repaint for the rest of the day.
   */
  const next = new URLSearchParams();
  if (pos === 'top') next.set('pos', 'top');
  if (!showMid) next.set('mid', '0');
  if (scale !== 1) next.set('scale', String(Math.round(scale * 100)));
  if (quick && figures) next.set('was', writeNote(figures));
  const goTo = (quick && figures) || url.searchParams.has('was')
    ? `;url=/overlay/${encodeURIComponent(name)}${next.size ? `?${next}` : ''}`
    : '';

  return new Response(
    doc(
      body,
      scale,
      responsive(scale, {
        g: shown,
        m: member,
        cab: cups,
        stream,
        points: { got: figures?.paid ?? 0, max: banked(shown?.max_points, shown?.boost) },
        // "past 30th" is the longest of the short ones.
        chase: ahead
          ? (figures?.gap ?? 1) > 0
            ? `${n(Number(ahead.points) - livePoints)} to ${ahead.rank}th`
            : `PAST ${ahead.rank}th`
          : '',
        place,
        mid: showMid,
      }),
      /**
       * TEN SECONDS WHENEVER SOMEBODY IS WATCHING THE THING CHANGE.
       *
       * That is two cases, and they used to be one. A pin in the last two
       * minutes was already quick. Being ON AIR was not - Leon typed /setgame
       * mid-stream and sat looking at a sixty second timer with a thirty second
       * cache behind it, which is a minute and a half of "it still not
       * changed". A live streamer is the one person guaranteed to be looking.
       *
       * The pin window is the grace one rather than the fast one now: fifteen
       * minutes covers typing it, finding your scene and going live, and it
       * costs ninety requests to do it.
       */
      `${quick ? PIN_REFRESH : offAir ? IDLE_REFRESH : REFRESH}${esc(goTo)}`,
    ),
    {
    headers: {
      'content-type': 'text/html;charset=utf-8',
      /**
       * THIRTY SECONDS, not the five minutes every other page gets.
       *
       * The bar is refreshing itself every sixty, so a five minute cache would
       * mean four of those five requests repainted the same numbers. Half the
       * refresh interval is the longest a viewer could see a stale figure
       * while still letting two streamers on the same page share a hit.
       */
      /**
       * AND NOTHING IS CACHED WHILE THEY ARE WATCHING, which is the other half
       * of Leon's minute and a half. `public, max-age=30` is shared with
       * Cloudflare's edge, so a bar that refreshed on time could still be
       * handed a copy of itself from before the pin was typed. Thirty seconds
       * of staleness is invisible on a nightly scan and unforgivable on a
       * command somebody just ran.
       */
      'cache-control': quick ? 'no-store' : 'public, max-age=30',
      // It is going into somebody else's OBS, so no referrer and no sniffing.
      'referrer-policy': 'no-referrer',
      'x-content-type-options': 'nosniff',
    },
    },
  );
}
