/**
 * One game. GET /game/<np_comm_id>
 *
 * THE FIRST PAGE ON THIS SITE THAT IS NOT ABOUT A PERSON. The board ranks
 * hunters, a hunter page lists their library, and both answer "who is winning".
 * This one answers "what am I in for" — every trophy in a game, how rare each
 * one is out in the world, how rare it is HERE, and which of the sixty-four
 * have already done it.
 *
 * THE LOCAL COLUMN IS THE WHOLE POINT. PSN's global rarity is on every trophy
 * site there has ever been. "Four of us have this and three of them are in your
 * Discord" is on none of them, and it is the number that actually makes
 * somebody open the game — so it sits beside the world figure rather than
 * behind a tab, and the sort tabs open on neither.
 *
 * COST. Reading one game is a primary-key lookup, its trophies is `trophy_count`
 * rows — forty on a normal game, a hundred and thirty-six on Minecraft — and
 * its owners is capped by the size of the server. Under two hundred rows for a
 * page that then sits in the edge cache for five minutes, which makes this
 * cheaper than the board. No pagination, because nothing here is big enough to
 * need it. `?as=` adds exactly one more row.
 *
 * THE SITE COMPUTES NOTHING, same as everywhere else. `t.points` is what the
 * bot priced that trophy at, blended with local rarity; `g.max_points` is what
 * the bot says a full completion pays. This file adds up trophy TYPES for the
 * cabinet line and nothing else.
 */

import {
  page, html, lost, linkCard, esc, n, pct, trophyGlyph, crumb, gameHref, FILL_IN_JS,
  closingState, closingLabel, isUrgent, secureUrl, DAY_MS,
} from '../_lib/page.js';
import { displayBanked, hasCompletion } from '../../shared/scoring.mjs';
import { matchNames } from '../_lib/names.js';
import { timesSql, timeCell } from '../games.js';
import { earnedBoostSql } from '../../shared/times.mjs';

/**
 * Sorts, as a whitelist. The key never reaches SQL — it picks a fragment.
 * Same rule as the hunter page: a user string in an ORDER BY is the database.
 *
 * Every one of them sorts by group FIRST, so the DLC sections stay intact
 * whichever way the trophies inside them are ordered. Sorting rarest-first
 * across the whole game would shuffle base-game and expansion trophies together
 * and destroy the only structure the console shows.
 */
const SORTS = {
  psn: { label: 'In order', sql: 't.trophy_id ASC' },
  points: { label: 'Points', sql: 't.points DESC, t.trophy_id ASC' },
  here: { label: 'Rarest here', sql: 't.local_earned ASC, t.earned_rate ASC, t.trophy_id ASC' },
  /*
   * "Rarest on PSN" IS GONE, and losing it costs nothing.
   *
   * It sorted by the world figure, which every trophy site already sorts by,
   * and on a sixty-four member server it produced almost the same order as
   * "Rarest here" — because a trophy hardly anybody on Earth has is a trophy
   * hardly anybody in the Discord has. Two tabs that mostly agree is one tab
   * and a decision to make for no reason. The world percentage is still on
   * every card; it just no longer gets its own way of arranging them.
   */
};

/**
 * PSN ORDER, and that was a choice with an argument on both sides.
 *
 * Rarest-first leads with our own data and puts the hard ones on top, which is
 * the better page for somebody deciding whether to bother. It is the worse page
 * for somebody who has decided — they are looking for the trophy they are
 * stuck on, and they know where it sits in the in-game list because they have
 * been staring at it. Sony's order is the order on their console, so it is the
 * one people can already navigate. Rarity is one tab away.
 */
const DEFAULT_SORT = 'psn';

const GAME_COLS = `np_comm_id, title, platform, icon_url, trophy_count, has_platinum,
         max_points, estimated, unobtainable, unobtainable_note, flagged_at,
         closes_at, local_started, refreshed_at`;

const GAME = `SELECT ${GAME_COLS} FROM games WHERE np_comm_id = ? LIMIT 1`;

/**
 * Which trophies in this game were earned in front of an audience.
 *
 * `on_stream` is set by the live poll and only by the live poll, which cannot
 * run unless Twitch says the member is on air. So this is not "earned by
 * somebody who streams", it is "earned while people were watching", which is a
 * different and much better fact.
 *
 * ONE HUNTER'S OWN LIVE TROPHIES, AND ONLY ON THEIR PAGE.
 *
 * This asked the whole server - one row per trophy, whoever did it first - and
 * the mark then went on every copy of the game page including the bare
 * catalogue one, which is the bug Martin reported twice. First: "this isnt his
 * profile this is just the games profile HAHA". Then, when the fix only added a
 * name to it: "it should never be on the game catalog without looking through
 * someones profile".
 *
 * He is right and the second report is the better rule. Purple is a fact about
 * a night in somebody's stream, so it belongs on the page that is about
 * somebody. The route is profile, then game, then the trophies - and the query
 * is now scoped to that hunter to match, which is what makes a bare mark
 * honest again: on a page whose header is JFL__Leon, every purple card can only
 * mean JFL__Leon, so there is no name to add and nothing left to misread.
 *
 * NOT RUN AT ALL without a hunter. See the Promise.all below: no `as`, no
 * query, no marks, one less read on the page most people land on first.
 *
 * Reads the partial index from migration 024, so it touches only flagged rows:
 * a handful, growing one at a time, live.
 */
const ON_STREAM = `
  SELECT mt.trophy_id, MIN(mt.earned_at) AS at
    FROM member_trophies mt
   WHERE mt.np_comm_id = ? AND mt.on_stream = 1
     AND mt.psn_account_id = (SELECT m.psn_account_id FROM members m
                               WHERE m.psn_online_id = ? COLLATE NOCASE)
   GROUP BY mt.trophy_id`;

/**
 * The fallback, for URLs typed by hand.
 *
 * `NPWR07110_00` is unguessable, so /game/Bloodborne is what anybody types and
 * what anybody pastes into Discord from memory. It only runs when the id lookup
 * misses, so the normal path is still one primary-key read, and it is capped at
 * one row: several editions of a game share a title and picking the one most
 * people here own is the only answer that is right more often than not.
 */
const GAME_BY_TITLE = `
  SELECT ${GAME_COLS} FROM games
   WHERE title = ? COLLATE NOCASE
   ORDER BY local_started DESC, trophy_count DESC
   LIMIT 1`;

const TROPHY_COLS = `trophy_id, name, detail, type, icon_url, hidden,
         earned_rate, points, boost, local_earned`;

const trophiesSql = (order, grouped, flags = true) => `
  SELECT ${TROPHY_COLS}${grouped ? ', group_id' : ''}${
    flags ? ', unobtainable, unobtainable_note' : ''
  }
    FROM trophies t
   WHERE t.np_comm_id = ?
   ORDER BY ${grouped ? "CASE WHEN t.group_id IS NULL OR t.group_id = 'default' THEN '' ELSE t.group_id END ASC, " : ''}${order}`;

const GROUPS = `
  SELECT group_id, name, icon_url
    FROM trophy_groups
   WHERE np_comm_id = ?
   ORDER BY CASE WHEN group_id = 'default' THEN '' ELSE group_id END ASC`;

/**
 * Everybody here who owns it, finished or not.
 *
 * ALL OF THEM, not a top ten. On Elden Ring this is thirty rows and a leader
 * board in miniature; on some Vita visual novel it is two rows, and THAT is the
 * version worth having — "only me and Chez own this" is the sentence this panel
 * exists to produce, and a top-ten cut would render it identically to a game
 * nobody has heard of. Sixty-four rows is a smaller read than the board page.
 *
 * `rank IS NOT NULL` keeps members who have never finished a scan out of it,
 * matching every other list on the site.
 */
const OWNERS = `
  SELECT m.psn_online_id, m.avatar_url, m.rank, m.completion,
         mg.progress, mg.points, ${earnedBoostSql()} AS my_boost,
         mg.earned_total, mg.earned_platinum,
         mg.earned_gold, mg.earned_silver, mg.earned_bronze,
         mg.last_played_at, mg.last_earned_at
    FROM member_games mg
    JOIN members m ON m.psn_account_id = mg.psn_account_id
    JOIN games g ON g.np_comm_id = mg.np_comm_id
   WHERE mg.np_comm_id = ?
     AND m.rank IS NOT NULL
   ORDER BY mg.progress DESC, mg.points DESC, m.rank ASC`;

/**
 * WHOSE trophies to light up.
 *
 * There is no login until Phase 4, so the page cannot know who is reading it —
 * but it very often knows whose page you came from. A link out of a hunter's
 * library carries `?as=<their id>`, and this one extra row turns the trophy
 * list from a catalogue into somebody's actual progress through the game.
 *
 * `earned_ids` is already stored on every scanned row: a JSON array of trophy
 * ids. Nothing new is fetched and nothing is computed — the bot decided what
 * they earned, this reads it back.
 */
/** Everybody, best placed first, so a name typed roughly can be turned into a real one. */
const EVERYBODY = `
  SELECT psn_online_id FROM members ORDER BY rank IS NULL, rank LIMIT 400`;

const VIEWER = `
  SELECT m.psn_online_id, m.avatar_url, m.completion, mg.earned_ids, mg.progress, mg.points
    FROM member_games mg
    JOIN members m ON m.psn_account_id = mg.psn_account_id
   WHERE m.psn_online_id = ? COLLATE NOCASE
     AND mg.np_comm_id = ?
   LIMIT 1`;

/**
 * How rare it is in the world, in the console's own number.
 *
 * PSN publishes nothing for some games. That is said in words, because "0.0%"
 * would claim nobody alive has it.
 */
const worldRate = (rate) => {
  const v = Number(rate);
  if (!Number.isFinite(v) || v <= 0) return null;
  return v < 0.1 ? 'Under 0.1%' : `${(Math.floor(v * 10) / 10).toFixed(1)}%`;
};

const METALS = { platinum: 'p', gold: 'g', silver: 's', bronze: 'b' };
const METAL_NAMES = { platinum: 'Platinum', gold: 'Gold', silver: 'Silver', bronze: 'Bronze' };

const isGone = (t) => Number(t.unobtainable) === 1;

/** How many of each cup is in a list of trophies, biggest first, no zeros. */
const cupsIn = (rows) =>
  Object.keys(METALS)
    .map((type) => [type, rows.filter((t) => t.type === type).length])
    .filter(([, count]) => count > 0);

/**
 * PSN's own name for a DLC pack, or null when it is no name at all.
 *
 * Most packs have a real one ("The Doomsday Heist") and it always wins. A few
 * dozen games have "[ADD-ON]", or the game's own title again, or the same words
 * on every pack, and those tell nobody which is which. They become DLC 1, DLC 2.
 */
const plain = (v) =>
  String(v ?? '').replace(/[\u2122\u00ae\u00a9]/g, '').replace(/\s+/g, ' ').trim().toLowerCase();
const NO_NAME = /^\W*(add[- ]?ons?|dlc|dlc pack|additional (trophies|trophy|contents?)|downloadable contents?)\W*$/;

function packName(raw, title, all) {
  const name = plain(raw);
  if (!name || name === plain(title) || NO_NAME.test(name)) return null;
  if (all.filter((other) => plain(other) === name).length > 1) return null;
  return String(raw).trim();
}

/** "12 Feb 2026". */
const on = (ms) =>
  Number(ms)
    ? new Date(Number(ms)).toLocaleDateString('en-GB', {
        day: 'numeric', month: 'short', year: 'numeric',
      })
    : '';

/**
 * Their earned trophy ids, as a Set.
 *
 * Defensive because `earned_ids` is a text column holding JSON written by a
 * different process. A row that predates the field, or one truncated by a
 * failed write, must render the page WITHOUT the highlight rather than fail —
 * a decoration is never worth a 500.
 */
function earnedSet(raw) {
  if (!raw) return null;
  try {
    const ids = JSON.parse(raw);
    return Array.isArray(ids) ? new Set(ids.map(Number)) : null;
  } catch {
    return null;
  }
}

/**
 * What is wrong with this game, across the top, before the trophy list. Nobody can
 * decide about a game after they have read its trophy list.
 *
 * GOLD for some of it, RED for all of it. "Some" was a lie on XDefiant, whose
 * servers closed in June 2025: JFL__Leon put the row and the page side by side
 * and the page was the weaker of the two, when clicking in should make a dead
 * game look MORE dead. The count comes from the rows already in hand, so it
 * costs nothing and cannot disagree with the list underneath it.
 *
 * The mod's words are printed in full. The list only has room for them in a
 * tooltip, and a phone has no tooltips.
 */
function clockBlock(g, trophies = []) {
  const banner = (kind, cap, lead, note) => `<section class="gban ${kind}">
      <span class="cap"><span>${cap}</span></span>
      <div class="say"><b>${lead}</b>${note ? `<p>${esc(note)}</p>` : ''}</div></section>`;

  const dead = trophies.filter((t) => Number(t.unobtainable) === 1).length;
  const total = trophies.length;
  const state = closingState(g);

  if (state === 'closing') {
    const days = Math.max(1, Math.ceil((Number(g.closes_at) - Date.now()) / DAY_MS));
    const label = closingLabel(g.closes_at);
    return banner(
      `clock${isUrgent(g.closes_at) ? ' soon' : ''}`,
      `${n(days)} ${days === 1 ? 'day' : 'days'} left`,
      `${esc(label.charAt(0).toUpperCase() + label.slice(1))}. ${
        dead
          ? `${n(dead)} of ${n(total)} already unobtainable.`
          : 'Everything in it can still be earned until then.'
      }`,
      g.unobtainable_note,
    );
  }
  if (state !== 'dead' && !dead) return '';

  // When the game has no note of its own, one reason shared by every flagged
  // trophy is the reason.
  const reasons = [...new Set(trophies.filter(isGone).map((t) => t.unobtainable_note))];
  const note =
    g.unobtainable_note ||
    (reasons.length === 1 && reasons[0]) ||
    'A moderator flagged this game as no longer completable.';

  if (total > 0 && dead === total) {
    return banner('whole', 'Unobtainable', 'Nothing here can be earned any more.', note);
  }
  return dead
    ? banner('some', `${n(dead)} of ${n(total)} unobtainable`, "You can't 100% this any more.", note)
    : banner('some', 'Flagged', 'Some trophies here can no longer be earned.', note);
}

/**
 * One trophy.
 *
 * SECRET TROPHIES ARE HIDDEN, NOT WITHHELD. The name and the description are in
 * the HTML, because a reveal that costs a round trip is a reveal nobody clicks.
 * What hiding buys is that you cannot be spoiled BY ACCIDENT while scrolling a
 * game you have not played, which is the entire risk.
 */
function trophyCard(t, { localTotal, earned, live, theirs = null, whose = null, completion = null, whole = false }) {
  const rate = worldRate(t.earned_rate);
  const metal = METALS[String(t.type)] || 'b';
  const here = Number(t.local_earned) || 0;
  const got = earned ? earned.has(Number(t.trophy_id)) : false;
  // Theirs already, so there is nothing left to spoil and nothing to be warned about.
  // Martin opened a game he had finished and 23 of his own trophies were question marks.
  const held = got && !theirs;
  const secret = Number(t.hidden) === 1 && !held;

  /**
   * HEAD TO HEAD, ONE ROW PER TROPHY.
   *
   * The first build of this split the list into "only them", "only you", "both"
   * and "neither". Martin: "i dont think this layout works, its very
   * confusing". He was right, and the reason is that it threw away the ORDER.
   * A trophy list has an order people already read down, and four buckets means
   * jumping between four lists to answer one question.
   *
   * So the list stays exactly as it is, in whatever sort is on, and the ROW
   * carries the comparison: left half is the hunter whose page you came from,
   * right half is the challenger, each tinted only when that person holds it.
   * Both of you and it reads as a 50/50 split; one of you and the other side
   * shows the plain card through. Nothing is added to the row, nothing is
   * hidden, and the whole list can be skimmed in one pass.
   */
  const mineHas = !!theirs && got;
  const themHas = !!theirs && theirs.has(Number(t.trophy_id));

  /**
   * A DEAD TROPHY IS MARKED, AND ITS POINTS ARE LEFT ALONE.
   *
   * The card keeps showing what it pays, because people who earned it before it
   * broke still hold those points and always will — "we cant take points away
   * from people for earning something that no longer achievable". The warning
   * is for whoever comes next, and it is on the trophy rather than buried in a
   * note on the game, because the game note cannot tell you WHICH one to skip.
   *
   * NOT WHEN THE WHOLE GAME IS GONE. The banner has said it once by then, and
   * the same sentence fifty times over is a wall.
   */
  const dead = isGone(t) && !whole && !held;

  /**
   * EARNED IN FRONT OF AN AUDIENCE.
   *
   * Purple, which on this site means nothing else and on Twitch means exactly
   * one thing. It is the only mark on a trophy card that is about a moment
   * rather than about the trophy: the rarity, the points and the count are all
   * facts about the game, and this is a fact about the night somebody got it.
   */
  const onAir = live?.get(Number(t.trophy_id)) ?? null;

  /**
   * NO NAME ON THE MARK, and no way to need one.
   *
   * It carried a name for about an hour. That was the wrong fix to the right
   * complaint: the problem was never that the badge failed to say who, it was
   * that a badge about one person's stream was appearing on a page that is not
   * about a person. Scoping the query to the hunter whose page this is (see
   * ON_STREAM) fixes the cause rather than annotating the symptom, and a mark
   * that can only ever mean the name already in the header has nothing to add.
   */

  return `<li class="tc m-${metal}${secret ? ' secret' : ''}${
    // The single-hunter highlight steps aside while two are being compared: the
    // two halves already say who has it, and the amber wash underneath them
    // made every row look like a third state.
    got && !theirs ? ' got' : ''
  }${dead ? ' dead' : ''}${onAir ? ' onair' : ''}${theirs ? ' vspair' : ''}">
    ${
      theirs
        ? `<span class="vshalf mine${mineHas ? ' on' : ''}" aria-hidden="true"></span>
           <span class="vshalf them${themHas ? ' on' : ''}" aria-hidden="true"></span>`
        : ''
    }
    ${held ? `<span class="tick" title="Earned">${TICK}</span>` : ''}
    <span class="tic">${
      t.icon_url
        ? `<img src="${esc(secureUrl(t.icon_url))}" alt="" loading="lazy" width="56" height="56">`
        : secret
          ? ''
          : trophyGlyph()
    }${secret ? '<span class="veil" aria-hidden="true">?</span>' : ''}</span>
    <span class="tcb">
      ${secret ? '<span class="veil"><b>Hidden trophy</b></span>' : ''}
      <span class="${secret ? 'spoil' : 'open'}">
        <span class="tl"><span class="tname">${esc(t.name || 'Unnamed trophy')}</span>${
          dead ? '<span class="gchip some"><span>Unobtainable</span></span>' : ''
        }</span>
        ${t.detail ? `<span class="tdet">${esc(t.detail)}</span>` : ''}
      </span>
      ${
        /**
         * ONE WORD. It read "EARNED LIVE BY JFL__LEON" once, on a page whose
         * whole header is JFL__Leon, on every row it touched. The name is in
         * the tooltip and nowhere else.
         */
        onAir
          ? `<span class="livemark" title="${esc(
              `${whose || 'They'} earned this live on stream`,
            )}">&#9679; Live</span>`
          : ''
      }
      ${
        dead
          ? `<span class="deadmark">${esc(t.unobtainable_note || 'No longer earnable')}</span>`
          : ''
      }
    </span>
    <span class="rare">${rate ?? 'Unknown'}<small>of PlayStation</small></span>
    <span class="local">${n(here)} of ${n(localTotal)}<small>got it here</small></span>
    ${
      /**
       * ON A HUNTER'S PAGE, WHAT IT IS WORTH TO THEM. The trophy pop on their
       * stream has always printed the trophy times their completion -- 587 at
       * Leon's 87% pops as +510 -- while this list printed the bare 587 under
       * his name. Two surfaces, one trophy, one person, two numbers, and Martin
       * checked one against the other and rightly called it wrong. The bare
       * catalogue still shows the full value, because it is not about anybody;
       * the full value stays in the tooltip here so nothing is hidden.
       */
      hasCompletion(completion)
        ? `<span class="tpts" title="${esc(
            `${n(t.points - (Number(t.boost) || 0))} full value \u00d7 ${pct(completion)} completion${boostWords(t.boost)}`,
          )}">${n(displayBanked(t.points, completion, t.boost))}<small>${n(here)} of ${n(localTotal)} got it</small></span>`
        : `<span class="tpts">${n(t.points)}<small>${n(here)} of ${n(localTotal)} got it</small></span>`
    }
  </li>`;
}

/**
 * What this game is worth TO ONE MEMBER, rather than what it is worth.
 *
 * `member_games.points` is the rarity sum — the same figure for any two people
 * holding the same trophies, because rarity is shared. What lands in somebody's
 * score is that multiplied by their completion, once, at the member total. So
 * printing the stored number under a column headed "Points" was answering a
 * question nobody asked: Nurse_Feel_Good at 85.27% and Hawkeyejojon at 73.95%
 * both read 41,181 on Sea of Thieves, and neither of them banks that.
 *
 * THIS DOES NOT BREAK THE ONE RULE. The site still computes no scoring — this
 * is a product of two stored numbers through the same `applyCompletion()` the
 * bot uses, which is the same class of thing as "worth finishing" being a
 * subtraction of two stored numbers. If it ever disagrees with Discord it is
 * still a bug in the site.
 *
 * It will not add up to the card exactly. Flooring per game and summing drifts
 * a point or so per game against flooring the total once. `members.points` is
 * the truth; these are what each game contributes to it.
 */
const banked = (raw, completion, boost) => displayBanked(raw, completion, boost);

/** The other half of the sum in a tooltip. Nothing for a game with no boost. */
const boostWords = (boost) => (Number(boost) > 0 ? ` + ${n(boost)} time boost` : '');

const face = (o) =>
  o.avatar_url
    ? `<img class="av" src="${esc(secureUrl(o.avatar_url))}" alt="" loading="lazy" width="32" height="32">`
    : '<span class="av"></span>';

/** One member who owns it. */
function ownerRow(o, id, viewing) {
  const width = Math.max(0, Math.min(100, Number(o.progress) || 0));
  const done = width === 100;
  const isViewing = viewing && viewing.toLowerCase() === String(o.psn_online_id).toLowerCase();

  return `<li class="owner${isViewing ? ' on' : ''}">
    <span class="cap${done ? ' done' : ''}"><span>${width}%</span></span>
    <span class="whom">${face(o)}<a class="who" href="/hunter/${encodeURIComponent(
      o.psn_online_id,
    )}">${esc(o.psn_online_id)}</a></span>
    <a class="vchip" href="${esc(isViewing ? gameHref(id) : gameHref(id, o.psn_online_id))}"
       title="${esc(
         isViewing ? 'Stop showing their trophies' : `Show what ${o.psn_online_id} has earned`,
       )}">${isViewing ? 'Viewing' : 'View'}</a>
    <span class="when">${
      // Only once they have stopped. Mid-grind it is "when they last got one".
      done && o.last_earned_at ? esc(on(o.last_earned_at)) : ''
    }</span>
    <span class="pts"${
      // The explainer and the multiplier appear and disappear together. A row
      // showing the raw figure must not carry a note claiming it was scaled.
      hasCompletion(o.completion)
        ? ` title="${esc(`${n(o.points - (Number(o.my_boost) || 0))} rarity points \u00d7 ${pct(o.completion)} completion${boostWords(o.my_boost)}`)}"`
        : ''
    }>${n(banked(o.points, o.completion, o.my_boost))}</span>
  </li>`;
}

/**
 * YOUR OWN TROPHIES, when That's me is set and you own the game. Martin: "if im logged in
 * show what ive earned".
 *
 * It asks for this same page the way a link from your profile would (?as=) and swaps the
 * list in, so there is one drawing of a hunter's trophies and it cannot disagree with
 * itself. THE ADDRESS IS LEFT ALONE: a page like that gets pasted into Discord, and whoever
 * opens it should see their own trophies rather than yours.
 *
 * Only on the bare page. Somebody who came from another hunter's library asked for theirs.
 */
const MINE_HERE_JS = `
      var x=window.me&&me.get(),box=document.getElementById('tview');
      if(!x||![].some.call(box.querySelectorAll('.owners .who'),function(a){return a.textContent===x.n;}))return;
      var u=new URL(location.href),plain=box.innerHTML;
      u.searchParams.set('as',x.n);u.hash='';
      fetch(u).then(function(r){return r.ok?r.text():'';}).then(function(t){
        var got=t&&new DOMParser().parseFromString(t,'text/html').getElementById('tview');
        if(!got||!got.querySelector('.viewbar'))return;
        // Sorting or filtering stays on the plain address too, and lands back here.
        [].forEach.call(got.querySelectorAll('.ggrp a,.gnone a'),function(a){
          var to=new URL(a.getAttribute('href'),location.href);
          to.searchParams.delete('as');a.setAttribute('href',to.pathname+to.search+to.hash);
        });
        box.innerHTML=got.innerHTML;start();
        [].forEach.call(box.querySelectorAll('.viewbar .x,.owner.on .vchip'),function(a){
          a.addEventListener('click',function(e){e.preventDefault();box.innerHTML=plain;start();});
        });
      }).catch(function(){});`;

/**
 * On somebody else's trophies, the one press that puts yours beside them. Martin asked whether
 * a game opened from Leon's profile would show his own. It shows Leon's, because that is whose
 * page it is, so this is the way to both. Only if you own the game too.
 */
const WITH_ME_JS = `
      var x=window.me&&me.get(),bar=document.querySelector('.viewbar .who'),row=document.querySelector('.gsorts');
      if(!x||!bar||!row||bar.textContent===x.n)return;
      if(![].some.call(document.querySelectorAll('.owners .who'),function(a){return a.textContent===x.n;}))return;
      var u=new URL(location.href),a=document.createElement('a'),s=document.createElement('span');
      u.searchParams.set('vs',x.n);u.searchParams.delete('todo');u.searchParams.delete('got');u.hash='trophies';
      a.className='gopt apart withme';a.href=u.pathname+u.search+u.hash;s.textContent='Compare with me';
      a.appendChild(s);row.appendChild(a);`;

const TICK =
  '<svg viewBox="0 0 24 24" role="img" aria-label="Earned"><path fill="none" stroke="currentColor" stroke-width="4.5" d="M3.5 12.5l6 6L20.5 6"/></svg>';

const ARROW =
  '<svg viewBox="0 0 18 18" aria-hidden="true"><path fill="currentColor" d="M5 1l9 8-9 8z"/></svg>';

export async function onRequestGet({ params, env, request }) {
  const id = decodeURIComponent(params.id || '');
  const url = new URL(request.url);
  const sort = SORTS[url.searchParams.get('sort')] ? url.searchParams.get('sort') : DEFAULT_SORT;
  let as = String(url.searchParams.get('as') || '').trim().slice(0, 40);
  /**
   * The other hunter, for the trophy level half of head to head.
   *
   * Only meaningful ALONGSIDE `as`: a rival with nobody to be a rival to is a
   * comparison with one side in it. It costs one row, because `earned_ids` on
   * member_games is already the complete set of what somebody holds in a game
   * and the trophy list is loaded either way.
   */
  let vsName = as ? String(url.searchParams.get('vs') || '').trim().slice(0, 40) : '';
  // Hide what this hunter already has. Meaningless without one, so it is only
  // read when there is an `as` to filter against.
  const todo = Boolean(as) && url.searchParams.has('todo');
  // And the other way round: only what they have.
  const have = Boolean(as) && !todo && url.searchParams.has('got');

  const g =
    (await env.DB.prepare(GAME).bind(id).first()) ||
    (await env.DB.prepare(GAME_BY_TITLE).bind(id).first());

  if (!g) {
    return html(
      page({
        title: 'Not found',
        here: 'games',
        alive: true,
        body: lost({
          title: 'No game here',
          note: `No game called <b>${esc(id)}</b> is on the site.`,
          // A list number means nothing in a search box. A name is worth another go.
          find: {
            action: '/games', name: 'q', words: 'Find a game',
            value: /^NPWR/i.test(id) ? '' : id.slice(0, 60),
          },
        }),
      }),
      { status: 404, maxAge: 60 },
    );
  }

  /**
   * A SEATBELT, and it is here because this exact failure took the site down
   * once already.
   *
   * `group_id` and `trophy_groups` arrive in migrations/012. If the code ships
   * before the migration runs, SQLite rejects the WHOLE query for the unknown
   * column and every game page 500s — which is what happened with `closes_at`.
   * Falling back to the ungrouped query turns "site down" into "DLC sections
   * missing until the migration runs", which is a difference worth five lines.
   *
   * Delete this once 012 is applied everywhere it needs to be.
   */
  let trophies = [];
  let groups = [];
  let grouped = true;

  /**
   * THREE TIERS, NOT TWO, and the reason is migration 015.
   *
   * The original seatbelt was try-grouped / catch-plain. Adding the trophy flag
   * columns to the same query would have meant that a database missing 015 fell
   * all the way back to the plain query and silently lost DLC folders too —
   * punishing one un-run migration by turning off a feature that had nothing to
   * do with it. So each optional migration gets its own rung.
   */
  const attempts = [
    [true, true],   // 012 and 015 both applied
    [true, false],  // 012 only
    [false, false], // neither
  ];
  for (const [wantGroups, wantFlags] of attempts) {
    try {
      const [t, gr] = await Promise.all([
        env.DB.prepare(trophiesSql(SORTS[sort].sql, wantGroups, wantFlags)).bind(g.np_comm_id).all(),
        wantGroups
          ? env.DB.prepare(GROUPS).bind(g.np_comm_id).all()
          : Promise.resolve({ results: [] }),
      ]);
      trophies = t.results ?? [];
      groups = gr.results ?? [];
      grouped = wantGroups;
      break;
    } catch {
      grouped = false;
      groups = [];
    }
  }

  /**
   * jfl_leon IS JFL__Leon. Both names are settled against the board before anything is
   * looked up with them. Wrapped, so losing the list costs the help and not the page.
   */
  const strangers = new Set();
  if (as) {
    const { results: all = [] } = await (async () => env.DB.prepare(EVERYBODY).all())()
      .catch(() => ({ results: [] }));
    const names = all.map((r) => r.psn_online_id).filter(Boolean);
    const settle = (typed) => {
      if (!typed || !names.length) return typed;
      const [found] = matchNames(typed, names, true);
      if (!found) strangers.add(typed);
      return found ?? typed;
    };
    as = settle(as);
    vsName = settle(vsName);
  }
  const absent = (who, why) =>
    strangers.has(who)
      ? `<p class="gsay">No hunter called <b>${esc(who)}</b> is on the board.</p>`
      : `<p class="gsay"><b>${esc(who)}</b> does not own this one, so there is nothing to ${why}.</p>`;

  /**
   * How long it takes and what that adds. The same cell as the games list, and its own
   * query, so a database without migration 048 loses the line and not the page.
   */
  const timed = await env.DB.prepare(timesSql(1)).bind(g.np_comm_id).first().catch(() => null);
  const cell = timed ? timeCell(timed) : '';
  const clock = /<svg/.test(cell) ? `<div class="gwatch">${cell}</div>` : '';

  const [{ results: owners = [] }, viewer, rival, { results: onStream = [] }] = await Promise.all([
    env.DB.prepare(OWNERS).bind(g.np_comm_id).all(),
    as ? env.DB.prepare(VIEWER).bind(as, g.np_comm_id).first() : Promise.resolve(null),
    vsName ? env.DB.prepare(VIEWER).bind(vsName, g.np_comm_id).first() : Promise.resolve(null),
    /**
     * SKIPPED ENTIRELY WITHOUT A HUNTER, which is the rule and also a free
     * saving: the bare catalogue page is the one most people land on first and
     * it no longer pays for a query whose answer it is not allowed to draw.
     *
     * Still wrapped, because `on_stream` arrives in migration 024 and a game
     * page must not go down on a database that has not run it. Same seatbelt as
     * the flags and the live strip: one un-run migration costs one detail,
     * never a page.
     */
    as
      ? env.DB.prepare(ON_STREAM).bind(g.np_comm_id, as).all().catch(() => ({ results: [] }))
      : Promise.resolve({ results: [] }),
  ]);

  const live = new Map(onStream.map((r) => [Number(r.trophy_id), r]));

  const earned = viewer ? earnedSet(viewer.earned_ids) : null;
  const theirs = rival ? earnedSet(rival.earned_ids) : null;
  /**
   * Comparing somebody against themselves is refused the same way it is on the
   * hunter page, and for the same reason: four sections, three of them empty.
   */
  const comparing =
    !!earned && !!theirs &&
    String(rival.psn_online_id).toLowerCase() !== String(viewer.psn_online_id).toLowerCase();

  const secrets = trophies.filter(
    (t) => Number(t.hidden) === 1 && (comparing || !earned?.has(Number(t.trophy_id))),
  ).length;
  const gone = trophies.filter(isGone).length;
  const whole = trophies.length > 0 && gone === trophies.length;

  /**
   * The denominator on the local column.
   *
   * `owners.length`, NOT `g.local_started`. The stored count includes members
   * whose rank is null — anybody mid-first-scan — and the panel below does not
   * list them, so using the stored figure would print "3 / 12" above a list of
   * eleven people and look like a bug, because it would be one.
   */
  const here = owners.length;
  const finished = owners.filter((o) => Number(o.progress) === 100).length;

  /**
   * The DLC split.
   *
   * Only when there is genuinely more than one group. A game with everything in
   * "default" must render exactly as it did before — a heading saying "Base
   * game" above the only list on the page is a label for a distinction that
   * does not exist.
   */
  const byGroup = new Map();
  if (grouped) {
    for (const t of trophies) {
      const key = t.group_id || 'default';
      if (!byGroup.has(key)) byGroup.set(key, []);
      byGroup.get(key).push(t);
    }
  }
  const hasPacks = grouped && byGroup.size > 1;
  const packs = [...byGroup.keys()].filter((key) => key !== 'default');
  const rawNames = new Map(groups.map((r) => [r.group_id, r.name]));
  const allNames = packs.map((key) => rawNames.get(key));
  /** Numbered before anything is filtered out, so DLC 2 is always DLC 2. */
  const labelOf = (key) =>
    key === 'default'
      ? 'Main game'
      : packName(rawNames.get(key), g.title, allNames) ?? `DLC ${packs.indexOf(key) + 1}`;

  const href = (extra = {}) => {
    const q = new URLSearchParams();
    if ((extra.sort ?? sort) !== DEFAULT_SORT) q.set('sort', extra.sort ?? sort);
    const who = extra.as ?? as;
    if (who) q.set('as', who);
    // The rival rides along with every sort tab, or changing the sort would
    // quietly end the comparison. It cannot outlive `as`, because a challenger
    // with nobody to challenge is half a comparison.
    const other = extra.vs === null ? '' : (extra.vs ?? vsName);
    if (who && other) q.set('vs', other);
    // The filter rides along with the sort tabs, or picking a sort would
    // silently hand back the 286 trophies it was just asked to hide.
    if (extra.todo ?? todo) q.set('todo', '1');
    if (extra.got ?? have) q.set('got', '1');
    const s = q.toString();
    return `/game/${encodeURIComponent(g.np_comm_id)}${s ? `?${s}` : ''}#trophies`;
  };

  const tabs = Object.entries(SORTS)
    .map(
      ([key, s]) =>
        `<a class="gopt${key === sort ? ' on' : ''}" href="${esc(href({ sort: key }))}"${
          key === sort ? ' aria-current="true"' : ''
        }><span>${esc(s.label)}</span></a>`,
    )
    .join('');

  /**
   * The filter is NOT a fourth sort, so it stands apart with the count of what
   * it would leave. "Left to earn" with nothing left would be a button that
   * empties the page, so it disappears at 100%.
   */
  const undone = earned ? trophies.filter((t) => !earned.has(Number(t.trophy_id))).length : 0;
  const chip = (label, count, want, active) =>
    `<a class="gopt filter${want.first ? ' apart' : ''}${active ? ' on' : ''}" href="${esc(
      href({ todo: Boolean(want.todo), got: Boolean(want.got) }),
    )}"${active ? ' aria-current="true"' : ''}><span>${label} <i>${n(count)}</i></span></a>`;
  // With everything earned, or nothing, there is only one list to show.
  const filterChip =
    earned && !comparing && ((undone > 0 && undone < trophies.length) || todo || have)
      ? chip('All', trophies.length, { first: true }, !todo && !have) +
        chip('Got', trophies.length - undone, { got: true }, have) +
        chip('Left', undone, { todo: true }, todo)
      : '';

  /**
   * WHO TO COMPARE. The first name lights up their trophies, the second puts
   * another hunter beside them. A plain form, so it works with no script; the
   * script only offers the names already on the page as you type.
   */
  const nameBox = comparing
    ? ''
    : `<form class="gcmp" method="get" action="/game/${encodeURIComponent(g.np_comm_id)}#trophies">
        ${sort !== DEFAULT_SORT ? `<input type="hidden" name="sort" value="${esc(sort)}">` : ''}
        ${viewer ? `<input type="hidden" name="as" value="${esc(viewer.psn_online_id)}">` : ''}
        <input type="text" id="cmpname" name="${viewer ? 'vs' : 'as'}" required maxlength="40"
          placeholder="${viewer ? 'Their PSN name' : 'Your PSN name'}"
          aria-label="${viewer ? 'Their PSN name' : 'Your PSN name'}"
          autocomplete="off" autocapitalize="off" spellcheck="false">
        <button type="submit" class="cut go"><span>Compare</span></button>
      </form>`;

  /**
   * THE CHECKBOXES STAY OUTSIDE THE STRIP, immediately before it. Both work by a
   * sibling selector, and a sibling selector only reaches elements with the same
   * parent. Inside the strip they could style the label beside them and nothing
   * else, and every test that asserted on the CSS would still pass.
   */
  const partGone = gone > 0 && !whole;
  const toolRow = `${
    secrets ? '<input type="checkbox" id="spoilers" class="spoilbox">' : ''
  }${partGone ? '<input type="checkbox" id="goneonly" class="spoilbox">' : ''}
    <div class="gstrip" id="trophies"><div class="ggrp gsorts">${tabs}${filterChip}${
      secrets
        ? `<label for="spoilers" class="gopt apart spoillabel"><span><b class="show">Reveal ${n(
            secrets,
          )} hidden ${secrets === 1 ? 'trophy' : 'trophies'}</b><b class="off">Hide ${
            secrets === 1 ? 'it' : 'them'
          } again</b></span></label>`
        : ''
    }${
      partGone
        ? `<label for="goneonly" class="gopt apart gonelabel"><span>${n(gone)} unobtainable</span></label>`
        : ''
    }</div>${nameBox}</div>`;

  /** ABOVE THE FOLDERS, not inside the first one, or closing it took them away. */
  const HEAD =
    '<div class="tlhead" aria-hidden="true"><span></span><span>Section</span>' +
    '<span>Trophies</span><span>Total</span><span>Points</span></div>';

  /**
   * WHAT IS LEFT, which is the whole reason somebody opens this page from a
   * profile. JFL_Leon: *"can we have a unearned filter so i dont need to scroll
   * through all the stuff i earned already?"* -- Sea of Thieves is 294 trophies
   * and he has 281 of them, so the thirteen he came to read were a very long
   * way down.
   *
   * A LINK, NOT A CHECKBOX. The reveal above is CSS because hiding a secret is
   * cosmetic and must survive being toggled back; this changes what the page is
   * about, so it belongs in the URL where it can be shared, bookmarked and
   * backed out of. It also means the packs can be counted and dropped
   * server-side rather than left as empty folders.
   *
   * ONLY WITH A HUNTER. Without `?as=` there is no "earned" to filter on --
   * the bare catalogue is not about anybody. Same rule as the purple.
   */
  const leftToEarn = (rows) =>
    (todo || have) && earned
      ? rows.filter((t) => earned.has(Number(t.trophy_id)) === have)
      : rows;

  const list = (rows) =>
    `<ol class="tlist${earned ? ' viewing' : ''}${comparing ? ' vslist' : ''}${
      whole ? ' wholegone' : ''
    }">${leftToEarn(rows)
      .map((t) =>
        trophyCard(t, {
          localTotal: here,
          earned,
          live,
          theirs: comparing ? theirs : null,
          whose: viewer?.psn_online_id ?? null,
          // Not when comparing: two people, two completions, one column.
          completion: comparing ? null : viewer?.completion ?? null,
          whole,
        }),
      )
      .join('')}</ol>`;

  const trophyBlock = !trophies.length
    ? `<p class="gnone">
         No trophy list for this game yet. It arrives the next time somebody
         who owns it runs a deep scan.
       </p>`
    : todo && !undone
      ? `<p class="gnone">
           ${esc(viewer?.psn_online_id ?? 'They')} has every trophy in this game.
           <a href="${esc(href({ todo: false }))}">Show all ${n(trophies.length)}</a>.
         </p>`
    : hasPacks
      ? HEAD +
        [...byGroup.entries()]
          // A pack with nothing left in it is a folder that opens on nothing.
          .filter(([, rows]) => leftToEarn(rows).length > 0)
          .map(([key, rows]) => {
            const done = earned ? rows.filter((t) => earned.has(Number(t.trophy_id))).length : 0;
            const complete = Boolean(earned) && done === rows.length && rows.length > 0;
            const lost = whole ? 0 : rows.filter(isGone).length;

            // Points on the shut folder, because "is this pack worth an evening"
            // is the question, and a trophy count has never answered it.
            const raw = rows.reduce((sum, t) => sum + (Number(t.points) || 0), 0);
            const extra = rows.reduce((sum, t) => sum + (Number(t.boost) || 0), 0);
            const scale = comparing ? null : viewer?.completion ?? null;
            const worth = hasCompletion(scale) ? displayBanked(raw, scale, extra) : raw;

            // Filtering, every pack opens: the point of the click was to see
            // what is left, and a row of shut folders is the scroll again.
            return `<details class="pack${complete ? ' done' : ''}"${
              key === 'default' || todo || have ? ' open' : ''
            }>
              <summary class="tgroup"><span class="caret" aria-hidden="true">${ARROW}</span>
                <span class="gname"><b>${esc(labelOf(key))}</b>${
                  lost ? `<span class="gchip some"><span>${n(lost)} unobtainable</span></span>` : ''
                }${complete ? '<span class="gchip full"><span>Done</span></span>' : ''}</span>
                <span class="gcups close">${cupsIn(rows)
                  .map(
                    ([type, count]) =>
                      `<span class="${METALS[type]}" title="${METAL_NAMES[type]}">${trophyGlyph()}${n(
                        count,
                      )}</span>`,
                  )
                  .join('')}</span>
                <span class="gtot">${
                  earned && !comparing
                    ? `<em>${n(done)}</em><span class="of-all">/${n(rows.length)}</span>`
                    : n(rows.length)
                }</span>
                <span class="gpts">${n(worth)}</span>
              </summary>${list(rows)}
            </details>`;
          })
          .join('')
      : list(trophies);

  const total = trophies.length || Number(g.trophy_count) || 0;

  const body = `
    ${
      // Back to where you came from, at the TOP. If a hunter's view is being
      // shown then their page is where you came from and saying so is better
      // than a generic link to the index.
      as && viewer
        ? crumb(`/hunter/${encodeURIComponent(viewer.psn_online_id)}`, `${viewer.psn_online_id}'s games`)
        : crumb('/games', 'All games')
    }

    <section class="ghero${whole ? ' all' : ''}">
      <div class="bigico">${
        g.icon_url ? `<img src="${esc(secureUrl(g.icon_url))}" alt="" width="440" height="248">` : ''
      }</div>
      <div class="gh">
        ${g.platform ? `<span class="gtag">${esc(g.platform)}</span>` : ''}
        <h1 class="gh1">${esc(g.title)}</h1>
        <p class="gbig">${n(g.max_points)} <small>points</small>${
          // A guess, said out loud. PSN publishes no rarity for some games,
          // usually brand new ones, and the bot prices those from the trophy
          // mix alone. Printing that number without a word beside it is how a
          // site loses the argument about its own scoring.
          Number(g.estimated) === 1
            ? '<small class="est" title="PSN has published no rarity for this game yet">estimated</small>'
            : ''
        }</p>
        ${clock}
        <div class="gcupbar">${cupsIn(trophies)
          .map(
            ([type, count]) =>
              `<span class="gcup ${METALS[type]}" title="${METAL_NAMES[type]}"><span>${trophyGlyph()}${n(
                count,
              )}</span></span>`,
          )
          .join('')}</div>
      </div>
    </section>

    ${clockBlock(g, trophies)}

    <div class="gfacts">
      <div><span><b>${n(total)}</b>${total === 1 ? 'trophy' : 'trophies'}</span></div>
      ${packs.length && hasPacks ? `<div><span><b>${n(packs.length)}</b>DLC</span></div>` : ''}
      <div><span><b><em>${n(finished)}</em><span class="of-all">/${n(here)}</span></b>finished it</span></div>
    </div>

    <div id="tview">
    <h2 class="gh2">Trophies</h2>

    ${
      /**
       * THE KEY, and it has to be at the top.
       *
       * Two tinted halves mean nothing until somebody has been told which side
       * is whose. It reads left to right in the same order the halves do, and
       * carries each hunter's count so the row colours have a total to sit
       * against.
       */
      comparing
        ? `<div class="vskey">
             <span class="side mine">
               <b>${esc(viewer.psn_online_id)}</b>
               <span class="c">${n(earned.size)} of ${n(total)}</span>
             </span>
             <span class="vsmark"><i>VS</i></span>
             <span class="side them">
               <b>${esc(rival.psn_online_id)}</b>
               <span class="c">${n(theirs.size)} of ${n(total)}</span>
             </span>
             <a class="x" href="${esc(href({ vs: null }))}"
                aria-label="Stop comparing" title="Stop comparing">&times;</a>
           </div>`
        : ''
    }

    ${
      viewer && !comparing
        ? `<div class="owner viewbar on">
             <span class="cap${Number(viewer.progress) === 100 ? ' done' : ''}"><span>${
               Number(viewer.progress) || 0
             }%</span></span>
             <span class="whom">${face(viewer)}<a class="who" href="/hunter/${encodeURIComponent(
               viewer.psn_online_id,
             )}">${esc(viewer.psn_online_id)}</a></span>
             <span class="mycups">${
               earned
                 ? cupsIn(trophies)
                     .map(([type, count]) => {
                       const mine = trophies.filter((t) => t.type === type && earned.has(Number(t.trophy_id))).length;
                       return `<span class="${METALS[type]}" title="${METAL_NAMES[type]}">${trophyGlyph()}<b>${n(mine)}</b><small>/${n(count)}</small></span>`;
                     })
                     .join('')
                 : ''
             }</span>
             <a class="x" href="${esc(href({ as: '' }))}"
                aria-label="Stop showing ${esc(viewer.psn_online_id)}'s trophies"
                title="Stop showing ${esc(viewer.psn_online_id)}'s trophies">&times;</a>
           </div>`
        : ''
    }
    ${
      as && !viewer
        ? absent(as, 'light up')
        : viewer && vsName && !rival
          ? absent(vsName, 'compare')
          : ''
    }

    ${toolRow}

    ${trophyBlock}

    <h2 class="gh2" style="margin-top:40px">Who's got it</h2>
    ${
      owners.length
        ? `<div class="ownhead" aria-hidden="true"><span>Progress</span><span>Hunter</span><span></span><span
             class="when">Finished</span><span>Points</span></div>
           <ul class="owners">${owners
             .map((o) => ownerRow(o, g.np_comm_id, viewer?.psn_online_id || ''))
             .join('')}</ul>`
        : '<p class="gnone">Nobody on the board owns this one yet.</p>'
    }
    </div>
    <script>
    (function(){
      ${FILL_IN_JS}
      function start(){
      var q=document.getElementById('cmpname'),gone=document.getElementById('goneonly');
      if(q)fillIn(q,function(){
        return Array.prototype.map.call(document.querySelectorAll('.owners .who'),function(a){return a.textContent;});
      });
      if(gone)gone.addEventListener('change',function(){
        if(gone.checked)document.querySelectorAll('.pack').forEach(function(p){if(p.querySelector('.tc.dead'))p.open=true;});
      });
      }
      start();
      ${as ? (viewer && !comparing ? WITH_ME_JS : '') : MINE_HERE_JS}
    })();
    </script>`;

  return html(
    page({
      title: `${g.title} · Platinum Intel`,
      description: `${g.title} is worth ${n(g.max_points)} points. ${
        here ? `${here} on Platinum Intel own it, ${finished} have finished it.` : ''
      }`,
      // Only a game with an end date has one, and only until it closes.
      card: closingState(g) === 'closing'
        ? await linkCard(env, `game:${g.np_comm_id}`, `game/${encodeURIComponent(g.np_comm_id)}`)
        : undefined,
      here: 'games',
      alive: true,
      body,
    }),
  );
}
