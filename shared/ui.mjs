/**
 * Discord Components V2 builders.
 *
 * The old bot rendered its cards as flat images, which meant "View profile"
 * was a picture of a button rather than a button, text got truncated on narrow
 * screens (ALMIGHTYSHARKSTR's bronze count showed as "10,7…"), and none of it
 * scaled on mobile. Components V2 draws the same card natively — accent border,
 * avatar thumbnail, working buttons — so all three problems go away.
 *
 * Constraints worth remembering:
 *   - message flag 32768 (IS_COMPONENTS_V2) is required
 *   - `content` and `embeds` cannot be used at all once that flag is set
 *   - 40 top-level components per message, 10 per container
 *   - 4,000 characters total across every TextDisplay
 * Ten member cards per page sits comfortably inside all of these.
 */

import { nextCompletionStep, applyCompletion, boostWithin, displayBanked } from './scoring.mjs';
import { closingState, closingLabel, isUrgent, DEAD, CLOSING } from './closing.mjs';
import { supporterTier, supporterLabel } from './supporter.mjs';

export const IS_COMPONENTS_V2 = 1 << 15; // 32768

export const T = {
  ACTION_ROW: 1,
  BUTTON: 2,
  SECTION: 9,
  TEXT_DISPLAY: 10,
  STRING_SELECT: 3,
  THUMBNAIL: 11,
  MEDIA_GALLERY: 12,
  SEPARATOR: 14,
  CONTAINER: 17,
};

export const STYLE = { PRIMARY: 1, SECONDARY: 2, SUCCESS: 3, DANGER: 4, LINK: 5 };

export const COLOR = {
  orange: 0xe8871e,
  green: 0x23a55a,
  red: 0xf23f43,
  blurple: 0x5865f2,
  grey: 0x6f7378,
};

// ------------------------------------------------------------- primitives --

export const text = (content) => ({ type: T.TEXT_DISPLAY, content });

export const container = (components, accentColor) => ({
  type: T.CONTAINER,
  ...(accentColor != null ? { accent_color: accentColor } : {}),
  components,
});

export const section = (lines, accessory) => ({
  type: T.SECTION,
  components: (Array.isArray(lines) ? lines : [lines]).map(text),
  accessory,
});

export const thumbnail = (url, description) => ({
  type: T.THUMBNAIL,
  media: { url },
  ...(description ? { description } : {}),
});

export const separator = (large = false) => ({
  type: T.SEPARATOR,
  divider: true,
  spacing: large ? 2 : 1,
});

export const button = (label, customId, style = STYLE.SECONDARY, extra = {}) => ({
  type: T.BUTTON,
  style,
  label,
  custom_id: customId,
  ...extra,
});

/**
 * One picture, full width. `attachment://name` for one being uploaded with the message.
 * The description is what a screen reader says, so it carries the point of the picture.
 */
export const picture = (url, description) => ({
  type: T.MEDIA_GALLERY,
  items: [{ media: { url }, ...(description ? { description: String(description).slice(0, 1000) } : {}) }],
});

export const linkButton = (label, url) => ({ type: T.BUTTON, style: STYLE.LINK, label, url });

export const row = (...components) => ({ type: T.ACTION_ROW, components });

/**
 * A dropdown. Must be the ONLY thing in its action row — Discord rejects a row
 * holding a select menu alongside anything else, including another select.
 *
 * @param {string} customId
 * @param {string} placeholder - shown before anything is chosen
 * @param {Array<{label:string, value:string, description?:string, emoji?:object}>} options
 */
export const selectMenu = (customId, placeholder, options) =>
  row({
    type: T.STRING_SELECT,
    custom_id: customId,
    placeholder,
    options: options.map((o) => ({
      label: o.label.slice(0, 100),
      value: o.value,
      ...(o.description ? { description: o.description.slice(0, 100) } : {}),
      ...(o.emoji ? { emoji: o.emoji } : {}),
    })),
  });

/** Wrap components into a sendable message body. */
export const message = (components, { ephemeral = false } = {}) => ({
  flags: IS_COMPONENTS_V2 | (ephemeral ? 64 : 0),
  components,
});

// --------------------------------------------------------------- helpers ---

/**
 * Trophy icons.
 *
 * Resolved at runtime rather than read from `process.env` at import time,
 * because that global doesn't exist in a Cloudflare Worker — the Worker gets
 * its config through the `env` binding instead. Both halves call
 * configureEmoji() at startup; until they do, the unicode fallbacks keep
 * everything readable.
 *
 * Set these to the custom emoji you upload to the server, in Discord's
 * `<:name:id>` form.
 */
const UNICODE_FALLBACK = {
  platinum: '🏆',
  gold: '🥇',
  silver: '🥈',
  bronze: '🥉',
};

/**
 * Kraken's trophy icons — APP-owned emoji, not server emoji.
 *
 * This distinction matters and cost an evening to find. Every card here is
 * sent as an interaction response, which Discord treats as a webhook message,
 * and webhook messages need USE_EXTERNAL_EMOJIS to render a custom emoji —
 * even one from the very server they are posted in. Without it Discord does
 * not error; it silently renders `:platinum:` as plain text and leaves you
 * staring at correct-looking code.
 *
 * Emoji owned by the application have no such requirement ("the
 * USE_EXTERNAL_EMOJIS permission is not required to use app emojis"), work in
 * every server the bot is ever added to, and cannot be broken by someone
 * reorganising role permissions. Manage them at:
 *
 *   discord.com/developers/applications -> Kraken -> Emojis
 *
 * Hardcoded rather than configured, because an emoji id is not a secret — it
 * is visible in the raw text of every message using it — and the Worker and
 * the scan job take their configuration through completely different
 * mechanisms, so making these settings would mean maintaining the same four
 * values in two places forever, for something that changes approximately
 * never. `configureEmoji` still honours EMOJI_* overrides for forks.
 */
let EMOJI = {
  platinum: '<:platinum:1539032665217310730>',
  gold: '<:gold:1539032682514612274>',
  silver: '<:silver:1539032715943481484>',
  bronze: '<:bronze:1539032726701735955>',
  // Discord offers no way to colour text, so a green ▲ and a red ▼ have to be
  // emoji — and unicode has no green/red arrow pair, only red ones.
  up: '<:up:1539040642007695401>',
  down: '<:down:1539040656847278211>',
};

export function configureEmoji(source = {}) {
  // Spread the existing set rather than rebuilding it. Listing the keys
  // explicitly meant every emoji NOT named here — the trend arrows — was
  // silently dropped the moment this ran, and rendered as "undefined".
  EMOJI = {
    ...EMOJI,
    platinum: source.EMOJI_PLATINUM || EMOJI.platinum,
    gold: source.EMOJI_GOLD || EMOJI.gold,
    silver: source.EMOJI_SILVER || EMOJI.silver,
    bronze: source.EMOJI_BRONZE || EMOJI.bronze,
    up: source.EMOJI_UP || EMOJI.up,
    down: source.EMOJI_DOWN || EMOJI.down,
  };
}

/** Escape hatch: if the custom emoji are ever deleted, this restores readability. */
export const useUnicodeTrophies = () => {
  EMOJI = { ...UNICODE_FALLBACK };
};

export const emoji = () => EMOJI;

export const UP = '🟩';
export const DOWN = '🟥';

// ------------------------------------------------------------------ tiers --

/**
 * Ranking tiers. Percentage-based so they stay meaningful whether the server
 * has five members or five hundred, with floors so they don't collapse while
 * the board is still tiny.
 *
 * The trade-off worth remembering: a member can drop a tier because other
 * people joined, not because they did anything wrong. Swap to fixed point
 * thresholds here if that turns out to grate.
 */
export const TIERS = {
  platinum: { name: 'Platinum', color: 0x5fc0f0 },
  gold: { name: 'Gold', color: 0xf0c419 },
  silver: { name: 'Silver', color: 0xb9bbbe },
  bronze: { name: 'Bronze', color: 0xe07b39 },
};

export const TIER_SHARES = { gold: 0.1, silver: 0.33 };

export function tierFor(rank, total) {
  if (!rank || !total) return 'bronze';
  if (rank === 1) return 'platinum';
  const goldMax = Math.max(3, Math.ceil(total * TIER_SHARES.gold));
  const silverMax = Math.max(10, Math.ceil(total * TIER_SHARES.silver));
  if (rank <= goldMax) return 'gold';
  if (rank <= silverMax) return 'silver';
  return 'bronze';
}

export const tierEmoji = (tier) => EMOJI[tier] ?? EMOJI.bronze;

// ---------------------------------------------------------------- display --

export const n = (value) => Number(value ?? 0).toLocaleString('en-GB');

/**
 * A PSN ID, made safe to drop into Discord markdown.
 *
 * PSN allows underscores in online IDs and Discord treats `_x_` as italic and
 * `__x__` as underline. The two collided on JFL__Leon: /rank underlines the
 * viewer's own row as `__JFL__Leon__`, Discord matched the FIRST pair, rendered
 * an underlined "JFL", and printed the remainder as "Leon__". His name came out
 * as JFLLeon__ on his own card.
 *
 * Nurse_Feel_Good had the quieter version of the same fault everywhere his name
 * appeared: `_Feel_` is a complete italic pair, so the underscores vanished and
 * the middle word went slanted.
 *
 * PSN IDs are limited to letters, digits, hyphens and underscores, so escaping
 * the underscore alone would do. The other four are here because this will
 * eventually be pointed at a game title, and a game title can contain anything.
 *
 * Hyphens are deliberately NOT escaped. A hyphen is only markdown at the start
 * of a line, never inside a word, and th3finalgamer-- must survive untouched.
 */
/**
 * The two clocks.
 *
 * ⚠️ says "this is already dead". ⏳ and 🕒 say "you have time, but not
 * forever" — and that second state is the only mark on this board that makes
 * anybody hurry. Martin: "one icon says ive got time to do this - this icon at
 * a glance people think oh ill do it".
 *
 * Never both. A dead game has no deadline worth reading, and showing a
 * countdown beside a closed door would just be cruel.
 *
 * ⏳ inside a month, 🕒 beyond it: an hourglass reads as running out, a clock
 * face reads as scheduled, and the difference between "this weekend" and "some
 * time next year" is exactly the difference between those two feelings.
 */
export function clockMark(game) {
  const state = closingState(game);
  if (state === DEAD) return ' ⚠️';
  if (state === CLOSING) return isUrgent(game.closes_at) ? ' ⏳' : ' 🕒';
  return '';
}

/** "⏳ closes in 12 days" — the whole line, or nothing at all. */
export function clockLine(game) {
  return closingState(game) === CLOSING
    ? `${isUrgent(game.closes_at) ? '⏳' : '🕒'} ${closingLabel(game.closes_at)}`
    : '';
}

export const md = (value) => String(value ?? '').replace(/([\\_*~`|])/g, '\\$1');

export const signed = (value, suffix = '') => {
  const v = Number(value ?? 0);
  if (v === 0) return `0${suffix}`;
  return `${v > 0 ? '+' : '−'}${n(Math.abs(v))}${suffix}`;
};

/**
 * Percentages are FLOORED, never rounded to nearest.
 *
 * toFixed rounds up, so 74.996% would print as 75.00% — a member reading a
 * milestone they have not reached, and later a badge that disagrees with their
 * own card. Always erring a hundredth low is the harmless direction: nobody
 * has ever complained about being under-credited by 0.01%.
 */
/* The tiny extra is because 71.21 * 100 is 7120.999, which read as 71.20. */
export const pct = (value) => `${(Math.floor(Number(value ?? 0) * 100 + 1e-6) / 100).toFixed(2)}%`;

/**
 * "-> 92% pays next", or nothing at all when there is nothing to reach.
 *
 * Completion pays in whole percentage points, so 91.42% and 91.98% bank exactly
 * the same score. Without this line that reads as the bot ignoring your
 * progress; with it, the gap between the two numbers is a target. See
 * COMPLETION_STEP in scoring.mjs for why the step exists.
 */
/**
 * @param m the member row, for `completion`, `raw_points` and `points`
 *
 * IT NAMES THE PRIZE, NOT JUST THE FINISH LINE. This said "88% is the next
 * payout" and stopped there, which tells somebody where the line is and nothing
 * about whether stepping over it is worth their evening. A member on Discord
 * put it exactly right: nobody wants to know what they get at 100%, they want
 * to know what they get NEXT.
 *
 * The gain is measured against `m.points` — the number printed directly above
 * it on the same card — so the two can be added up by eye and cannot disagree.
 * Computing the baseline instead would be a second opinion about a figure the
 * card has already stated.
 *
 * NOTHING NEW IS STORED OR FETCHED. `raw_points` is the rarity-weighted total
 * the bot already keeps, and applyCompletion() is the same function that priced
 * the score in the first place, so this is a projection made by the scorer
 * rather than an estimate made by a card.
 */
export const nextPayout = (m) => {
  const c = Number(m?.completion ?? 0);
  const next = nextCompletionStep(c);
  if (next == null) return '';
  // Already exactly on a step: the number they can see IS what they are paid,
  // and pointing at the next one would just nag.
  if (Math.abs(c - Math.floor(c)) < 0.005) return '';

  const raw = Number(m?.raw_points) || 0;
  const now = Number(m?.points) || 0;
  const gain = raw > 0 ? applyCompletion(raw, next, boostWithin(raw, now, c)) - now : 0;

  // Its own line. Discord only renders "-#" as small text at the START of a
  // line — inline it prints the two characters literally.
  //
  // A gain of zero or less means raw_points has not been written yet, or the
  // stored score already reflects the higher step. Either way the honest thing
  // is the old line: point at the milestone and promise nothing.
  return gain > 0
    ? `\n-# ${next}% is the next payout - **+${n(gain)}** points`
    : `\n-# ${next}% is the next payout`;
};

export const ordinal = (v) => {
  const i = Number(v);
  const mod100 = i % 100;
  if (mod100 >= 11 && mod100 <= 13) return `${i}th`;
  return `${i}${['th', 'st', 'nd', 'rd'][i % 10] || 'th'}`;
};

/** Movement since the member's last update. Empty when they haven't moved. */
export function trend(rank, prevRank) {
  if (!rank || !prevRank || rank === prevRank) return '';
  return rank < prevRank
    ? ` ${EMOJI.up}${prevRank - rank}`
    : ` ${EMOJI.down}${rank - prevRank}`;
}

/**
 * "4,812 behind RabbitSquared" — the single most useful line on a card.
 *
 * A position tells someone where they are. A gap tells them what to do about
 * it. At a hundred members almost nobody is chasing first place, but everybody
 * has one person just above them, and that is the one they will actually go
 * after.
 */
export function chaseLine(member, above) {
  if (!above) return '';
  const gap = Number(above.points ?? 0) - Number(member.points ?? 0);
  if (gap <= 0) return '';
  return `${EMOJI.up} **${n(gap)}** behind ${md(above.psn_online_id)}`;
}

/**
 * How long ago a member's data was refreshed.
 *
 * With a hundred members half the board is stale at any moment. Saying so
 * quietly is more honest than presenting month-old figures as current, and it
 * nudges people to run /update without anyone having to nag them.
 */
export function lastSeen(timestamp, now = Date.now()) {
  if (!timestamp) return '';
  const mins = Math.floor((now - Number(timestamp)) / 60000);
  if (mins < 2) return 'updated just now';
  if (mins < 60) return `updated ${mins} minutes ago`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return `updated ${hours} hour${hours === 1 ? '' : 's'} ago`;
  const days = Math.floor(hours / 24);
  if (days < 30) return `updated ${days} day${days === 1 ? '' : 's'} ago`;
  const months = Math.floor(days / 30);
  return `updated ${months} month${months === 1 ? '' : 's'} ago`;
}

/**
 * A member's rarest owned trophy. NOT currently shown anywhere — deliberately.
 *
 * The card was getting cluttered, and the line reads poorly today because the
 * one-call-per-game scan doesn't return trophy NAMES, only rarity, so it can
 * name the game and nothing more.
 *
 * The scan still records rarest_name / rarest_rate / rarest_game on every
 * update, which costs one query and keeps the door open: if this ever becomes
 * a feature — a profile view, a weekly digest, a "rarest on the server" board —
 * the data is already there with months of history behind it instead of
 * starting from zero.
 */
export function rarestLine(m) {
  if (!m.rarest_name || !(Number(m.rarest_rate) > 0)) return '';
  return `◆ ${m.rarest_name} · ${Number(m.rarest_rate).toFixed(2)}%`;
}

/**
 * Regional indicator flag from a two-letter country code. 'GB' becomes 🇬🇧 by
 * shifting each letter into the Unicode regional-indicator block.
 */
export function flag(countryCode) {
  const cc = String(countryCode ?? '').trim().toUpperCase();
  if (!/^[A-Z]{2}$/.test(cc)) return '';
  return String.fromCodePoint(
    ...[...cc].map((ch) => 0x1f1e6 + ch.charCodeAt(0) - 65),
  );
}

export const trophyLine = (m) =>
  `${EMOJI.platinum} **${n(m.platinum)}**  ${EMOJI.gold} **${n(m.gold)}**  ` +
  `${EMOJI.silver} **${n(m.silver)}**  ${EMOJI.bronze} **${n(m.bronze)}**`;

/**
 * One leaderboard entry — the card from the old bot, natively drawn.
 *
 * @param {object} opts.above    the member one rank higher, for the chase line
 * @param {boolean} opts.showTier  print the tier name. Off on the leaderboard,
 *   where the accent colour already says it and the label is pure noise; on
 *   for /rank, which has room and where somebody might genuinely be checking.
 */
/**
 * The supporter star, for Discord.
 *
 * A PLAIN UNICODE STAR, not one of the metal emoji above, and that is the whole
 * point. Those four are TROPHY emoji: putting the gold one beside a name would
 * say "gold trophies", not "gold supporter", right next to a card that is
 * already covered in trophy counts. One star for every tier, and the footer
 * line says which tier in words — where there is room to be unambiguous.
 *
 * COSMETIC. It changes nothing about the card's numbers or the member's rank.
 */
export const supporterMark = (months) => (supporterTier(months) ? ' \u2b50' : '');

export function memberCard(m, { total = 0, highlight = false, above = null, showTier = false } = {}) {
  const tier = tierFor(m.rank, total);
  const { name: tierName, color } = TIERS[tier];

  const country = flag(m.country);
  const who = highlight ? `__${md(m.psn_online_id)}__` : md(m.psn_online_id);
  const position = `${ordinal(m.rank)}${trend(m.rank, m.prev_rank)}`;

  // Folded into the third block on purpose — see the note below.
  const footer = [
    chaseLine(m, above),
    lastSeen(m.last_update_at),
    showTier ? `${tierEmoji(tier)} ${tierName} tier` : '',
    // Named in words here, where there is room, because the star alone cannot
    // say which tier and guessing from a yellow glyph is not reading.
    supporterTier(m.supporter_months) ? `\u2b50 ${supporterLabel(m.supporter_months)}` : '',
  ]
    .filter(Boolean)
    .map((line) => `-# ${line}`)
    .join('\n');

  return container(
    [
      // EXACTLY THREE text blocks. A Section accepts 1-3 components and Discord
      // rejects the entire message if you send a fourth — which surfaces to the
      // member as "Kraken didn't respond in time", with no clue as to why.
      // Anything extra has to be folded into one of these three, not appended.
      section(
        [
          `### ${position} · ${country ? `${country} ` : ''}${who}${supporterMark(
            m.supporter_months,
          )}`,
          trophyLine(m),
          `**Completion** ${pct(m.completion)}\n**Points** ${n(m.points)}` +
            nextPayout(m) +
            (footer ? `\n${footer}` : ''),
        ],
        thumbnail(m.avatar_url || FALLBACK_AVATAR, m.psn_online_id),
      ),
      row(button('View profile', `profile:${m.discord_id}`)),
    ],
    color,
  );
}

/**
 * /rank as the picture from their page, and the race either side of them in words.
 *
 * ONLY WHILE IT IS TRUE. The jobs draw the picture, and its stamp starts with the rank and
 * points on it. Somebody else's update can move either one, so when they stop matching this
 * gives back null and the ordinary cards say it until the picture is drawn again.
 */
export function rankPicture(m, { total = 0, above = null, below = null, stamp = null } = {}) {
  if (!m?.rank || !String(stamp ?? '').startsWith(`${m.rank}-${m.points}-`)) return null;
  const lead = below ? Number(m.points) - Number(below.points) : 0;
  const lines = [
    `**${ordinal(m.rank)} of ${n(total)}**${trend(m.rank, m.prev_rank)}`,
    chaseLine(m, above),
    lead > 0 ? `**${n(lead)}** ahead of ${md(below.psn_online_id)}` : '',
  ].filter(Boolean);
  const seen = lastSeen(m.last_update_at);
  return [
    picture(
      `https://platinumintel.co.uk/card/hunter/${encodeURIComponent(m.psn_online_id)}.jpg?v=${encodeURIComponent(stamp)}`,
      `${m.psn_online_id}, ${ordinal(m.rank)} of ${n(total)} with ${n(m.points)} points`,
    ),
    text(`${lines.join('\n')}${nextPayout(m)}\n-# ${pct(m.completion)} complete${seen ? ` · ${seen}` : ''}`),
  ];
}

/** Their own row on the website's leaderboard, lit up, with everybody near them around it. */
export const nearButton = (name, label = "Who's near me") =>
  linkButton(label, `https://platinumintel.co.uk/leaderboard?find=${encodeURIComponent(name)}`);

/** View profile as a picture, while it still agrees with the board. See rankPicture(). */
export function profilePicture(m, { total = 0, stamp = null } = {}) {
  if (!m?.rank || !String(stamp ?? '').startsWith(`${m.rank}-${m.points}-`)) return null;
  return picture(
    `https://platinumintel.co.uk/card/profile/${encodeURIComponent(m.psn_online_id)}.jpg?v=${encodeURIComponent(stamp)}`,
    `${m.psn_online_id}, ${ordinal(m.rank)} of ${n(total)} with ${n(m.points)} points. ${n(m.platinum)} platinums, ` +
      `${pct(m.completion)} complete, ${n(m.completed)} of ${n(m.projects)} games finished` +
      (m.rarest_name ? `. Rarest trophy ${m.rarest_name}, ${pct(m.rarest_rate)}` : ''),
  );
}

/** The strip at the top of a private /update reply while it waits: now, first or queue. */
export const waitingPicture = (kind, words) => picture(`https://platinumintel.co.uk/wait-${kind}.jpg`, words);

/**
 * The leaderboard as a MONOSPACE TABLE rather than a stack of cards.
 *
 * Not a style choice — a hard constraint. Discord allows 40 components in a
 * message and counts nested ones, and a member card is 8 (container, section,
 * three text blocks, thumbnail, button row, button). So five cards is 45 and
 * Discord rejects the entire message, which reaches the member as the
 * spectacularly unhelpful "Kraken didn't respond in time".
 *
 * This board broke the day a fifth member registered. A table is ONE component
 * however many people are on it, so it cannot break this way at any size.
 *
 * Cards are still right for /rank — three of them is 29 components, and when
 * you are looking at yourself and the two people either side you want the
 * avatars and the detail.
 *
 * Rendered inside a code block so the columns line up on every device. That
 * also means no custom emoji and no bold — code blocks render neither — hence
 * plain ▲▼ for movement and a » marker for "this is you".
 */
export function boardBlocks(
  members,
  { viewerId = null, total = 0, startRank = 1 } = {},
) {
  const size = total || members.length;
  const groups = [];
  for (const [i, m] of members.entries()) {
    const rank = m.rank ?? startRank + i;
    const tier = tierFor(rank, size);
    if (!groups.length || groups[groups.length - 1].tier !== tier) {
      groups.push({ tier, rows: [] });
    }
    groups[groups.length - 1].rows.push({ ...m, rank });
  }

  return groups.map(({ tier, rows }) => {
    const { name, color } = TIERS[tier];
    const lines = rows.map((m) => {
      // The count is separated from the name and glued to the arrow. Without
      // the gap `▼1 N7_Maxxi` reads as though the 1 belongs to the name.
      const move =
        !m.prev_rank || m.prev_rank === m.rank
          ? ''
          : m.rank < m.prev_rank
            ? `${EMOJI.up}\`${m.prev_rank - m.rank}\` `
            : `${EMOJI.down}\`${m.rank - m.prev_rank}\` `;
      const who =
        m.discord_id && m.discord_id === viewerId
          ? `__${md(m.psn_online_id)}__`
          : md(m.psn_online_id);
      return `\`${String(m.rank).padStart(3)}\` ${move}**${who}** - ${n(m.points)} pts · ${pct(m.completion)}`;
    });
    return container(
      [text(`${tierEmoji(tier)} **${name}**`), text(lines.join('\n'))],
      color,
    );
  });
}

/**
 * A rivals board: you, and the handful of people you are actually racing.
 *
 * NOT boardBlocks(). That one groups by tier, which is right for a slice of the
 * real leaderboard where neighbours share a tier — and wrong here, where five
 * scattered ranks would produce five one-row containers with a heading each.
 *
 * THE GAP IS THE POINT, not the position. A rank tells you where somebody is; a
 * number tells you what to do about it. "62,000 ahead" is a target, "12th" is
 * trivia — which is the same reasoning as the chase line on /rank, applied to
 * everybody you have chosen to watch.
 *
 * Sorted by rank rather than by gap, so the list does not reshuffle every time
 * somebody plays and you lose track of where people sit.
 */
export function rivalBlocks(me, rivals, total = 0) {
  const rows = [...rivals, me]
    .filter((m) => m && m.rank)
    .sort((a, b) => a.rank - b.rank);

  const mine = Number(me?.points) || 0;
  const lines = rows.map((m) => {
    const isMe = m.psn_account_id === me?.psn_account_id;
    const gap = (Number(m.points) || 0) - mine;
    const tail = isMe
      ? '**you**'
      : gap > 0
        ? `${EMOJI.up} **${n(gap)}** ahead`
        : gap < 0
          ? `${EMOJI.down} **${n(-gap)}** behind`
          : 'level with you';
    const who = isMe ? `__${md(m.psn_online_id)}__` : md(m.psn_online_id);
    return `\`${String(m.rank).padStart(3)}\` **${who}** - ${n(m.points)} pts · ${tail}`;
  });

  const tier = TIERS[tierFor(me?.rank ?? 1, total || rows.length)];
  return [container([text(lines.join('\n'))], tier.color)];
}

/**
 * How many members go in one Discord message.
 *
 * Bounded by two ceilings: 40 components per message, and 4,000 characters
 * across every text block. The component side is generous here — a tier is
 * three components however many people are in it — so characters bind first,
 * and a rich row runs about 80 once the custom emoji ids are counted (an emoji
 * is thirty characters of markup for one small picture).
 */
export const BOARD_CHUNK = 25;

/** Split members into message-sized chunks, preserving rank order. */
export function chunkBoard(members, size = BOARD_CHUNK) {
  const out = [];
  for (let i = 0; i < members.length; i += size) out.push(members.slice(i, i + size));
  return out;
}

/** Characters a set of blocks will cost, for checking against the 4,000 limit. */
export function blockChars(blocks) {
  let chars = 0;
  const walk = (x) => {
    if (Array.isArray(x)) return x.forEach(walk);
    if (x && typeof x === 'object') {
      if (x.type === T.TEXT_DISPLAY && x.content) chars += x.content.length;
      Object.values(x).forEach(walk);
    }
  };
  walk(blocks);
  return chars;
}



/**
 * What goes under the picture of an update: WHY the number moved, and the buttons.
 *
 * The same causes updateCard() explains, in a sentence each, because the figures are
 * already in the picture. Words and not part of it, since at that size nobody could read
 * them on a phone and "nothing was taken away" is the line that has to be read.
 *
 * The rules are updateCard()'s: name both causes of drift and claim neither, name the DLC
 * when it was DLC, and never say "you earned nothing" to somebody who earned something.
 */
export function updateNotes({
  member, updateNo, before = {}, after = {}, delta = {}, gamesChanged, repaired = 0, grew = [], since = null,
}) {
  const lines = [];
  const backlog = delta.backlog ?? 0;
  const drift = delta.drift ?? 0;
  const got = ['platinum', 'gold', 'silver', 'bronze'].reduce((t, k) => t + ((after[k] ?? 0) - (before[k] ?? 0)), 0);
  const moved = `${pct(before.completion)} → ${pct(after.completion)}`;

  if (backlog > 0) {
    lines.push(`**Backlog payout: ${signed(backlog)}.** Your completion went ${moved}, so every game you own pays a bit more.`);
  } else if (backlog < 0) {
    const names = (grew ?? []).filter((g) => g?.title);
    const more = names.length > 2 ? ` and ${n(names.length - 2)} more` : '';
    lines.push(
      `**Completion dipped ${moved} (${signed(backlog)}).** ` +
        (names.length
          ? `${names.slice(0, 2).map((g) => md(g.title)).join(more ? ', ' : ' and ')}${more} got new DLC trophies. Earn them and you get this back.`
          : 'Starting a game adds trophies you have not earned yet. Finish it and you get this back.'),
    );
  }

  if (drift && !delta.earned) {
    const why = got > 0 ? `What you earned is too common to score. ` : '';
    lines.push(
      drift > 0
        ? `**Rarity: ${signed(drift)}.** ${why}Trophies you already had went up in value, here or across PlayStation.`
        : `**Rarity: ${signed(drift)}.** ${why}Trophies you already had got more common, here or across PlayStation. Nothing was taken away.`,
    );
  } else if (delta.net < 0 && drift < 0 && backlog >= 0) {
    lines.push(
      `**Why the drop?** You earned ${signed(delta.earned)}, but trophies you already had got more common, ` +
        `here or across PlayStation (${signed(drift)}). Nothing was taken away.`,
    );
  } else if (delta.earned && drift) {
    lines.push(`-# ${signed(delta.earned)} from new trophies, ${signed(drift)} from rarity shifting.`);
  }

  if (repaired > 0) {
    lines.push(
      `**${n(repaired)} game${repaired === 1 ? '' : 's'} repaired.** ${repaired === 1 ? 'It was' : 'They were'} ` +
        'missing rarity from an interrupted scan and scoring nothing, so part of this is points you were already owed.',
    );
  }
  lines.push(`-# Update No. ${updateNo} · ${since ? `everything since your last one, ${ago(since)}` : 'your first one'}`);

  return [text(lines.join('\n')), updateButtons(member, updateNo, gamesChanged)];
}

/**
 * Only offer the changelog when there IS one. A button that opens an apology is worse
 * than no button.
 */
const updateButtons = (member, updateNo, gamesChanged) =>
  row(
    ...(gamesChanged > 0 ? [button('View changelog', `changelog:${updateNo}`)] : []),
    button('My rank', `rank:${member.discord_id}`),
  );

/** The `/update` result — same shape as the old embed, plus the explanation. */
export function updateCard({
  member, updateNo, before, after, delta, gamesChanged, durationSeconds, repaired = 0,
  grew = [], since = null,
}) {
  const gained = [
    after.platinum - before.platinum && `${EMOJI.platinum} ${signed(after.platinum - before.platinum)}`,
    after.gold - before.gold && `${EMOJI.gold} ${signed(after.gold - before.gold)}`,
    after.silver - before.silver && `${EMOJI.silver} ${signed(after.silver - before.silver)}`,
    after.bronze - before.bronze && `${EMOJI.bronze} ${signed(after.bronze - before.bronze)}`,
  ].filter(Boolean);

  const lines = [`## Update No. ${updateNo}`];
  if (gained.length) lines.push(gained.join('   '));
  lines.push(
    [
      `**New projects:** ${signed(after.projects - before.projects)}`,
      `**Completed:** ${signed(after.completed - before.completed)}`,
      `**Completion:** ${signed(after.completion - before.completion, '%')}`,
      `**Points:** ${signed(delta.net)}`,
    ].join('\n'),
  );

  // The backlog payout gets its own callout, and it is the most important line
  // on this card. These points arrive attached to games the member did not
  // touch this session — their whole library re-priced because their completion
  // moved — so without a name for it the number reads as the bot making things
  // up. Named, it is the exact moment the system teaches itself: finish old
  // games, get paid on everything.
  const backlog = delta.backlog ?? 0;
  if (backlog > 0) {
    lines.push(
      `> ### ${EMOJI.up} Backlog payout: ${signed(backlog)}\n` +
        `> Your completion went ${pct(before.completion)} → ${pct(after.completion)}, ` +
        `so **every game you own** just re-priced. Most of this is points for ` +
        `old games you didn't touch today.`,
    );
  } else if (backlog < 0) {
    /**
     * A DIP HAS TWO CAUSES AND THEY ARE NOT THE SAME STORY.
     *
     * Starting a game is the member's own doing. A DLC landing in a game they
     * already own is not: Sony adds trophies, those trophies join the
     * denominator, and a library re-prices down for somebody who did nothing.
     * PrimalxFear read the old wording -- which only knew about starting games
     * -- and filed it as points being taken away, because as far as he was
     * concerned it was.
     *
     * Naming the game is the whole fix. The arithmetic was never in question.
     */
    const names = (grew ?? []).filter((g) => g?.title);
    const rest = names.length > 2 ? ` and ${n(names.length - 2)} more` : '';
    const listed = names.slice(0, 2).map((g) => md(g.title)).join(rest ? ', ' : ' and ');
    const added = names.reduce((sum, g) => sum + (Number(g.added) || 0), 0);

    lines.push(
      names.length
        ? `> **Completion dipped ${pct(before.completion)} → ${pct(after.completion)}** ` +
          `(${signed(backlog)}). ${listed}${rest} gained ` +
          `${added > 0 ? `**${n(added)}** new ` : 'new '}` +
          `${added === 1 ? 'trophy' : 'trophies'}. That is new DLC rather than ` +
          `anything you did, and DLC counts towards your completion like every ` +
          `other trophy. Earn them and you get this back with interest.`
        : `> **Completion dipped ${pct(before.completion)} → ${pct(after.completion)}** ` +
          `(${signed(backlog)}). Starting a game adds trophies you haven't earned yet, ` +
          `so your share of everything drops a little. Finish it and you get this back ` +
          `with interest.`,
    );
  }

  // NOTHING EARNED, BUT THE NUMBER MOVED. It needs its own branch because both
  // of the cases below assume the member earned something this session, and the
  // entire point of local rarity is that your score moves when you weren't
  // playing at all.
  //
  // DRIFT IS TWO THINGS AND THIS USED TO NAME ONLY ONE. The copy said "other
  // members picked up games you own", which is local rarity. But `drift` is a
  // RESIDUAL in explainDelta(): rawAfter - rawBefore - earnedRaw. It catches
  // worldwide rarity moving too, which is the whole PlayStation population and
  // has nothing to do with this server.
  //
  // MRTheChez's update 3669 lost 2,428 points and matched a worldwide rarity
  // refresh on Clue Trophies to the second. The card would have told him his
  // mates had finished his games. They had not.
  //
  // The nightly rarity sweep makes this sharper, not softer: worldwide
  // refreshes go from roughly monthly to nightly, so a confident guess at the
  // cause is now wrong far more often. Until the two are recorded separately
  // the honest move is to name both and claim neither.
  //
  // No threshold. Martin's call, and it is the right one — a board that only
  // speaks up above some floor teaches people the small moves aren't real, and
  // small moves compounding is exactly what an economy is. If it was three
  // points, it says three points.
  if (delta.drift && !delta.earned) {
    // TWO VERY DIFFERENT PEOPLE END UP HERE, and the first version of this told
    // them both the same thing.
    //
    // JFL__Leon earned a bronze on Sea of Thieves, gained 1,587 points, and was
    // told "you earned nothing this session". He had earned something — it just
    // scored zero, because more than half of PlayStation has that trophy. Every
    // word of the card was arithmetically true and the sentence was a lie about
    // his evening.
    //
    // So: check whether any trophy actually landed, and if one did, say why it
    // paid nothing rather than pretending it did not happen.
    const earnedTrophies =
      after.platinum - before.platinum +
      (after.gold - before.gold) +
      (after.silver - before.silver) +
      (after.bronze - before.bronze);
    const those = earnedTrophies === 1 ? 'The trophy you earned is' : `Your ${n(earnedTrophies)} trophies are`;
    const zeroPaid =
      `${those} common enough to score nothing. More than half of PlayStation ` +
      `already ${earnedTrophies === 1 ? 'has it' : 'has them'}, so ${earnedTrophies === 1 ? 'it pays' : 'they pay'} zero. `;

    lines.push(
      delta.drift > 0
        ? `> ### ${EMOJI.up} Rarity drift: ${signed(delta.drift)}\n> ` +
            (earnedTrophies > 0
              ? `${zeroPaid}These points came from trophies you already had going up in ` +
                'value: either people here picked up games you own, or they got rarer ' +
                'across PlayStation as a whole.'
              : 'You earned nothing this session and gained anyway. Trophies you ' +
                'already had went up in value, either because people here picked up ' +
                'games you own or because they got rarer across PlayStation as a whole.')
        : `> **Rarity drift: ${signed(delta.drift)}**\n> ` +
            (earnedTrophies > 0
              ? `${zeroPaid}The move is trophies you already had getting more common, ` +
                'either here as people finish games you own, or across PlayStation as a ' +
                'whole. Nothing was taken away.'
              : "You earned nothing this session and the number still moved. That's " +
                'trophies you already had getting more common, either here as people ' +
                'finish games you own, or across PlayStation as a whole. Nothing was ' +
                'taken away.'),
    );
  } else if (delta.net < 0 && delta.drift < 0 && backlog >= 0) {
    lines.push(
      `> **Why the drop?** You earned ${signed(delta.earned)} points from new trophies, ` +
        `but trophies you already had have become more common, either here or across ` +
        `PlayStation as a whole (${signed(delta.drift)}). Nothing was taken away.`,
    );
  } else if (delta.earned && delta.drift) {
    // Even on a good update, showing the split teaches people what the number
    // means while they're pleased with it — which is a far better time to
    // learn it than the first time it goes backwards.
    lines.push(
      `-# ${signed(delta.earned)} from new trophies, ${signed(delta.drift)} from rarity shifting.`,
    );
  }

  // A repaired game is one that had been silently scoring ZERO — progress
  // recorded, rarity never written, usually because an earlier scan died
  // partway. When the fix lands, points can jump by tens of thousands with no
  // trophies earned, and an unexplained jump like that reads as the bot
  // inventing numbers. Say it plainly instead.
  if (repaired > 0) {
    lines.push(
      `> **${n(repaired)} game${repaired === 1 ? '' : 's'} repaired.** ` +
        `${repaired === 1 ? 'It was' : 'They were'} missing rarity data from an interrupted scan ` +
        `and had been scoring nothing. ${repaired === 1 ? 'It is' : 'They are'} counted now, ` +
        `so part of this change is points you already had but weren't being given.`,
    );
  }

  /**
   * WHAT THIS CARD IS A DELTA OF, which it never used to say.
   *
   * PrimalxFear, 5 October: "i started a new game and got 10 trophies live as
   * shown on my profile Minecraft Dungeons 2. but on the update it shows 4
   * trophies with 0 started games".
   *
   * He was right about every number and the card was right too. He had run
   * /update an hour into the stream, which took seven of the ten and the new
   * project with them; this one took the last four, by which time the game was
   * not new any more. Nothing on the card said "since 12:13", so it read as a
   * statement about his evening rather than about the gap since he last looked.
   *
   * Naming the window costs nine words and answers the question before it is
   * asked - and it is a question that gets asked by a different person every
   * time somebody updates twice in a night.
   */
  const window = since ? `Everything since your last update, ${ago(since)}` : 'Your first update';

  lines.push(
    `-# ${window} · took ${formatDuration(durationSeconds)} · ` +
      `${n(gamesChanged)} game${gamesChanged === 1 ? '' : 's'} changed`,
  );

  return container(
    [
      text(lines.join('\n\n')),
      updateButtons(member, updateNo, gamesChanged),
    ],
    delta.net >= 0 ? COLOR.green : COLOR.red,
  );
}

/** `#leaderboard` movement feed. Kept deliberately brutal — that's the fun. */
export function movementLines(movements) {
  return movements
    .map((m) =>
      m.direction === 'up'
        ? `${UP} **${md(m.onlineId)}** moved to **${ordinal(m.to)}** position!`
        : `${DOWN} **${md(m.onlineId)}** fell to **${ordinal(m.to)}** position!`,
    )
    .join('\n');
}

function formatDuration(seconds) {
  if (!seconds && seconds !== 0) return 'a moment';
  if (seconds < 90) return `${seconds} seconds`;
  return `${Math.round(seconds / 60)} minutes`;
}

/**
 * How long ago, in the shortest true form. "4 days", "1h 28m", "12 minutes".
 *
 * Rougher the further back it goes, because nobody needs "2 days, 3h 11m" and
 * everybody needs to see at a glance that it was this afternoon.
 */
function ago(ms) {
  const mins = Math.max(0, Math.round((Date.now() - Number(ms)) / 60000));
  if (mins < 2) return 'a moment ago';
  if (mins < 60) return `${mins} minutes ago`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) {
    const rest = mins % 60;
    return rest ? `${hours}h ${rest}m ago` : `${hours} hour${hours === 1 ? '' : 's'} ago`;
  }
  const days = Math.round(hours / 24);
  return `${days} day${days === 1 ? '' : 's'} ago`;
}

export const FALLBACK_AVATAR = 'https://cdn.discordapp.com/embed/avatars/0.png';

// -------------------------------------------------------------- digest -----

/**
 * The week, in one card.
 *
 * Most of a sixty-person server never runs a command in a given week. Every
 * other thing Kraken posts is triggered by somebody doing something; this is
 * the one that reaches the people who did not. That is the whole argument for
 * it, and it is why it goes in #updates rather than #leaderboard — the board
 * rewrites itself in place and a digest underneath it would be lost.
 *
 * Lines are DROPPED rather than shown empty. A quiet week with "Biggest
 * climber: nobody" reads as a broken bot; the same week with three lines reads
 * as a quiet week. Only the header is unconditional.
 *
 * "Crossed a point" was cut on Martin's call — with sixty-odd members it would
 * have been half the card and nobody would read the rest.
 */
export function digestBlocks(d) {
  const lines = [];
  const add = (label, value) => value && lines.push(`**${label}** ${value}`);

  /**
   * "7th → 4th" whenever the two ranks differ, which is nearly always, because
   * an arrow between two places is the most readable form of this there is.
   *
   * THE EXCEPTION IS REAL AND WOULD OTHERWISE PRINT "3rd → 3rd". Movement is
   * measured against the members who were here both weeks (see digest.mjs), so
   * somebody can genuinely overtake a rival in the same week a newcomer lands
   * above them both and come out on the same board rank they started on. They
   * moved; the ruler moved with them. The words say what the arrow cannot.
   */
  const movement = (m) =>
    m.from === m.to
      ? `${m.moved > 0 ? 'up' : 'down'} ${Math.abs(m.moved)} place${
          Math.abs(m.moved) === 1 ? '' : 's'
        } to ${ordinal(m.to)}`
      : `${ordinal(m.from)} → ${ordinal(m.to)}`;

  if (d.climber) {
    add(
      'Biggest climber',
      `**${md(d.climber.onlineId)}** - ${movement(d.climber)}` +
        (d.climber.points ? `, ${signed(d.climber.points)}` : '') +
        (d.climber.topEarner ? ', the most anyone earned' : ''),
    );
  }
  if (d.faller) {
    add('Biggest fall', `**${md(d.faller.onlineId)}** - ${movement(d.faller)}`);
  }
  // After the pair, not between them: a climb and a fall are one event.
  if (d.earner) {
    add('Biggest earner', `**${md(d.earner.onlineId)}** - ${signed(d.earner.points)} points`);
  }
  if (d.rarestPlat) {
    add(
      'Rarest platinum',
      `**${md(d.rarestPlat.title)}** at ${pct(d.rarestPlat.rate)} - ${md(d.rarestPlat.onlineId)}`,
    );
  }
  if (d.toughest) {
    add(
      'Biggest finish',
      `**${md(d.toughest.title)}** - ${n(d.toughest.points)} points, ${md(d.toughest.onlineId)}`,
    );
  }
  if (d.contested) {
    add(
      'Most contested',
      `**${d.contested.title}** - ${n(d.contested.stuck)} of us still in it`,
    );
  }
  if (d.completed > 0) {
    add('Finished', `**${n(d.completed)}** game${d.completed === 1 ? '' : 's'} taken to 100%`);
  }
  if (d.points > 0) {
    add('Earned', `**${signed(d.points)}** points between ${n(d.members)} of us`);
  }
  if (d.joined > 0) {
    add('New faces', `**${n(d.joined)}** joined this week`);
  }

  return container(
    [
      text(`## 📅 The week on Platinum Intel\n-# ${d.range}`),
      separator(),
      text(
        lines.length
          ? lines.join('\n')
          : 'Nobody scanned anything. The board is exactly where you left it.',
      ),
      separator(),
      text('-# Posted every Monday, once the refresh has been round everybody.'),
    ],
    COLOR.blurple,
  );
}

// ----------------------------------------------------------- contested -----

/** What goes under the #contested picture: the one thing on it that needs saying. */
export const contestedNotes = () => [
  text('-# \u00d7 is how much more the platinum pays while we are stuck on it. Updated every night.'),
  row(linkButton('See them all', 'https://platinumintel.co.uk/contested')),
];

/** Under the #leaderboard pictures. Discord turns the time into the reader's own. */
export const boardNotes = (now = Date.now()) => [
  text(`-# Updated <t:${Math.floor(now / 1000)}:R>`),
  row(
    linkButton('Find yourself', 'https://platinumintel.co.uk/leaderboard'),
    linkButton('PS5', 'https://platinumintel.co.uk/leaderboard/ps5'),
    linkButton('PS4', 'https://platinumintel.co.uk/leaderboard/ps4'),
    linkButton('PS3', 'https://platinumintel.co.uk/leaderboard/ps3'),
  ),
];

/** Under the picture of the week. */
export const weekNotes = () => [
  row(
    linkButton('Leaderboard', 'https://platinumintel.co.uk/leaderboard'),
    linkButton('Contested', 'https://platinumintel.co.uk/contested'),
  ),
];

/**
 * The games the server is collectively stuck on, and what they are paying.
 *
 * This exists because layer two was a rule people were TOLD about rather than
 * anything they could look at. The multiplier moved, the points moved, and the
 * only evidence was a line on an update card after the fact. A standing board
 * turns the best mechanic in the system into somewhere to go.
 *
 * The multiplier shown is the PLATINUM's, and that is the honest choice rather
 * than the convenient one. Local rarity is per trophy, so a game has no single
 * multiplier — but "we are all stuck on this" means the plat, and the plat's
 * figure is a real number the scoring uses rather than an average invented for
 * display. Games with no platinum are left off: there is nothing to be stuck on.
 *
 * @param {Array} rows - {title, local_started, platted_here, multiplier, unobtainable}
 */
export function contestedBlocks(rows, { standing = true } = {}) {
  if (!rows?.length) {
    return container(
      [
        text(
          '## 🔥 Contested right now\n\nNothing is contested. Every game somebody here owns, ' +
            'somebody here has already platted.\n\n-# Start something hard and this fills up.',
        ),
      ],
      COLOR.grey,
    );
  }

  const lines = rows.map((g, i) => {
    const stuck = Math.max(0, Number(g.local_started ?? 0) - Number(g.platted_here ?? 0));
    return (
      `\`${String(i + 1).padStart(2)}\` **${md(g.title)}**${clockMark(g)} - ` +
      `**×${Number(g.multiplier ?? 1).toFixed(2)}**\n` +
      `-# ${n(g.local_started)} own it · ${n(g.platted_here)} platted · ` +
      `**${n(stuck)}** still in it`
    );
  });

  return container(
    [
      text(
        '## 🔥 Contested right now\n' +
          '-# Games we are still stuck on. Every trophy in them pays more until the last of ' +
          'us finishes.',
      ),
      separator(),
      text(lines.join('\n')),
      separator(),
      text(
        '-# Pick one up and it gets **cheaper for everyone else** the moment you finish it. ' +
          (standing
            ? 'Rewritten every night.'
            : 'Run `/game` on any of them for the full breakdown.'),
      ),
    ],
    COLOR.orange,
  );
}

// ------------------------------------------------- new projects / completed --

/**
 * The card that goes in #new-projects and #completed.
 *
 * Martin: "when some one starts a new project announce it there with a little
 * card about the game maybe? saying how many trophies how many people have done
 * the game, started the game, completed it, how many points its worth, and if
 * you have already started it your info."
 *
 * ONE MESSAGE PER UPDATE, not one per game, and that is the whole design.
 * Martin asked for every new game to be announced — no shovelware filter, no
 * size threshold — which is the right call for a channel whose job is to show
 * what the server is playing. But somebody syncing a weekend of play can bring
 * back thirty new games at once, and thirty separate posts is not a feed, it is
 * a flood that buries the one interesting game in it.
 *
 * So: one game gets the full card, thumbnail and all, because a single new
 * project IS the event. Several get a header and a line each, ordered by what
 * they are worth so any truncation drops the shovelware rather than the
 * Bloodborne. Every game is still named either way.
 *
 * @param {object}  member
 * @param {'new'|'completed'} kind
 * @param {Array}   games - enriched rows, most valuable first
 */
/**
 * A DLC pack, or a base game, finished.
 *
 * SEPARATE FROM projectBlocks ON PURPOSE. That card is about a whole title and
 * carries the title's stats: trophy count, what it pays, what is left in it. A
 * pack is a slice of a title, and every one of those figures would be either
 * wrong or about the wrong thing. What this says instead is the only thing that
 * matters: which pack, in which game, and how big it was.
 *
 * ITS OWN ICON, NOT THE TICK. A green tick already means "100%'d the whole
 * game" in this channel and it has meant that for months. Reusing it for a pack
 * would quietly devalue every tick that came before.
 */
export function groupBlocks(member, items) {
  if (!items?.length) return null;

  const line = (g) =>
    g.base
      ? `## 🧩 ${md(member.psn_online_id)} finished the base game of ${md(g.title)}`
      : `## 🧩 ${md(member.psn_online_id)} finished ${md(g.name)}`;

  /**
   * THE GAME, THEN THE SIZE. The pack's name is already in the heading directly
   * above and printing it twice reads like a stutter -- which is exactly what
   * the first version did: "finished Vessel of Hatred / Diablo IV · Vessel of
   * Hatred · 8 trophies".
   */
  const sub = (g) =>
    `-# ${md(g.title)} · ${n(g.size)} ${g.size === 1 ? 'trophy' : 'trophies'}` +
    (g.remaining ? ` · ${n(g.remaining)} more to go` : '');

  if (items.length === 1) {
    const g = items[0];
    return container(
      [section([line(g), sub(g)], thumbnail(g.icon_url || FALLBACK_AVATAR, g.name || g.title))],
      COLOR.blurple,
    );
  }

  /**
   * Somebody clearing several packs in one session is almost always clearing
   * them in ONE game, so say which. "finished 3 of them" is a heading that
   * assumes the reader saw something that is not there.
   */
  const titles = [...new Set(items.map((g) => g.title))];

  /**
   * COUNT WHAT IS ACTUALLY THERE. The heading used to call everything across
   * several games "DLC packs", so Shamansoull finishing the base games of Black
   * Flag and Enter the Gungeon was announced as "finished 2 DLC packs" over two
   * rows that each said "Base game". JFL_Leon: *"2 base games but says its dlc
   * packs"*. The rows were right and the heading contradicted them, so the
   * heading now counts the two kinds separately and names only what is there.
   */
  const bases = items.filter((g) => g.base).length;
  const packs = items.length - bases;
  const plural = (k, one, many) => `${n(k)} ${k === 1 ? one : many}`;
  const what = [
    bases ? plural(bases, 'base game', 'base games') : '',
    packs ? plural(packs, 'DLC pack', 'DLC packs') : '',
  ].filter(Boolean).join(' and ');

  const heading =
    titles.length === 1
      ? `## 🧩 ${md(member.psn_online_id)} finished ${n(items.length)} parts of ${md(titles[0])}`
      : `## 🧩 ${md(member.psn_online_id)} finished ${what}`;

  return container(
    [
      text(heading),
      // The game is in the heading when they all share one, so the rows do not
      // repeat it. Same stutter the single card had.
      // Across several games, a base game row leads with the GAME, because
      // "Base game" in bold is the least informative thing on the line.
      ...items.map((g) => {
        const size = `${n(g.size)} ${g.size === 1 ? 'trophy' : 'trophies'}`;
        if (titles.length === 1) {
          return text(`**${g.base ? 'Base game' : md(g.name)}**\n-# ${size}`);
        }
        return g.base
          ? text(`**${md(g.title)}**\n-# Base game · ${size}`)
          : text(`**${md(g.name)}**\n-# ${md(g.title)} · ${size}`);
      }),
    ],
    COLOR.blurple,
  );
}

/**
 * What goes under the picture of a finished or started game: only what the picture does
 * not say. The rest of the batch when there were several, and a mod's warning.
 */
export function projectNotes(member, kind, games) {
  const [g, ...others] = games;
  const started = kind === 'new';
  const out = [];
  if (g.unobtainable) {
    out.push(text(`**Some trophies here cannot be earned.** ${md(g.unobtainable_note || 'Ask a mod for the detail.')}`));
  }
  if (g.estimated) out.push(text('-# PlayStation has not published its rarity yet, so the points are an estimate.'));
  if (others.length) {
    const kept = [];
    let used = 0;
    for (const x of others) {
      const line = `**${md(x.title)}**${clockMark(x)} - ${
        started ? `${n(x.max_points)} points` : `+${n(displayBanked(x.member_points, member.completion, x.member_boost))}, ${finisherLine(x)}`
      }`;
      if (used + line.length + 1 > 3000) break;
      kept.push(line);
      used += line.length + 1;
    }
    const hidden = others.length - kept.length;
    out.push(text(`Also ${started ? 'started' : 'finished'}:\n${kept.join('\n')}${hidden > 0 ? `\n-# …and ${n(hidden)} more.` : ''}`));
  }
  out.push(row(button('Full breakdown', `gamecard:${g.np_comm_id}`)));
  return out;
}

export function projectBlocks(member, kind, games) {
  if (!games?.length) return null;
  const started = kind === 'new';
  const verb = started ? 'started' : "100%'d";
  const icon = started ? '🆕' : '✅';
  const color = started ? COLOR.blurple : COLOR.green;

  if (games.length === 1) {
    const g = games[0];
    return container(
      [
        section(
          [
            `## ${icon} ${md(member.psn_online_id)} ${verb} ${md(g.title)}`,
            `-# ${g.platform || 'PlayStation'} · ${n(g.trophy_count)} trophies` +
              (g.estimated ? ' · rarity not published by PSN, values are estimates' : ''),
            projectStats(g, started, member.completion),
          ],
          thumbnail(g.icon_url || FALLBACK_AVATAR, g.title),
        ),
        // Dying and dead are two different messages and never both. One is an
        // invitation with a deadline; the other is a closed door.
        ...(closingState(g) === CLOSING
          ? [text(
              `> ### ${isUrgent(g.closes_at) ? '⏳' : '🕒'} This one ${closingLabel(g.closes_at)}\n` +
                `> Everything in it is still earnable until then.${
                  g.unobtainable_note ? ` ${md(g.unobtainable_note)}` : ''
                }`,
            )]
          : []),
        ...(g.unobtainable
          ? [text(
              `> ### ⚠️ Some trophies here cannot be earned\n> ${
                g.unobtainable_note || 'Flagged by a mod. Ask in chat for the detail.'
              }`,
            )]
          : []),
        row(button('Full breakdown', `gamecard:${g.np_comm_id}`)),
      ],
      color,
    );
  }

  // Several at once. Built up to the character limit and stopped, same as the
  // changelog — a card Discord rejects for length shows nobody anything.
  const kept = [];
  let used = 0;
  for (const g of games) {
    const line =
      `${icon} **${md(g.title)}**${clockMark(g)} - ` +
      (started
        ? `${n(g.trophy_count)} trophies · **${n(g.max_points)}** points at 100% · ${localLine(g)}`
        : `**+${n(displayBanked(g.member_points, member.completion, g.member_boost))}** points banked · ${finisherLine(g)}`);
    if (used + line.length + 2 > 3200) break;
    kept.push(line);
    used += line.length + 2;
  }
  const hidden = games.length - kept.length;

  return container(
    [
      text(
        `## ${md(member.psn_online_id)} ${verb} ${n(games.length)} game${games.length === 1 ? '' : 's'}\n\n` +
          kept.join('\n') +
          (hidden > 0 ? `\n-# …and ${n(hidden)} more.` : ''),
      ),
    ],
    color,
  );
}

/**
 * The stats block on a single-game card.
 *
 * THE BANKED LINE IS DELIBERATELY TWO CURRENCIES, and it is the only place on
 * the board that is. Everywhere else a fraction is multiplied on both halves,
 * because half in the member's currency and half in the game's reads as a lie.
 * This card is the exception because both-halves-multiplied breaks it: a 100%'d
 * game pays every point it holds, so the fraction reads "290 of 290" whatever
 * the member's completion is, and a fraction that is always full says nothing.
 *
 * Martin read the old "335 of 335" as "you got the lot", and he had not. So the
 * top half is what the completion multiplier actually paid and the bottom half
 * is the game's full worth, with the line underneath naming the gap and what
 * closes it. Two currencies with the difference spelled out beats one currency
 * that hides it.
 */
function projectStats(g, started, completion) {
  const lines = [];
  if (started) {
    lines.push(`**Worth** ${n(g.max_points)} points at 100%`);
    lines.push(`**Your progress** ${g.progress ?? 0}% · ${n(g.earned_total ?? 0)} trophies`);
  } else {
    const worth = Number(g.max_points) || 0;
    const banked = displayBanked(g.member_points, completion, g.member_boost);
    const locked = Math.max(0, worth - banked);
    lines.push(`**Banked** ${n(banked)} of ${n(worth)} points`);
    // Only when there is a gap. displayBanked falls back to the raw figure for
    // a member whose completion has not been written yet, and "the other 0
    // unlock" under a full fraction is noise.
    if (locked > 0) {
      lines.push(`-# The other ${n(locked)} unlock as your overall completion climbs.`);
    }
    if (g.days_taken != null) {
      lines.push(`**Took** ${g.days_taken === 0 ? 'under a day' : `${n(g.days_taken)} days`}`);
    }
  }
  lines.push(`**Here** ${localLine(g)}`);
  return lines.join('\n');
}

/**
 * "6 own it · 2 have 100%'d it". The reason the channel is worth reading: it is
 * how you find out somebody else is stuck on the same thing you are.
 */
function localLine(g) {
  const owners = Number(g.local_started ?? 0);
  const done = Number(g.completed_here ?? 0);
  if (owners <= 1) return 'nobody else here owns it yet';
  return `${n(owners)} own it · ${done === 0 ? 'nobody has finished it' : `${n(done)} finished`}`;
}

/** Where this finish sits in the server's history of the game. */
function finisherLine(g) {
  const done = Number(g.completed_here ?? 0);
  if (done <= 1) return 'first here to finish it';
  return `${ordinal(done)} here to finish it`;
}
