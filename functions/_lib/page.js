/**
 * The HTML shell every page sits in.
 *
 * No framework and no build step, on purpose. This site renders four read-only
 * pages from a database that already holds every number it needs — a framework
 * would add node_modules, a build, and a second thing to keep current, in
 * exchange for nothing. Cloudflare Pages Functions run the same runtime the
 * Worker already uses, so this is the same JavaScript the rest of Kraken is
 * written in.
 *
 * THE STYLES ARE INLINE. One request, no round trip, no cache to invalidate
 * when a colour changes. It is a few kilobytes and it makes the page paint in
 * one pass.
 */

import { MATCH_NAMES_JS } from './names.js';

/**
 * The address of the picture for a link, or nothing, which means the ordinary one.
 *
 * It asks for the stamp alone, never the picture. Best effort: the table may not be there
 * yet, and no page is worth losing over what it looks like in Discord.
 */
export async function linkCard(env, key, path) {
  try {
    const row = await env.DB.prepare('SELECT stamp FROM link_cards WHERE key = ?').bind(key).first();
    return row?.stamp ? `/card/${path}.jpg?v=${encodeURIComponent(row.stamp)}` : undefined;
  } catch {
    return undefined;
  }
}

/** Anything from the database goes through this before it reaches the page. */
export const esc = (s) =>
  String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');

export const n = (v) => Number(v ?? 0).toLocaleString('en-GB');

/**
 * Floored, never rounded, exactly as the bot does it.
 *
 * If the site rounded 74.996% up to 75.00% while Discord floored it to 74.99%,
 * the same member would see two different numbers for the same thing and would
 * be right to trust neither.
 */
export const pct = (v) => `${(Math.floor(Number(v ?? 0) * 100 + 1e-6) / 100).toFixed(2)}%`;

/**
 * How many pages a FILTERED list has, for the strip above.
 *
 * Martin, 2 January 2027: "things like ps5 only show page 1 and 2 nothing more". Only
 * the unfiltered lists had a stored count, so every filter and search offered the next
 * page and nothing past it. This counts, and only when there IS a next page: the last
 * page already knows where it is. `sql` must return one row with the total as `c`.
 *
 * A count that fails gives null, and the strip goes back to offering what is certain.
 */
export async function pagesOf(env, sql, args, { pageNo, hasNext, perPage }) {
  if (!hasNext) return pageNo;
  try {
    const row = await env.DB.prepare(sql).bind(...args).first();
    const total = Number(row?.c);
    return total > 0 ? Math.max(pageNo + 1, Math.ceil(total / perPage)) : null;
  } catch {
    return null;
  }
}

/**
 * Numbered pages: « Previous  1 … 4 5 [6] 7 8 … 23  Next », plus a box to jump
 * straight to a page.
 *
 * Shinlight, 22 September: "add pagination so we can navigate between pages
 * more quickly... currently you need to click to get to the end of your list".
 * Previous and Next alone meant six clicks to reach page 6 of a library.
 *
 * `pages` is the total when it is known and null when it is not (a search, or
 * a list nobody counts). Unknown, it shows what is certain: every page back to
 * 1, and the next one if there is one. It never prints a page number that
 * would be empty.
 *
 * `href(n)` builds the link for page n. `hidden` is what the jump box must
 * carry along (sort, search) so jumping keeps the view you were in.
 */
export function numberedPager({ pageNo, pages = null, hasNext = false, href, hidden = {}, action }) {
  const last = pages ?? (hasNext ? pageNo + 1 : pageNo);
  if (last <= 1 && pageNo <= 1) return '';

  const want = new Set([1, last, pageNo - 2, pageNo - 1, pageNo, pageNo + 1, pageNo + 2]);
  const nums = [...want].filter((p) => p >= 1 && p <= last).sort((a, b) => a - b);

  const bits = [];
  if (pageNo > 1) {
    bits.push(`<a class="pv" href="${esc(href(pageNo - 1))}" rel="prev" aria-label="Previous page">&lsaquo;</a>`);
  }
  let prev = 0;
  for (const p of nums) {
    if (p - prev > 1) bits.push('<span class="gap">&hellip;</span>');
    bits.push(
      p === pageNo
        ? `<span class="pn on" aria-current="page">${n(p)}</span>`
        : `<a class="pn" href="${esc(href(p))}">${n(p)}</a>`,
    );
    prev = p;
  }
  if (pageNo < last) {
    bits.push(`<a class="pv" href="${esc(href(pageNo + 1))}" rel="next" aria-label="Next page">&rsaquo;</a>`);
  }

  // The jump box only when the total is known and there is somewhere to jump.
  const jump =
    pages && pages > 5 && action
      ? `<form class="jump" method="get" action="${esc(action)}">${Object.entries(hidden)
          .filter(([, v]) => v !== undefined && v !== null && v !== '')
          .map(([k, v]) => `<input type="hidden" name="${esc(k)}" value="${esc(v)}">`)
          .join('')}<label>Go to <input type="number" name="page" min="1" max="${pages}"
            value="${pageNo}" inputmode="numeric" aria-label="Page number"></label><button type="submit">Go</button></form>`
      : '';

  return `<nav class="pager" aria-label="Pages"><div class="pnums">${bits.join('')}</div>${
    pages ? `<span class="of">Page ${n(pageNo)} of ${n(pages)}</span>` : ''
  }${jump}</nav>`;
}

/** 'GB' becomes 🇬🇧 by offsetting into the regional indicator block. */
/**
 * THE SHOVELWARE FILTER, as one pill beside the sorts.
 *
 * `max_points = 0` is not a gap in the data, it is a verdict. A game scores
 * zero when EVERY trophy in it is earned by more than half the players in the
 * world: the curve pays nothing above 50%, and a game with no hard trophy
 * anywhere in it gets no floor either. That is My Name is Mayo, and about two
 * thirds of the index. Martin, 26 August: "it's the easy trophies on the easy
 * shovelware that should be worth nothing at all."
 *
 * So the filter needs no new column, no migration and no hand-kept list of
 * games somebody decided were rubbish. The scoring model already said it, and
 * it said it from rarity rather than from taste.
 *
 * NOT A FOURTH SORT, and it does not look like one - the same reasoning as the
 * "Left to earn" pill on a game page. A sort rearranges the list; this changes
 * which list it is. It wears `.tab.filter`, which keeps the panel background
 * and goes brass rather than kraken when it is on, so nothing but the chosen
 * sort ever looks like the chosen sort.
 *
 * THE WORDS AVOID THE JUDGEMENT. "Shovelware" is what everybody means and the
 * wrong thing to print on somebody's own profile under their platinum. "Pays
 * points" is the same filter stated as a fact.
 */
/**
 * THE FOUR CONSOLES, and the one awkward fact about them.
 *
 * `games.platform` is free text and a game can be on more than one: Energy
 * Cycle is stored as "PSVITA,PS4". So matching is `LIKE '%PS3%'`, a leading
 * wildcard, which can never use an index however many we add. SQLite scans.
 *
 * MEASURED BEFORE BUILDING, 7 October. 26,343 games listed, of which 9,826 are
 * PS5, 14,044 PS4, 1,519 PS3 and 1,495 Vita - and the D1 console counted all
 * four of those at once, over every row, in 22ms. One of them on its own is
 * cheaper than that, so the scan is not worth a column, a migration or a
 * generated index. Asked for by JFL__Leon: "can we have a filter for platform?
 * So if I want ps3 games only listed".
 */
export const PLATFORMS = {
  ps5: { label: 'PS5', match: 'PS5' },
  ps4: { label: 'PS4', match: 'PS4' },
  ps3: { label: 'PS3', match: 'PS3' },
  vita: { label: 'Vita', match: 'PSVITA' },
};

/** The SQL fragment, for a query that binds the match string after it. */
export const PLATFORM_SQL = "AND g.platform LIKE '%' || ? || '%'";

export function flag(code) {
  const cc = String(code ?? '').trim().toUpperCase();
  if (!/^[A-Z]{2}$/.test(cc)) return '';
  return String.fromCodePoint(...[...cc].map((c) => 0x1f1e6 + c.charCodeAt(0) - 65));
}

/**
 * Tiers. MUST agree with tierFor() in shared/ui.mjs.
 *
 * Copied rather than imported because Pages Functions bundle from their own
 * directory and reaching up into shared/ is a build-config fight for eight
 * lines. If the shares or the floors ever change, they change in both places —
 * the scoring spec has the canonical version.
 */
export const TIER = {
  platinum: { name: 'Platinum', color: '#5fc0f0' },
  gold: { name: 'Gold', color: '#f0c419' },
  silver: { name: 'Silver', color: '#b9bbbe' },
  bronze: { name: 'Bronze', color: '#e07b39' },
};

export function tierFor(rank, total) {
  if (!rank || !total) return 'bronze';
  if (rank === 1) return 'platinum';
  const goldMax = Math.max(3, Math.ceil(total * 0.1));
  const silverMax = Math.max(10, Math.ceil(total * 0.33));
  if (rank <= goldMax) return 'gold';
  if (rank <= silverMax) return 'silver';
  return 'bronze';
}

/**
 * A trophy, drawn here rather than fetched from Discord.
 *
 * The obvious move was to hotlink the server's custom emoji from
 * cdn.discordapp.com so the site and the cards match exactly. That is four
 * extra requests per page, four new environment variables to configure, and a
 * standing dependency on Discord continuing to serve images to a domain that
 * is not Discord — which they throttle. The failure mode is four broken images
 * one Tuesday with nothing in any log to say why.
 *
 * At seventeen pixels a trophy is a silhouette and a colour. This is both, it
 * costs one inline path, and it cannot break.
 *
 * `currentColor` on purpose: the .cup class carries the metal, so the count and
 * the cup are always the same colour and there is one place to change it.
 */
export const trophyGlyph = () =>
  '<svg viewBox="0 0 24 24" aria-hidden="true" fill="currentColor">' +
  '<path d="M6 2h12v6a6 6 0 0 1-12 0V2z"/>' +
  '<path d="M6 4H4a2 2 0 0 0-2 2v1a5 5 0 0 0 3.8 4.9l.5-2A3 3 0 0 1 4 7V6h2V4z"/>' +
  '<path d="M18 4h2a2 2 0 0 1 2 2v1a5 5 0 0 1-3.8 4.9l-.5-2A3 3 0 0 0 20 7V6h-2V4z"/>' +
  '<path d="M11 14h2v4h-2z"/><path d="M7 20h10v2H7z"/></svg>';

/**
 * The shelf arrow, pointing back or forward.
 *
 * One path, mirrored by the direction, so the two arrows are guaranteed to be
 * the same shape rather than two hand-drawn ones that almost match. Stroked
 * rather than filled: a chevron at 20 pixels reads as a chevron and a filled
 * triangle reads as a play button, which is the wrong promise on a card that
 * opens Twitch in a new tab.
 */
export const chevron = (dir = 'fwd') =>
  '<svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" ' +
  'stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round">' +
  `<path d="${dir === 'back' ? 'M15 5 8 12l7 7' : 'M9 5l7 7-7 7'}"/></svg>`;

/**
 * A number that rolls up like an odometer when the page loads.
 *
 * NO JAVASCRIPT, and the way that is achieved is the whole design. Each digit
 * is a strip of 0 to 9 inside a one-line window, and the strip is translated so
 * the right digit sits in it. The animation only changes WHERE IT STARTS: one
 * full turn higher, falling into the position the strip already had.
 *
 * That ordering is what makes it safe. The correct number is the resting state,
 * written in the markup, so a browser that runs no animation at all - reduced
 * motion, an old engine, a screenshot tool - shows the right figure and simply
 * does not spin. The far more common way to build this animates a counter from
 * zero, and every one of those cases renders a zero instead.
 *
 * SEPARATORS ARE REAL CHARACTERS between the strips, not part of them, which is
 * the other reason for doing it this way: a CSS counter cannot group thousands,
 * and "14401549" is a worse number than one that does not move.
 *
 * The digits settle left to right, forty milliseconds apart, because they land
 * all at once otherwise and the eye reads that as a flicker rather than a roll.
 *
 * @param {number} value
 * @param {string} label - what a screen reader should hear instead of ten
 *   digits ten times. Defaults to the formatted number.
 */
export function odometer(value, label = '') {
  const text = n(value);
  const digits = [...text];

  const strip = '0123456789'.split('').map((d) => `<i>${d}</i>`).join('');

  return `<span class="odo" role="img" aria-label="${esc(label || text)}">${digits
    .map((ch, i) =>
      /\d/.test(ch)
        ? `<span class="od" aria-hidden="true"><span class="ost" style="--d:${ch};--i:${i}">${strip}</span></span>`
        : `<span class="osep" aria-hidden="true">${esc(ch)}</span>`,
    )
    .join('')}</span>`;
}

/**
 * An image URL the browser will actually load.
 *
 * PSN SERVES SOME OF ITS IMAGES OVER PLAIN HTTP and the scan stores what it is
 * given. Two of the four hosts in this database are http:
 *
 *   https://image.api.playstation.com          game art, newer titles
 *   https://psnobj.prod.dl.playstation.net     game art, older titles
 *   http://static-resource.np.community.playstation.net   avatars
 *   http://psn-rsc.prod.dl.playstation.net                avatars
 *
 * This site is https, so those last two are mixed content. Browsers have not
 * simply loaded them for years: Chrome silently upgrades a mixed image to https
 * and blocks it if that fails, and other browsers block it outright. So the
 * avatars either already worked over https by luck, or have been invisible to
 * some members this whole time, and nothing in the page said which.
 *
 * Upgrading here makes it deterministic rather than a browser policy we do not
 * control. It can never be worse than what it replaces: an http image inside an
 * https page was never going to load as http.
 *
 * IT IS ALSO WHAT MAKES THE TWITCH PANEL POSSIBLE. An extension declares its
 * image hosts in a Content Security Policy allowlist, and an https page cannot
 * usefully allowlist an http origin - so without this the panel could not show
 * an avatar at all.
 *
 * Anything that is not http or https comes back empty. A `javascript:` or
 * `data:` URL has no business in a src attribute built from a database column
 * somebody else's API filled in.
 */
export function secureUrl(url) {
  const raw = String(url ?? '').trim();
  if (!raw) return '';
  if (raw.startsWith('https://')) return raw;
  if (raw.startsWith('http://')) return `https://${raw.slice(7)}`;
  return '';
}

/**
 * Bioluminescence. Specks of light drifting up out of the dark.
 *
 * DETERMINISTIC, not random. A seeded generator rather than Math.random, so the
 * same page renders byte-identical every time — which matters because these
 * responses sit in Cloudflare's edge cache for five minutes and a page that
 * differs on every request is a page that can never be compared, diffed or
 * tested. The pattern looks scattered; it just always scatters the same way.
 *
 * NO JAVASCRIPT. Each mote carries its own duration and a NEGATIVE animation
 * delay, which starts it mid-flight rather than all forty launching together on
 * load. Transform and opacity only, so the browser does it on the GPU and never
 * touches layout.
 *
 * It is at the very bottom of the page and behind everything, so at worst it is
 * ignored. That is the right ceiling for decoration.
 */
const MOTES = 44;
const CUPS = 6;

export function motes() {
  // Lehmer generator. Any fixed seed does; 7 looked best.
  let s = 7;
  const rnd = () => (s = (s * 9301 + 49297) % 233280) / 233280;

  const out = [];
  for (let i = 0; i < MOTES; i++) {
    const size = (rnd() * 3.4 + 1.3).toFixed(1);
    const left = (rnd() * 100).toFixed(1);
    const start = (rnd() * 62).toFixed(1);
    const peak = (rnd() * 0.55 + 0.35).toFixed(2);
    const dur = (rnd() * 22 + 15).toFixed(1);
    const delay = (-rnd() * 34).toFixed(1);
    const blur = (rnd() * 11 + 5).toFixed(0);
    const rise = (rnd() * 110 + 150).toFixed(0);
    out.push(
      `<i style="--sz:${size}px;--x:${left}%;--y:${start}%;--o:${peak};` +
        `--dur:${dur}s;--delay:${delay}s;--blur:${blur}px;--rise:-${rise}px"></i>`,
    );
  }

  /**
   * A few trophies drifting up with the light.
   *
   * DELIBERATELY FEW, and dimmer than the motes. The joke only works if you
   * catch it — six of them among forty-four specks reads as "was that a trophy?"
   * and rewards a second look. Twenty would read as clip art falling upward.
   *
   * No glow on these: a shape with a halo turns into a blob, and the whole point
   * is that the silhouette is recognisable.
   */
  for (let i = 0; i < CUPS; i++) {
    const size = (rnd() * 9 + 11).toFixed(0);
    const left = (rnd() * 100).toFixed(1);
    const start = (rnd() * 55).toFixed(1);
    const peak = (rnd() * 0.16 + 0.12).toFixed(2);
    const dur = (rnd() * 20 + 26).toFixed(1);
    const delay = (-rnd() * 46).toFixed(1);
    const rise = (rnd() * 120 + 170).toFixed(0);
    const spin = (rnd() * 26 - 13).toFixed(0);
    out.push(
      `<b style="--sz:${size}px;--x:${left}%;--y:${start}%;--o:${peak};` +
        `--dur:${dur}s;--delay:${delay}s;--rise:-${rise}px;--tilt:${spin}deg">` +
        `${trophyGlyph()}</b>`,
    );
  }

  return `<div class="deep" aria-hidden="true">${out.join('')}</div>`;
}

/**
 * Dead, dying, fine — MIRRORED from shared/closing.mjs.
 *
 * Copied for the same reason tierFor() and the contested query are copied: the
 * Pages bundle cannot reach up into shared/ without dragging the scoring module
 * in behind it. The rules are one-liners and the tests pin them on both sides,
 * but this is the second place they live, and if one changes so must the other.
 */
export const DAY_MS = 86400000;
export const URGENT_DAYS = 30;

export function closingState(game, now = Date.now()) {
  if (Number(game?.unobtainable) === 1) return 'dead';
  const at = Number(game?.closes_at);
  if (!Number.isFinite(at) || at <= 0) return 'fine';
  return at <= now ? 'dead' : 'closing';
}

export function closingLabel(closesAt, now = Date.now()) {
  const at = Number(closesAt);
  if (!Number.isFinite(at) || at <= 0) return '';
  if (at <= now) return 'closed';
  const d = Math.ceil((at - now) / DAY_MS);
  if (d === 1) return 'closes tomorrow';
  if (d <= 90) return `closes in ${d} days`;
  return `closes on ${new Date(at).toLocaleDateString('en-GB', {
    day: 'numeric', month: 'long', year: 'numeric',
  })}`;
}

export const isUrgent = (closesAt, now = Date.now()) => {
  const at = Number(closesAt);
  if (!Number.isFinite(at) || at <= now) return false;
  return Math.ceil((at - now) / DAY_MS) <= URGENT_DAYS;
};

/**
 * The sentence behind the warning triangle in a list.
 *
 * TWO GAMES, TWO COMPLETELY DIFFERENT TOOLTIPS, and that was the bug. GTA V
 * was flagged trophy by trophy, so the rollup wrote itself a note and the row
 * read "27 trophies can no longer be earned." Fall Guys was flagged with
 * "every trophy", so the stored note was the moderator's own sentence and the
 * row hovered into a paragraph about a free-to-play re-release in May 2022.
 * Both games are dead; only one of them said so in the first four words.
 *
 * The count is DERIVED here rather than read out of the note, so the lead
 * sentence is the same shape however the flag got there.
 *
 * A WHOLLY DEAD GAME GETS THE ONE LINE AND NOTHING ELSE. JFL__Leon, having
 * asked for the count in the first place: "take out the bottom line, just the
 * top line only". He is right, and the reason is that on a game where nothing
 * at all can be earned the reason changes nothing you would do about it. You
 * are not picking your way around four broken trophies, you are not starting
 * it, and the sentence has already told you so.
 *
 * A PARTLY BROKEN GAME KEEPS ITS NOTE, because there the note is the useful
 * half: "4 trophies unobtainable, UGC servers shut down 31st August 2026" says
 * WHICH ones and is the difference between avoiding a game and avoiding a
 * corner of it. The moderator's words are printed in full on the game page
 * either way, so nothing anybody typed is ever lost.
 *
 * `\n` in a title attribute is a real line break in every browser that shows
 * titles at all. Phones show none of this, which is why the game page carries
 * the same information as text.
 */
/**
 * WHAT COLOUR IS THIS PROGRESS BAR.
 *
 * ONE FUNCTION, THREE SURFACES. The hunter page, the game page and the overlay
 * each computed this themselves and had already drifted: the website turned a
 * finished game green and the overlay never did, so the same game was two
 * colours depending on which window Leon had open. Anything that draws a game
 * bar calls this now.
 *
 * THE RULE IS THE PERCENTAGE, NOT THE METALS, and that was a real decision
 * rather than the obvious one. Colouring by the best trophy earned meant the
 * bar could jump to gold in the first hour and then never move again for
 * twenty, which on an overlay that is on screen for a four hour stream is dead
 * pixels. Bands climb. Martin: "for people who dont stream they want to see
 * that climb".
 *
 * The cost is that the colour now says the same thing as the number printed
 * beside it. That is accepted, because the bar's second job belongs to purple:
 * a streamer's bar goes purple for the share earned on air, and most of this
 * server streams everything, so for them the colour is the badge and the bands
 * are what the rest of us get. Two audiences, one bar, neither wasted.
 *
 * PLATINUM STILL OVERRIDES. A platinum in a game with DLC left is a fact no
 * percentage can express: 70% with the plat in is a different thing from 70%
 * without it. Green is 100% and only 100%.
 */
const BAND_SILVER = 40;
const BAND_GOLD = 70;

export function barShade(g) {
  const progress = Math.max(0, Math.min(100, Number(g?.progress) || 0));
  if (progress >= 100) return 'ok';
  if (Number(g?.earned_platinum) > 0) return 'p';
  if (progress >= BAND_GOLD) return 'g';
  if (progress >= BAND_SILVER) return 's';
  // A game touched at all is bronze, even where PSN's weighting rounds the
  // percentage to nothing. An untouched one takes the bare track.
  if (progress > 0 || Number(g?.earned_total) > 0) return 'b';
  return 'none';
}

/**
 * The same six answers as a colour, for the overlay, which has its own palette
 * and no stylesheet in common with the site.
 */
export const SHADE_VAR = {
  b: 'var(--bronze)', s: 'var(--silver)', g: 'var(--gold)',
  p: 'var(--plat)', ok: 'var(--accent)', none: 'var(--accent)',
};

/**
 * A SECOND QUESTION MARK IS A TYPO, SO TREAT IT AS ONE.
 *
 * JFL__Leon spent a morning on `?pos=top?scale=150`. That is not a broken link
 * in any way a browser will tell you about: `pos` comes back as the string
 * "top?scale=150", which is not "top" so the bar quietly moves to the bottom,
 * and `scale` comes back null so the size is quietly ignored. Two settings lost
 * and no error anywhere. He and Martin went round OBS transforms and source
 * heights for twenty minutes.
 *
 * These links are typed by hand into a text box in OBS, where being wrong is
 * invisible until you are live. A literal `?` inside a value is always a
 * mistake, because a real one would arrive as %3F, so every one after the first
 * is what the person meant to be an `&`.
 *
 * MENDED, NOT REJECTED. An error message would be better than silence, but a
 * bar that works is better than both, and there is nobody to show an error to:
 * the audience is a browser source with no address bar.
 */
export function mendQuery(url) {
  if (!url.search.includes('?', 1)) return url;
  url.search = url.search.replace(/\?/g, (m, i) => (i === 0 ? m : '&'));
  return url;
}

const GENERATED_NOTE = /can no longer be earned|has unobtainable trophies/i;

export function deadTitle(g) {
  const total = Number(g.trophy_count) || 0;
  const dead = Number(g.dead_trophies || 0);
  const whole = total > 0 && dead >= total;

  const lead = whole
    ? `All ${total} troph${total === 1 ? 'y' : 'ies'} in this game can no longer be earned.`
    : dead > 0
      ? `${dead} troph${dead === 1 ? 'y' : 'ies'} can no longer be earned.`
      : 'Some trophies in this game can no longer be earned.';

  if (whole) return lead;

  // A note that is itself a generated count adds nothing but a second copy of
  // the line above it.
  const note = String(g.unobtainable_note ?? '').trim();
  return note && !GENERATED_NOTE.test(note) ? `${lead}\n${note}` : lead;
}

/**
 * A d20. TWENTY TRIANGLES IN ACTUAL THREE DIMENSIONS.
 *
 * The first version was ten flat polygons in an SVG, shaded to LOOK like a
 * solid and tumbled with a 2D rotation. It read well enough, and it was a
 * drawing of a die rather than a die — spin it and the illusion is over,
 * because a flat thing rotating is still flat.
 *
 * This is the real shape. Twenty equilateral triangles placed on the faces of
 * an icosahedron with matrix3d, inside a preserve-3d context, so the browser
 * does genuine perspective on genuine geometry. It rotates on any axis and
 * stays a solid from every angle, because it IS one.
 *
 * AND IT COSTS ABOUT THREE KILOBYTES. Rejecting three.js was right — six
 * hundred kilobytes and a WebGL canvas to drop a shape on a page whose entire
 * stylesheet is a few KB. What was wrong was concluding that no 3D was
 * affordable. CSS has had 3D transforms for over a decade and they cost
 * nothing but the numbers.
 *
 * THE MATHS IS PRE-COMPUTED, NOT DERIVED AT RUNTIME. Face positions, in-plane
 * rotations and per-face lighting are all baked into the transforms below by a
 * generator, so the browser evaluates twenty static matrices and no JavaScript
 * ever runs. Regenerating them is a script, not an edit — hand-tweaking one of
 * these matrices will simply put a hole in the solid.
 *
 * The lighting is baked to each FACE rather than to the world, which is
 * physically wrong: turn the die and the light turns with it. It does not
 * matter for a second of tumbling, and the throw ends on a whole number of
 * turns so the die comes to rest in the same orientation it started — lit from
 * the top left, which is the only frame anybody actually looks at.
 */
const D20_FACES = 20;

export const d20 = () =>
  '<span class="d20" aria-hidden="true"><span class="dscale"><span class="dspin">' +
  '<i></i>'.repeat(D20_FACES) +
  '</span></span></span>';

/**
 * The address of a game.
 *
 * ONE FUNCTION, because five pages render a game title and every one of them
 * was building this string by hand until the game page existed. The id is a
 * PSN identifier like `NPWR07110_00` — safe characters only — but it is still
 * encoded, because "safe today" is how a URL builder becomes an injection in
 * eighteen months when Sony changes a format.
 */
export const gameHref = (id, as = '', vs = '') =>
  `/game/${encodeURIComponent(String(id ?? ''))}` +
  (as ? `?as=${encodeURIComponent(String(as))}` : '') +
  // Only ever alongside `as`. A rival with nobody to be a rival TO is a
  // comparison with one side, which the page would have to explain away.
  (as && vs ? `&vs=${encodeURIComponent(String(vs))}` : '');

/**
 * The way back, at the TOP of the page.
 *
 * There was one at the bottom, under the trophy list, which on a game with a
 * hundred and thirty-six trophies is four screens of scrolling away — so the
 * only usable way back was the browser's own button, and a site whose
 * navigation is the browser chrome has no navigation. It is a link and not a
 * history.back() because it must say WHERE it goes before it is clicked.
 */
export const crumb = (href, label) =>
  `<nav class="crumb"><a href="${esc(href)}">&lsaquo; ${esc(label)}</a></nav>`;

/**
 * The supporter star. A five-pointed star inside a ring.
 *
 * MIRRORED FROM shared/supporter.mjs, exactly as TIER is, because Pages
 * Functions bundle from their own directory. If the thresholds change they
 * change in both places — the shared file is the canonical one.
 *
 * A GLYPH, NEVER A WORD. The leaderboard already has a column reading GOLD and
 * SILVER for rank, so a supporter badge that also SAID gold would be two metal
 * rankings on one row meaning different things. A small star cannot be confused
 * with a bordered pill; only the tooltip spells it out.
 *
 * COSMETIC. It sits beside a name and touches nothing that decides an order.
 */
const SUPPORTER_TIERS = [
  { months: 12, key: 'p', name: 'Platinum' },
  { months: 6, key: 'g', name: 'Gold' },
  { months: 3, key: 's', name: 'Silver' },
  { months: 1, key: 'b', name: 'Bronze' },
];

export function supporterTier(months) {
  const m = Math.floor(Number(months) || 0);
  if (m < 1) return null;
  return SUPPORTER_TIERS.find((t) => m >= t.months) ?? null;
}

/**
 * `aria-hidden` on the drawing and a real label on the wrapper: a screen reader
 * hears "Gold supporter, 8 months" once, rather than reading out a star path.
 */
export function supporterStar(months) {
  const tier = supporterTier(months);
  if (!tier) return '';
  const m = Math.floor(Number(months) || 0);
  const label = `${tier.name} supporter \u00b7 ${m} month${m === 1 ? '' : 's'}`;
  return (
    `<span class="star ${tier.key}" title="${esc(label)}" role="img" aria-label="${esc(label)}">` +
    '<svg viewBox="0 0 24 24" aria-hidden="true">' +
    '<circle cx="12" cy="12" r="10.6" fill="none" stroke="currentColor" stroke-width="1.7"/>' +
    '<path fill="currentColor" d="M12 5.4l1.94 3.93 4.34.63-3.14 3.06.74 4.32L12 15.3l-3.88 2.04.74-4.32L5.72 9.96l4.34-.63z"/>' +
    '</svg></span>'
  );
}

export const ordinal = (v) => {
  const num = Number(v);
  if (!Number.isFinite(num)) return String(v ?? '');
  const s = ['th', 'st', 'nd', 'rd'];
  const k = num % 100;
  return num + (s[(k - 20) % 10] || s[k] || s[0]);
};

const STYLES = `
/* The board heading and its tabs, and nothing else. Served from here rather than
   Google so no visitor's address goes anywhere. A page that does not use it does
   not download it. Licence beside the files. */
@font-face{font-family:"Saira Semi Condensed";font-weight:700;font-display:swap;
  src:url(/fonts/saira-semi-condensed-latin-700-normal.woff2) format("woff2")}
@font-face{font-family:"Saira Semi Condensed";font-weight:800;font-display:swap;
  src:url(/fonts/saira-semi-condensed-latin-800-normal.woff2) format("woff2")}
:root{
  --deep:#08100f; --ground:#0c1618; --panel:#122024; --edge:#1c3036;
  --ink:#e6efec; --soft:#93a8a6; --faint:#7d939a;
  /* --faint was #63797a, which measured 3.61:1 against the panel. WCAG AA wants
     4.5:1 for text this size, so every timestamp, trophy count and axis label on
     the site was below the line — Martin noticed before any tooling did.
     #7d939a is 5.18:1 and still sits clearly behind --soft (6.67) and
     --ink (14.25), so the three-step hierarchy survives the fix. */
  --kraken:#20b899; --brass:#d8ab3e; --rule:#16272b;
  /* Tonight. Used only for things that happened in front of an audience, which
     is why it is nowhere else on the site. */
  --live:#b07dff;
  --up:#4ec98a; --down:#e0645f;
}
*{box-sizing:border-box}
html{-webkit-text-size-adjust:100%}
body{
  margin:0;background:var(--ground);color:var(--ink);
  font:16px/1.55 "Inter",system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;
  -webkit-font-smoothing:antialiased;
}
a{color:inherit}
.wrap{max-width:1280px;margin:0 auto;padding:0 clamp(12px,3vw,24px) 72px}
/* 1080 was a reading measure, and most of this site is not prose — it is
   tables and trophy cards with four numbers on the right, which had a
   hand's width of nothing down both sides on any real monitor. Long game
   titles and descriptions stop wrapping at 1280 and nothing else changes. */

/* THE HEADER IS FULL-BLEED, and that is why it now reads as a header.
   Sitting it inside .wrap made it a row of links floating in the content
   column; a band that runs edge to edge with its own surface is the thing
   every site has at the top, and the eye knows what it is before reading it.

   Logo left, links right, lined up with the edges of what is underneath. It
   used to be centred, which suited a round mark and does not suit a wide one. */
header.top{
  background:linear-gradient(180deg,#0e1a1d,#0b1517);
  border-bottom:1px solid var(--edge);margin-bottom:30px;
}
.topin{
  max-width:1280px;margin:0 auto;padding:19px clamp(12px,3vw,24px);
  display:flex;align-items:center;justify-content:space-between;gap:12px 24px;
}
header.top nav{display:flex;gap:30px;align-items:center;min-width:0}
header.top nav a,header.top nav span{
  font-size:15px;font-weight:500;letter-spacing:.015em;text-decoration:none;white-space:nowrap;
}
header.top nav a{color:var(--soft)}
header.top nav a:hover{color:var(--kraken)}
header.top nav a.on{color:var(--kraken);font-weight:600}
/* Pages that do not exist yet are NOT links. A dead anchor that 404s is worse
   than a label that says it is coming. */
header.top nav .soon{color:var(--faint);cursor:default;opacity:.55}

.mark{display:flex;align-items:center;gap:14px;text-decoration:none;flex:0 0 auto}
.mark img{width:69px;height:58px;display:block}
.mark img.word{width:118px;height:38px}
.stats{color:var(--soft);font-size:13.5px;font-variant-numeric:tabular-nums}
@media (max-width:720px){
  .topin{flex-direction:column;padding:16px}
  header.top nav{gap:8px 18px;flex-wrap:wrap;justify-content:center}
  .mark img{width:57px;height:48px}
  .mark img.word{width:99px;height:32px}
}
/* All five links on one line on an ordinary phone. */
@media (max-width:420px){
  header.top nav{gap:8px 12px}
  header.top nav a{font-size:14px}
}

/* WHO YOU ARE: picture, name and place, the same three slabs as a board row. */
.mebox{display:flex;align-items:center;flex:none;height:52px;margin:0 7px 0 2px;overflow:hidden;transform:skewX(-14deg);
  background:#1b4a43;color:var(--ink);text-decoration:none}
.mebox[hidden]{display:none}
.mebox:hover{background:#23655a}
.mebox:focus-visible{outline:3px solid #fff;outline-offset:-3px}
.mebox i{flex:none;width:58px;height:100%;overflow:hidden;background:#14252a}
.mebox img{display:block;width:80px;height:80px;margin:-10px 0 0 -11px;object-fit:cover;transform:skewX(14deg)}
.mebox b{padding:0 14px;font-size:15px;font-weight:700;white-space:nowrap;transform:skewX(14deg)}
.mebox em{align-self:stretch;display:flex;align-items:center;padding:0 16px;color:#0c1618;box-shadow:-3px 0 0 var(--ground);
  font:800 24px/1 "Saira Semi Condensed",Inter,sans-serif}
.mebox em span{transform:skewX(14deg)}
.known nav{margin-left:auto}
@media (max-width:1100px) and (min-width:861px){ .mebox b{display:none} .mebox em{margin-left:3px} }
@media (max-width:860px){
  .known.topin{flex-direction:column;padding:16px}
  .known nav{margin-left:0}
  .mebox{height:44px;margin:0}
  .mebox em{font-size:22px}
}

.tablewrap{overflow-x:auto;border:1px solid var(--edge);border-radius:10px;background:var(--panel)}
table{border-collapse:collapse;width:100%;font-variant-numeric:tabular-nums}
th,td{padding:9px 12px;text-align:left;border-bottom:1px solid var(--rule);white-space:nowrap}
tbody tr:last-child td{border-bottom:none}
tbody tr:hover{background:#16262b}
th{
  font-size:11px;letter-spacing:.09em;text-transform:uppercase;color:var(--faint);
  font-weight:600;cursor:pointer;user-select:none;position:sticky;top:0;background:var(--panel);
}
th:hover{color:var(--kraken)}
th[aria-sort]{color:var(--kraken)}
th.num,td.num{text-align:right}
th:focus-visible{outline:2px solid var(--kraken);outline-offset:-2px}

td.rank{color:var(--faint);font-size:13px;width:1%}
.hunter{display:flex;align-items:center;gap:9px;min-width:0}
.av{width:26px;height:26px;border-radius:50%;flex:0 0 26px;background:var(--edge);object-fit:cover}
.name{font-weight:600;overflow:hidden;text-overflow:ellipsis}
.pts{font-weight:700}
.move{font-size:12px;width:1%}
.move.u{color:var(--up)} .move.d{color:var(--down)} .move.s{color:var(--faint)}
.tro{color:var(--soft);font-size:13px}

/* ---- hunter page ---- */

   

/* Search. A form, submitted with Enter — never on keystroke. Every search is a
   full scan of that member's library, so live filtering would be thirty
   queries for one word. */
/* The rest of a name, in grey, as you type it. See FILL_IN_JS. */
.fillin{position:relative;flex:1 1 auto;min-width:0;display:flex}
.fillin .rest{position:absolute;inset:0;display:flex;align-items:center;box-sizing:border-box;
  overflow:hidden;white-space:pre;pointer-events:none;border:solid transparent;
  color:color-mix(in srgb,var(--faint) 85%,transparent)}
.fillin .rest b{font-weight:inherit;visibility:hidden}

/* ---- the leaderboards ---- */
/* SLASHES, NOT PILLS. Martin, 30 December: "instead of the typical ai button
   pill shapes we could do like slash boxes". One lean, 14 degrees, for the tabs
   and the tier badges. Each box is skewed and its words are skewed straight
   again. The tabs themselves are .gtab, shared with the games list.

   NO OUTLINES ON ANYTHING THAT LEANS. The first version had one and Martin saw
   it straight away: "the edges look really jagged". A bright line one pixel
   wide at 14 degrees climbs in visible steps on an ordinary monitor, whatever
   draws it. Flat shapes with the page showing between them have no line to
   step, and the soft contrast hides what is left. */
.boardhead{display:flex;flex-wrap:wrap;align-items:flex-end;justify-content:space-between;
  gap:14px 32px;margin:6px 0 20px}
.boardhead h1{margin:0;font:800 clamp(34px,9vw,44px)/1 "Saira Semi Condensed","Inter",sans-serif;
  letter-spacing:.01em;text-transform:uppercase}
.boardhead .names{display:flex;flex-wrap:wrap;align-items:baseline;gap:4px 16px}
.boardhead .sub{margin:0;color:var(--soft);font-size:15px}
.boardhead .sub b{color:var(--ink)}
/* The same white box as the front page and the games list, a size down. */
.boardhead .findbox{flex:0 1 460px;min-width:0}
.boardhead .who-am-i{max-width:none;margin:0}
.boardhead .who-am-i input{width:100%;height:54px;font-size:17px;padding:0 32px 0 16px}
.boardhead .who-am-i .cut{height:54px;padding:0 26px;font-size:19px}
.boardhead .bfnote{margin:10px 0 0}
.board .tablewrap{border-radius:0}

.tierb{display:inline-flex;transform:skewX(-14deg);
  background:color-mix(in srgb,var(--c) 17%,var(--panel));
  font-size:11px;line-height:1.5;font-weight:700;letter-spacing:.05em;text-transform:uppercase}
.tierb b,.tierb i{font-style:normal;font-weight:700;padding:3px 10px}
.tierb b{background:var(--c);color:var(--deep);padding:3px 9px}
.tierb i{color:color-mix(in srgb,var(--c) 88%,#fff)}
.tierb span{display:inline-block;transform:skewX(14deg)}

/* On a hunter's own page. All-time big, the consoles small beside it, so the
   one that counts is the one you see first. Solid as well as big: tinted, it
   was quieter than the chips. */
.tierb.big{font-size:18px;background:var(--c)}
.tierb.big i{padding:4px 17px;color:var(--deep)}

@media (max-width:760px){
  .boardhead .findbox{flex:1 1 100%}
}
/* Find a hunter on a board. The row it lands on gets the site's own teal edge,
   the same mark the hunter page uses for "this is you" in the rivals table. */
.bfnote{margin:-2px 0 12px;font-size:13px;color:var(--soft)}
.bfnote a{color:var(--kraken);text-decoration:none;font-weight:600}
.bfnote a:hover{text-decoration:underline}
tr.hit td{background:rgba(32,184,153,.14)}
tr.hit td:first-child{box-shadow:inset 3px 0 0 var(--kraken)}

/* THE SLANTED ROWS. See boardTable(). The lean is drawn by two boxes behind the
   cells, so nothing in the row is skewed and the words stay sharp. No outlines,
   the same as everything else here that leans. */
.board .slants{border:0;background:none;overflow:visible}
.slants{--cols:105px 44px minmax(0,1fr) 92px 110px 120px 110px 150px}
.slants.onair{--c:var(--live);--cols:105px minmax(0,1fr) 120px 130px 120px 150px}
.slants table,.slants thead,.slants tbody{display:block}
.slants tr{display:grid;grid-template-columns:var(--cols);align-items:center;column-gap:14px;
  position:relative;margin:0 6px;padding-right:26px}
.slants th,.slants td{border:0;padding:0;min-width:0;width:auto;background:none;position:relative}
/* The headings follow you down, because eighty-nine rows is a long way from them. */
.slants thead{position:sticky;top:0;z-index:4;background:var(--ground);padding:9px 0}
.slants th{position:static;font-size:12px;letter-spacing:0;text-transform:none}
.slants th.rank{width:94px;text-align:center}
.slants tbody tr{height:48px;margin-bottom:4px}
.slants tbody tr:hover{background:none}
.slants tbody tr::before{content:"";position:absolute;inset:0 0 0 97px;background:#14252a;transform:skewX(-14deg)}
.slants tbody tr:hover::before{background:#1b3136}
.slants td.rank{align-self:stretch;width:94px;display:flex;align-items:center;justify-content:center;
  isolation:isolate;color:#0a1214;font:800 24px/1 "Saira Semi Condensed",Inter,system-ui,sans-serif}
.slants td.rank::before{content:"";position:absolute;inset:0;z-index:-1;background:var(--c);transform:skewX(-14deg)}
.slants .hunter{gap:11px}
.slants .av{width:32px;height:32px;flex-basis:32px;background:#2a464b}
.slants .move{font-weight:600}
.slants .name{min-width:0;font-size:16px}
.slants .name a{text-decoration:none}
.slants .name a:hover{color:var(--kraken)}
.slants .tw{font-size:14px;font-weight:600;color:color-mix(in srgb,var(--c) 84%,#fff)}
.slants .pts{font-size:17px}
.slants td.num{font-size:15px}
.slants td.pts{font-size:17px}
.slants td.tro{font-size:14px;color:#a9bcc0}
/* Found by the search box: the bar lights up, the cap keeps its metal. */
.slants tr.hit td,.slants tr.hit td:first-child{background:none;box-shadow:none}
.slants tbody tr.hit::before,.slants tbody tr.hit:hover::before,
.slants tbody tr.mine::before,.slants tbody tr.mine:hover::before{background:#1d5a50}
.slants .pin tr{margin-bottom:14px}
@media (max-width:1120px){
  .slants .hide-m{display:none}
  .slants{--cols:105px 40px minmax(0,1fr) 80px 96px 96px}
  .slants.onair{--cols:105px minmax(0,1fr) 100px 100px 90px 110px}
}
@media (max-width:640px){
  .slants,.slants.onair{--cols:70px minmax(0,1fr) auto}
  .slants .move{display:none}
  .slants tr{column-gap:7px;margin:0 5px;padding-right:15px}
  .slants tbody tr{height:46px}
  .slants tbody tr::before{left:65px}
  .slants td.rank,.slants th.rank{width:62px}
  .slants td.rank{font-size:19px}
  .slants .hunter{gap:7px}
  .slants .av{width:26px;height:26px;flex-basis:26px}
  .slants .name{font-size:14px;line-height:1.25}
  .slants .star{margin-left:4px}
  .slants td.pts{font-size:14px}
}
/* The picture goes before the name does. */
@media (max-width:360px){ .slants .av{display:none} }
.found{color:var(--faint);font-size:13px;margin:0 0 12px}
.found a{color:var(--kraken)}

/* The accent strip, from the old site, on the right and full height.

   IT NOW MATCHES THE PROGRESS BAR AND APPEARS ON EVERY ROW. Blue-or-green-or-
   nothing left a ragged column of gaps beside every game somebody had merely
   started; the strip carries the same shade as the fill, so the column reads
   unbroken all the way down and says the same thing twice rather than two
   different things once.

   STICKY, so it survives a phone. The table scrolls sideways on a narrow
   screen and the strip is the last cell, which meant it sat permanently off
   the right-hand edge — the one place the design was doing the most work was
   the one place nobody could see it. position:sticky pins it to the viewport
   edge while everything else slides underneath. */
td.bar,th.bar{width:4px;padding:0;background:transparent}

/* Chunkier rows — scoped to the game table only, so the 64-row leaderboard
   stays dense. The 40px icon and 9px padding fitted more games on a screen than
   anybody wanted; a library is browsed, not audited. */

/* ON A PHONE THE STRIP MOVES TO THE LEFT EDGE, and this is the third attempt.
   position:sticky on the last <td> was the elegant version and it did not work
   on a real handset, twice. The table scrolls sideways, the strip is the last
   cell, and the right edge of that table is simply somewhere the phone never
   shows without scrolling.

   The left edge, though, is where every phone starts. So on narrow screens the
   right-hand cell is hidden and the colour becomes a border on the first cell
   instead — no sticky, no scroll container, nothing that can quietly stop
   working. Different edge on mobile than desktop is a small inconsistency and
   an invisible strip is a missing feature; the trade is not close. */

.of-max{color:var(--faint);font-weight:400}

/* The per-game trophy breakdown. Zeroes dimmed, never dropped — see miniCups(). */
.mini{display:inline-flex;gap:9px;align-items:center;margin-left:2px}

   

/* The progress bar. Fills to the progress percentage; the colour is the best
   trophy earned, and green once the whole game is done. */
td.prog{min-width:112px}
.track{display:block;height:4px;border-radius:99px;background:var(--rule);margin-top:5px;overflow:hidden}
.fill{display:block;height:100%;border-radius:99px;position:relative}
.track{position:relative}
/* Earned in front of an audience, on the end of the fill. Purple is used
   nowhere else on this site, so it needs no legend. */
.fill .onair{
  position:absolute;right:0;top:0;bottom:0;border-radius:99px;background:var(--live);
}
.livecount{
  display:block;margin-top:2px;color:var(--live);font-size:11px;font-weight:700;
  letter-spacing:.02em;
}
.fill.b{background:#e08a4a} .fill.s{background:#c9ccd1}
.fill.g{background:#f0c419} .fill.p{background:#7fd6f5}
.fill.ok{background:var(--up)}
.gt{white-space:normal;min-width:220px;position:relative}
.tname{font-weight:600}
.gt .meta{display:block;font-size:12px;color:var(--faint);margin-top:2px}
/* Dying is not dead, so it does not wear the dead colour. Amber for "you have
   time", the brass warning for "you do not". */
.closes{
  display:block;font-size:11.5px;font-weight:600;margin-top:3px;color:#f0c419;
}
.closes.later{color:var(--kraken)}

/* The unobtainable note, tappable.
   A title attribute is invisible on a touch screen, so on a phone there was no
   way at all to find out WHY a game was flagged. <details> opens on tap, click
   and keyboard, costs no JavaScript, and gives the note somewhere to live. */
/* The note is a POPOVER, not an inline block.
   Opened inline it grew inside its own inline-block, shoving the icon up off
   the title's baseline and squeezing the game name sideways. Hanging it below
   the row on absolute position keeps every other pixel exactly where it was
   whether it is open or shut. */

.done{color:var(--up);font-weight:600}
.zero{color:var(--faint)}

.pager{display:flex;align-items:center;gap:10px 16px;justify-content:center;margin:16px 0 0;font-size:13.5px;flex-wrap:wrap}
.pager a{color:var(--kraken);text-decoration:none}
.pager a:hover{text-decoration:underline}
.pager .of{color:var(--faint)}
/* Numbered pages. Boxes rather than bare numbers, because a finger has to hit
   them on a phone and "5 6 7" in running text is a row of tiny targets. */
.pnums{display:flex;align-items:center;gap:6px;flex-wrap:wrap;justify-content:center}
.pnums .pn,.pnums .pv{min-width:34px;height:34px;padding:0 8px;border-radius:8px;border:1px solid var(--edge);
  background:var(--panel);display:inline-flex;align-items:center;justify-content:center;
  font-variant-numeric:tabular-nums;font-weight:600}
.pnums a.pn:hover,.pnums a.pv:hover{border-color:var(--kraken);text-decoration:none}
.pnums .pn.on{background:var(--kraken);border-color:var(--kraken);color:var(--deep)}
.pnums .pv{font-size:17px}
.pnums .gap{color:var(--faint);padding:0 2px}
.pager .jump{display:flex;align-items:center;gap:6px;margin:0}
.pager .jump label{color:var(--faint);display:flex;align-items:center;gap:6px}
.pager .jump input{width:64px;height:34px;padding:0 8px;border-radius:8px;border:1px solid var(--edge);
  background:var(--panel);color:var(--ink);font:inherit}
.pager .jump button{height:34px;padding:0 12px;border-radius:8px;border:1px solid var(--edge);
  background:var(--panel);color:var(--kraken);font:inherit;font-weight:600;cursor:pointer}
.pager .jump button:hover{border-color:var(--kraken)}
/* A phone fits nine boxes on one line only if they shrink a little. Without
   this the Next arrow wrapped onto a line of its own at 390 wide. */
@media (max-width:480px){
  .pnums{gap:4px;flex-wrap:nowrap}
  .pnums .pn,.pnums .pv{min-width:30px;height:32px;padding:0 5px;font-size:13px}
  .pnums .gap{padding:0}
}

.name a{color:inherit;text-decoration:none}
.name a:hover{color:var(--kraken);text-decoration:underline}

 

/* ---- the dice ---- */
/* The trigger sits IN the row with "Show the numbers" and Rivals, which is what
   that row was half-empty for. */

/* THE THROW.
   It falls in from above the panel, tumbles, bounces twice and settles — once,
   then it stops. A die that never settles is a spinner, and a spinner means
   "still loading" to everybody who has ever used a computer.

   Three nested elements, each with one job, because they change for different
   reasons: the stage holds the perspective and the layout box, the scaler sets
   how big the die is, and only the spinner is animated. Putting the size on the
   same element as the animation means the keyframes have to restate it, and the
   first thing anybody forgets when editing a keyframe is the bit that was only
   there to stop the die changing size.

   Transform and opacity only, so the browser does the whole thing on the
   compositor and never touches layout. The shadow underneath is a separate
   element squashing on each impact, which is most of why it reads as weight
   rather than as a picture sliding down the screen. */
.d20{display:inline-block;position:relative;width:18px;height:18px;
  perspective:360px;vertical-align:-3px}
.dscale{position:absolute;left:50%;top:50%;transform-style:preserve-3d;
  transform:scale(.36)}
.dspin{display:block;width:0;height:0;position:relative;transform-style:preserve-3d}
/* Each face is an equilateral triangle whose transform-origin is its own
   centroid, so the matrices below only have to say where that centroid goes and
   which way the face points. */
.dspin i{
  position:absolute;width:26px;height:22.517px;left:-13px;top:-15.011px;
  clip-path:polygon(50% 0,100% 100%,0 100%);
  transform-origin:50% 66.667%;
  backface-visibility:hidden;
}
.dspin i:nth-child(1){transform:matrix3d(0.31829,-0.83329,0.515,0,-0.77843,0.11357,0.66486,0,-0.57735,-0.57735,-0.57735,0,-11.34481,-11.34481,-11.34481,1);background:rgb(33,173,139)}
.dspin i:nth-child(2){transform:matrix3d(1.03,0,0,0,0,-0.36753,0.9622,0,0,-0.93417,-0.35682,0,0,-18.35629,-7.01148,1);background:rgb(39,209,168)}
.dspin i:nth-child(3){transform:matrix3d(-0.83329,-0.515,0.31829,0,-0.4811,0.89201,0.18376,0,-0.35682,0,-0.93417,0,-7.01148,0,-18.35629,1);background:rgb(14,76,61)}
.dspin i:nth-child(4){transform:matrix3d(-0.83329,0.515,-0.31829,0,0.4811,0.89201,0.18376,0,0.35682,0,-0.93417,0,7.01148,0,-18.35629,1);background:rgb(14,76,61)}
.dspin i:nth-child(5){transform:matrix3d(0.31829,0.83329,-0.515,0,0.77843,0.11357,0.66486,0,0.57735,-0.57735,-0.57735,0,11.34481,-11.34481,-11.34481,1);background:rgb(14,76,61)}
.dspin i:nth-child(6){transform:matrix3d(0,0,1.03,0,-0.36753,0.9622,0,0,-0.93417,-0.35682,0,0,-18.35629,-7.01148,0,1);background:rgb(46,246,198)}
.dspin i:nth-child(7){transform:matrix3d(0.83329,-0.515,0.31829,0,0.11357,0.66486,0.77843,0,-0.57735,-0.57735,0.57735,0,-11.34481,-11.34481,11.34481,1);background:rgb(61,255,255)}
.dspin i:nth-child(8){transform:matrix3d(0.515,-0.31829,-0.83329,0,0.89201,0.18376,0.4811,0,0,-0.93417,0.35682,0,0,-18.35629,7.01148,1);background:rgb(57,255,244)}
.dspin i:nth-child(9){transform:matrix3d(-0.31829,-0.83329,0.515,0,0.18376,0.4811,0.89201,0,-0.93417,0.35682,0,0,-18.35629,7.01148,0,1);background:rgb(20,109,87)}
.dspin i:nth-child(10){transform:matrix3d(-0.515,0.31829,0.83329,0,0.66486,0.77843,0.11357,0,-0.57735,0.57735,-0.57735,0,-11.34481,11.34481,-11.34481,1);background:rgb(14,76,61)}
.dspin i:nth-child(11){transform:matrix3d(0.83329,0.515,0.31829,0,-0.4811,0.89201,-0.18376,0,-0.35682,0,0.93417,0,-7.01148,0,18.35629,1);background:rgb(45,239,192)}
.dspin i:nth-child(12){transform:matrix3d(-0.31829,-0.83329,-0.515,0,0.77843,0.11357,-0.66486,0,0.57735,-0.57735,0.57735,0,11.34481,-11.34481,11.34481,1);background:rgb(38,201,162)}
.dspin i:nth-child(13){transform:matrix3d(0.83329,-0.515,-0.31829,0,0.4811,0.89201,-0.18376,0,0.35682,0,0.93417,0,7.01148,0,18.35629,1);background:rgb(30,161,130)}
.dspin i:nth-child(14){transform:matrix3d(-0.83329,-0.515,-0.31829,0,0.11357,-0.66486,0.77843,0,-0.57735,0.57735,0.57735,0,-11.34481,11.34481,11.34481,1);background:rgb(19,104,84)}
.dspin i:nth-child(15){transform:matrix3d(0.515,0.31829,0.83329,0,0.89201,-0.18376,-0.4811,0,0,0.93417,-0.35682,0,0,18.35629,-7.01148,1);background:rgb(14,76,61)}
.dspin i:nth-child(16){transform:matrix3d(-0.515,-0.31829,0.83329,0,0.89201,-0.18376,0.4811,0,0,0.93417,0.35682,0,0,18.35629,7.01148,1);background:rgb(14,76,61)}
.dspin i:nth-child(17){transform:matrix3d(-0.31829,0.83329,0.515,0,0.77843,-0.11357,0.66486,0,0.57735,0.57735,-0.57735,0,11.34481,11.34481,-11.34481,1);background:rgb(14,76,61)}
.dspin i:nth-child(18){transform:matrix3d(0,0,-1.03,0,0.36753,0.9622,0,0,0.93417,-0.35682,0,0,18.35629,-7.01148,0,1);background:rgb(14,76,61)}
.dspin i:nth-child(19){transform:matrix3d(-0.31829,0.83329,-0.515,0,-0.18376,0.4811,0.89201,0,0.93417,0.35682,0,0,18.35629,7.01148,0,1);background:rgb(14,76,61)}
.dspin i:nth-child(20){transform:matrix3d(0.31829,-0.83329,0.515,0,0.77843,-0.11357,-0.66486,0,0.57735,0.57735,0.57735,0,11.34481,11.34481,11.34481,1);background:rgb(14,76,61)}

/* IT ROLLS. The first attempt travelled but did not roll — it stretched and
   jumped, and both faults had the same cause: rotation and position were
   keyframed independently, so the die could cross a third of the screen while
   barely turning and then spin on the spot while barely moving. That is not
   motion, it is two animations arguing.

   ROTATION IS NOW A FUNCTION OF DISTANCE. Twenty-five degrees per vw travelled,
   everywhere, which is what rolling means: something that turns because it is
   moving, not alongside it. Seventy-two vw of travel at 25°/vw is 1,800° —
   exactly five turns — so it also lands in the orientation it was lit for
   without anybody having to fudge the last keyframe.

   THE AXIS IS MOSTLY Z, because that is the one a thing rolling across your
   screen turns around. The small X and Y components are what make it a die
   rather than a wheel: it tumbles as it goes, but it goes the right way.

   NO SCALE. The pulsing was meant to read as impact and read as stretching,
   because a scale on a rotating object distorts along whichever axis happens to
   be vertical at that instant. Weight comes from the shadow instead.

   RIGHT TO LEFT is a constraint, not a preference: the panel sits at the left
   of a centred page, so there is room to the right of the heading and none to
   its left. Coming in from off the left edge would widen the document and hand
   every phone a horizontal scrollbar for two seconds. */
.rolled .d20{width:52px;height:52px;vertical-align:middle}
.rolled .dscale{transform:scale(1)}
/* IT ROLLS. The first attempt travelled but did not roll: it stretched and
   jumped, and both faults had the same cause. Rotation and position were
   keyframed independently, so the die could cross a third of the screen while
   barely turning and then spin on the spot while barely moving. That is not
   motion, it is two animations arguing.

   ROTATION IS A FUNCTION OF DISTANCE. Twenty-five degrees per vw travelled,
   which is what rolling means: something that turns because it is moving, not
   alongside it. Seventy-two vw at 25 deg/vw is 1,800 degrees, exactly five
   turns, so it also lands in the orientation it was lit for without anybody
   having to fudge the last keyframe.

   THE AXIS IS MOSTLY Z, because that is the one a thing rolling across your
   screen turns around. The small X and Y components are what make it a die
   rather than a wheel.

   NO SCALE. The pulsing was meant to read as impact and read as stretching,
   because a scale on a rotating object distorts along whichever axis happens to
   be vertical at that instant. Weight comes from the shadow instead.

   DO NOT "IMPROVE" THIS. It has been rebuilt twice on the grounds that the
   physics could be more accurate, and both times it looked worse and had to
   come back. Once the horizontal travel was split onto its own element so the
   die never sped up after a bounce, which is more correct and reads as wrong;
   once with a second rotation axis for tumble, which put it in a perspective
   frustum it was never designed for and made it fly like a ship. Accuracy is
   not the goal here. This version is the one Martin approved. Change it only
   if he asks, and change one thing at a time.

   RIGHT TO LEFT is a constraint, not a preference: the panel sits at the left
   of a centred page, so there is room to the right of the heading and none to
   its left. Coming in from off the left edge would widen the document and hand
   every phone a horizontal scrollbar for two seconds. */
.rolled .dspin{animation:throw 2s linear both}
.rolled .d20::after{
  content:"";position:absolute;left:8%;right:8%;bottom:-6px;height:7px;
  border-radius:50%;background:rgba(0,0,0,.55);filter:blur(3px);
  animation:landshadow 2s linear both;
}
/* Per-keyframe easing, because a bounce is two different motions: falling
   accelerates and rising decelerates. One timing function across the whole
   animation cannot do both, which is what made the arcs look mechanical. */
@keyframes throw{
  0%   {transform:translate3d(72vw,-190px,0)  rotate3d(.25,.15,1,0deg);
        opacity:0; animation-timing-function:ease-in}
  8%   {opacity:1}
  /* first contact */
  26%  {transform:translate3d(47vw,0,0)       rotate3d(.25,.15,1,-625deg);
        animation-timing-function:ease-out}
  38%  {transform:translate3d(33vw,-58px,0)   rotate3d(.25,.15,1,-975deg);
        animation-timing-function:ease-in}
  /* second */
  52%  {transform:translate3d(20vw,0,0)       rotate3d(.25,.15,1,-1300deg);
        animation-timing-function:ease-out}
  63%  {transform:translate3d(11vw,-30px,0)   rotate3d(.25,.15,1,-1525deg);
        animation-timing-function:ease-in}
  /* third, almost home */
  75%  {transform:translate3d(5vw,0,0)        rotate3d(.25,.15,1,-1675deg);
        animation-timing-function:ease-out}
  84%  {transform:translate3d(1.8vw,-11px,0)  rotate3d(.25,.15,1,-1755deg);
        animation-timing-function:ease-in}
  /* the last roll, coming to rest on a whole number of turns */
  94%  {transform:translate3d(.3vw,0,0)       rotate3d(.25,.15,1,-1793deg);
        animation-timing-function:ease-out}
  100% {transform:translate3d(0,0,0)          rotate3d(.25,.15,1,-1800deg)}
}
/* The shadow travels with it, squashing wide on each impact and thinning while
   the die is in the air. It is most of why the thing reads as having weight;
   without it the die is a sprite sliding across a page. */
@keyframes landshadow{
  0%   {opacity:0;   transform:translate3d(72vw,0,0)  scale(.35)}
  20%  {opacity:.16; transform:translate3d(54vw,0,0)  scale(.6)}
  26%  {opacity:.6;  transform:translate3d(47vw,0,0)  scale(1.25)}
  38%  {opacity:.16; transform:translate3d(33vw,0,0)  scale(.6)}
  52%  {opacity:.58; transform:translate3d(20vw,0,0)  scale(1.16)}
  63%  {opacity:.2;  transform:translate3d(11vw,0,0)  scale(.7)}
  75%  {opacity:.55; transform:translate3d(5vw,0,0)   scale(1.1)}
  84%  {opacity:.3;  transform:translate3d(1.8vw,0,0) scale(.85)}
  100% {opacity:.45; transform:translate3d(0,0,0)     scale(1)}
}
@media (prefers-reduced-motion:reduce){
  /* The die still arrives, it just does not perform. */
  .rolled .dspin,.rolled .d20::after{animation:none}
  /* The cards arrive dealt and face up. No flight, no rattle, no turn. */
  .slot,.dcard{animation:none}
  .dcard{transform:rotateY(180deg)}
}

/* ---- the deal ----

   THE WHOLE SEQUENCE IS ARITHMETIC, NOT SCRIPT. This site has never shipped a
   byte of JavaScript and a card trick was not going to be the first. Four
   phases chained on animation-delay off two custom properties:

     deal    cards fly in from the last slot, --step apart, and land with a pop
     hold    everything sits still, face down. This is the suspense
     rattle  they knock against each other, odd and even leaning opposite ways
     turn    one at a time, --tstep apart, read left to right

   Two animations share .slot, and the order in the list is load-bearing: where
   two animations touch the same property the later one wins while it is active
   or filling, so rattle takes forwards fill only. Given backwards fill it would
   apply its first keyframe during its own delay and cancel the deal entirely.
*/
.deck{
  --gap:0px;
  --deal:.58s; --step:78ms; --hold:320ms;
  --rattle:.66s; --rstep:45ms; --turn:.66s; --tstep:165ms;
  --dealt:calc(var(--deal) + var(--last) * var(--step));
  --shake-at:calc(var(--dealt) + var(--hold));
  --turn-at:calc(var(--shake-at) + var(--rattle) - 120ms);

  list-style:none;margin:14px 0 0;padding:0 15px;
  display:grid;grid-template-columns:repeat(5,minmax(0,1fr));
  gap:var(--gap);
  /* On the grid, so every card turns toward one vanishing point rather than
     each having its own and the outer ones flaring. */
  perspective:1500px;
}
/* NO FIXED RATIO. aspect-ratio:3/4.5 set the card's height before anything was
   in it, and .dfront was absolutely positioned so nothing inside could push
   back: a two-line title ate the points line, which is the one number the card
   exists to show. Height now comes from the front face, which is in flow, and
   the grid stretches every slot in a row to match the tallest. */
.slot{
  position:relative;
  animation:
    deal-in var(--deal) cubic-bezier(.16,.74,.24,1) calc(var(--i) * var(--step)) both,
    rattle var(--rattle) ease-in-out calc(var(--shake-at) + var(--i) * var(--rstep)) forwards;
}
.slot:nth-child(even){animation-name:deal-in,rattle-alt}

/* (last - i) columns of travel, so every card starts at the last slot. A fixed
   offset would start each one to the right of ITS OWN box: five cards sliding
   in parallel rather than one hand dealing them out. */
@keyframes deal-in{
  0%   {opacity:0;
        transform:translate3d(calc((var(--last) - var(--i)) * (100% + var(--gap))),-26px,0)
                  rotate(8deg) scale(.9)}
  55%  {opacity:1}
  /* Past the mark and back. That overshoot is the whole difference between a
     card landing on something and a card stopping. */
  70%  {transform:translate3d(0,0,0) rotate(0) scale(1.05)}
  85%  {transform:translate3d(0,1px,0) scale(.985)}
  100% {opacity:1;transform:translate3d(0,0,0) rotate(0) scale(1)}
}
@keyframes rattle{
  0%,100%{transform:translate3d(0,0,0) rotate(0)}
  16%{transform:translate3d(-3px,1px,0) rotate(-1.3deg)}
  34%{transform:translate3d(3px,-2px,0) rotate(1.1deg)}
  52%{transform:translate3d(-2px,1px,0) rotate(-.9deg)}
  70%{transform:translate3d(2px,-1px,0) rotate(.7deg)}
  86%{transform:translate3d(-1px,0,0) rotate(-.35deg)}
}
@keyframes rattle-alt{
  0%,100%{transform:translate3d(0,0,0) rotate(0)}
  16%{transform:translate3d(3px,-1px,0) rotate(1.2deg)}
  34%{transform:translate3d(-3px,2px,0) rotate(-1deg)}
  52%{transform:translate3d(2px,-1px,0) rotate(.85deg)}
  70%{transform:translate3d(-2px,1px,0) rotate(-.6deg)}
  86%{transform:translate3d(1px,0,0) rotate(.3deg)}
}

.dcard{
  position:relative;height:100%;transform-style:preserve-3d;
  animation:turn var(--turn) cubic-bezier(.2,.72,.24,1)
            calc(var(--turn-at) + var(--i) * var(--tstep)) forwards;
}
@keyframes turn{ from{transform:rotateY(0)} to{transform:rotateY(180deg)} }

/* EVERY CARD LEANS, by the same amount however tall it is, and overlaps its
   neighbours' boxes so the slants sit side by side. Martin picked it over upright
   cards. All of it is the look: the slot, the turn and their timing are above.

   The FRONT is in flow and sets the height; the back is laid over it. Only one
   of the two can be in flow or the card is twice as tall as it looks, and it
   has to be the front, because the front is the one with content in it. */
.deal{margin:0 0 40px;padding:0 0 6px;overflow-x:clip}
.dhead{margin:0 0 4px}
.dhead .gh2{margin:0;font-size:30px;overflow-wrap:anywhere}
.dhead .gh2 span{text-transform:none}
.deal .psaid{margin:16px 9px 0}
.deck .dcard{margin:0 -14px}
.dface{
  --l:34px;
  backface-visibility:hidden;overflow:hidden;background:#14252a;
  clip-path:polygon(var(--l) 0,100% 0,calc(100% - var(--l)) 100%,0 100%);
}
/* The back: broad bands on the site's own lean, and the mark as big as the card
   will hold. Martin on the small one: "it looks tiny". */
.dback{
  position:absolute;inset:0;display:grid;place-items:center;
  background:repeating-linear-gradient(104deg,#164840 0 34px,#123d36 34px 68px);
}
.dback img{width:80%;height:auto;display:block}

.dfront{position:relative;height:100%;transform:rotateY(180deg);display:flex;flex-direction:column}
.slot:hover .dfront{background:#1d353a}
.dcover{position:relative;display:block;flex:none;aspect-ratio:1/.76;background:#1b3136;overflow:hidden;
  clip-path:polygon(0 0,100% 0,100% calc(100% - 26px),0 100%)}
.dcover img{position:absolute;inset:0;width:100%;height:100%;object-fit:cover;display:block}
.dpool{position:absolute;left:0;top:0;height:38px;padding:0 26px 0 48px;display:flex;align-items:center;
  background:var(--kraken);color:#06110f;font:800 19px/1 "Saira Semi Condensed",Inter,sans-serif;
  letter-spacing:.03em;text-transform:uppercase;clip-path:polygon(0 0,100% 0,calc(100% - 9px) 100%,0 100%)}
.wild .dpool{background:var(--ink);color:#0c1618}
.dbody{display:flex;flex-direction:column;flex:1 1 auto;padding:8px 34px 18px 27px}
/* Two lines, then stop: a long title sets the row height and no further. The link
   covers the whole face, so the card is what you press. */
a.dt{display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden;overflow-wrap:anywhere;
  color:var(--ink);text-decoration:none;font-weight:600;font-size:18px;line-height:1.25}
a.dt::after{content:"";position:absolute;inset:0}
a.dt:focus-visible{outline:none}
.dfront:has(a.dt:focus-visible){background:#2f545b}
.dmeta{display:flex;flex-wrap:wrap;align-items:center;gap:6px 9px;margin-top:7px;font-size:14px;line-height:1.3;color:#a9bcc0}
.dmeta .gchip{height:23px;font-size:13px;padding:0 9px;margin:0 3px}
.dpay{margin:auto 0 0 -8px;padding-top:16px;font-size:14px;line-height:1;color:#a9bcc0;font-variant-numeric:tabular-nums}
.dpay b{display:block;margin-bottom:5px;font:800 42px/1 "Saira Semi Condensed",Inter,sans-serif;color:#2ccbaa}
.wild .dpay b{color:var(--ink)}
.dbody .pb{height:26px;margin:13px 3px 0 -10px}
.dbody .pb b{font-size:17px}
.downs{height:26px;margin:13px 0 0 -10px;display:flex;align-items:center;gap:5px;font-size:15px;color:#a9bcc0}
.downs b{color:var(--ink)}
@media (max-width:960px) and (min-width:641px){
  .deck{grid-template-columns:repeat(3,minmax(0,1fr));row-gap:12px}
}
@media (max-width:640px){
  .dhead .gh2{font-size:25px;line-height:1.05}
  .deck{grid-template-columns:repeat(2,minmax(0,1fr));row-gap:10px;padding:0 12px}
  .deck .dcard{margin:0 -10px}
  .dface{--l:24px}
  .dpool{height:32px;font-size:16px;padding:0 20px 0 34px}
  .dbody{padding:6px 25px 14px 20px}
  a.dt{font-size:15.5px}
  .dmeta{font-size:13px}
  .dpay b{font-size:35px}
  /* An odd card out takes the whole row and lies on its side. */
  .slot:last-child:nth-child(odd){grid-column:1/3}
  .slot:last-child:nth-child(odd) .dfront{flex-direction:row}
  .slot:last-child:nth-child(odd) .dcover{flex:0 0 52%;aspect-ratio:auto;min-height:184px;
    clip-path:polygon(0 0,100% 0,calc(100% - 26px) 100%,0 100%)}
  .slot:last-child:nth-child(odd) .dbody{padding-top:14px;padding-left:2px}
  .slot:last-child:nth-child(odd) .dback img{width:46%}
}

.dmark{display:inline-flex}
.dmark svg{width:16px;height:16px;display:block}

/* A hunter who is on air right now, inline on a board row.
   The same purple as everywhere else, but a pill on a table row cannot carry
   .livemark's margin and uppercase tracking without shoving the name off its
   baseline, so it is its own smaller thing. Purple is allowed on this board for
   the standing reason: it only ever appears on a page that is about a person,
   and every row here is one person. Solid and slashed like the cap in front. */
.livedot{
  display:inline-block;margin-left:12px;vertical-align:1px;padding:4px 11px;
  font:800 14px/1 "Saira Semi Condensed",Inter,system-ui,sans-serif;letter-spacing:.05em;white-space:nowrap;
  color:var(--deep);background:var(--live);transform:skewX(-14deg);
}
.livedot>span{display:inline-block;transform:skewX(14deg)}
/* On a phone the label drops under the name. Beside a long name and a supporter
   star it made the hunter cell wide enough to push POINTS off the right edge,
   and a board whose score needs a sideways scroll is not a board. */
@media (max-width:640px){
  .livedot{display:block;margin:3px 0 0 3px;width:max-content;padding:2px 8px;font-size:12px}
}

/* A hunter whose live trophies are in a game nothing has priced yet. Quieter
   than a number, because it is an absence rather than a small value. */
.unpriced{color:var(--faint);font-weight:400;font-size:12px;white-space:nowrap}

.vslist{list-style:none;margin:0;padding:0}

/* On a phone the two cards stack, and flex:1 1 240px then reads as a 240px
   TALL card with the facts hanging off the right edge. Both halves of that are
   fixed here: the card sizes to its content, and the facts drop to their own
   line underneath the name. */
@media (max-width:560px){
  
  
  
  /* Stacked cards mean the divider would be a vertical bar between two things
     sitting one above the other, which is a line pointing the wrong way. */
  .vsmark{align-self:stretch;padding:2px 0}
  .vsmark::before{display:none}
  .vsmark i{font-size:22px;padding:0}
  
  
}

/* The same mark as the versus screen, shrunk to sit on a line of text. It keeps
   its skew and its two colours so the two are obviously the same feature. */
.vsmark.tiny{align-self:auto;padding:0;flex:none}
.vsmark.tiny::before{display:none}
/* background-COLOR only. Setting the whole background shorthand also wiped
   the gradient the
   letters are cut out of, and with color:transparent still applying from
   the @supports block above, the mark rendered as a blank gap. */
.vsmark.tiny i{font-size:17px;padding:0;background-color:transparent}

/* ---- head to head, per trophy ----
   ONE LIST, IN ITS OWN ORDER, and the row does the comparing.

   The first version broke the trophies into "only them", "only you", "both"
   and "neither". Martin: "i dont think this layout works, its very confusing".
   The fault was throwing the ORDER away: a trophy list is something people read
   down, and four buckets makes you jump between four of them to answer one
   question. So the list is untouched and each row carries two halves.

   Left is the hunter whose page you came from, in the teal the compare panel
   already uses; right is the challenger, in the brass. A half is tinted only
   when that person holds the trophy, so both of you reads as a 50/50 split and
   one of you leaves the plain card showing through on the other side. */
/* THE KEY IS A VERSUS SCREEN.
   Three columns, the outer two equal, so the middle one sits dead on 50 per
   cent of the row. That is the same line every trophy below is split on, so the
   VS is not a label between two names, it is the top of the divider.

   Martin: "have that VS pretty big and of slanted abit, kinda like the old
   fighting games". The skew is -11deg against the card's own -3, which is
   enough to read as deliberate rather than as a rendering fault. */
.vskey{
  position:relative;display:grid;grid-template-columns:1fr auto 1fr;align-items:center;
  /* SYMMETRIC PADDING, and it is load bearing. 40px on the right against 16 on
     the left moved the grid's centre column twelve pixels left of the page's
     middle, so the VS missed the seam every row below is split on by half a
     character. The close button is taken out of the flow instead and the right
     hand name reserves room for it. */
  gap:14px;margin:0 0 14px;padding:10px 16px;
  background:var(--panel);overflow:hidden;
}
/* The names go to the OUTSIDE, each one over the half it owns, so which colour
   belongs to whom needs no explaining. */
.vskey .side{display:flex;align-items:baseline;gap:8px;min-width:0}
.vskey .side.mine{justify-self:start}
.vskey .side.them{justify-self:end;text-align:right;padding-right:26px}
.vskey .side b{
  font-size:18px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;
}
.vskey .side .c{font-size:12.5px;color:var(--faint);font-variant-numeric:tabular-nums;flex:none}
.vskey .side.mine b{color:var(--kraken)}
.vskey .side.them b{color:var(--ink)}
/* A swatch on each name. The colour is the thing being explained and a coloured
   word is easy to read straight past. */
.vskey .side::before{content:"";width:11px;height:11px;flex:none;align-self:center}
.vskey .side.mine::before{background:rgba(32,184,153,.55);border:1px solid var(--kraken)}
.vskey .side.them::before{background:#d5e3e4;border:1px solid #d5e3e4}

/* The divider itself: a skewed bar running the full height of the key, with the
   VS sitting on it. Teal above the middle, brass below, so even the divider
   says which side is which. */
/* ---- the versus mark ----
   Shared by the compare panel on a hunter page and the key on a game page,
   because they are the same feature seen from two distances and a second
   hand-tuned VS would drift from this one inside a week.

   Martin: "have that VS pretty big and of slanted abit, kinda like the old
   fighting games". The skew is -11deg against the -3 the cards already carry,
   which reads as deliberate rather than as a rendering fault, and the bar runs
   the full height of whatever it sits in so the mark is the top of a divider
   rather than a label between two things. */
.vsmark{
  position:relative;display:flex;align-items:center;justify-content:center;
  align-self:stretch;padding:0 14px;flex:none;
}
.vsmark::before{
  content:"";position:absolute;left:50%;top:-14px;bottom:-14px;width:2px;margin-left:-1px;
  transform:skewX(-11deg);
  background:linear-gradient(180deg,var(--kraken),rgba(255,255,255,.22),#d5e3e4);
  opacity:.55;
}
.vsmark i{
  position:relative;font-style:normal;font-weight:900;
  font-size:clamp(24px,3.4vw,34px);line-height:1;letter-spacing:.02em;
  transform:skewX(-11deg);display:block;
  padding:2px 10px;background:var(--panel);
  color:var(--soft);
}
/* Two-tone, split at the middle, matching the two hunters either side of it.
   Guarded because without background-clip the transparent colour would leave a
   blank space where the word should be. */
@supports ((-webkit-background-clip:text) or (background-clip:text)){
  .vsmark i{
    background-image:linear-gradient(100deg,var(--kraken) 0 46%,#d5e3e4 54% 100%);
    background-color:var(--panel);
    -webkit-background-clip:text;background-clip:text;color:transparent;
  }
}

.vskey .x{
  position:absolute;right:12px;top:50%;margin-top:-11px;
  color:var(--faint);text-decoration:none;font-size:18px;line-height:1;
}
.vskey .x:hover{color:var(--ink)}

@media (max-width:560px){
  .vskey{gap:8px;padding:8px 34px 8px 12px}
  .vskey .side b{font-size:14px}
  .vskey .side .c{display:none}
}

/* ---- contested ----
   A card per game with its top three as bars. The cover is cut on the slant and
   the bars start along that same line, which is what the margins on them are for:
   a quarter of a pixel across for every pixel down. */
.gtop.rtop{margin-bottom:26px}
.nearest{display:inline-flex!important;align-items:center;gap:8px;margin-top:8px;font-size:15px;font-weight:600}
.nearest:hover{color:var(--kraken)!important}
.nearest .av{width:26px;height:26px}
.race{list-style:none;margin:0;padding:0;display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:14px}
.race.end{margin-bottom:44px}
.rcard{position:relative;min-width:0;min-height:186px;display:flex;background:#14252a;
  --lane:#0e1b1f;--fill:#2b4d54;--lead:#3d7d87;--quiet:#a9bcc0}
.rcard:hover{background:#1a3036}
.rcard .pic{position:relative;flex:none;width:214px;overflow:hidden;background:#1b3136;
  clip-path:polygon(0 0,100% 0,calc(100% - 46px) 100%,0 100%)}
.rcard .pic img{position:absolute;inset:0;width:100%;height:100%;object-fit:cover;object-position:35% 50%}
.rbody{flex:1;min-width:0;display:flex;flex-direction:column;justify-content:space-between;gap:12px;
  margin-left:-22px;padding:15px 20px 15px 0}
.rhead{display:flex;align-items:flex-start;gap:14px;padding-left:28px}
.rname{flex:1;min-width:0}
.rgame{display:block;font-size:18px;line-height:1.25;font-weight:600;color:var(--ink);text-decoration:none;
  overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.rgame::after{content:"";position:absolute;inset:0}
.rgame:focus-visible{outline:0}
.rgame:focus-visible::after{outline:3px solid var(--kraken)}
.rname p{display:flex;flex-wrap:wrap;align-items:center;gap:4px 10px;margin:7px 0 0;font-size:14px;line-height:1.5;color:var(--quiet)}
.rname p b{color:var(--ink)}
.rname p span{white-space:nowrap}
.rcard .rdate{color:#e6c9c7}
.rworth{margin:0;text-align:right;font-size:30px;line-height:1;font-weight:800;font-variant-numeric:tabular-nums}
.rworth small{font-family:Inter,system-ui,sans-serif}
.rworth .est{border:0;padding:0;margin-right:7px;font-size:11px}
.rworth .bonus{position:relative;display:block;margin-top:5px;font-size:13px;line-height:1.2;font-weight:600;white-space:nowrap;color:var(--quiet)}
.rworth .bonus.max{color:#f0b93a}
.lanes{list-style:none;margin:0;padding:0;display:flex;flex-direction:column;gap:3px}
.lanes li{position:relative;isolation:isolate;height:26px;display:flex;align-items:center;justify-content:space-between;
  gap:10px;padding:0 12px 0 17px;font-size:14px;font-weight:600}
.lanes li::before{content:"";position:absolute;z-index:-2;inset:0;background:var(--lane);transform:skewX(-14deg)}
.lanes i{position:absolute;z-index:-1;left:0;top:0;bottom:0;background:var(--fill);transform:skewX(-14deg)}
.lanes li:first-child i{background:var(--lead)}
.lanes li:nth-child(1){margin-left:1px}
.lanes li:nth-child(2){margin-left:-6px}
.lanes li:nth-child(3){margin-left:-13px}
.lanes a{position:relative;z-index:1;min-width:0;color:var(--ink);text-decoration:none;
  overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.lanes a:hover{text-decoration:underline}
.lanes b{font-weight:700;font-variant-numeric:tabular-nums}
/* The one closing soonest, right across the page. */
.rcard.big{grid-column:1/-1;min-height:270px}
.rcard.big .pic{width:500px;clip-path:polygon(0 0,100% 0,calc(100% - 67px) 100%,0 100%)}
.rcard.big .left{height:72px;padding:0 30px 0 34px;font-size:42px}
.rcard.big .rbody{margin-left:-38px;padding:24px 28px 24px 0}
.rcard.big .rhead{padding-left:44px}
.rcard.big .rgame{font-size:30px;font-weight:700;white-space:normal;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical}
.rcard.big .rname p{margin-top:10px;font-size:16px}
.rcard.big .rworth{font-size:44px}
.rcard.big .bonus{font-size:15px}
.rcard.big .lanes li{height:36px;font-size:17px}
.rcard.big .lanes li:nth-child(2){margin-left:-9px}
.rcard.big .lanes li:nth-child(3){margin-left:-19px}
/* THE LAST MONTH IS RED, bars and all. */
.rcard.urgent{background:#481c1d;--lane:#2c1112;--fill:#7c3a3a;--lead:#b0453f;--quiet:#e6c9c7}
.rcard.urgent:hover{background:#5a2425}
.gfoot.rfoot{justify-content:flex-end}
@media (max-width:960px){
  .race{grid-template-columns:minmax(0,1fr)}
  .rcard.big .pic{width:300px}
}
@media (max-width:640px){
  .race.end{margin-bottom:34px}
  .rcard,.rcard.big{flex-direction:column;min-height:0}
  .rcard .pic,.rcard.big .pic{width:auto;height:112px;clip-path:polygon(0 0,100% 0,100% calc(100% - 26px),0 100%)}
  .rcard.big .pic{height:190px}
  .rcard .pic img{object-position:50% 50%}
  .rcard .left{top:0;bottom:auto;box-shadow:3px 0 0 var(--ground),0 3px 0 var(--ground)}
  .rcard.big .left{height:58px;font-size:34px}
  .rbody,.rcard.big .rbody{margin:0;padding:10px 16px 16px}
  .rhead,.rcard.big .rhead{gap:8px;padding:0}
  .rgame{white-space:normal}
  .rcard.big .rgame{display:block;font-size:20px}
  .rcard.big .rname p{margin-top:7px;font-size:14px}
  .rcard.big .rworth{font-size:34px}
  .rcard.big .bonus{font-size:13px}
  .rcard .lanes li:nth-child(n),.rcard.big .lanes li:nth-child(n){margin:0 5px}
  .rcard.big .lanes li{height:32px;font-size:15px}
  .gfoot.rfoot{justify-content:center}
}

/* ---- the FAQ ----
   Topics down the side, a bar per question, the same bars as the DLC on a game
   page. The answers are the one place on this site that is meant to be read
   rather than scanned, so they get plain upright panels and bigger text. */
.fgrid{display:grid;grid-template-columns:272px minmax(0,1fr);gap:0 44px;align-items:start}
.ftopics{display:flex;flex-direction:column;gap:3px;padding:0 7px}
.ftopics a{display:flex;align-items:center;min-height:50px;padding:0 18px;transform:skewX(-14deg);background:#16282c;color:#c3d2d4;
  font:700 17px/1.1 "Saira Semi Condensed",Inter,sans-serif;letter-spacing:.03em;text-transform:uppercase;text-decoration:none}
.ftopics a>span{transform:skewX(14deg)}
.ftopics a:hover{background:#28484e;color:#fff}
.ftopics a.on{background:var(--kraken);color:var(--deep)}
.ftopics a:focus-visible{outline:3px solid #fff;outline-offset:-5px}
.fsec{margin-bottom:34px;scroll-margin-top:14px}
.faqjs .fsec:not(.on),.faqfind .flead{display:none}
.fsec h2{margin:0 0 16px;font:800 32px/1.1 "Saira Semi Condensed",Inter,sans-serif;text-transform:uppercase}
.flead p{margin:0 0 18px;max-width:70ch;font-size:16px;line-height:1.6;color:#a9bcc0}
.fq{margin:0 0 5px}
.fq[open]{margin-bottom:12px}
.fq summary{position:relative;isolation:isolate;display:flex;align-items:center;gap:22px;min-height:58px;margin:0 8px;
  padding-right:26px;cursor:pointer;list-style:none;font-size:18px;line-height:1.35;font-weight:600}
.fq summary::-webkit-details-marker{display:none}
.fq summary::before{content:"";position:absolute;z-index:-1;inset:0 0 0 55px;transform:skewX(-14deg);background:#14252a}
.fq summary:hover::before{background:#1d353a}
.fq[open]>summary::before{background:#223f45}
.fq summary:focus-visible{outline:3px solid var(--kraken);outline-offset:2px}
.fcap{align-self:stretch;flex:none;width:52px;display:flex;align-items:center;justify-content:center;
  transform:skewX(-14deg);background:#223f45}
.fcap svg{width:15px;height:15px;transform:skewX(14deg)}
.fq[open] .fcap{background:var(--kraken);color:var(--deep)}
.fq[open] .fcap svg{transform:skewX(14deg) rotate(90deg)}
.fask{min-width:0;padding:12px 0;overflow-wrap:anywhere}
.fask code{font:inherit;color:#8fe9d5}
.fans{margin-top:3px;padding:22px 30px 24px 78px;background:#101d21;font-size:17px;line-height:1.65;color:#cfdadb;overflow-wrap:anywhere}
.fans>p,.fans>.fbul{max-width:68ch}
.fans>*{margin:0 0 14px}
.fans>:last-child{margin-bottom:0}
.fans ul{list-style:none;padding:0}
.fans b{color:var(--ink)}
.fans em{font-style:normal;font-weight:600;color:var(--ink)}
.fans a{color:var(--kraken)}
.fans code{padding:2px 8px;background:#223f45;color:#8fe9d5;font:600 15px/1.5 Inter,system-ui,sans-serif}
.fans .fine{font-size:14px;color:#8fa5aa}
.fans pre{overflow-x:auto;font-size:14px}
.fbul li{position:relative;padding-left:26px}
.fbul li+li{margin-top:10px}
.fbul li::before{content:"";position:absolute;left:2px;top:.55em;width:11px;height:11px;transform:skewX(-14deg);background:var(--kraken)}
.fcmd li{display:grid;grid-template-columns:150px minmax(0,1fr);gap:18px;align-items:center;margin-bottom:3px;
  padding:9px 16px 9px 12px;background:#16282c;font-size:16px;line-height:1.45}
.fcmd li>code{padding:0;background:none;color:var(--kraken);font-size:16px}
.frole li{display:flex;align-items:center;gap:20px;margin:0 0 4px 5px}
.frole .gcup{flex:none;width:124px;height:36px;padding:0;justify-content:center;font-size:18px;text-transform:uppercase}
.fbars li{display:grid;grid-template-columns:230px minmax(0,1fr) auto;align-items:center;gap:16px;min-height:42px;font-size:16px;line-height:1.25}
.fbars li>span small{display:block;font-size:13px;color:#8fa5aa}
.fbars i{height:26px;margin-left:4px;transform:skewX(-14deg);background:var(--kraken)}
.fbars b{min-width:104px;text-align:right;font:800 26px/1 "Saira Semi Condensed",Inter,sans-serif;font-variant-numeric:tabular-nums}
.fbars b small{font:400 13px/1 Inter,system-ui,sans-serif;color:#8fa5aa}
.fstill{margin:8px 0 0;font-size:16px;color:#a9bcc0}
.fstill a{color:var(--kraken);font-weight:600}
@media (max-width:960px){
  .fgrid{grid-template-columns:minmax(0,1fr)}
  .ftopics{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));margin-bottom:34px}
}
@media (max-width:640px){
  .ftopics{padding:0 6px}
  .ftopics a{min-height:46px;padding:0 6px 0 12px;font-size:13px;letter-spacing:0}
  .fsec h2{font-size:27px}
  .fq summary{gap:14px;margin:0 9px;padding-right:16px;font-size:16px}
  .fq summary::before{left:43px}
  .fcap{width:40px}
  .fans{padding:18px 18px 20px;font-size:16px}
  .fcmd li{grid-template-columns:minmax(0,1fr);gap:2px}
  .frole li{gap:14px}
  .frole .gcup{width:100px;height:32px;font-size:16px}
  .fbars li{grid-template-columns:118px minmax(0,1fr) 44px;gap:8px;font-size:14px}
  .fbars b{min-width:0;font-size:21px}
  .fbars b small{display:none}
}

/* THE STOPWATCH everywhere else. A tab in the cover's other corner, or beside the
   console on a phone's list. Only a boost says its number; the grey ones are the
   watch alone on a cover, with the words kept for a screen reader. */
.gcovers .timed .tm{display:flex;align-items:center;gap:7px;grid-area:1/1/2/3;align-self:end;justify-self:start;z-index:1;
  margin:0 0 -1px;height:46px;padding:0 24px 0 9px;background:var(--ground);white-space:nowrap;
  clip-path:polygon(0 0,calc(100% - 12px) 0,100% 100%,0 100%)}
.gcovers .game.some .tm,.gcovers .game.all .tm{background:var(--bar)}
.gcovers .game.some:hover .tm,.gcovers .game.all:hover .tm{background:var(--lit)}
.gcovers .timed .tm svg{width:32px;height:32px}
.gcovers .timed .tm b{font-size:22px}
.gcovers .timed .tm small,.gcovers .ghead .tm,.gcovers .timed .tm:empty{display:none}
.gcovers .timed .tm.off>span{position:absolute;width:1px;height:1px;overflow:hidden;clip-path:inset(50%)}
@media (min-width:641px) and (max-width:960px){
  html:not(.gcovers) .timed .game,html:not(.gcovers) .ghead.timed{grid-template-columns:150px minmax(0,1fr) 70px 104px 84px}
  html:not(.gcovers) .timed .tm{display:flex;align-items:center;gap:8px;white-space:nowrap;padding-left:4px}
  html:not(.gcovers) .timed .tm small{display:none}
  html:not(.gcovers) .timed .tm.off b{font-size:14px;white-space:normal}
  .ghead.timed .tm{text-align:left}
}
@media (min-width:641px) and (max-width:800px){
  html:not(.gcovers) .timed .game,html:not(.gcovers) .ghead.timed{grid-template-columns:130px minmax(0,1fr) 62px 40px 84px;column-gap:12px}
  html:not(.gcovers) .timed .tm>span{position:absolute;width:1px;height:1px;overflow:hidden;clip-path:inset(50%)}
  html:not(.gcovers) .timed .game::before{left:133px}
}
@media (max-width:640px){
  html:not(.gcovers) .timed .game{grid-template-columns:88px auto minmax(0,1fr) auto;align-content:center;gap:0}
  html:not(.gcovers) .timed .game .cv{grid-area:auto;position:absolute;inset:0 auto 0 0;width:88px}
  html:not(.gcovers) .timed .game .ti{display:contents}
  html:not(.gcovers) .timed .game .ti a{grid-area:1/2/2/4;align-self:end;margin:0 10px 0 17px}
  html:not(.gcovers) .timed .game .gtag{grid-area:2/2;align-self:center;margin:6px 0 0 17px}
  html:not(.gcovers) .timed .game .gchip{grid-area:3/2/4/5;justify-self:start;margin:5px 0 0 19px}
  html:not(.gcovers) .timed .game .tm{display:flex;grid-area:2/3;align-items:center;gap:5px;margin:6px 0 0 11px;white-space:nowrap}
  html:not(.gcovers) .timed .game .tm svg{width:21px;height:21px}
  html:not(.gcovers) .timed .game .tm b{font-size:16px;line-height:1}
  html:not(.gcovers) .timed .game .tm.off b{font-size:13.5px;font-weight:700}
  html:not(.gcovers) .timed .game .tm small{display:none}
  html:not(.gcovers) .timed .game .pts{grid-area:1/4;margin-bottom:1px}
  html:not(.gcovers) .timed .game .fin{grid-area:2/4;align-self:center;margin-top:6px}
  .gcovers .timed .tm{height:32px;gap:5px;padding:0 15px 0 6px;clip-path:polygon(0 0,calc(100% - 8px) 0,100% 100%,0 100%)}
  .gcovers .timed .tm svg{width:22px;height:22px}
  .gcovers .timed .tm b{font-size:17px}
}
/* Two covers side by side on a small phone: no room for both numbers, so the points win. */
@media (max-width:374px){
  .gcovers .timed .tm>span{position:absolute;width:1px;height:1px;overflow:hidden;clip-path:inset(50%)}
  html:not(.gcovers) .timed .game .tm.off>span{position:absolute;width:1px;height:1px;overflow:hidden;clip-path:inset(50%)}
}
@media (max-width:360px){
  html:not(.gcovers) .timed .game{grid-template-columns:66px auto minmax(0,1fr) auto}
  html:not(.gcovers) .timed .game .cv{width:66px}
}
/* The smallest phones: the short figures, so the name keeps some room. */
@media (max-width:360px){
  html:not(.gcovers) .game{grid-template-columns:66px minmax(0,1fr) auto;column-gap:8px;padding-right:14px}
  html:not(.gcovers) .game::before{left:69px}
  html:not(.gcovers) .game .fin i{display:none}
  html:not(.gcovers) .game .fin .sl{display:inline}
  html:not(.gcovers) .game .pts{font-size:19px}
  html:not(.gcovers) .game .est{display:none}
  .tgroup .gcups{gap:8px;font-size:12px}
  .tgroup .gcups svg{width:13px;height:13px}
  .tc .tpts small{max-width:46px;margin-left:auto}
}

/* The halves. Behind the row's own words, never over them.
   NAMED vspair, NOT vsrow: that one belongs to the hunter page, where it is a
   flex container, and a trophy wearing it collapsed to half width. */
.vshalf{position:absolute;z-index:-1;top:0;bottom:0;transform:skewX(-14deg);pointer-events:none}
.vshalf.mine{left:19px;right:calc(50% + 1px)}
.vshalf.them{left:calc(50% + 2px);right:0}
.vshalf.on.mine{background:#1a4a43}
.vshalf.on.them{background:#46606a}
/* The gap between the two, always there, so a row reads as two sides even when
   only one of them is lit. */
.vshalf.them{box-shadow:-3px 0 0 var(--ground)}
@media (max-width:960px){
  .vshalf{transform:none;clip-path:polygon(18px 0,100% 0,calc(100% - 18px) 100%,0 100%)}
  .vshalf.mine{right:calc(50% - 8px)}
  .vshalf.them{left:calc(50% - 7px)}
}
@media (max-width:640px){ .vshalf.mine{left:13px} }

/* ---- the deep ----
   Bioluminescence at the foot of every page. The gradient does the depth; the
   motes do the life. Fixed to the viewport bottom rather than the document, so
   it is there on a short page and still there after scrolling a long one.

   POINTER-EVENTS NONE and z-index 0: it must never intercept a click or sit in
   front of a word. It is the floor of the room, not furniture. */
.deep{
  position:fixed;left:0;right:0;bottom:0;height:min(46vh,420px);
  pointer-events:none;z-index:0;overflow:hidden;
  background:linear-gradient(180deg,transparent 0%,#0a1315 55%,#060c0d 100%);
}
.deep i{
  position:absolute;display:block;border-radius:50%;background:var(--kraken);
  width:var(--sz);height:var(--sz);left:var(--x);bottom:var(--y);opacity:0;
  box-shadow:0 0 var(--blur) 0 var(--kraken),0 0 calc(var(--blur) * 2) 0 rgba(32,184,153,.45);
  animation:drift var(--dur) linear var(--delay) infinite;
  will-change:transform,opacity;
}
.deep b{
  position:absolute;display:block;color:var(--kraken);
  width:var(--sz);height:var(--sz);left:var(--x);bottom:var(--y);opacity:0;
  animation:driftcup var(--dur) linear var(--delay) infinite;
  will-change:transform,opacity;
}
.deep b svg{width:100%;height:100%;display:block}
@keyframes driftcup{
  0%   {transform:translateY(0) rotate(var(--tilt));        opacity:0}
  16%  {                                                    opacity:var(--o)}
  70%  {                                                    opacity:var(--o)}
  100% {transform:translateY(var(--rise)) rotate(calc(var(--tilt) * -1));opacity:0}
}
@keyframes drift{
  0%   {transform:translateY(0);        opacity:0}
  14%  {                                opacity:var(--o)}
  72%  {                                opacity:var(--o)}
  100% {transform:translateY(var(--rise));opacity:0}
}
/* Anybody who has asked their system for less motion gets the light without the
   movement. The effect is atmosphere, and atmosphere is not worth making
   somebody queasy for. */
@media (prefers-reduced-motion:reduce){
  .deep i,.deep b{animation:none;opacity:var(--o)}
}
/* Everything the page actually says sits above it. */
.wrap,header.top{position:relative;z-index:1}

/* The site credit, on every page. The studio link is LIVE now — it was plain
   text while the domain was unfinished, on the rule that a link going nowhere
   is worse than no link.
   It is deliberately the largest thing in this row. Somebody built this and the
   footer is where that gets said, so the disclaimer and the Discord line stay
   at 12.5px and the studio's name does not. */
.credit{
  margin-top:44px;padding:20px 0 0;border-top:1px solid var(--rule);
  display:grid;grid-template-columns:1fr auto 1fr;align-items:center;gap:12px;
  color:var(--faint);font-size:12.5px;
}
.credit .by{text-align:center;font-size:14px}
.credit .by a{
  color:var(--ink);font-weight:700;font-size:17px;text-decoration:none;
  border-bottom:1px solid transparent;transition:border-color .15s ease,color .15s ease;
}
.credit .by a:hover{color:var(--kraken);border-bottom-color:var(--kraken)}
/* THE ASK. A BUTTON NOW, BUT STILL AT THE BOTTOM OF THE PAGE.
   It used to be twelve-pixel grey text under the studio credit, which was so
   quiet that it read as small print rather than as something you could press.
   It is a pill with a border and a cup on it, so it is obvious it does
   something, and it stays where it was: the last thing on the page, after the
   trophies, never interrupting. Nobody arrives here to be asked for money.
   A banner would earn more this month and cost more than it earned by
   Christmas.

   BRASS, WHICH IS THE STAR'S COLOUR. The one visual connection between the ask
   and the thank-you, made without a word of copy about it. The button still
   never says what supporting gets you: the star is a thank-you sent afterwards,
   not a product on sale, and a footer that advertised it would turn the board
   into a shop.

   The specificity here is doing real work: ".credit .by a" sets 17px/700 for
   the studio name and a mobile query resets it to 16px, so this rule carries
   three classes to outrank both without touching either.
   NO BACKTICKS IN THIS COMMENT, and that is not a style preference. The whole
   stylesheet is a template literal, so a backtick here ends the string and the
   file stops being JavaScript. It has cost a build twice. */
.credit .by .kofi{
  display:inline-flex;align-items:center;gap:8px;
  margin-top:13px;padding:8px 17px;
  font-size:13.5px;font-weight:650;letter-spacing:.01em;
  color:var(--brass);
  background:rgba(216,171,62,.09);
  border:1px solid rgba(216,171,62,.45);
  border-bottom-color:rgba(216,171,62,.45);
  border-radius:99px;
  transition:background .15s ease,border-color .15s ease,color .15s ease;
}
.credit .by .kofi svg{width:16px;height:16px;flex:0 0 16px;display:block}
.credit .by .kofi:hover{
  background:rgba(216,171,62,.2);
  border-color:var(--brass);border-bottom-color:var(--brass);
  color:#f2d68f;text-decoration:none;
}
/* It looks like a button, so it has to behave like one for a keyboard. */
.credit .by .kofi:focus-visible{
  outline:2px solid var(--brass);outline-offset:3px;
  background:rgba(216,171,62,.2);color:#f2d68f;
}
@media (max-width:720px){ .credit .by a{font-size:16px} }
/* Sony's name appears on this site constantly — platforms, trophies, the whole
   premise. The disclaimer is not decoration; it is the sentence that makes it
   obvious this is a fan project. Bottom left, quiet, on every page. */
.credit .legal{text-align:left;line-height:1.5;opacity:.85}
.credit .end{text-align:right}
@media (max-width:720px){
  .credit{grid-template-columns:1fr;text-align:center}
  .credit .legal,.credit .end{text-align:center}
}

/* ---- front page ----
   Rebuilt 30 December to match the leaderboards: the same header, square
   corners, chunky headings, slashed buttons. Martin on the layout: "i love how
   big and chunky it is". */
.lede{margin:0;max-width:62ch;color:var(--soft);font-size:15.5px;line-height:1.6}
.home{display:flex;flex-direction:column;gap:44px}
.home h2,.alive h2,.door h1,.cut,.totals dd,.lv .pos b{
  font-family:"Saira Semi Condensed",Inter,system-ui,sans-serif;text-transform:uppercase}
.home h2{margin:0;font-size:27px;line-height:1.1;font-weight:800;letter-spacing:.01em}
.hd{display:flex;align-items:baseline;justify-content:space-between;gap:16px;margin:0 0 14px}
.hd h2 small{font:600 15px/1 Inter,system-ui,sans-serif;text-transform:none;letter-spacing:0;
  color:var(--down);margin-left:10px}
.hd a{font-size:14px;font-weight:600;color:var(--kraken);text-decoration:none;white-space:nowrap}
.hd a:hover{text-decoration:underline}

/* Slashed like the board tabs, and like them never outlined: a hairline on a
   slant steps visibly on an ordinary monitor. */
.cut{
  display:inline-flex;align-items:center;justify-content:center;height:58px;padding:0 34px;
  border:0;background:#1b3136;color:var(--ink);cursor:pointer;text-decoration:none;
  font-size:21px;font-weight:700;letter-spacing:.04em;transform:skewX(-14deg);
}
.cut>span{transform:skewX(14deg);white-space:nowrap}
.cut:hover{background:#264349}
.cut.join{background:#2f5159}
.cut.join:hover{background:#3b636c}
.cut.go{background:var(--kraken);color:var(--deep)}
.cut.go:hover{background:#3bd0b2}
.cut.gold{background:#f0b93a;color:#1c1504}
.cut:focus-visible{outline:3px solid #fff;outline-offset:-5px}

/* FIND YOURSELF. The page used to open by explaining the scoring. Martin: people
   are told that in Discord, so it opens with the thing they came to look up. */
.door{text-align:center;padding:50px 0 12px}
.door h1{text-wrap:balance;margin:0 0 30px;font-size:68px;line-height:1;font-weight:800;letter-spacing:.005em}
.door h1 em{font-style:normal;color:var(--kraken)}
.who-am-i{display:flex;max-width:660px;margin:0 auto}
.who-am-i input{
  flex:1;min-width:0;height:66px;box-sizing:border-box;padding:0 40px 0 20px;
  border:0;border-radius:0;-webkit-appearance:none;appearance:none;
  background:var(--ink);color:var(--ground);font:600 19px/1 Inter,system-ui,sans-serif;
}
.who-am-i input::placeholder{color:#51666b;opacity:1}
.who-am-i input:focus-visible{outline:3px solid var(--kraken);outline-offset:-3px}
.who-am-i .rest{color:#73868a}
.who-am-i .cut{height:66px;margin:0 8px 0 -16px;box-shadow:-4px 0 0 var(--ground)}
/* THE ANSWER, big enough to be one. It was a line of small print with a link in
   it. Martin: "doesnt really sell it to me if im honest". The whole card opens
   their page, and the number wears the metal of the tier they are in. */
#found{box-sizing:border-box;max-width:660px;margin:16px auto 0;padding:0 8px 0 0;text-align:left}
#found a{display:flex;align-items:center;gap:18px;padding:16px 22px;background:var(--panel);
  color:var(--ink);text-decoration:none;animation:answer .22s ease-out}
#found a:hover{background:#172a2f}
#found a:focus-visible{outline:3px solid var(--kraken)}
@keyframes answer{from{transform:translateY(-8px);opacity:0}}
#found img,#found .noav{flex:0 0 64px;width:64px;height:64px;border-radius:50%;object-fit:cover;background:var(--edge)}
#found .whom{flex:1;min-width:0;display:flex;flex-direction:column;align-items:flex-start;gap:6px}
#found .whom>b{max-width:100%;font-size:21px;line-height:1.25;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
#found .whom>span:last-child{font-size:15px;color:var(--soft)}
/* Their place on each console, in that board's metal. All-time is the big number. */
#found .line{display:flex;flex-wrap:wrap;gap:3px;margin-left:4px}
#found .at{background:var(--c);color:var(--deep);transform:skewX(-14deg);padding:3px 11px;
  font-size:14px;line-height:1.4;font-weight:600;white-space:nowrap}
#found .at>span{display:inline-block;transform:skewX(14deg)}
#found .at b{font-weight:800}
#found .place{text-align:right;color:var(--c);
  font:800 62px/.9 "Saira Semi Condensed",Inter,system-ui,sans-serif}
#found svg{flex:none;width:26px;height:26px;color:var(--kraken)}
#found .miss .whom>b{white-space:normal;overflow-wrap:anywhere}
.cuts{display:flex;justify-content:center;gap:3px;margin:20px 0 0}
.cut[hidden],.gopt[hidden]{display:none}

/* LIVE NOW, TUCKED LIKE THE CONSOLE TABS.
   One stream in front, the rest behind it on both sides, each a size down and
   dimmer. The page places them with a class per position (p0 in front, l1 and r1
   behind it, l2 and r2 behind those, off for the rest), so the first view needs
   no script and the arrows only have to swap classes. */
.lvstage{position:relative;height:391px;overflow:hidden}
.lv{
  position:absolute;left:50%;top:0;width:560px;margin-left:-280px;display:block;
  background:var(--panel);text-decoration:none;box-shadow:0 0 28px rgba(0,0,0,.65);
  transition:transform .28s ease;
}
.lv::after{content:"";position:absolute;inset:0;z-index:3;background:rgba(8,16,18,.5)}
.lv.p0::after{display:none}
.lv.l2::after,.lv.r2::after{background:rgba(8,16,18,.7)}
.lv:hover::after{background:rgba(8,16,18,.25)}
.lv.p0{z-index:5}
.lv.l1,.lv.r1{z-index:4}
.lv.l2,.lv.r2{z-index:3}
.lv.l1{transform:translateX(-229px) scale(.84)}
.lv.r1{transform:translateX(229px) scale(.84)}
.lv.l2{transform:translateX(-406px) scale(.68)}
.lv.r2{transform:translateX(406px) scale(.68)}
.lv.off{transform:scale(.6);visibility:hidden}
.lv:focus-visible{outline:3px solid #fff;outline-offset:-3px}
.lv .shot{position:relative;display:block;height:315px;overflow:hidden;background:var(--deep)}
.lv .shot img{width:100%;height:100%;object-fit:cover;display:block}
.lv .noshot{position:absolute;inset:0;background:#14262a}
.lv .tag,.lv .watching,.lv .up{
  position:absolute;z-index:2;padding:4px 9px;background:rgba(6,14,16,.82);color:var(--ink);
  font-size:13px;font-weight:700;line-height:1.4;font-variant-numeric:tabular-nums;
}
.lv .tag{left:12px;top:12px;background:#d9423b;color:#fff}
.lv .watching{right:12px;top:12px}
.lv .up{right:12px;bottom:12px}
.lv .meta{display:flex;align-items:center;gap:12px;height:76px;padding:0 18px}
.lv .av{width:40px;height:40px;flex:0 0 40px}
.lv .txt{min-width:0;display:flex;flex-direction:column;flex:1}
.lv .nm{font-weight:600;font-size:18px;line-height:1.3;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.lv .gm{color:var(--soft);font-size:13px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.lv .pos{flex:none;text-align:right;font-size:13px;color:var(--soft);font-variant-numeric:tabular-nums}
.lv .pos b{display:block;text-transform:none;font-size:22px;line-height:1.1;font-weight:700;color:var(--brass)}
/* At the far edges, so they never sit on the stream in front. Teal, not the
   teal-to-brass pair: that means you against them, and left and right on this
   are the same list twice. */
.lvgo{
  position:absolute;top:50%;z-index:6;width:56px;height:56px;margin-top:-28px;padding:0;
  display:flex;align-items:center;justify-content:center;cursor:pointer;
  border:2px solid var(--kraken);border-radius:50%;background:var(--ground);color:var(--kraken);
}
.lvgo svg{width:28px;height:28px;display:block}
.lvgo.back{left:0}
.lvgo.fwd{right:0}
.lvgo:hover{background:var(--kraken);color:var(--deep)}
.lvgo:focus-visible{outline:3px solid #fff;outline-offset:-5px}
/* Nobody on. Naming the regulars turns an empty box into an answer to "come back
   when". */
.lvempty{background:var(--panel);padding:20px 24px}
.lvnone{margin:0;color:var(--soft);font-size:15px}
.lvwho{display:flex;flex-wrap:wrap;gap:8px 20px;margin:14px 0 0}
.lvwho a{display:inline-flex;align-items:center;gap:8px;text-decoration:none;font-size:14px;font-weight:600}
.lvwho a:hover{color:var(--kraken)}
.lvrest{display:inline-flex;align-items:center;color:var(--faint);font-size:13px}
.lvhint{margin:14px 0 0;color:var(--faint);font-size:13px}

.cta{display:flex;gap:10px;flex-wrap:wrap;justify-content:center;margin:6px 0 0}
.btn{
  display:inline-block;padding:10px 20px;border-radius:9px;text-decoration:none;
  border:1px solid var(--edge);color:var(--ink);font-size:14.5px;font-weight:600;
}
.btn:hover{border-color:var(--faint)}
.btn.primary{background:var(--kraken);border-color:var(--kraken);color:var(--deep)}
.btn.primary:hover{filter:brightness(1.08)}

.totals{display:grid;grid-template-columns:repeat(5,1fr);gap:3px;margin:0}
.totals div{display:flex;flex-direction:column-reverse;justify-content:flex-end;gap:4px;
  background:var(--panel);padding:18px 20px}
.totals dt{font-size:13px;color:var(--faint)}
.totals dd{margin:0;font-size:34px;line-height:1;font-weight:700;font-variant-numeric:tabular-nums}
/* Each strip is as wide as its widest digit, and this font's 1 is a narrow one, so
   it needs its own width or 15,567,200 reads as 1 5,567,200. */
.totals .od:has([style^="--d:1;"]){width:.4em}

/* THE ODOMETER. See odometer() in this file for why it is built this way.

   THE RESTING STATE IS THE ANSWER. .ost carries the transform that puts the
   right digit in the window, and the animation only moves where it STARTS - one
   full turn above - so it falls into a position that was already correct. A
   browser that runs no animation shows the number and does not spin, which is
   the opposite of what a counter animated up from zero does when it fails.

   1em windows, so line-height:1 on the digits is load-bearing: anything else
   and the strip steps by the wrong distance and every number lands between two
   digits. */
.odo{display:inline-flex;align-items:flex-end;line-height:1}
.od{
  display:inline-block;height:1em;overflow:hidden;
  vertical-align:bottom;
}
.ost{
  display:block;line-height:1;
  transform:translateY(calc(var(--d) * -1em));
  animation:odoroll .9s cubic-bezier(.16,.84,.34,1) both;
  animation-delay:calc(var(--i) * 40ms);
}
.ost i{display:block;font-style:normal;line-height:1;height:1em}
.osep{display:inline-block}
@keyframes odoroll{
  from{transform:translateY(calc((var(--d) + 10) * -1em))}
}
/* Motion is the whole feature, so there is nothing to soften: it is switched
   off entirely and the resting transform prints the number. */
@media (prefers-reduced-motion:reduce){
  .ost{animation:none}
}

/* Two boxes side by side, and THE PAIR IS LEVEL. Martin on an earlier version:
   "these boxes not being level correctly is sending my OCD mad". The rows on the
   right share out the height of the ten on the left. */
.cols{display:grid;grid-template-columns:1fr 1fr;gap:44px 32px}
.cols>section{min-width:0;display:flex;flex-direction:column}
@media (max-width:960px){ .cols{grid-template-columns:1fr} }
.tiles .t{font-size:15px;font-weight:600;text-decoration:none;
  overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.tiles .t:hover{color:var(--kraken)}

/* THE TOP TEN, in the leaderboard's own rows. They share out whatever height the games
   beside them need, so the pair ends level with your own row under it or without. */
.lead{--cols:92px minmax(0,1fr) auto;flex:1;display:flex;margin:0;background:none;border:0;border-radius:0;box-shadow:none;overflow:visible}
.lead table{flex:1;display:flex}
.lead tbody{flex:1;display:flex;flex-direction:column}
.lead tbody tr{flex:1 0 47px;height:auto;margin:0 6px 4px}
.lead tbody tr:last-child{margin-bottom:0}
.lead tbody .you{flex-grow:0;margin-top:8px}

/* WHAT IS CLOSING. The first is the contested page's big card made to fit half a page,
   the rest are rows with the days left as a cap, to line up with the places opposite. */
.ends{flex:1;display:flex;flex-direction:column;gap:4px}
.ends .rcard{flex:none;min-height:98px}
.ends .rcard .pic{width:250px;clip-path:polygon(0 0,100% 0,calc(100% - 25px) 100%,0 100%)}
.ends .rcard .pic img{left:74px;width:calc(100% - 74px);object-position:50% 50%}
.ends .rcard .left{left:-14px;top:0;bottom:0;height:auto;width:104px;padding:0 0 0 12px;justify-content:center;
  box-shadow:4px 0 0 var(--ground)}
.ends .left.calm{background:#2f545b}
.dd{text-align:center;font:600 13px/1.1 Inter,system-ui,sans-serif;text-transform:none}
.dd b{display:block;font:800 31px/1 "Saira Semi Condensed",Inter,sans-serif}
.ends .rcard .rbody{justify-content:center;margin-left:0;padding:0 20px 0 8px}
.ends .rcard .rhead{padding-left:0}
.ends .rcard .rname p{margin-top:6px}
.ends .rworth{font-size:27px}
.ends .rcard.big{flex:1 0 auto;min-height:265px}
.ends .rcard.big .pic{width:252px;clip-path:polygon(0 0,100% 0,calc(100% - 66px) 100%,0 100%)}
.ends .rcard.big .pic img{left:0;width:100%;object-position:35% 50%}
.ends .rcard.big .left{top:auto;width:auto;height:60px;padding:0 24px 0 30px;font-size:34px;box-shadow:3px 0 0 var(--ground),0 -3px 0 var(--ground)}
.ends .rcard.big .rbody{justify-content:space-between;margin-left:-44px;padding:20px 20px 20px 0}
.ends .rcard.big .rhead{padding-left:56px}
.ends .rcard.big .rgame{font-size:22px}
.ends .rcard.big .rworth{font-size:36px}
.ends .rcard.big .rname p{margin-top:8px;font-size:14.5px}
.ends .rcard.big .lanes li{height:33px;font-size:15px}
.sub{font-size:13px;color:var(--faint);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.sub a{color:inherit;text-decoration:none}
.sub a:hover{color:var(--kraken)}

/* RAREST THIS WEEK. The two columns of the lists above it, so the edges line up. The
   trophy's metal shows as the edge of its picture, and purple is earned live. */
.rarest{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:32px}
.rarest.solo{grid-template-columns:minmax(0,1fr)}
.rarest ul{list-style:none;min-width:0;margin:0;padding:0;display:grid;grid-template-columns:minmax(0,1fr);grid-auto-rows:1fr;gap:4px}
.rarest h3,.rarest p{margin:0}
.rcup{position:relative;min-width:0;display:flex;background:#14252a}
.rcup:hover{background:#1a3036}
.rcup.aired{background:#35235a}
.rcup.aired:hover{background:#412c6d}
.rcup:not(.big){min-height:84px;clip-path:polygon(20px 0,100% 0,calc(100% - 20px) 100%,0 100%)}
.rcup .ic{position:relative;flex:none;width:112px;background:var(--c);clip-path:polygon(20px 0,100% 0,calc(100% - 20px) 100%,0 100%)}
.rcup .ic img{position:absolute;left:0;top:0;width:106px;height:100%;object-fit:cover;background:#1b3136;
  clip-path:polygon(20px 0,100% 0,calc(100% - 20px) 100%,0 100%)}
/* The cups are strips of a spinning trophy. This is the first picture on the strip. */
.rcup .cup{position:absolute;inset:0 6px 0 0;background:#1b3136 28px 50%/auto 52px no-repeat;clip-path:polygon(20px 0,100% 0,calc(100% - 20px) 100%,0 100%)}
.rcup .cup::after{content:"";position:absolute;left:80px;right:0;top:0;bottom:0;background:#1b3136}
.rcup .bd{flex:1;min-width:0;display:flex;align-items:center;gap:14px;padding:8px 27px 8px 14px}
.rcup .tx{flex:1;min-width:0}
.rcup h3{font-size:18px;line-height:1.25;font-weight:600;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.rcup .to{color:var(--ink);text-decoration:none}
.rcup .to::after{content:"";position:absolute;inset:0}
.rcup .to:focus-visible{outline:0}
.rcup .to:focus-visible::after{outline:3px solid var(--kraken);outline-offset:-3px}
.rcup .by{display:flex;align-items:center;gap:4px 10px;margin-top:5px;font-size:14px;line-height:1.5;color:#a9bcc0}
.rcup.aired .by,.rcup.aired .dt,.rcup.aired small{color:#cdbcf0}
.rcup .wh{display:inline-flex;align-items:center;gap:6px;min-width:0;color:var(--ink)}
.rcup .wh b{font-weight:600;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.rcup .wh a{position:relative;z-index:1;color:inherit;text-decoration:none}
.rcup .wh a:hover{color:var(--kraken)}
.rcup .av{width:24px;height:24px;flex:0 0 24px}
.rcup .av+.av{margin-left:-14px}
.rcup .gm{flex:0 1 auto;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.rcup .pt{flex:none;text-align:right}
.rcup .pt b{display:block;font:800 30px/1 "Saira Semi Condensed",Inter,sans-serif;font-variant-numeric:tabular-nums}
.rcup .pt small{display:block;margin-top:5px;font-size:13px;line-height:1.2;color:#a9bcc0}
.rcup.big{flex-direction:column}
.rcup.big .cvr{position:relative;flex:1;min-height:240px;overflow:hidden;background:#1b3136}
.rcup.big .cvr>img{position:absolute;inset:0;width:100%;height:100%;object-fit:cover;object-position:50% 20%}
.rcup.big .ic{position:absolute;left:0;bottom:0;width:172px;height:140px;clip-path:polygon(0 0,100% 0,calc(100% - 35px) 100%,0 100%)}
.rcup.big .ic img{top:6px;width:166px;height:134px;clip-path:polygon(0 0,100% 0,calc(100% - 33px) 100%,0 100%)}
.rcup.big .cup{inset:6px 6px 0 0;background-position:34px 50%;background-size:auto 80px;clip-path:polygon(0 0,100% 0,calc(100% - 33px) 100%,0 100%)}
.rcup.big .cup::after{left:114px}
.rcup.big .bd{flex:none;gap:18px;padding:16px 22px 18px}
.rcup.big h3{font:800 34px/1.05 "Saira Semi Condensed",Inter,sans-serif;white-space:normal}
.rcup .dt{font-size:15px;line-height:1.4;color:#a9bcc0;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden}
.rcup.big .dt{margin:6px 0 0}
.rcup.big .by{margin-top:11px}
.rcup.big .pt b{font-size:58px;color:#2ccbaa}
.rcup.big .pt small{font-size:15px}
@media (max-width:960px){ .rarest{grid-template-columns:minmax(0,1fr);gap:4px} }
@media (max-width:640px){
  .rcup:not(.big){min-height:86px}
  .rcup .ic{width:88px}
  .rcup .ic img{width:83px}
  .rcup .cup{background-position:20px 50%;background-size:auto 44px}
  .rcup .cup::after{left:64px}
  .rcup.big .cup{background-position:22px 50%;background-size:auto 64px}
  .rcup.big .cup::after{left:86px}
  .rcup .bd{gap:10px;padding:9px 23px 9px 10px}
  .rcup h3{font-size:16px;white-space:normal}
  .rcup .by{flex-direction:column;align-items:flex-start;gap:1px;margin-top:2px;font-size:13px}
  .rcup .wh,.rcup .gm{max-width:100%}
  .rcup .wh b{white-space:normal;line-height:1.3}
  .rcup .av{width:19px;height:19px;flex-basis:19px}
  .rcup .pt b{font-size:24px}
  .rcup .pt small{font-size:12px}
  .rcup.big .cvr{min-height:190px}
  .rcup.big .ic{width:132px;height:106px;clip-path:polygon(0 0,100% 0,calc(100% - 26px) 100%,0 100%)}
  .rcup.big .ic img{top:4px;width:128px;height:102px;clip-path:polygon(0 0,100% 0,calc(100% - 25px) 100%,0 100%)}
  .rcup.big .bd{padding:12px 14px 14px}
  .rcup.big h3{font-size:26px}
  .rcup.big .dt{font-size:14px;margin-top:4px}
  .rcup.big .by{margin-top:8px}
  .rcup.big .pt b{font-size:40px}
}

/* What people just finished and just picked up, as covers. */
.tiles{list-style:none;margin:0;padding:0;display:grid;grid-template-columns:repeat(5,1fr);gap:12px}
.tiles li{min-width:0;display:flex;flex-direction:column;gap:2px}
.tiles .cv{display:block;width:100%;height:auto;aspect-ratio:16/9;object-fit:cover;background:var(--panel);margin-bottom:7px}
.home .empty{padding:14px 16px;text-align:left}

/* THE ASK, AT THE VERY BOTTOM. A big gold one in the middle of the page was mocked
   up and Martin hated it. The whole box is one link to Ko-fi, with the studio's
   own link sitting above that. The stars are the real ones that go by a name. */
.alive{margin:44px 0 0;position:relative;display:flex;align-items:center;gap:20px 40px;background:var(--panel);padding:22px 30px 22px 24px}
.alive:hover{background:#172a2f}
.alive .all{position:absolute;inset:0}
.alive .all:focus-visible{outline:3px solid #f0b93a}
.alive .say{flex:1;min-width:0}
.alive h2{margin:0;line-height:1.1;font-weight:800;color:#f5c451;font-size:24px}
.alive p{margin:5px 0 0;font-size:15px;line-height:1.5;color:var(--soft)}
.alive p a{position:relative;z-index:1;color:var(--ink);font-weight:600;text-underline-offset:3px}
.alive p a:hover{color:var(--kraken)}
.alive ul{list-style:none;margin:0;padding:0;display:flex;gap:22px}
.alive li{display:flex;flex-direction:column;align-items:center;font-size:12px;line-height:1.4;color:var(--faint);white-space:nowrap}
.alive li b{font-size:13px;color:var(--ink)}
.alive .star{margin:0 0 5px}
.alive .star svg{width:32px;height:32px}
.alive .cut{flex:none;height:50px;padding:0 24px;font-size:18px;pointer-events:none}
.alive:hover .cut.gold{background:#ffd069}

@media (prefers-reduced-motion:reduce){ .lv{transition:none} #found a{animation:none} }
@media (max-width:960px){
  .door h1{font-size:46px}
  .tiles{grid-template-columns:repeat(3,1fr)}
  .alive{flex-direction:column;align-items:stretch}
}
@media (max-width:640px){
  .door{padding:10px 0 0}
  .door h1{font-size:42px;margin-bottom:22px}
  .home h2{font-size:24px}
  .who-am-i input{height:58px;font-size:17px;padding:0 26px 0 14px}
  .who-am-i .cut{height:58px;padding:0 18px;margin-left:-12px}
  .cut{height:54px;font-size:18px}
  .cuts{padding:0 7px}
  #found{padding:0}
  #found a{gap:12px;padding:14px}
  /* Four positions and a face do not fit a phone. The positions are the answer. */
  #found img,#found .noav{display:none}
  #found .whom>b{font-size:17px}
  #found .place{font-size:44px}
  #found .at{padding:2px 7px;font-size:12px}
  #found svg{display:none}
  .cuts .cut{flex:1;padding:0 8px}
  .cuts{flex-wrap:wrap}
  .cuts #thatsme{flex:1 1 100%}
  .lvstage{height:238px;margin:0 -12px}
  .lv{width:300px;margin-left:-150px}
  .lv .shot{height:169px}
  .lv .meta{height:69px;padding:0 12px}
  .lv .nm{font-size:16px}
  .lv.l1{transform:translateX(-62px) scale(.84)}
  .lv.r1{transform:translateX(62px) scale(.84)}
  .lv.l2{transform:translateX(-88px) scale(.68)}
  .lv.r2{transform:translateX(88px) scale(.68)}
  .lvgo{width:48px;height:48px;margin-top:-52px}
  .lvgo.back{left:6px}
  .lvgo.fwd{right:6px}
  .totals{grid-template-columns:repeat(6,1fr)}
  .totals div{grid-column:span 2;padding:14px 12px}
  .totals div:nth-child(-n+2){grid-column:span 3}
  .totals dt{font-size:12px}
  .totals dd{font-size:26px}
  .lead{--cols:66px minmax(0,1fr) auto}
  .lead tbody tr{flex-basis:44px;margin:0 5px 4px}
  .ends .rcard{flex-direction:row;min-height:84px}
  .ends .rcard .pic{width:154px;height:auto;clip-path:polygon(0 0,100% 0,calc(100% - 21px) 100%,0 100%)}
  .ends .rcard .pic img{left:50px;width:calc(100% - 50px)}
  .ends .rcard .left{width:76px;padding:0 0 0 10px}
  .dd{font-size:12px}
  .dd b{font-size:25px}
  .ends .rcard .rbody{padding:0 12px 0 2px}
  .ends .rcard.big{flex-direction:column}
  .ends .rcard.big .pic{width:auto;height:170px;clip-path:polygon(0 0,100% 0,100% calc(100% - 26px),0 100%)}
  .ends .rcard.big .left{top:0;bottom:auto;height:52px;font-size:30px;box-shadow:3px 0 0 var(--ground),0 3px 0 var(--ground)}
  .ends .rcard.big .rbody{margin:0;padding:12px 14px 14px}
  .ends .rcard.big .rhead{padding:0 0 10px}
  .ends .rcard:not(.big) .rgame{font-size:15px}
  .ends .rcard:not(.big) .rworth{font-size:22px}
  .ends .rcard .rname p{gap:4px 7px}
  .tiles{display:flex;overflow-x:auto;margin:0 -12px;padding:0 12px}
  .tiles li{flex:0 0 164px}
  .alive{padding:22px 20px}
  .alive ul{justify-content:space-between;gap:8px}
  .alive .cut{margin:0 7px}
}
@media (max-width:360px){
  .ends .rcard:not(.big) .pic{width:72px;clip-path:none}
  .ends .rcard:not(.big) .pic img{display:none}
  .ends .rcard:not(.big) .left{box-shadow:none}
  .ends .rcard:not(.big) .rbody{padding-left:12px}
}
/* A column, so the note underneath can be pushed to the floor of the stretched
   panel rather than leaving a gap below itself. */
.panel{
  display:flex;flex-direction:column;
  border:1px solid var(--edge);border-radius:10px;background:var(--panel);
  padding:14px 16px 16px;
}
.panel h2{
  margin:0 0 10px;font-size:11px;letter-spacing:.1em;text-transform:uppercase;
  color:var(--faint);font-weight:700;display:flex;align-items:center;gap:10px;
}
.panel h2 a{margin-left:auto;color:var(--kraken);text-decoration:none;
  font-size:11px;letter-spacing:.06em;text-transform:none;font-weight:600}
.panel h2 a:hover{text-decoration:underline}
.panel .empty{padding:14px 0;color:var(--soft);text-align:left}
/* margin-top:auto puts the note on the floor when the panel has been stretched
   past its content, and does nothing at all when it has not - so the single
   column layout on a phone is unchanged. padding-top keeps the gap it used to
   have as a margin, which auto has now taken over. */
.panel .note{
  margin:0;padding-top:10px;margin-top:auto;
  color:var(--faint);font-size:12px;line-height:1.55;
}

@media (max-width:360px){
  .cut{font-size:16px}
  .who-am-i input{font-size:15px;padding-left:10px}
  .who-am-i .cut{padding:0 12px}
}

/* ---- the game page ----
   The first page here whose subject is a game rather than a person, so it gets
   the same furniture as a hunter — a hero, a cabinet bar, sort tabs, one table
   — and none of its own. A site where every page invents a layout is four
   sites. */

/* A guess, labelled. PSN publishes no rarity for some games — usually ones
   released this week — so the bot prices those from the trophy mix alone. The
   number is still the number; the word beside it is the difference between a
   scoring system and a scoring argument. */
.est{font-size:10.5px;letter-spacing:.07em;text-transform:uppercase;color:var(--brass);
  border:1px solid var(--edge);border-radius:99px;padding:2px 8px;font-weight:600}
.est.sm{margin-left:7px;padding:1px 6px;font-size:9.5px}

.crumb{margin:0 0 12px;font-size:13px}
.crumb a{color:var(--faint);text-decoration:none}
.crumb a:hover{color:var(--kraken)}

/* ---- the games section ----
   The list and the page for one game, approved as mock-ups on 31 December.
   Same furniture as the boards: slashed boxes, chunky headings, dark gaps, and
   nothing that leans ever has an outline. The lean on a ROW is drawn by a box
   behind it, so the words are never skewed and stay sharp.

   Three colours mean something and they mean it in both places: gold is "some
   of it is gone", red is "all of it is gone, or going this month", teal is
   "done". Everything starts with g so none of it can land on another page. */
.gh1,.gh2,.gtab,.gopt,.gchip,.gbig,.gban .cap,.gsoon .left,.rcard .left,.rworth,.gcup,.gfacts b,.game .pts,.gname{
  font-family:"Saira Semi Condensed",Inter,system-ui,sans-serif}
.gh1{margin:0;font-size:64px;line-height:1;font-weight:800;text-transform:uppercase}
.gh2{margin:0 0 14px;font-size:26px;line-height:1.1;font-weight:800;text-transform:uppercase}
.gtop{display:flex;align-items:center;gap:20px 40px;margin:6px 0 36px}
.gtop .who-am-i{flex:1;min-width:0;max-width:760px;margin:0 0 0 auto}
.gfound{margin:-18px 0 26px;color:var(--soft);font-size:15px}
.gfound b{color:var(--ink)}
.gfound a,.gmore{color:var(--kraken);font-weight:600;text-decoration:none}
.gfound a:hover,.gmore:hover{text-decoration:underline}

/* a slashed label sitting on a cover or beside a name */
.gchip{flex:none;display:inline-flex;align-items:center;height:28px;padding:0 13px;margin-left:4px;
  transform:skewX(-14deg);font-size:14px;font-weight:700;line-height:1;letter-spacing:.03em;
  text-transform:uppercase;white-space:nowrap;background:#8e3f3c;color:#fff}
.gchip>span{transform:skewX(14deg)}
.gchip i{font-style:normal}
.gchip.hot,.gchip.all{background:#e5342c}
.gchip.some{background:#f0b93a;color:#1c1504}
.gchip.full{background:var(--kraken);color:var(--deep)}
.gtag{flex:none;padding:3px 7px;background:#223f45;color:#cfe0e1;font-size:12px;line-height:1.2;
  font-weight:700;white-space:nowrap}
.gtag i{display:none;font-style:normal}

/* closing soon */
.gsoonhead{display:flex;align-items:baseline;justify-content:space-between;gap:16px}
.gsoonhead .gmore{font-size:14px}
.gsoon{list-style:none;margin:0 0 44px;padding:0;display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:18px}
.gsoon a{display:block;color:var(--ink);text-decoration:none}
.gsoon .im{position:relative;display:block;overflow:hidden;background:var(--panel)}
.gsoon .im,.gsoon img{width:100%;aspect-ratio:16/9}
.gsoon img{display:block;height:auto;object-fit:cover}
.gsoon .left,.rcard .left{position:absolute;left:-14px;bottom:0;height:44px;padding:0 20px 0 28px;display:flex;
  align-items:center;transform:skewX(-14deg);background:#8e3f3c;color:#fff;font-size:23px;line-height:1;
  font-weight:800;text-transform:uppercase;box-shadow:3px 0 0 var(--ground),0 -3px 0 var(--ground)}
.gsoon .left.hot,.rcard .left.hot{background:#e5342c}
.gsoon .left.near{background:var(--ink);color:var(--ground)}
.gsoon .left>span,.rcard .left>span{transform:skewX(14deg)}
.gsoon .nm{display:flex;align-items:center;gap:9px;margin-top:10px;font-size:16px;font-weight:600}
.gsoon .nm b{font-weight:600;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.gsoon small{display:block;margin-top:3px;font-size:14px;color:#a9bcc0}
.gsoon a:hover b{color:var(--kraken)}

/* THE CONSOLES, THE SORTS AND THE SWITCHES. The boards and the games list wear the
   same tabs. Martin, seeing them on the games list: "its really clean". Only the one
   you are on is big and teal, and the rest all match. */
.gstrip{display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:10px 24px;
  overflow:hidden;margin:0 0 26px;padding:0 7px 0 0;scroll-margin-top:14px}
.ggrp{display:flex;align-items:center;gap:3px}
.gopts{display:flex;flex-wrap:wrap;align-items:center;gap:8px 22px}
.gtab,.gopt{display:flex;align-items:center;justify-content:center;flex:none;height:47px;
  transform:skewX(-14deg);border:0;margin:0;padding:0;cursor:pointer;text-decoration:none;white-space:nowrap;
  background:#1b3136;color:#c3d2d4;font-size:17px;line-height:1;font-weight:700;letter-spacing:.04em;
  text-transform:uppercase;user-select:none}
.gtab{width:78px}
.gopt{padding:0 20px;font-size:16px;background:#16282c}
.gtab>span,.gopt>span{display:inline-flex;align-items:center;gap:8px;transform:skewX(14deg)}
.gopt svg{flex:none}
.gtab:hover,.gopt:hover{background:#28484e;color:#fff}
.gopt.on{background:#2f545b;color:#fff}
.gtab.on{width:150px;height:64px;font-size:22px;background:var(--kraken);color:var(--deep)}
.gtab:focus-visible,.gopt:focus-visible{outline:3px solid #fff;outline-offset:-5px}
.gtab.word{width:auto;padding:0 20px}
.gtab.word.on{width:auto;min-width:150px}
.gtab.soon,.gtab.soon:hover{color:var(--faint);background:#132326;cursor:default}
.gtab.soon i{font-style:normal;font-size:13px;letter-spacing:.06em;color:var(--brass)}
.gtab:first-child{margin-left:-20px;padding-left:20px;box-sizing:content-box}
.gtab.word:first-child{padding-left:40px}
/* Beside the consoles it is a whole box. Once it wraps to a line of its own it
   starts flush with the page, like the first one. */
@media (min-width:900px){ .ggrp+.ggrp .gtab.word:first-child{margin-left:0;padding-left:20px} }
.gopt.apart{margin-left:14px}

/* THE LIST. One set of markup drawn two ways: a slanted row, or a cover when the
   page wears gcovers. The switch only swaps that class, so it costs nothing. */
.games2{list-style:none;margin:0;padding:0 9px;display:flex;flex-direction:column;gap:5px}
.game,.ghead{display:grid;align-items:center;column-gap:18px;padding-right:32px;
  grid-template-columns:150px minmax(0,1fr) 192px 40px 46px 92px 116px}
.game{position:relative;isolation:isolate;height:74px;--bar:#14252a;--lit:#1d353a}
.game::before{content:"";position:absolute;z-index:-1;inset:0 0 0 153px;background:var(--bar);transform:skewX(-14deg)}
.game:hover::before{background:var(--lit)}
.game.some{--bar:#2d2716;--lit:#3a321c}
.game.all{--bar:#481c1d;--lit:#5a2425}
.ghead{margin:0 9px;padding-bottom:9px;font-size:12px;color:#8fa5aa;text-align:right}
.ghead span:nth-child(2),.ghead span:nth-child(3){text-align:left}
.ghead span:nth-child(2){padding-left:11px}
.game .cv{align-self:stretch;overflow:hidden;transform:skewX(-14deg);background:#1b3136}
.game .cv img{display:block;width:calc(100% + 24px);height:100%;margin-left:-12px;object-fit:cover;transform:skewX(14deg)}
.game.all .cv img{filter:grayscale(1) brightness(.62)}
.game .ti{display:flex;align-items:center;gap:12px;min-width:0;padding-left:11px}
.game .ti a{font-size:20px;line-height:1.3;font-weight:600;color:var(--ink);text-decoration:none;
  overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.game .ti a::after{content:"";position:absolute;inset:0}
.game .ti a:focus-visible{outline:0}
.game .ti a:focus-visible::after{outline:3px solid var(--kraken)}
.game .num{text-align:right;font-size:17px;font-variant-numeric:tabular-nums}
.game .fin i,.game .dlc i{display:none;font-style:normal}
.of-all{color:#a9bcc0}
.game .zero{color:#6f868c}
.game .pts{text-align:right;font-size:28px;line-height:1;font-weight:800;font-variant-numeric:tabular-nums}
.game .pts small{font-family:Inter,system-ui,sans-serif;font-size:12px;font-weight:600;color:#a9bcc0}
.game .pts .p{display:none}
.game .pts .est,.gbig .est{border:0;padding:0;color:var(--brass)}
.game .pts .est{margin:0 7px 0 0;font-size:11px}
.game.all .num,.game.all .pts{color:#d3aaa7}
/* The Time column on a computer's list. Everywhere else is further down, THE STOPWATCH. */
.tm{display:none}
@media (min-width:961px){
  html:not(.gcovers) .timed .game,html:not(.gcovers) .ghead.timed{grid-template-columns:150px minmax(0,1fr) 192px 40px 46px 74px 122px 84px}
  html:not(.gcovers) .timed .tm{display:flex;align-items:center;gap:9px;padding-left:8px;white-space:nowrap}
  .ghead.timed .tm{text-align:left}
}
.game .tm.on{color:var(--ink)}
.game .tm.off{color:#9fb2b6}
.game .tm svg{flex:none}
.game .tm text{font:800 15px "Saira Semi Condensed",Inter,system-ui,sans-serif}
.game .tm b,.game .tm small{display:block;line-height:1.15}
.game .tm b{font:800 19px/1.15 "Saira Semi Condensed",Inter,system-ui,sans-serif;font-variant-numeric:tabular-nums}
.game .tm b.q{font-size:15px;font-weight:700}
.game .tm small{font:500 12px/1.3 Inter,system-ui,sans-serif;color:#a9bcc0}
.gcups{display:grid;grid-template-columns:42px 51px 51px 48px;font-size:15px;line-height:1;font-weight:700;
  font-variant-numeric:tabular-nums}
.gcups.close{display:flex;gap:16px}
.gcups span{display:flex;align-items:center;gap:5px}
.gcups svg{width:16px;height:16px;flex:none}
.gcups .p{color:#5fc0f0}.gcups .g{color:#f0c419}.gcups .s{color:#c6c9cc}.gcups .b{color:#ec9156}
.gcups .none{color:#6f868c}
.gnone{margin:0;padding:34px 9px;color:#a9bcc0;font-size:16px}

/* The stopwatch on a hunter's games. Beside the bar on a phone, where the row is full. */
@media (min-width:1240px){
  html:not(.gcovers) .lib .timed .game,html:not(.gcovers) .lib .ghead.timed{grid-template-columns:150px minmax(0,1fr) 192px 168px 58px 116px 96px;column-gap:16px}
}
@media (min-width:961px) and (max-width:1239px){
  html:not(.gcovers) .lib .timed .game,html:not(.gcovers) .lib .ghead.timed{grid-template-columns:150px minmax(0,1fr) 168px 62px 116px 96px}
  html:not(.gcovers) .lib .timed .gcups,html:not(.gcovers) .lib .ghead.timed .wide{display:none}
}
@media (min-width:641px) and (max-width:960px){
  html:not(.gcovers) .lib .timed .ti>small{overflow:hidden;white-space:nowrap}
}
@media (min-width:801px) and (max-width:960px){
  html:not(.gcovers) .lib .timed .game,html:not(.gcovers) .lib .ghead.timed{grid-template-columns:150px minmax(0,1fr) 140px 104px 96px}
}
@media (min-width:641px) and (max-width:800px){
  html:not(.gcovers) .lib .timed .game,html:not(.gcovers) .lib .ghead.timed{grid-template-columns:130px minmax(0,1fr) 130px 40px 90px}
}
@media (max-width:640px){
  html:not(.gcovers) .lib .timed .game{grid-template-columns:88px minmax(0,1fr) auto;grid-template-rows:1fr auto;align-content:stretch;column-gap:10px}
  html:not(.gcovers) .lib .timed .game .cv{position:static;grid-area:1/1/3/2;width:auto}
  html:not(.gcovers) .lib .timed .game .ti{display:block}
  html:not(.gcovers) .lib .timed .game .ti a{margin:0}
  html:not(.gcovers) .lib .timed .game .gtag,html:not(.gcovers) .lib .timed .game .gchip{margin:0}
  html:not(.gcovers) .lib .timed .game .pts{grid-area:1/3;align-self:center}
  html:not(.gcovers) .lib .timed .game .tm{grid-area:2/3;justify-self:end;margin:0}
  html:not(.gcovers) .lib .timed .game .tm.off>span{position:absolute;width:1px;height:1px;overflow:hidden;clip-path:inset(50%)}
  html:not(.gcovers) .lib .timed .game:has(.tm.on,.tm.off) .pb{grid-area:2/2/3/3}
}
.gcovers .game.full .tm{background:var(--bar)}
.gcovers .game.full:hover .tm{background:var(--lit)}

/* And on a game's own page, under its points. */
.gwatch{display:flex;align-items:center;gap:12px;margin:20px 0 0;font:800 30px/1 "Saira Semi Condensed",Inter,system-ui,sans-serif}
.gwatch .tm{display:flex;align-items:center;gap:12px}
.gwatch .tm>span{display:flex;align-items:baseline;gap:10px}
.gwatch .tm.on{color:var(--ink)}
.gwatch .tm.off{color:#9fb2b6}
.gwatch svg{width:42px;height:42px;flex:none}
.gwatch text{font:800 15px "Saira Semi Condensed",Inter,system-ui,sans-serif}
.gwatch b.q{font-size:22px;font-weight:700}
.gwatch .off b{font-size:24px}
.gwatch small{font:500 16px/1 Inter,system-ui,sans-serif;color:#a9bcc0}
/* NOTHING HERE. A wrong address, a hunter who is not on the board, a game nobody
   owns. One long leaning bar with the bad news, then the way out of it. */
.lost{max-width:820px;margin:0 auto;padding:44px 0 12px}
.lostbar{display:grid;grid-template-columns:230px minmax(0,1fr);align-items:center;column-gap:26px;
  position:relative;min-height:148px;padding-right:56px;--lean:37px}
/* Cut to a fixed lean and not skewed, so a long name making the bar taller cannot
   push its corners past the box underneath. */
.lostbar::before{content:"";position:absolute;inset:0 0 0 calc(233px - var(--lean));background:#14252a;
  clip-path:polygon(var(--lean) 0,100% 0,calc(100% - var(--lean)) 100%,0 100%)}
.lostbar .cap{align-self:stretch;display:flex;align-items:center;justify-content:center;position:relative;
  isolation:isolate;color:#fff;font:800 88px/1 "Saira Semi Condensed",Inter,system-ui,sans-serif}
.lostbar .cap::before{content:"";position:absolute;inset:0;z-index:-1;background:#e5342c;
  clip-path:polygon(var(--lean) 0,100% 0,calc(100% - var(--lean)) 100%,0 100%)}
.lostbar .say{position:relative;min-width:0;padding:20px 0}
.lost h1{margin:0 0 8px;font:800 52px/1 "Saira Semi Condensed",Inter,system-ui,sans-serif;text-transform:uppercase}
.lost .say p{margin:0;color:#cfdcde;font-size:17px;line-height:1.45;overflow-wrap:anywhere}
.lost h2{margin:0 0 12px;font:800 24px/1.1 "Saira Semi Condensed",Inter,system-ui,sans-serif;text-transform:uppercase}
.lost .maybe{margin:36px 0 0}
.lost .who-am-i{max-width:none;margin:36px 0 0}
.lost .cuts{margin-top:24px}
@media (max-width:640px){
  .lost{padding:8px 0 0}
  .lostbar{grid-template-columns:112px minmax(0,1fr);column-gap:14px;min-height:112px;padding-right:26px;--lean:28px}
  .lostbar::before{left:calc(115px - var(--lean))}
  .lostbar .cap{font-size:44px}
  .lostbar .say{padding:14px 0}
  .lost h1{font-size:31px}
  .lost .say p{font-size:15px}
  .lost .maybe,.lost .who-am-i{margin-top:26px}
}
.gnone a{color:var(--kraken)}

@media (min-width:641px){
  .gcovers .games2{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:26px 18px;padding:0}
}
/* The tag sits under the name, so a long word never costs the name its room. */
@media (min-width:641px){
  .game .ti:has(>.gchip){flex-wrap:wrap;gap:4px 12px}
  .game .ti:has(>.gchip) a{flex:1 1 55%}
  .game .ti>.gchip{height:23px;font-size:13px;padding:0 10px;margin-right:50%}
}
.gcovers .ghead,.gcovers .game .gcups,.gcovers .game .tot{display:none}
.gcovers .game{height:auto;padding:0;gap:0 10px;align-items:start;align-content:start;grid-template-columns:minmax(0,1fr) auto}
.gcovers .game::before{inset:0;transform:none;display:none}
.gcovers .game.some,.gcovers .game.all{padding-bottom:13px}
.gcovers .game.some::before,.gcovers .game.all::before{display:block}
.gcovers .game .cv{grid-area:1/1/2/3;transform:none;aspect-ratio:16/9}
.gcovers .game .cv img{width:100%;margin:0;transform:none}
.gcovers .game .ti{grid-area:2/1/3/3;margin-top:11px;gap:9px;padding:0}
.gcovers .game .ti a{font-size:17px}
.gcovers .game .fin{grid-area:3/1;margin-top:5px;text-align:left;font-size:14px;color:#a9bcc0}
.gcovers .game .fin b{color:var(--ink)}
.gcovers .game .fin i{display:inline}
.gcovers .game .fin .sl,.gcovers .game .fin .ph{display:none}
.gcovers .game .fin .of-all{color:inherit}
.gcovers .game .dlc{grid-area:3/2;margin-top:5px;font-size:14px;font-weight:700;color:#cfe0e1}
.gcovers .game .dlc i{display:inline}
.gcovers .game .dlc.zero{display:none}
.gcovers .game .pts{margin:0 0 -1px;grid-area:1/1/2/3;align-self:end;justify-self:end;height:46px;display:flex;align-items:center;
  padding:0 14px 0 26px;font-size:26px;background:var(--ground);clip-path:polygon(12px 0,100% 0,100% 100%,0 100%)}
.gcovers .game.some .pts,.gcovers .game.all .pts{background:var(--bar)}
.gcovers .game.some:hover .pts,.gcovers .game.all:hover .pts{background:var(--lit)}
.gcovers .game .pts .p{display:inline;margin-left:5px;font-size:14px}
.gcovers .game.some .ti,.gcovers .game.all .ti,.gcovers .game.some .fin,.gcovers .game.all .fin{padding-left:13px}
.gcovers .game.some .ti,.gcovers .game.all .ti,.gcovers .game.some .dlc,.gcovers .game.all .dlc{padding-right:13px}
.gcovers .game .gchip{position:absolute;left:0;top:0;height:36px;margin:0;padding:0 24px 0 16px;font-size:17px;
  transform:none;clip-path:polygon(0 0,100% 0,calc(100% - 9px) 100%,0 100%)}
.gcovers .game .gchip>span{transform:none}
.gcovers .game .gchip.some,.gcovers .game .gchip.all{right:0;height:40px;padding:0;justify-content:center;
  font-size:20px;font-weight:800;clip-path:none}

.gfoot{display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:14px 24px;
  margin:26px 0 0;padding:0 9px;font-size:14px;color:#a9bcc0}
.gfoot a{color:var(--kraken)}
.gfoot .pager{margin:0}
.gfoot .pager .of{display:none}
.gfoot .pnums{gap:0;flex-wrap:nowrap}
.gfoot .pnums .pn,.gfoot .pnums .pv,.gfoot .jump button{border:0;border-radius:0;height:44px;color:#c3d2d4;
  font:700 17px/1 "Saira Semi Condensed",Inter,sans-serif;text-transform:uppercase;letter-spacing:.04em;
  background:#16282c;clip-path:polygon(11px 0,100% 0,calc(100% - 11px) 100%,0 100%)}
.gfoot .pnums .pn,.gfoot .pnums .pv{min-width:62px;padding:0 14px;margin-left:-8px;text-decoration:none}
.gfoot .pnums a:hover,.gfoot .pnums a:focus-visible,.gfoot .jump button:hover,.gfoot .jump button:focus-visible{background:#28484e;color:#fff}
.gfoot .pnums .pn.on{background:var(--kraken);color:var(--deep)}
.gfoot .pnums .gap{padding:0 14px 0 6px}
.gfoot .pv[rel=next]{font-size:0;min-width:100px}
.gfoot .pv[rel=next]::after{content:"Next";font-size:17px}
.gfoot .jump input{height:44px;border:0;border-radius:0;background:var(--ink);color:var(--ground);font-weight:600}
.gfoot .jump button{padding:0 20px}

/* ---- one game ---- */
.ghero{display:flex;align-items:stretch;gap:0 40px;margin:0 0 34px 33px}
.bigico{flex:none;width:440px;height:248px;overflow:hidden;transform:skewX(-14deg);background:#14252a}
.bigico img{display:block;width:calc(100% + 72px);height:100%;margin-left:-36px;object-fit:cover;transform:skewX(14deg)}
.ghero.all .bigico img{filter:grayscale(1) brightness(.62)}
.ghero .gh{flex:1;min-width:0;display:flex;flex-direction:column;justify-content:center;align-items:flex-start}
.ghero .gh1{font-size:clamp(38px,4.4vw,54px);margin:10px 0 18px;overflow-wrap:anywhere;text-wrap:balance}
.gbig{display:flex;flex-wrap:wrap;align-items:baseline;gap:12px;margin:0;font-size:72px;line-height:.8;font-weight:800;color:#2ccbaa}
.gbig small{font:600 18px/1 Inter,system-ui,sans-serif;color:#a9bcc0}
.gbig .est{font-size:14px;letter-spacing:.05em}
.ghero.all .gbig{color:#a9bcc0}
.gcupbar{display:flex;flex-wrap:wrap;gap:3px;margin-top:26px;padding:0 6px}
.gcup{height:44px;padding:0 18px;display:flex;align-items:center;transform:skewX(-14deg);color:#0a1214;
  font-size:22px;line-height:1;font-weight:800;background:#e07b39}
.gcup.p{background:#5fc0f0}.gcup.g{background:#f0c419}.gcup.s{background:#b9bbbe}
.gcup>span{display:flex;align-items:center;gap:8px;transform:skewX(14deg)}
.gcup svg{width:20px;height:20px}

.gban{display:flex;gap:3px;min-height:92px;margin:0 11px 24px;position:relative;isolation:isolate}
.gban .cap{flex:none;width:250px;display:flex;align-items:center;justify-content:center;text-align:center;
  transform:skewX(-14deg);background:#f0b93a;color:#1c1504;font-size:27px;line-height:1.05;font-weight:800;text-transform:uppercase}
.gban .cap>span{transform:skewX(14deg)}
.gban::before{content:"";position:absolute;z-index:-1;inset:0 0 0 253px;transform:skewX(-14deg);background:#2d2716}
.gban .say{flex:1;min-width:0;display:flex;flex-direction:column;justify-content:center;gap:5px;padding:14px 40px 14px 30px}
.gban b{font-size:19px;line-height:1.3}
.gban p{margin:0;font-size:15px;line-height:1.45;color:#d8d2c0;overflow-wrap:anywhere}
.gban.clock .cap{background:#8e3f3c;color:#fff}
.gban.whole .cap,.gban.soon .cap{background:#e5342c;color:#fff}
.gban.whole::before,.gban.clock::before{background:#481c1d}
.gban.whole p,.gban.clock p{color:#e6c9c7}

.gfacts{display:flex;gap:3px;margin:0 11px 36px}
.gfacts div{flex:1;height:84px;transform:skewX(-14deg);background:#14252a;display:flex;align-items:center;justify-content:center}
.gfacts div>span{transform:skewX(14deg);display:flex;align-items:baseline;gap:10px;font-size:15px;color:#a9bcc0}
.gfacts b{font-size:38px;line-height:1;font-weight:800;color:var(--ink)}
.gfacts em{font-style:normal;color:#2ccbaa}

.gcmp{display:flex;min-width:0}
.gcmp input{width:210px;min-width:0;height:47px;padding:0 26px 0 14px;border:0;border-radius:0;
  background:var(--ink);color:var(--ground);font:600 15px/1 Inter,system-ui,sans-serif}
.gcmp .fillin input{width:100%}
.gcmp .fillin{width:210px}
.gcmp .rest{color:#73868a}
.gcmp input::placeholder{color:#51666b;opacity:1}
.gcmp input:focus-visible{outline:3px solid var(--kraken);outline-offset:-3px}
.gcmp .cut{height:47px;padding:0 20px;margin:0 0 0 -10px;font-size:17px;box-shadow:-4px 0 0 var(--ground)}
.gsay{margin:-10px 0 22px;font-size:15px;color:var(--soft)}
.gsay b{color:var(--ink)}

/* A checkbox and a sibling selector, so the reveal and the gone filter work with
   no script. Off-screen rather than display:none, or a keyboard cannot reach it.
   Both inputs sit directly beside the packs, because that is all a sibling
   selector can see. */
.spoilbox{position:absolute;opacity:0;width:1px;height:1px;pointer-events:none}
#spoilers:focus-visible~.gstrip .spoillabel,#goneonly:focus-visible~.gstrip .gonelabel{outline:3px solid #fff;outline-offset:-5px}
#spoilers:checked~.gstrip .spoillabel,#goneonly:checked~.gstrip .gonelabel{background:#2f545b;color:#fff}
.spoillabel .off,#spoilers:checked~.gstrip .spoillabel .show{display:none}
#spoilers:checked~.gstrip .spoillabel .off{display:inline}
#goneonly:checked~.tlist .tc:not(.dead),#goneonly:checked~.pack .tc:not(.dead),
#goneonly:checked~.pack:not(:has(.tc.dead)){display:none}
/* HIDDEN UNTIL ASKED FOR. The words are in the page, because a reveal that costs a
   trip to the server is one nobody clicks. What it stops is being spoiled by
   accident on the way past. */
.secret .spoil,.secret .tic img{display:none}
#spoilers:checked~.tlist .secret .spoil,#spoilers:checked~.pack .secret .spoil,
#spoilers:checked~.tlist .secret .tic img,#spoilers:checked~.pack .secret .tic img{display:block}
#spoilers:checked~.tlist .secret .veil,#spoilers:checked~.pack .secret .veil{display:none}

/* the sections */
.tlhead,.tgroup{display:grid;align-items:center;column-gap:24px;margin:0 9px;padding-right:32px;
  grid-template-columns:62px minmax(0,1fr) auto 64px 100px}
.tlhead{padding-bottom:9px;font-size:12px;color:#8fa5aa;text-align:right}
.tlhead span:nth-child(2){text-align:left}
.pack{margin:0 0 5px}
.pack[open]{margin-bottom:10px}
.pack.done{color:inherit;font-weight:inherit}
.tgroup{position:relative;isolation:isolate;height:66px;cursor:pointer;list-style:none;user-select:none}
.tgroup::-webkit-details-marker{display:none}
.tgroup::before{content:"";position:absolute;z-index:-1;inset:0 0 0 65px;transform:skewX(-14deg);background:#223f45}
.tgroup:hover::before{background:#2b4d54}
.tgroup:focus-visible{outline:3px solid var(--kraken);outline-offset:2px}
.tgroup .caret{align-self:stretch;display:flex;align-items:center;justify-content:center;transform:skewX(-14deg);
  background:#2f545b;color:var(--ink)}
.tgroup .caret svg{width:18px;height:18px;transform:skewX(14deg)}
.pack[open]>.tgroup .caret{background:var(--kraken);color:var(--deep)}
.pack[open]>.tgroup .caret svg{transform:skewX(14deg) rotate(90deg)}
.gname{display:flex;align-items:center;gap:12px;min-width:0;font-size:25px;line-height:1.05;font-weight:800;text-transform:uppercase}
.gname b{font-weight:800;min-width:0;overflow:hidden;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical}
.tgroup .gtot{text-align:right;font-size:17px;font-variant-numeric:tabular-nums}
.tgroup .gtot em{font-style:normal;color:#2ccbaa}
.tgroup .gpts,.tc .tpts,.owner .pts{text-align:right;font:800 28px/1 "Saira Semi Condensed",Inter,sans-serif;
  font-variant-numeric:tabular-nums}
.pack .tlist{padding-top:5px}

/* THE TROPHIES. The metal is a slim edge. A full block of it behind the picture
   was mocked up and Martin was not sure of it. */
.tlist{list-style:none;margin:0;padding:0 9px;display:flex;flex-direction:column;gap:5px}
.tc{position:relative;isolation:isolate;display:grid;align-items:center;column-gap:18px;min-height:76px;
  padding:10px 32px 10px 41px;grid-template-columns:56px minmax(0,1fr) 120px 110px 100px;--metal:#e07b39;--bar:#14252a}
.tc.m-p{--metal:#5fc0f0}.tc.m-g{--metal:#f0c419}.tc.m-s{--metal:#b9bbbe}
.tc::before,.tc::after{content:"";position:absolute;z-index:-2;top:0;bottom:0;transform:skewX(-14deg)}
.tc::before{left:19px;right:0;background:var(--bar)}
.tc::after{left:0;width:16px;background:var(--metal)}
.tc.dead{--bar:#2d2716}
.tic{width:56px;height:56px;display:flex;align-items:center;justify-content:center;background:#0e191c;color:var(--metal)}
.tic img{display:block;width:100%;height:100%;object-fit:cover}
.tic svg{width:30px;height:30px}
.tic .veil{font:800 34px/1 "Saira Semi Condensed",Inter,sans-serif;color:#8fa5aa}
.tc.dead .tic img,.wholegone .tic img{filter:grayscale(1) brightness(.78)}
.wholegone .tpts{color:#a9bcc0}
.tcb{min-width:0}
.tl{display:flex;flex-wrap:wrap;align-items:center;gap:5px 10px}
.tname,.tcb .veil b{font-size:18px;line-height:1.3;font-weight:600;color:var(--ink);overflow-wrap:anywhere}
.tcb .tdet,.tcb .veil small{display:block;margin-top:3px;font-size:14px;line-height:1.4;color:#a9bcc0;overflow-wrap:anywhere}
.tc .gchip{height:24px;font-size:13px;padding:0 10px;margin:0 3px}
.deadmark{display:block;margin-top:5px;font-size:14px;line-height:1.4;color:#f0b93a;overflow-wrap:anywhere}
.tc .rare,.tc .local{text-align:right;font-size:17px;line-height:1.3;font-weight:600;font-variant-numeric:tabular-nums}
.tc small{display:block;font-size:13px;font-weight:400;color:#a9bcc0}
.tc .tpts small{display:none}
/* Lit for the hunter whose page you came from. Everything else steps back. */
.tc.got{--bar:#1a4a43}
.tlist.viewing:not(.vslist) .tc:not(.got){opacity:.62}
@media (hover:hover){ .tlist.viewing:not(.vslist) .tc:not(.got):hover{opacity:1} }
/* GOT IT. The metal edge is wide enough for a tick, and empty for the ones still to get.
   At 100% every row was the same green and nothing on it said so. */
.viewing:not(.vslist) .tc{padding-left:76px}
.viewing:not(.vslist) .tc::after{width:49px}
.viewing:not(.vslist) .tc::before{left:52px}
.viewing:not(.vslist) .tc:not(.got)::after{background:#1b2f34}
.viewing:not(.vslist) .tc:not(.got) .tic img{filter:grayscale(1)}
.tick{position:absolute;left:0;top:0;bottom:0;width:49px;display:flex;align-items:center;justify-content:center;color:#0c1618}
.tick svg{width:26px;height:26px}
.gopt.withme{background:var(--kraken);color:var(--deep)}
.gopt.withme:hover{background:#2ccbaa;color:var(--deep)}
.gopt i{margin-left:3px;font-style:normal;opacity:.72}
.mycups{display:flex;align-items:center;gap:20px;font-size:18px;font-variant-numeric:tabular-nums}
.mycups span{display:flex;align-items:center;color:#e07b39}
.mycups .p{color:#5fc0f0}.mycups .g{color:#f0c419}.mycups .s{color:#b9bbbe}
.mycups svg{width:20px;height:20px;margin-right:6px}
.mycups b{font-weight:700}
.mycups small{font-size:14px;color:#a9bcc0}

/* EARNED LIVE ON STREAM. Purple is nowhere else on this site, and it only ever
   appears on a page that is about one person. */
.tc.onair{--metal:var(--live)}
.livemark{display:inline-block;margin-top:5px;padding:3px 9px;background:rgba(176,125,255,.2);color:#c9a6ff;
  font-size:11px;line-height:1.3;letter-spacing:.06em;text-transform:uppercase;font-weight:700}

/* WHOSE TROPHIES ARE LIT. The same row they have at the bottom of the page. */
.owners{list-style:none;margin:0;padding:0 9px;display:flex;flex-direction:column;gap:5px}
.owner,.ownhead{display:grid;align-items:center;column-gap:18px;padding-right:32px;
  grid-template-columns:104px minmax(0,1fr) 70px 130px 120px}
.ownhead{margin:0 9px;padding-bottom:9px;font-size:12px;color:#8fa5aa;text-align:right}
.ownhead span:first-child{text-align:center}
.ownhead span:nth-child(2){text-align:left}
.owner{position:relative;isolation:isolate;height:56px}
.owner::before{content:"";position:absolute;z-index:-1;inset:0 0 0 107px;transform:skewX(-14deg);background:#14252a}
.owner:hover::before{background:#1b3136}
.owner .cap{align-self:stretch;display:flex;align-items:center;justify-content:center;transform:skewX(-14deg);
  background:#2a474d;color:#d6e4e5;font:800 22px/1 "Saira Semi Condensed",Inter,sans-serif}
.owner .cap.done{background:var(--kraken);color:var(--deep)}
.owner .cap>span{transform:skewX(14deg)}
.owner .whom{display:flex;align-items:center;gap:11px;min-width:0}
.owner .av{width:32px;height:32px;flex:0 0 32px;background:#2a464b}
.owner .who{font-size:17px;font-weight:600;color:var(--ink);text-decoration:none;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.owner .who:hover{color:var(--kraken)}
.owner .when{text-align:right;font-size:15px;color:#a9bcc0}
.owner .vchip{text-align:right;font-size:14px;font-weight:600;color:var(--kraken);text-decoration:none}
.owner .vchip:hover{text-decoration:underline}
.owner.on::before{background:#1a4a43}
.viewbar .when i{font-style:normal}
.viewbar{margin:0 9px 22px;padding:0;grid-template-columns:104px minmax(0,1fr) auto 62px}
.viewbar .x{align-self:stretch;display:flex;align-items:center;justify-content:center;color:var(--ink);
  text-decoration:none;font-size:26px;line-height:1}
.viewbar .x:hover{color:#fff;background:rgba(255,255,255,.1);transform:skewX(-14deg)}

@media (max-width:960px){
  .gtop{flex-wrap:wrap}
  .gtop .who-am-i{flex:1 1 100%;max-width:none}
  .gsoon{grid-template-columns:repeat(2,minmax(0,1fr))}
  .game,.ghead{grid-template-columns:150px minmax(0,1fr) 84px 110px}
  .game .gcups,.game .tot,.game .dlc,.ghead .wide{display:none}
  .gtag i{display:inline}
  .gcovers .gtag i{display:none}
  .bigico{width:300px;height:169px}
  .bigico img{width:calc(100% + 50px);margin-left:-25px}
  .gbig{font-size:60px}
  .gban .cap{width:180px;font-size:21px}
  .gban::before{left:183px}
  .tgroup,.tlhead{column-gap:18px}
  .gname{font-size:22px}
  /* A fixed lean here instead of a fixed angle. A long description makes a tall
     row, a tall row at 14 degrees leans further, and it ran off the screen. */
  .tlist{padding:0}
  .tc{grid-template-columns:56px minmax(0,1fr) 104px 96px 70px}
  .tc::before,.tc::after{transform:none;clip-path:polygon(18px 0,100% 0,calc(100% - 18px) 100%,0 100%)}
  .tc::before{left:19px}
  .tc::after{width:34px}
  .viewing:not(.vslist) .tc{padding-left:70px}
  .viewing:not(.vslist) .tc::after{width:64px}
  .tick{width:64px}
}
@media (min-width:641px) and (max-width:960px){ .gcovers .games2{grid-template-columns:repeat(2,minmax(0,1fr))} .gcovers .game .dlc{display:block} .gcovers .game .dlc.zero{display:none} }
@media (max-width:640px){
  .gh2{font-size:24px}
  .gtop{margin-bottom:28px}
  .gh1{font-size:46px}
  .gsoon{display:flex;gap:12px;overflow-x:auto;margin:0 -12px 34px;padding:0 12px}
  .gsoon li{flex:0 0 230px}
  .gstrip{gap:10px 0}
  .gstrip .ggrp,.gopts{flex:1 1 100%}
  .gopts{gap:10px 0}
  .gtab,.gopt{flex:1 1 auto;width:auto;min-width:0;height:44px}
  .gtab.on,.gtab.word.on{flex:2 1 auto;width:auto;min-width:0;height:56px}
  .gtab.word{padding:0 7px}
  .gtab.word:first-child{padding-left:27px}
  .gopt{padding:0 5px;font-size:15px;letter-spacing:.02em}
  .gopt.apart{margin-left:5px}
  .gopts .ggrp .gopt:first-child{margin-left:-14px;padding-left:18px}
  .gview{order:-1}
  .ghead{display:none}
  .games2{padding:0 10px}
  .game{height:80px;column-gap:10px;padding-right:18px;grid-template-columns:88px minmax(0,1fr) auto}
  .game::before{left:91px}
  .game .cv{grid-area:1/1/3/2}
  .game .ti{grid-area:1/2/3/3;flex-direction:column;align-items:flex-start;gap:5px;padding-left:7px}
  .game .ti a{font-size:15px;line-height:1.2;white-space:normal;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical}
  .game .gtag{order:2;font-size:11px;padding:2px 6px}
  .game .pts{grid-area:1/3;align-self:end;font-size:21px}
  .game .fin{grid-area:2/3;align-self:start;margin-top:5px;font-size:12px;line-height:1.2;color:#a9bcc0}
  .game .fin b{font-weight:400}
  .game .fin .sl,.game .fin .cw{display:none}
  .game .fin i.ph,.game .fin i.o{display:inline}
  .game .gchip{order:3;height:20px;font-size:12px;padding:0 8px;margin:0 0 0 3px}
  .game:has(.gchip){height:100px}
  .game:has(.gchip) .ti{gap:4px}
  .gcovers .games2{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:20px 12px;padding:0}
  .gcovers .game,.gcovers .game:has(.gchip){height:auto}
  .gcovers .gtag i{display:inline}
  .gcovers .game .dlc{display:none}
  .gcovers .game .ti{margin-top:8px;gap:5px}
  .gcovers .game .ti a{font-size:15px;line-height:1.25}
  .gcovers .game .fin{grid-area:3/1/4/3;font-size:13px}
  .gcovers .game .fin b{font-weight:700}
  .gcovers .game .fin .cw{display:inline}
  .gcovers .game .fin i.ph{display:none}
  .gcovers .game .pts{height:32px;font-size:19px;padding:0 10px 0 18px;clip-path:polygon(8px 0,100% 0,100% 100%,0 100%)}
  .gcovers .game .pts .p{display:none}
  .gcovers .game .gchip{height:26px;font-size:13px;padding:0 16px 0 10px}
  .gcovers .game .gchip.some,.gcovers .game .gchip.all{height:28px;font-size:14px}
  .gcovers .game.some .ti,.gcovers .game.all .ti{padding:0 10px}
  .gcovers .game.some .fin,.gcovers .game.all .fin{padding-left:10px}
  .gfoot{justify-content:center;text-align:center}
  .gfoot .pnums .pn,.gfoot .pnums .pv{min-width:42px;padding:0 9px;margin-left:-8px;font-size:15px}
  .gfoot .pnums .gap{padding:0 8px 0 2px}
  .gfoot .pnums .pv[rel=next]{min-width:62px;font-size:0}
  .gfoot .pv[rel=next]::after{font-size:15px}

  .ghero{flex-direction:column;margin:0 0 26px}
  .bigico{width:auto;height:190px;margin:0 24px}
  .bigico img{width:calc(100% + 56px);margin-left:-28px}
  .ghero .gh{padding-top:20px}
  .ghero .gh1{font-size:36px;margin:9px 0 16px}
  .gbig{font-size:56px}
  .gcupbar{align-self:stretch;flex-wrap:nowrap}
  .gcup{flex:1;justify-content:center;padding:0;height:42px;font-size:19px}
  .gban{flex-direction:column;margin:0 0 24px}
  .gban .cap{width:auto;height:46px;margin:0 6px;font-size:23px}
  .gban::before{inset:49px 0 0;transform:none}
  .gban .say{padding:16px 18px}
  .gfacts{margin:0 10px 30px}
  .gfacts div{height:74px}
  .gfacts div>span{flex-direction:column;align-items:center;gap:4px;font-size:13px}
  .gfacts b{font-size:28px}
  .gcmp{flex:1 1 100%}
  .gcmp input,.gcmp .fillin{flex:1;width:auto}
  .gsorts{flex-wrap:wrap;row-gap:8px!important}
  .gsorts .gopt.apart{flex:1 1 auto;min-width:max-content;margin-left:0;padding:0 14px}
  .tlhead,.ownhead{display:none}
  .tgroup{height:auto;min-height:66px;margin:0 8px;padding:8px 18px 8px 0;column-gap:14px;row-gap:6px;
    grid-template-columns:44px minmax(0,1fr) auto}
  .tgroup::before{left:47px}
  .tgroup .caret{grid-area:1/1/3/2;margin:-8px 0}
  .gname{grid-area:1/2;font-size:20px;align-self:end}
  .tgroup .gcups{grid-area:2/2;align-self:start;gap:12px;font-size:13px}
  .tgroup .gtot{display:none}
  .tgroup:has(.gtot em) .gtot{display:block;grid-area:2/3;font-size:13px;align-self:start}
  .tgroup .gpts{grid-area:1/3/3/4;font-size:21px}
  .tgroup:has(.gtot em) .gpts{grid-area:1/3;align-self:end}
  .tgroup .gchip{height:20px;font-size:12px;padding:0 8px}
  .tc{min-height:86px;column-gap:11px;padding:12px 22px 12px 32px;grid-template-columns:44px minmax(0,1fr) auto}
  .tc::before{left:13px}
  .tc::after{width:28px}
  .viewing:not(.vslist) .tc{padding-left:57px}
  .viewing:not(.vslist) .tc::before{left:36px}
  .viewing:not(.vslist) .tc::after{width:51px}
  .tick{width:51px}
  .tick svg{width:19px;height:19px}
  .tic{width:44px;height:44px}
  .tic .veil{font-size:28px}
  .tname,.tcb .veil b{font-size:15px}
  .tcb .tdet,.tcb .veil small,.deadmark{font-size:13px;line-height:1.35}
  .tc .rare,.tc .local{display:none}
  .tc .tpts{font-size:21px}
  .tc .tpts small{display:block;margin-top:5px;font:400 12px/1.2 Inter,system-ui,sans-serif}
  .owners{padding:0 8px}
  .owner{column-gap:10px;padding-right:18px;grid-template-columns:72px minmax(0,1fr) auto}
  .owner::before{left:75px}
  .owner .cap{font-size:18px}
  .owner .av{width:26px;height:26px;flex-basis:26px}
  .owner .who{font-size:15px}
  .owner .when,.owner .vchip{display:none}
  .owner .pts{font-size:20px}
  .viewbar{margin:0 8px 22px;padding:0;grid-template-columns:72px minmax(0,1fr) auto 44px}
  .viewbar{grid-template-columns:72px minmax(0,1fr) 44px;grid-template-rows:auto auto;padding:8px 0}
  .viewbar .cap{grid-row:1/3}
  .viewbar .mycups{grid-area:2/2;gap:11px;font-size:14px}
  .viewbar .mycups svg{width:14px;height:14px;margin-right:3px}
  .viewbar .mycups small{font-size:12px}
  .viewbar .x{grid-area:1/3/3/4}
  .viewbar .av{display:none}
}

/* And it brightens as your eye passes, the same half-pixel promise the cards
   make: this is the row you are on, nothing here is clickable. */

/* The supporter star. Sized to sit on a name without shouting over it — it is
   a thank-you, not a rank, and the row already has a rank on it. */
.star{display:inline-flex;align-items:center;vertical-align:-2px;margin-left:6px;line-height:0}
.star svg{width:15px;height:15px;display:block}
.star.b{color:#e08a4a}
.star.s{color:#c9ccd1}
.star.g{color:#f0c419}
.star.p{color:#7fd6f5}

footer{margin-top:26px;color:var(--faint);font-size:13px;line-height:1.7}
footer b{color:var(--soft);font-weight:500}
.empty{padding:40px;text-align:center;color:var(--soft)}
@media (max-width:640px){
  .hide-s{display:none}
  th,td{padding:8px 9px}
}

/* ---- one hunter ----
   Approved as a mock-up on 31 December. Same furniture as the games section, and the
   same rule: what leans has no outline, and a leaning ROW is a box behind it.

   Teal is this hunter, or done. White is whoever they are being compared with. */
.phero{display:flex;align-items:stretch;gap:0 44px;margin:12px 0 30px 34px}
.pface{flex:none;width:252px;height:252px;overflow:hidden;transform:skewX(-14deg);background:#14252a}
.pface img{display:block;width:calc(100% + 66px);height:calc(100% + 66px);margin:-26px 0 0 -33px;object-fit:cover;transform:skewX(14deg)}
.pwho{flex:1;min-width:0;display:flex;flex-direction:column;justify-content:center;align-items:flex-start}
.pwho h1{margin:0 0 18px;display:flex;align-items:center;gap:10px;overflow-wrap:anywhere;
  font:800 58px/1 "Saira Semi Condensed",Inter,sans-serif}
.pwho h1 span{min-width:0}
.pwho h1 .star{flex:none}
.pwho h1 .star svg{width:32px;height:32px}
.pscore{display:flex;flex-wrap:wrap;align-items:center;gap:14px 34px}
.pover,.pranks a{display:flex;align-items:center;justify-content:center;transform:skewX(-14deg);
  background:var(--c);color:#0a1214;text-decoration:none}
.pover{height:66px;padding:0 24px}
.pover>span,.pranks a>span{display:flex;align-items:baseline;gap:10px;transform:skewX(14deg);
  font:800 40px/1 "Saira Semi Condensed",Inter,sans-serif;white-space:nowrap}
.pover>span{font-size:46px}
.pover small,.pranks small{font-size:20px;font-weight:700;letter-spacing:.03em;text-transform:uppercase}
.pover:hover,.pranks a:hover{filter:brightness(1.12)}
.pover:focus-visible,.pranks a:focus-visible{outline:3px solid #fff;outline-offset:-6px}
.pcups{display:flex;flex-wrap:wrap;align-items:flex-end;gap:12px 20px}
.pme{border:0;cursor:pointer;height:44px;color:#7fe3cf}
/* On your own page it is only there for the day you need it, so it keeps quiet. */
.pme.quiet{height:44px;padding:0 6px;background:none;transform:none;color:#8fa6ab;font:400 14px/1 Inter,system-ui,sans-serif;
  letter-spacing:0;text-transform:none;text-decoration:underline;text-underline-offset:3px}
.pme.quiet>span{transform:none}
.pme.quiet:hover{color:var(--ink);background:none}
.ptwo{flex:none;display:flex;flex-direction:column;justify-content:center;gap:26px;text-align:right}
.ptwo b{display:block;font:800 50px/.9 "Saira Semi Condensed",Inter,sans-serif}
.ptwo b i{font-style:normal;color:#a9bcc0}
.ptwo span{display:block;margin-top:8px;font-size:15px;line-height:1.2;color:#a9bcc0}
.pranks{display:flex;gap:3px;margin:0 9px 36px}
.pranks a{flex:1;height:74px}

.ptabs{margin-bottom:22px}
.ptabs .gtab.on{padding:0 32px}
.ptabs .gtab.on:first-child{padding-left:52px}
.gtab em{font-style:normal;color:#7fd9c6}
.gtab.on em{color:inherit;opacity:.65}
.pright{display:flex;align-items:center;gap:14px}
.pcmp input,.plook input{width:176px;padding-right:24px}
.pcmp .fillin,.plook .fillin{width:176px}
.pcmp .cut,.plook .cut{margin-right:0}
.plook input{width:250px}
/* Who it could be, while a name is being typed. */
/* The strip trims its leaning ends sideways and must not trim this list below it. */
.ptabs,.vtop{overflow-x:clip;overflow-y:visible}
.picks{position:absolute;left:0;top:calc(100% + 3px);z-index:30;width:236px;margin:0;padding:0;list-style:none;
  background:var(--ground)}
.picks li{display:flex;align-items:center;justify-content:space-between;gap:10px;height:42px;margin:0 0 3px;padding:0 14px;
  background:#23444b;color:var(--ink);font-size:15px;cursor:pointer}
.picks b{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-weight:600}
.picks span{flex:none;color:#a9bcc0;font:800 17px/1 "Saira Semi Condensed",Inter,sans-serif}
.picks li:hover,.picks li[aria-selected=true]{background:var(--kraken);color:#06110f}
.picks li:hover span,.picks li[aria-selected=true] span{color:inherit}
.pdeal{color:#7fe3cf}
.pdeal .dmark svg{display:block;width:20px;height:20px}
.pbar2{margin-bottom:12px}
.pcon .gopt{min-width:66px}
.pcon .gopt:first-child,.psort .gopt:first-child{margin-left:-14px;padding-left:34px}
.psaid{margin:0 9px 20px}

/* their games */
.lib .game,.lib .ghead{grid-template-columns:150px minmax(0,1fr) 196px 220px 62px 104px}
.lib .ghead span:nth-child(4){text-align:left}
.lib .game{height:78px}
.lib .ti,.mlist .ti{display:block}
.t1{display:flex;align-items:center;gap:10px;min-width:0}
.t1+small{display:block;margin-top:2px;font-size:14px;line-height:1.3;color:#a9bcc0}
.lib .pts small,.vlist .pts small{display:block;margin-top:4px;font-size:13px;font-weight:400;line-height:1}
.t1+small:has(.gchip){display:flex;align-items:center;gap:0 11px}
.t1+small .gchip{height:23px;font-size:13px;padding:0 10px;margin-left:4px}
.t1+small:has(.gchip) .livecount{margin-left:0}
.t1+small .livecount{display:inline;margin:0 0 0 7px;font-size:inherit;font-style:normal;font-weight:600;color:#c9a6ff}
.pb{position:relative;display:block;height:30px;transform:skewX(-14deg);background:#0a1416;overflow:hidden}
.pb i{position:absolute;left:0;top:0;bottom:0;background:#e07b39}
.pb.ok i,.pb.mine i,.pb.goal i{background:var(--kraken)}
.pb.p i{background:#5fc0f0}.pb.g i{background:#f0c419}.pb.s i{background:#b9bbbe}.pb.them i{background:#d5e3e4}
.pb b{position:absolute;inset:0;display:flex;align-items:center;padding-left:14px;transform:skewX(14deg);
  font:800 19px/1 "Saira Semi Condensed",Inter,sans-serif;color:#06110f}
.pb.lo b{color:var(--ink)}
.pb .onair{position:absolute;right:0;top:0;bottom:0;background:var(--live)}
/* DONE IS THE WHOLE CARD. */
.game.full{--bar:#1b5148;--lit:#23655a}
.game.full .gtag{background:#0f3831;color:#bdeee2}
/* Every trophy in it earned on stream, so the whole card is the live colour. */
.game.full.aired{--bar:#46307a;--lit:#573d94}
.game.full.aired .gtag{background:#2c1c52;color:#ddccff}
.game.full.aired .livecount{color:#ddccff}
.game.full.aired .t1+small,.game.full.aired .of-all,.gcovers .game.full.aired .fin{color:#c9bde6}
.game.full .t1+small,.game.full .of-all,.gcovers .game.full .fin{color:#b4d6cf}

.gcovers .lib .game{height:auto;grid-template-columns:minmax(0,1fr) auto}
.gcovers .lib .pb{grid-area:3/1/4/3;margin:9px 5px 0;height:26px}
.gcovers .lib .pb b{font-size:17px}
.gcovers .game .cv{background:#14252a}
.gcovers .lib .fin,.gcovers .lib .pts small{display:none}
.gcovers .lib .game .pts,.nxt .game .pts{margin-right:-1px}
.gcovers .game.full,.gcovers .lib .game.some,.gcovers .lib .game.all{padding-bottom:13px}
.gcovers .game.full::before{display:block}
.gcovers .game.full .ti{padding:0 13px}
.gcovers .game.full .fin{padding-left:13px}
.gcovers .game.full .pts{background:var(--bar)}
.gcovers .game.full:hover .pts{background:var(--lit)}
.gcovers .lib .game.full .pb,.gcovers .lib .game.some .pb,.gcovers .lib .game.all .pb{margin:9px 17px 0}
.mlist{margin-top:44px}
.mlist .game{height:78px;grid-template-columns:150px minmax(0,1fr) 104px}
.gcovers .mlist .game{height:auto;grid-template-columns:minmax(0,1fr) auto}

/* the other tabs */
.riv .owner{height:74px;grid-template-columns:112px minmax(0,1fr) 170px 250px}
.riv .owner::before{left:115px}
.riv .owner .cap{font-size:30px;color:#0a1214;background:var(--c)}
.riv .owner .av{width:44px;height:44px;flex-basis:44px;border-radius:50%;object-fit:cover}
.riv .owner .who{font-size:20px}
.riv .pts{font-size:30px}
.riv .gap{text-align:right;font:800 26px/1 "Saira Semi Condensed",Inter,sans-serif;color:#a9bcc0}
.riv .gap.up{color:var(--ink)}
.riv .gap small{font:400 14px/1 Inter,sans-serif;margin-left:2px;color:#a9bcc0}
.riv .owner.me::before{background:#1a4a43}
.pnote{margin:20px 9px 0;font-size:15px;color:#a9bcc0}
.pnote.flush{margin-left:0}
.pnote.teach{margin-top:4px;font-size:17px;line-height:1.6;max-width:64ch}
.pnote code{padding:2px 8px;background:#223f45;color:#8fe9d5;font:600 14px/1.5 Inter,sans-serif;white-space:nowrap}
.gls{list-style:none;display:flex;flex-direction:column;gap:5px;margin:0;padding:0}
.gl1{display:flex;gap:3px;min-height:124px}
/* A set lean rather than a set angle. How tall one of these is depends on its words,
   and at 14 degrees a tall one leaned off the side of a phone. */
.gl1{--lean:30px}
.gl1 .cap,.gl1 .bx{clip-path:polygon(var(--lean) 0,100% 0,calc(100% - var(--lean)) 100%,0 100%)}
.gl1 .cap{flex:none;width:202px;display:flex;align-items:center;justify-content:center;
  background:#2a474d;font:800 46px/1 "Saira Semi Condensed",Inter,sans-serif}
.gl1.reached .cap{background:var(--kraken);color:var(--deep);font-size:34px;text-transform:uppercase}
.gl1.missed .cap{font-size:30px;text-transform:uppercase;color:#a9bcc0}
.gl1 .bx{flex:1;min-width:0;margin-left:-30px;background:#14252a;display:flex;align-items:center}
.gl1 .bx>div{flex:1;min-width:0;padding:16px 58px 16px 54px}
.gl1 h3{margin:0 0 12px;font:800 28px/1 "Saira Semi Condensed",Inter,sans-serif;text-transform:uppercase}
.gl1 .pb{height:20px}
.gl1.missed .pb i{background:#5d757b}
.gtime{display:block;height:7px;margin-top:12px;transform:skewX(-14deg);background:#0a1416}
.gtime i{display:block;height:100%;background:#7fb3bb}
.gl1 p{margin:9px 0 0;display:flex;justify-content:space-between;gap:4px 16px;font-size:15px;line-height:1.3;color:#a9bcc0}
.gl1 p>span:last-child:not(:first-child){text-align:right}
.gl1 p b{color:var(--ink)}
.gl1 .gok,.gl1 .gbad{white-space:nowrap;font-weight:700;color:#2ccbaa}
.gl1 .gbad{color:#ef7d76}
.p30{display:flex;gap:3px;margin:0 13px 36px}
.p30>div{flex:1;height:104px;transform:skewX(-14deg);background:#14252a;display:flex;align-items:center;justify-content:center}
.p30>div>span{transform:skewX(14deg);text-align:center;font-size:15px;line-height:1.3;color:#a9bcc0}
.p30 .big{display:block;margin-bottom:7px;font:800 42px/1 "Saira Semi Condensed",Inter,sans-serif;color:var(--ink)}
.p30 .big.up,.upd .up{color:#2ccbaa}
.p30 .big.dn,.upd .dn{color:#ef7d76}
.upd .owner,.upd .ownhead{grid-template-columns:150px minmax(0,1fr) 150px 150px 130px}
.upd.five .owner,.upd.five .ownhead{grid-template-columns:150px minmax(0,1fr) 130px 130px 130px 130px}
.upd .owner::before{left:153px}
.upd .owner .cap{font-size:20px}
.upd .n2{text-align:right;font-size:17px;font-variant-numeric:tabular-nums}
.upd .chg{font:800 28px/1 "Saira Semi Condensed",Inter,sans-serif;padding-left:11px}
.upd .ownhead span:nth-child(2){padding-left:11px}
.older{margin-top:5px}
.older summary{list-style:none;cursor:pointer}
.older summary::-webkit-details-marker{display:none}
.older[open] summary{display:none}
.vmore{display:flex;margin:14px 15px 0;height:52px;align-items:center;justify-content:center;transform:skewX(-14deg);
  background:#16282c;color:#c3d2d4;text-decoration:none;text-transform:uppercase;letter-spacing:.04em;
  font:700 17px/1 "Saira Semi Condensed",Inter,sans-serif}
.vmore:hover{background:#28484e;color:#fff}
.vmore>span{transform:skewX(14deg)}

/* HEAD TO HEAD. This hunter is teal and on the left on every line of it. */
.vtop{margin:10px 0 24px}
.vtop .gopt{margin-left:-14px;padding-left:34px}
.vtop .gopt b{text-transform:none;font-weight:700}
.clash{position:relative;display:flex;gap:3px;margin:0 27px 30px}
.clash .side{flex:1;min-width:0;height:212px;transform:skewX(-14deg);background:#1a4a43;overflow:hidden}
.clash .side.r{background:#2b4a52}
.clash .side>div{height:100%;transform:skewX(14deg);display:flex;align-items:center;gap:26px;padding:0 74px 0 44px}
.clash .side.r>div{flex-direction:row-reverse;text-align:right;padding:0 44px 0 74px}
.clash img,.clash .noav{flex:none;width:148px;height:148px;object-fit:cover;background:#14252a}
.clash .who1{min-width:0}
.clash .who1 a{font:800 38px/1.05 "Saira Semi Condensed",Inter,sans-serif;text-decoration:none;color:var(--ink);overflow-wrap:anywhere}
.clash .star{margin-left:9px;vertical-align:1px}
.clash .star svg{width:24px;height:24px}
.clash .who1 a:hover{text-decoration:underline}
.clash p{margin:12px 0 0;font:800 30px/1 "Saira Semi Condensed",Inter,sans-serif;color:color-mix(in srgb,var(--c) 85%,#fff)}
.clash p small{margin-left:5px;font-size:18px;font-weight:700;letter-spacing:.03em;text-transform:uppercase}
.vsm{position:absolute;left:50%;top:50%;width:112px;height:84px;margin:-42px 0 0 -56px;transform:skewX(-14deg);
  background:var(--ground);display:flex;align-items:center;justify-content:center;font:800 52px/1 "Saira Semi Condensed",Inter,sans-serif}
.vsm span{transform:skewX(14deg)}
.clash:has(+.vcon){margin-bottom:14px}
.vcon{display:flex;gap:3px;margin:0 10px 34px}
.vcon a{flex:1;min-width:0;height:78px;transform:skewX(-14deg);background:#14252a;color:inherit;text-decoration:none}
.vcon a:hover{background:#1d353a}
.vcon span{transform:skewX(14deg);height:100%;display:grid;grid-template-columns:1fr auto 1fr;align-items:center;gap:12px;padding:0 20px}
.vcon b{font:800 30px/1 "Saira Semi Condensed",Inter,sans-serif;color:color-mix(in srgb,var(--c) 85%,#fff)}
.vcon b:first-child{text-align:right}
.vcon b.no{font-size:20px;color:#8fa5aa}
.vcon i{font:700 17px/1 "Saira Semi Condensed",Inter,sans-serif;background:#0a1416;padding:8px 11px;color:var(--ink)}
.tug{margin:0 0 44px;padding:0 9px;display:flex;flex-direction:column;gap:14px}
.tg{display:grid;grid-template-columns:130px minmax(0,1fr) 124px minmax(0,1fr) 130px;align-items:center;column-gap:16px}
.tg b{font:800 32px/1 "Saira Semi Condensed",Inter,sans-serif;color:#a9bcc0;font-variant-numeric:tabular-nums}
.tg b:last-child{text-align:right}
.tg b.w{color:var(--ink)}
.tg div{height:40px;display:flex;transform:skewX(-14deg);background:#0a1416}
.tg div.l{justify-content:flex-end}
.tg i{height:100%;background:#d5e3e4}
.tg .l i{background:var(--kraken)}
.tg span{text-align:center;text-transform:uppercase;letter-spacing:.03em;font:700 18px/1 "Saira Semi Condensed",Inter,sans-serif}
.vt .gtab{text-transform:none;letter-spacing:.01em;font-size:18px}
.vt .gtab.on{font-size:21px}
.vlist .game,.vlist .ghead{grid-template-columns:150px minmax(0,1fr) 420px 130px}
.vlist .games2{padding:0 11px}
.vlist .ghead{margin:0 11px}
.vlist .game{height:88px}
.two{display:grid;grid-template-columns:minmax(0,1fr) auto;align-items:center;gap:4px 14px}
.two .pb{height:29px}
.two .pb.them{margin:0 8px 0 -8px}
.one .two .pb.them{margin:0}
.two em{min-width:68px;text-align:right;font:400 16px/1 Inter,sans-serif;font-variant-numeric:tabular-nums;color:#cfe0e1}

@media (max-width:1180px){
  .phero{gap:0 34px}
  .pwho h1{font-size:44px}
  .pface{width:200px;height:200px}
}
@media (max-width:960px){
  .phero{flex-wrap:wrap}
  .pwho h1{font-size:40px}
  .pover{height:54px;padding:0 18px}
  .pover>span{font-size:36px}
  .pover small{font-size:17px}
  .pscore{gap:12px 24px}
  .ptwo{flex:1 1 100%;flex-direction:row;justify-content:flex-start;gap:44px;text-align:left;margin:24px 0 0 -26px}
  .lib .game,.lib .ghead{grid-template-columns:150px minmax(0,1fr) 170px 96px}
  .lib .fin{display:none}
  .psort .gopt{padding:0 15px}
  .riv .owner{grid-template-columns:92px minmax(0,1fr) 110px 170px}
  .riv .owner::before{left:95px}
  .upd .owner,.upd .ownhead{grid-template-columns:120px minmax(0,1fr) 110px 110px 110px;column-gap:12px}
  .upd.five .owner,.upd.five .ownhead{grid-template-columns:104px minmax(0,1fr) 92px 96px 104px 104px;column-gap:8px}
  .upd .owner::before{left:123px}
  .upd.five .owner::before{left:107px}
  .clash .side{height:260px}
  .clash .side>div,.clash .side.r>div{flex-direction:column;align-items:flex-start;justify-content:center;gap:14px;padding:0 60px 0 40px}
  .clash .side.r>div{align-items:flex-end;padding:0 40px 0 60px}
  .clash img,.clash .noav{width:110px;height:110px}
  .clash .who1 a{font-size:29px}
  .vcon a{height:66px}
  .vcon span{gap:8px;padding:0 6px}
  .vcon b{font-size:22px}
  .vcon b.no{font-size:16px}
  .vcon i{font-size:15px;padding:7px 8px}
  .clash p{margin-top:9px;font-size:25px}
  .tg{grid-template-columns:96px minmax(0,1fr) 104px minmax(0,1fr) 96px;column-gap:12px}
  .tg b{font-size:26px}
  .vlist .game,.vlist .ghead{grid-template-columns:150px minmax(0,1fr) 230px 90px}
  .vlist .ti a{white-space:normal;font-size:18px;line-height:1.25;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical}
}
@media (max-width:640px){
  .phero{display:grid;grid-template-columns:104px minmax(0,1fr);gap:0 24px;margin:4px 0 22px 22px}
  .pface{width:104px;height:104px}
  .pface img{width:calc(100% + 28px);height:calc(100% + 28px);margin:-11px 0 0 -14px}
  .pwho{display:contents}
  .pwho h1{align-self:center;margin:0;font-size:24px;gap:4px}
  .pwho h1 .star{margin-left:2px}
  .pwho h1 .star svg{width:21px;height:21px}
  .pscore{grid-column:1/3;margin:24px 0 0 -22px;justify-content:space-between;gap:10px 8px;flex-wrap:nowrap}
  .pscore .gbig{font-size:46px;gap:6px;flex-wrap:nowrap}
  .pscore .gbig small{font-size:14px}
  .pover{height:50px;padding:0 12px;margin-right:6px}
  .pover>span{font-size:29px;gap:6px}
  .pover small{font-size:14px}
  .pwho .gcupbar{grid-column:1/3;margin:20px 0 0 -18px;padding:0 6px 0 5px;flex-wrap:nowrap}
  .pwho .gcup{flex:1 1 auto;padding:0 6px;justify-content:center;height:42px;font-size:19px}
  .pwho .gcup>span{gap:5px}
  .pwho .gcup svg{width:16px;height:16px}
  .pcups{display:contents}
  .pme{grid-column:1/3;margin:14px 6px 0 -14px}
  .pme.quiet{justify-self:start;margin:6px 0 -16px -28px}
  .ptwo{grid-column:1/3;margin:22px 0 0 -22px;gap:36px}
  .ptwo b{font-size:38px}
  .ptwo span{font-size:14px;margin-top:6px}
  .pranks{margin:0 8px 28px}
  .pranks a{height:60px}
  .pranks a>span{flex-direction:column;align-items:center;gap:2px;font-size:26px}
  .pranks small{order:-1;font-size:14px}
  .ptabs .ggrp,.vt .ggrp{flex-wrap:wrap;padding-left:7px}
  .ptabs .gtab,.ptabs .gtab.word.on{flex:1 1 27%;padding:0 6px;height:46px;font-size:15px;letter-spacing:.01em}
  .ptabs .gtab.word:first-child,.vt .gtab.word:first-child{margin-left:0;padding:0 6px}
  .pright{flex:1 1 100%;flex-direction:column;align-items:stretch;gap:10px}
  .pright .pdeal{margin:0 0 0 7px}
  .pcmp,.plook{flex:1 1 100%}
  .pcmp .fillin,.plook .fillin{flex:1;width:0}
  .picks{width:auto;right:0}
  .plook input{flex:1;width:0}
  .pcmp .cut,.plook .cut{margin-right:0}
  .pcon .gopt{min-width:0}
  .pcon .gopt:first-child{padding-left:18px}
  .psort{flex-wrap:wrap;padding-left:7px}
  .psort .gopt,.psort .gopt.apart{flex:1 1 30%;margin-left:0;font-size:14px;letter-spacing:0}
  .psort .gopt.apart{flex:1 1 100%}
  .psort .gopt:first-child{margin-left:0;padding:0 5px}
  .ptabset .gview{order:0}
  .lib .game{height:104px;grid-template-columns:88px minmax(0,1fr) auto;grid-template-rows:1fr auto;padding-bottom:12px;row-gap:0}
  .lib .game .cv{grid-area:1/1/3/2;margin-bottom:-12px}
  .lib .game .ti{grid-area:1/2/2/3;align-self:center}
  .t1{gap:7px;align-items:flex-start}
  .t1+small{margin-top:3px;font-size:12px}
  .t1 .gtag,.vlist .game .gtag{order:0;margin-top:1px}
  .lib .game .pts{grid-area:1/3;align-self:center}
  .lib .pts small,.vlist .pts small{font-size:12px}
  .lib .game .pb{grid-area:2/2/3/4;height:22px;margin-left:2px}
  .lib .pb b,.two .pb b{font-size:15px;padding-left:10px}
  .lib .game:has(.gchip){height:112px}
  .t1+small:has(.gchip){gap:0 8px;white-space:nowrap;overflow:hidden;flex-wrap:wrap;height:20px;line-height:20px}
  .t1+small .gchip{order:0;height:20px;font-size:12px;padding:0 8px;margin:0 0 0 3px}
  .gcovers .lib .game,.gcovers .lib .game:has(.gchip){height:auto;padding:0;grid-template-rows:none}
  .gcovers .lib .game .cv{grid-area:1/1/2/3;margin:0}
  .gcovers .lib .game .pts{grid-area:1/1/2/3;align-self:end}
  .gcovers .lib .game .ti{grid-area:2/1/3/3;margin-top:8px}
  .gcovers .lib .game .pb{grid-area:3/1/4/3;margin:7px 4px 0}
  .gcovers .lib .game.full,.gcovers .lib .game.some,.gcovers .lib .game.all{padding-bottom:10px}
  .gcovers .game.full .ti{padding:0 9px}
  .gcovers .game.full .fin{padding-left:9px}
  .gcovers .lib .game.full .pb,.gcovers .lib .game.some .pb,.gcovers .lib .game.all .pb{margin:7px 12px 0}
  .mlist .game{height:80px;grid-template-columns:88px minmax(0,1fr) auto}
  .mlist .game .ti{align-self:center}
  .mlist .game .pts{grid-area:1/3/3/4;align-self:center}
  .gcovers .mlist .game{height:auto}
  .gcovers .mlist .game .pts{grid-area:1/1/2/3;align-self:end}
  .riv .owner{height:82px;grid-template-columns:66px minmax(0,1fr) auto;grid-template-rows:1fr 1fr;column-gap:10px;padding-right:20px}
  .riv .owner::before{left:69px}
  .riv .owner .cap{grid-row:1/3;font-size:24px}
  .riv .owner .whom{grid-row:1/3;gap:8px}
  .riv .owner .av{width:34px;height:34px;flex-basis:34px}
  .riv .owner .who{font-size:15px}
  .riv .pts{font-size:22px;align-self:end}
  .riv .owner.me .pts{grid-row:1/3;align-self:center}
  .riv .gap{grid-column:3;align-self:start;padding-top:4px;font-size:17px}
  .riv .gap small{font-size:12px}
  .riv .owner.me .gap{display:none}
  .gl1{--lean:20px;min-height:138px}
  .gl1 .bx{margin-left:-20px}
  .gl1 .cap{width:98px;font-size:29px}
  .gl1.reached .cap{font-size:20px}
  .gl1.missed .cap{font-size:17px}
  .gl1 .bx>div{padding:14px 30px 14px 28px}
  .gl1 h3{font-size:20px}
  .gl1 p{font-size:13px;gap:8px}
  .p30{margin:0 11px 28px}
  .p30>div{height:84px}
  .p30 .big{font-size:24px}
  .p30>div>span{font-size:12px}
  .upd .ownhead{display:none}
  .upd .owner,.upd.five .owner{grid-template-columns:86px minmax(0,1fr) auto}
  .upd .owner::before,.upd.five .owner::before{left:89px}
  .upd .owner .cap{font-size:16px}
  .upd .n2{display:none}
  .upd .chg{font-size:23px}
  .vtop{margin:4px 0 18px}
  .vtop .gopt{flex:1 1 100%;padding-left:18px}
  .clash{margin:0 20px 24px}
  .clash .side{height:172px}
  .clash .side>div{padding:0 6px 0 26px;gap:9px}
  .clash .side.r>div{padding:0 26px 0 6px;gap:9px}
  .clash img,.clash .noav{width:64px;height:64px}
  .clash .star{display:none}
  .clash .who1 a{font-size:18px}
  .clash p{margin-top:5px;font-size:20px}
  .clash p small{font-size:14px;margin-left:2px}
  .vsm{width:62px;height:46px;margin:-52px 0 0 -31px;font-size:28px}
  .vcon{flex-wrap:wrap;margin:0 7px 26px}
  .vcon a{flex:1 1 40%;height:54px}
  .vcon span{gap:7px;padding:0 8px}
  .vcon b{font-size:21px}
  .vcon b.no{font-size:14px}
  .vcon i{font-size:14px;padding:6px 7px}
  .tug{gap:9px;margin-bottom:32px;padding:0 5px}
  .tg{grid-template-columns:62px minmax(0,1fr) 74px minmax(0,1fr) 62px;column-gap:7px}
  .tg b{font-size:18px}
  .tg div{height:30px}
  .tg span{font-size:13px;letter-spacing:0}
  .vt .gtab,.vt .gtab.word.on{flex:1 1 40%;height:46px;font-size:15px;padding:0 6px}
  .vlist .games2{padding:0 15px 0 13px}
  .vlist .game{height:124px;grid-template-columns:88px minmax(0,1fr) auto;grid-template-rows:1fr auto;row-gap:0;padding-bottom:12px}
  .vlist .one.game{height:104px}
  .vlist .game .cv{margin-bottom:-12px}
  .vlist .game .ti{grid-area:1/2;align-self:center;flex-direction:row;align-items:flex-start;gap:7px}
  .vlist .ti a{font-size:15px}
  .vlist .game .pts{grid-area:1/3;align-self:center}
  .vlist .two{grid-area:2/2/3/4;gap:3px 9px}
  .two .pb{height:22px}
  .two .pb.them{margin:0 5px 0 -5px}
  .two em{min-width:50px;font-size:12px}
}
@media (max-width:360px){
  .pwho h1{font-size:17px}
  .psort .gopt,.psort .gopt.apart{font-size:12.5px}
  .pscore .gbig{font-size:38px}
  .pscore .gbig small{display:none}
  .pover{padding:0 8px;height:44px}
  .pover>span{font-size:25px}
  .pwho .gcup{font-size:17px;padding:0 3px}
  .vt .gtab,.vt .gtab.word.on{flex:1 1 100%}
  .clash .who1 a{font-size:14px}
  .vcon span{gap:5px;padding:0 4px}
  .vcon b{font-size:17px}
  .vcon i{font-size:12px;padding:5px}
  .clash p small{display:none}
}
`;

/**
 * The navigation.
 *
 * `here` marks the current page. Everything not built yet is a SPAN, not an
 * anchor — a link that 404s teaches people the site is broken, while a dimmed
 * label teaches them it is coming. They flip to real links as the pages land.
 */
/**
 * ONE list of what this site has, rendered two ways.
 *
 * The header lists it beside the logo. Keeping it as a single array means a page can never
 * exist in one navigation and not the other, which is exactly the bug that
 * turns up six months later when somebody adds a route in a hurry.
 */
export const NAV = [
  // Plural, because the page behind it is now three boards and not one — and
  // the header reads from this array.
  { href: '/leaderboard', label: 'Leaderboards', key: 'board' },
  { href: '/games', label: 'Games', key: 'games' },
  { href: '/contested', label: 'Contested', key: 'contested' },
  { href: '/faq', label: 'FAQ', key: 'faq' },
  // The door. Everything else on this site is a window.
  { href: 'https://discord.com/invite/gdSqDYrXaH', label: 'Discord', key: 'discord', out: true },
];
/**
 * Every board, as one array, for the same reason NAV is one array.
 *
 * NAMED FOR WHAT SEPARATES THEM, not for what they have in common. The obvious
 * label for the first was "Platinum Intel", and it is wrong for the same reason
 * "Kraken" would be: all of the boards are Platinum Intel, so it distinguishes
 * nothing. What differs is the window of time and the set of trophies, so
 * All-time sits against Seasonal the way it should and each label answers "what
 * is on this board" on its own.
 *
 * STREAMERS AND SEASONAL ARE DIFFERENT BOARDS AND THE DIFFERENCE MATTERS.
 * Streamers is a different set of TROPHIES: all time, but only the ones earned
 * while the hunter was live. Seasonal is a different WINDOW OF TIME: every
 * trophy, but only since the season began. Monthly resets and season numbers
 * belong to Seasonal and have no business on Streamers.
 *
 * SEASONAL IS NOT LISTED until there is one. It sat here saying "soon" for months and
 * Martin had it hidden. Give it a line without an href and it comes back as a tease.
 *
 * PS5, PS4, PS3 AND VITA are different sets of GAMES, scored exactly like All-time.
 * `console` marks them: it puts them in the first group of tabs, and it is what
 * functions/leaderboard/[console].js will answer for.
 *
 * This lived in leaderboard.js until the second board existed, at which point a
 * copy would have been the thing that eventually disagreed with the first.
 */
export const BOARDS = [
  { key: 'all', label: 'All-time', href: '/leaderboard' },
  { key: 'ps5', label: 'PS5', href: '/leaderboard/ps5', console: true },
  { key: 'ps4', label: 'PS4', href: '/leaderboard/ps4', console: true },
  { key: 'ps3', label: 'PS3', href: '/leaderboard/ps3', console: true },
  { key: 'vita', label: 'Vita', href: '/leaderboard/vita', console: true },
  { key: 'streamer', label: 'Streamers', href: '/leaderboard/streamers' },
];

/**
 * An unbuilt board is a span, never a link. Same rule the header follows: a dead
 * handle on a door is worse than two handles and a note saying the third is
 * coming. They are there to be seen, not clicked.
 */
/**
 * Fills the rest of a name in, in grey, as you type it.
 *
 * REPLACES THE BROWSER'S OWN SUGGESTION LIST, which did two things wrong. Chrome
 * drew it as a black column down the whole height of the window, and while it was
 * open it took the Enter key for itself, so you had to click the button.
 *
 * Enter just searches, because the search already matches on the start of a name.
 * Tab or the right arrow takes the suggestion without searching. Names arrive in
 * board order, so the higher ranked of two that both fit is the one offered.
 *
 * The list is asked for on focus rather than up front, because on the boards this
 * script sits above the table its names come from.
 *
 * textContent throughout: a name is only ever text.
 */
export const FILL_IN_JS = `function fillIn(q,list){
    var names=[];
    var box=document.createElement('span'),ghost=document.createElement('span'),
        typed=document.createElement('b'),rest=document.createElement('span'),full='';
    box.className='fillin';ghost.className='rest';ghost.setAttribute('aria-hidden','true');
    ghost.appendChild(typed);ghost.appendChild(rest);
    q.parentNode.insertBefore(box,q);box.appendChild(q);box.appendChild(ghost);
    function show(){
      if(!names.length)names=list();
      var v=q.value,low=v.toLowerCase(),cs=getComputedStyle(q);full='';
      if(v)for(var i=0;i<names.length&&!full;i++)
        if(names[i].length>v.length&&names[i].toLowerCase().indexOf(low)===0)full=names[i];
      ['fontFamily','fontSize','fontWeight','letterSpacing','lineHeight','paddingLeft','paddingRight',
       'borderLeftWidth','borderRightWidth'].forEach(function(k){ghost.style[k]=cs[k];});
      typed.textContent=full?v:'';rest.textContent=full?full.slice(v.length):'';
    }
    q.addEventListener('input',show);
    q.addEventListener('blur',function(){typed.textContent=rest.textContent='';});
    q.addEventListener('focus',function(){names=list();show();});
    q.addEventListener('keydown',function(e){
      if(!full||rest.textContent===''||e.shiftKey)return;
      if(e.key==='Tab'||(e.key==='ArrowRight'&&q.selectionStart===q.value.length)){
        e.preventDefault();q.value=full;show();
      }
    });
    q.form.addEventListener('submit',function(){setTimeout(show,0);});
  }`;

/**
 * Find a hunter on a board: type a name, the page scrolls to their row and
 * lights it up, with a link to their profile.
 *
 * Martin, 22 September: "could we have a search bar for the leaderboard... for
 * peoples names we could have it highlight the person or bring you to them".
 *
 * ALL IN THE BROWSER. The whole board is already on the page, so this reads
 * the rows it has rather than asking the database anything: no extra reads, and
 * the page stays one cached copy however many people search it. The name list
 * for the dropdown is built from the same rows, so it can never offer somebody
 * who is not on the board.
 *
 * Best match wins: exact, then starts-with, then contains, ignoring case, so
 * "leon" finds JFL__Leon and "th3fi" finds th3finalgamer--.
 */
export const boardFind = () => `<div class="findbox">
<form class="who-am-i boardfind" role="search" action="#">
  <input type="text" id="bfq" placeholder="Find a hunter" aria-label="Find a hunter on this board"
         enterkeyhint="search" autocomplete="off" autocapitalize="off" spellcheck="false" maxlength="40">
  <button type="submit" class="cut go"><span>Find</span></button>
</form>
<p class="bfnote" id="bfnote" hidden></p>
</div>
<script>
(function(){
  ${FILL_IN_JS}
  ${MATCH_NAMES_JS}
  var f=document.querySelector('.boardfind'),q=document.getElementById('bfq'),
      note=document.getElementById('bfnote');
  if(!f)return;
  function rows(){return Array.prototype.slice.call(document.querySelectorAll('table tbody:not(.pin) tr'));}
  function nameOf(tr){var a=tr.querySelector('.name a');return a?a.textContent.trim():'';}
  fillIn(q,function(){return rows().map(nameOf);});
  function find(){
    var v=q.value.trim().toLowerCase();
    rows().forEach(function(tr){tr.classList.remove('hit');});
    if(!v){note.hidden=true;return;}
    var all=rows(),name=matchNames(v,all.map(nameOf),true)[0],
        hit=all.filter(function(tr){return nameOf(tr)===name;})[0];
    note.hidden=false;
    note.textContent='';
    if(!hit){note.textContent='Nobody on this board matches “'+q.value.trim()+'”.';return;}
    q.value=nameOf(hit);
    hit.classList.add('hit');
    hit.scrollIntoView({block:'center',behavior:'smooth'});
    var a=hit.querySelector('.name a'),rk=hit.querySelector('.rank');
    note.appendChild(document.createTextNode(nameOf(hit)+(rk?' is '+rk.textContent.trim():'')+' · '));
    var go=document.createElement('a');go.href=a.getAttribute('href');go.textContent='Open their profile ›';
    note.appendChild(go);
  }
  f.addEventListener('submit',function(e){e.preventDefault();find();});
  /* Sent here by the box on a page that was not there: /leaderboard?find=leon */
  var asked='';try{asked=new URLSearchParams(location.search).get('find')||'';}catch(e){}
  if(asked){q.value=asked.slice(0,40);document.addEventListener('DOMContentLoaded',find);}
})();
</script>`;

/**
 * WHO IS READING THIS. A name kept on this device, and nothing more than that.
 *
 * There is no login and this is not one. Martin: "things are done or set up inside
 * discord me picking someone elses stuff doesnt mean i can change stuff so thats fine".
 * It decides whose name sits in the header and whose row is lit, and that is all.
 *
 * It sits straight after the header so the box is there before anything is painted,
 * drawn from what was last known. Then it asks for the current place, at most once every
 * ten minutes. Browser storage can be missing or refuse, so every touch of it is wrapped
 * and the page simply carries on without a name.
 *
 * textContent throughout: a name is only ever text.
 */
export const ME_JS = `(function(){
    var KEY='pi-me',box=document.getElementById('mebox'),top=box.parentNode;
    function get(){try{var x=JSON.parse(localStorage.getItem(KEY));return x&&x.n?x:null;}catch(e){return null;}}
    function draw(){
      var x=get();box.textContent='';box.hidden=!x;top.classList.toggle('known',!!x);
      if(!x)return;
      var pic=document.createElement('i'),name=document.createElement('b'),place=document.createElement('em'),
          at=document.createElement('span'),img;
      if(x.a){img=document.createElement('img');img.alt='';img.src=x.a;pic.appendChild(img);}
      name.textContent=x.n;at.textContent=x.r;place.appendChild(at);place.style.background=x.c;
      box.appendChild(pic);box.appendChild(name);box.appendChild(place);
      box.href='/hunter/'+encodeURIComponent(x.n);box.setAttribute('aria-label',x.n+', '+x.r+' overall. Your page');
    }
    function set(x){
      try{if(x){x.t=Date.now();localStorage.setItem(KEY,JSON.stringify(x));}else localStorage.removeItem(KEY);}catch(e){}
      draw();
    }
    window.me={get:get,set:set};
    draw();
    var x=get();
    if(x&&Date.now()-(x.t||0)>6e5)fetch('/api/me/'+encodeURIComponent(x.n)).then(function(r){
      if(r.ok)return r.json().then(function(y){var now=get();if(now&&now.n===x.n)set(y);});
      if(r.status===404)set(null);
    }).catch(function(){});
  })();`;

/**
 * Your row on a board: lit where it stands, and a copy at the top when it is far enough
 * down that you would have to go looking. The copy goes in a body of its own, after the
 * sort has taken hold of the real one, so sorting and searching never see it.
 */
export const MINE_JS = `(function(){
    var x=window.me&&me.get(),table=document.querySelector('.slants table');
    if(!x||!table)return;
    var rows=[].slice.call(table.tBodies[0].rows),at=-1;
    rows.forEach(function(tr,i){var a=tr.querySelector('.name a');if(a&&a.textContent.trim()===x.n)at=i;});
    if(at<0)return;
    rows[at].classList.add('mine');
    if(at<6)return;
    var pin=document.createElement('tbody'),copy=rows[at].cloneNode(true);
    pin.className='pin';pin.setAttribute('aria-hidden','true');
    [].forEach.call(copy.querySelectorAll('a'),function(a){a.tabIndex=-1;});
    pin.appendChild(copy);table.insertBefore(pin,table.tBodies[0]);
  })();`;

/** The top of every board. `sub` is markup, built by the caller from numbers. */
export const boardHead = (title, sub, { find = true } = {}) =>
  `<section class="boardhead">
    <div class="names"><h1>${esc(title)}</h1><p class="sub">${sub}</p></div>
    ${find ? boardFind() : ''}
  </section>`;

/**
 * The page for something that is not there: a wrong address, a hunter who is not on
 * the board, a game nobody owns. They were a line of small print in an empty box, and a
 * wrong address was the browser's own blank error with no way back.
 *
 * `note` and `extra` are markup, so whatever was typed is escaped by the caller.
 * With no script the search still lands on the right page, just without the highlight.
 */
export const lost = ({
  cap = '?', title, note, extra = '', join = false,
  find = { action: '/leaderboard', name: 'find', words: 'Find a hunter', value: '' },
}) => `<section class="lost">
    <div class="lostbar">
      <b class="cap">${esc(cap)}</b>
      <div class="say"><h1>${esc(title)}</h1><p>${note}</p></div>
    </div>
    ${extra}
    <form class="who-am-i" method="get" action="${esc(find.action)}" role="search">
      <input type="text" name="${esc(find.name)}" value="${esc(find.value ?? '')}" placeholder="${esc(find.words)}"
        aria-label="${esc(find.words)}" enterkeyhint="search" autocomplete="off" autocapitalize="off"
        spellcheck="false" maxlength="60" required>
      <button type="submit" class="cut go"><span>Find</span></button>
    </form>
    <div class="cuts">
      <a class="cut" href="/leaderboard"><span>Leaderboards</span></a>
      <a class="cut" href="/games"><span>Games</span></a>
      ${
        join
          ? `<a class="cut join" href="${esc(NAV.find((x) => x.key === 'discord').href)}" target="_blank" rel="noopener noreferrer"><span>Join on Discord</span></a>`
          : '<a class="cut" href="/contested"><span>Contested</span></a>'
      }
    </div>
  </section>`;

/** The words go in a span because the box leans and they must not. */
const boardTab = (b, here) => {
  const on = b.key === here;
  // A console is a short label and gets a fixed width, so the four of them match.
  const cls = `gtab${b.console ? '' : ' word'}${on ? ' on' : ''}`;
  return b.href
    ? `<a class="${cls}" href="${esc(b.href)}"${on ? ' aria-current="page"' : ''}><span>${esc(b.label)}</span></a>`
    : `<span class="${cls} soon"><span>${esc(b.label)} <i>soon</i></span></span>`;
};

/**
 * All-time and the consoles on the left, then a gap, then the boards that are
 * not about a console. The same tabs as the games list. Every one is a plain
 * link, so it works with no JavaScript.
 */
export const boardTabs = (here) => {
  const group = (boards) =>
    `<div class="ggrp">${boards.map((b) => boardTab(b, here)).join('')}</div>`;
  const first = (b) => b.key === 'all' || b.console;
  return `<nav class="gstrip" aria-label="Leaderboards">${group(BOARDS.filter(first))}${group(
    BOARDS.filter((b) => !first(b)),
  )}</nav>`;
};

/**
 * `rel="noopener noreferrer"` on the outbound link is not superstition: without
 * noopener the page we open gets a handle on ours through window.opener and can
 * navigate it somewhere else. Discord would not, but the habit is what protects
 * the link we add without thinking about it in eight months.
 */
const navLinks = (items, here) =>
  items
    .map((i) => {
      if (!i.href) return `<span class="soon" title="Coming soon">${esc(i.label)}</span>`;
      const attrs = i.out ? ' target="_blank" rel="noopener noreferrer"' : '';
      return `<a href="${esc(i.href)}"${i.key === here ? ' class="on"' : ''}${attrs}>${esc(i.label)}</a>`;
    })
    .join('');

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

/**
 * @param alive  the "Keep it alive!" box above the footer, on the front page and
 *   the leaderboards. The footer then drops its own studio line and coffee
 *   button, because the box has just said both.
 */
/**
 * THE UNFURL IS THE PITCH.
 *
 * Every time this domain is pasted into Discord, into a stream chat or into a
 * message, the first thing a stranger sees is the preview card, not the site.
 * It used to be whatever the crawler happened to scrape off the page. It is now
 * a deliberate picture with a deliberate sentence under it, which matters most
 * in exactly the situation the overlay was built for: somebody watching a
 * stream, seeing the link go past in chat.
 *
 * summary_large_image is what turns it from a thumbnail beside two lines of
 * grey text into the wide card people actually look at.
 *
 * The picture is public/og.png, built by tools/og-card.py, and it carries no
 * numbers on purpose. "70 hunters" baked into a file that never changes would
 * be wrong within a month. The counts go in the description, which every page
 * builds fresh from the database.
 */

/**
 * The canonical origin, for absolute URLs.
 *
 * og:image MUST be absolute. Discord, Twitter and every other unfurler fetch it
 * out of band, with no page to resolve a relative path against, so "/og.png"
 * silently produces a card with a blank space where the picture goes.
 */
export const SITE = 'https://platinumintel.co.uk';

export function page({
  title, body, description = '', here = '', alive = false, card = '/og.png?v=2',
}) {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(title)}</title>
${description ? `<meta name="description" content="${esc(description)}">` : ''}
<meta name="color-scheme" content="dark">
<meta name="theme-color" content="#0c1618">
<meta property="og:site_name" content="Platinum Intel">
<meta property="og:type" content="website">
<meta property="og:title" content="${esc(title)}">
${description ? `<meta property="og:description" content="${esc(description)}">` : ''}
<meta property="og:image" content="${esc(SITE)}${esc(card)}">
<meta property="og:image:width" content="1200">
<meta property="og:image:height" content="630">
<meta name="twitter:card" content="summary_large_image">
<meta name="twitter:title" content="${esc(title)}">
${description ? `<meta name="twitter:description" content="${esc(description)}">` : ''}
<meta name="twitter:image" content="${esc(SITE)}${esc(card)}">
<link rel="icon" href="/icon.png" type="image/png">
<link rel="apple-touch-icon" href="/icon-180.png">
<style>${STYLES}</style>
</head>
<body>
${motes()}
<header class="top">
  <div class="topin">
    <a class="mark" href="/" aria-label="Platinum Intel home"><img src="/logo-mark.png" alt="" width="69" height="58"><img class="word" src="/logo-word.png" alt="" width="118" height="38"></a>
    <nav>${navLinks(NAV, here)}</nav>
    <a class="mebox" id="mebox" hidden></a>
  </div>
</header>
<script>${ME_JS}</script>
<div class="wrap">
  ${body}
  ${alive ? keepItAlive() : ''}
  <div class="credit">
    <span class="legal">Platinum Intel is a fan project and is not affiliated with,<br>
      endorsed by or connected to Sony or PlayStation.</span>
${alive ? '<span></span>' : `    <span class="by">Brought to you by <a href="https://happysquidstudios.com"
      target="_blank" rel="noopener noreferrer">Happy Squid Studios</a>
      <a class="kofi" href="https://ko-fi.com/happysquidstudios"
        target="_blank" rel="noopener noreferrer"><svg viewBox="0 0 24 24" aria-hidden="true"
          ><path d="M3 9h13v5a5 5 0 0 1-5 5H8a5 5 0 0 1-5-5V9z" fill="currentColor"/><path
          d="M16.4 10.6h1.4a2.4 2.4 0 0 1 0 4.8h-1.4" fill="none" stroke="currentColor"
          stroke-width="1.7"/><path d="M6.6 6.2V4.3M10 6.2V3.2M13.4 6.2V4.3" fill="none"
          stroke="currentColor" stroke-width="1.7" stroke-linecap="round"/><path
          d="M2.6 21.2h14.8" fill="none" stroke="currentColor" stroke-width="1.7"
          stroke-linecap="round"/></svg>Buy us a coffee</a></span>`}
    <span class="end">Joining happens in Discord.</span>
  </div>
</div>
</body>
</html>`;
}

export const html = (markup, { status = 200, maxAge = 300 } = {}) =>
  new Response(markup, {
    status,
    headers: {
      'Content-Type': 'text/html; charset=utf-8',
      // maxAge 0 means genuinely never store it, not "store it for no seconds":
      // a random picker served from any cache is not random.
      'Cache-Control': maxAge > 0
        ? `public, max-age=${maxAge}, s-maxage=${maxAge}`
        : 'no-store, max-age=0',
      'X-Content-Type-Options': 'nosniff',
    },
  });
