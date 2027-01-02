/**
 * Discord interactions endpoint.
 *
 * Discord supports an HTTP interactions URL, which means slash commands do not
 * need a process running 24/7 — Discord posts here, we reply, nothing runs in
 * between. That is what makes this whole thing maintenance-free apart from the
 * PSN token.
 *
 * Anything that finishes in milliseconds is answered here from D1. /update is
 * the exception: it dispatches to GitHub Actions and gets edited in later.
 */

import { verifyKey } from './verify.mjs';
import * as db from './db.mjs';
import * as oauth from './oauth.mjs';
import { checkLive, channelId, lookupChannels } from './twitch.mjs';
import { pollMember } from './live.mjs';
import {
  message, container, text, section, thumbnail, row, button, linkButton, separator,
  memberCard, nearButton, profilePicture, waitingPicture, rivalBlocks, contestedBlocks, configureEmoji, selectMenu, COLOR, STYLE, n, pct,
  ordinal, trophyLine, rankPicture, FALLBACK_AVATAR, TIERS, tierFor, md, clockMark,
} from '../../shared/ui.mjs';
import { supporterTier } from '../../shared/supporter.mjs';
import {
  MAX_RIVALS, parseRivals, serialiseRivals, addRival, removeRival,
} from '../../shared/rivals.mjs';
import { trophyPoints, rarityBand, RARITY_BANDS, applyCompletion, boostWithin } from '../../shared/scoring.mjs';
import { gameHours, isTimed, timeBoost } from '../../shared/times.mjs';
import { faqSection, faqOptions } from '../../shared/faq.mjs';
import {
  parseClosingDate, closingLabel, closingState, isUrgent, CLOSING,
} from '../../shared/closing.mjs';
import { rankContested } from '../../shared/contested.mjs';
import {
  GOAL_KINDS, MAX_ACTIVE_GOALS, goalTitle, goalStatus, goalProblem,
  parseDeadline, currentValue, amount as goalAmount, rateAmount as goalRateAmount,
} from '../../shared/goals.mjs';
import {
  VOTE_SOURCES, MIN_OPTIONS, MAX_OPTIONS, BACKLOG_MAX, parseOptions, tally,
} from '../../shared/votes.mjs';

const TYPE = { PING: 1, COMMAND: 2, COMPONENT: 3, AUTOCOMPLETE: 4 };
const REPLY = { PONG: 1, MESSAGE: 4, DEFER: 5, UPDATE_MESSAGE: 7, AUTOCOMPLETE: 8 };

export default {
  /**
   * The five minute tick, and the only scheduled work in this Worker.
   *
   * It asks Twitch who is streaming and writes the answer. That is all it is
   * allowed to do: everything heavy still runs on a GitHub Actions runner,
   * because a Worker is capped at fifty outbound requests per invocation and a
   * scan makes hundreds. One request covers the whole board.
   *
   * NOTHING HERE MAY THROW. A cron that fails is invisible until somebody goes
   * looking, so the failure is caught, logged and swallowed. The live check is
   * a convenience; the board does not depend on it.
   */
  async scheduled(event, env, ctx) {
    /**
     * `dispatchScan` is handed in rather than imported by the live check,
     * because it lives here and this file imports that one. Same shape
     * oauth.handleCallback already uses, for the same circular-import reason.
     *
     * It is still not heavy work: a dispatch is one POST to the GitHub Actions
     * API, exactly as /update does, and the scan itself runs on a runner.
     */
    ctx.waitUntil(
      checkLive(env, { onStreamEnd: dispatchScan, onStreamStart: pollMember })
        .then((summary) => console.log(summary))
        .catch((err) => console.error('twitch check failed:', err?.message ?? err)),
    );
  },

  async fetch(request, env, ctx) {
    // Worker config arrives via the env binding, not process.env.
    configureEmoji(env);

    // Browser traffic — the "link with Discord" verification round trip. These
    // are real people in a real browser, not Discord posting an interaction, so
    // they get HTML back and none of the signature checking below applies.
    if (request.method === 'GET') {
      const path = new URL(request.url).pathname;
      if (path === '/auth/psn') return oauth.handleStart(request, env);
      if (path === '/auth/callback') return oauth.handleCallback(request, env, ctx, dispatchScan);

      /**
       * The live poll's doorbell. GET /poll/<psn online id>
       *
       * The overlay rings it and hangs up: the response is immediate and the
       * work happens in waitUntil, so a browser source never waits on Sony and
       * never goes blank because Sony was slow. Whatever the poll writes is
       * picked up by the overlay's next refresh, ten seconds later.
       *
       * NO AUTHENTICATION, ON PURPOSE, and it is safe because the brakes are
       * on the other side: pollMember refuses unless Twitch says that member is
       * live, refuses again unless ten seconds have passed since the last one,
       * and stops entirely once the board's minute budget is spent. Somebody
       * hammering this URL achieves a row read and nothing else.
       */
      if (path.startsWith('/poll/')) {
        const who = decodeURIComponent(path.slice('/poll/'.length));
        ctx.waitUntil(
          db.memberByOnlineId(env, who)
            .then((m) => (m ? pollMember(env, m) : 'poll: no such hunter'))
            .then((summary) => console.log(summary))
            .catch((err) => console.error('poll failed:', err?.message ?? err)),
        );
        return new Response('ok', {
          headers: { 'cache-control': 'no-store', 'access-control-allow-origin': '*' },
        });
      }
      return new Response('Platinum Intel is alive.', { status: 200 });
    }

    if (request.method !== 'POST') return new Response('Platinum Intel is alive.', { status: 200 });

    const signature = request.headers.get('x-signature-ed25519');
    const timestamp = request.headers.get('x-signature-timestamp');
    const body = await request.text();

    if (!signature || !timestamp || !(await verifyKey(body, signature, timestamp, env.DISCORD_PUBLIC_KEY))) {
      return new Response('Bad request signature', { status: 401 });
    }

    const interaction = JSON.parse(body);
    if (interaction.type === TYPE.PING) return json({ type: REPLY.PONG });

    try {
      const reply =
        interaction.type === TYPE.COMMAND
          ? await handleCommand(interaction, env, ctx)
          : interaction.type === TYPE.COMPONENT
            ? await handleComponent(interaction, env, ctx)
            : interaction.type === TYPE.AUTOCOMPLETE
              ? await handleAutocomplete(interaction, env)
              : null;
      return json(reply ?? errorReply('I did not understand that interaction.'));
    } catch (err) {
      console.error(err);
      return json(errorReply(err.message || 'Something went wrong.'));
    }
  },
};

const json = (data) => new Response(JSON.stringify(data), {
  headers: { 'Content-Type': 'application/json' },
});

const errorReply = (msg) => ({
  type: REPLY.MESSAGE,
  data: message([container([text(`⚠️ ${msg}`)], COLOR.red)], { ephemeral: true }),
});

const reply = (components, opts) => ({ type: REPLY.MESSAGE, data: message(components, opts) });
const update = (components) => ({ type: REPLY.UPDATE_MESSAGE, data: message(components) });

/**
 * How many games a wishlist may hold.
 *
 * Twelve is a plan. Fifty is a library, and a Twitch panel 318 pixels wide can
 * show neither the fifty nor a reason to care about any of them.
 */
const WISHLIST_MAX = 12;

// ------------------------------------------------------------- commands ----

async function handleCommand(interaction, env, ctx) {
  const name = interaction.data.name;
  const userId = interaction.member?.user?.id ?? interaction.user?.id;
  const opt = (key) => interaction.data.options?.find((o) => o.name === key)?.value;

  switch (name) {
    case 'register':   return register(interaction, env, ctx, userId, opt('psn-id'));
    case 'verify':     return verify(interaction, env, ctx, userId);
    case 'unlink':     return unlink(interaction, env, opt('member'));
    case 'addmember':  return addMember(interaction, env, ctx, opt('member'), opt('psn-id'));
    case 'flag':       return flagGame(interaction, env, userId, {
      title: opt('game'), note: opt('note'), closes: opt('closes'),
      version: opt('version'), trophy: opt('trophy'), rename: opt('namechange'),
      shovelware: opt('shovelware'),
    });
    case 'time':       return gameTime(interaction, env, userId, {
      title: opt('game'), version: opt('version'), hours: opt('hours'),
      idle: opt('idle'), reset: opt('reset'),
    });
    case 'supporter':  return setSupporterStar(interaction, env, opt('member'), opt('months'));
    case 'faq':        return faq(env);
    case 'update':     return runUpdate(interaction, env, ctx, userId);
    case 'rank':       return rank(env, opt('member') ?? userId);
    case 'leaderboard':return leaderboard(env, userId);
    case 'game':       return game(env, opt('title'), userId);
    case 'backlog':    return backlog(env, userId, opt('sort') ?? 'value');
    case 'contested':  return contested(env);
    case 'rivals':     return rivals(env, userId, opt('add'), opt('remove'));
    case 'overlay':    return overlay(env, userId, {
      position: opt('position'), board: opt('board'),
    });
    case 'twitch':     return twitch(interaction, env, userId, {
      channel: opt('channel'), member: opt('member'),
      sync: opt('sync'), list: opt('list'),
    });
    case 'setgame':    return setGame(env, userId, opt('game'));
    case 'wishlist':   return wishlist(env, userId, opt('add'), opt('remove'));
    case 'vote':       return vote(env, userId, {
      start: opt('start'), end: opt('end'), add: opt('add'), remove: opt('remove'),
    });
    case 'goal':       return goal(env, userId, {
      kind: opt('for'), target: opt('target'), by: opt('by'), remove: opt('remove'),
    });
    default:           return errorReply(`Unknown command \`/${name}\`.`);
  }
}

/**
 * Registration. Open to the whole server unless HUNTER_ROLE_ID is set, which it
 * is not: the gate existed so the soft launch could add a few people at a time
 * rather than take 300 first scans at once, and that job finished long ago.
 */
async function register(interaction, env, ctx, userId, psnId) {
  /**
   * The role gate, and it is OFF unless somebody deliberately turns it on.
   *
   * It said "the leaderboard is still in testing" for months after it stopped
   * being in testing, because `HUNTER_ROLE_ID` kept the soft-launch role id and
   * nobody thought to clear it. Every member who tried to join was turned away
   * by a flag whose job had finished. Martin reported it as a bug, which is
   * exactly what a stale launch flag looks like from the outside.
   *
   * So the message no longer mentions testing OR a date it might open. If this
   * is on, it is on because somebody set it on purpose today, and the only
   * useful thing to say is which role is missing.
   */
  if (env.HUNTER_ROLE_ID) {
    const roles = interaction.member?.roles ?? [];
    if (!roles.includes(env.HUNTER_ROLE_ID)) {
      return errorReply(
        `The board is invite only right now. Ask a mod for the <@&${env.HUNTER_ROLE_ID}> role ` +
          'and run `/register` again.',
      );
    }
  }

  const existing = await db.memberByDiscordId(env, userId);

  if (existing?.verified_at) {
    return errorReply(
      `You're already registered as **${md(existing.psn_online_id)}**. ` +
        'Ask a mod if you need it changed.',
    );
  }

  // Half-finished registration. Anything can interrupt one — a failed OAuth
  // hop, a mistyped bio, closing the tab, the ephemeral reply scrolling away
  // and taking the code with it. Refusing here would strand them: /register
  // says "already registered", they have no code left, and only a mod can free
  // them. So re-issue instead. A fresh code invalidates the old one, which is
  // what you'd want anyway.
  if (existing) {
    const reissued = makeVerifyCode();
    await db.reissueVerifyCode(env, userId, existing.psn_online_id, psnId, reissued);
    return verificationPrompt(env, psnId || existing.psn_online_id, reissued, true);
  }

  // Only a VERIFIED claim blocks the name. Unverified rows lapse after an hour,
  // so nobody can squat on "Pelzio" by typing it first and never proving it.
  const taken = await db.claimBlockedBy(env, psnId);
  if (taken) {
    return errorReply(
      taken.verified_at
        ? `**${psnId}** is already claimed and verified by someone here. If that's wrong, ask a mod.`
        : `Somebody is part-way through claiming **${psnId}**. Try again in an hour.`,
    );
  }

  // No scan yet. Nothing touches PSN and nothing reaches the board until they
  // have proved the account is theirs — that is the entire point of this step.
  const verifyCode = makeVerifyCode();
  await db.createProvisionalMember(env, { discordId: userId, onlineId: psnId, verifyCode });

  return verificationPrompt(env, psnId, verifyCode, false);
}

/** The two-routes message. Shared, because a retry has to say the same thing. */
function verificationPrompt(env, psnId, verifyCode, isRetry) {
  return reply(
    [
      container(
        [
          text(
            (isRetry
              ? `## Let's try that again\n\nHere's a fresh code for **${psnId}** - the old one no ` +
                `longer works.\n\n`
              : `## Almost there\n\nBefore **${psnId}** goes on the board, prove it's yours. ` +
                `Two ways. Pick whichever you're comfortable with.\n\n`) +
              `### The quick way\n` +
              `Hit the button below. It uses the PlayStation account you've already linked to ` +
              `Discord under **User Settings → Connections**, so there's nothing to type. ` +
              `The bot reads which accounts you've connected, looks only at the PlayStation one, ` +
              `and stores nothing else. It cannot read your messages or post as you.\n\n` +
              `### The no-permissions way\n` +
              `Put this code anywhere in your PSN **About Me**, then run \`/verify\`:\n` +
              `\`\`\`\n${verifyCode}\n\`\`\`\n` +
              `Console: **Profile → Edit Profile → About Me**. You can delete it straight after.\n\n` +
              `-# Also check your trophies are public. Settings → Users and Accounts → Privacy → ` +
              `Trophies → **Anyone**, or the scan will find nothing.\n` +
              `-# Stuck? Run \`/register\` again for a fresh code.`,
          ),
          row(linkButton('Link with Discord', `${env.WORKER_BASE_URL}/auth/psn?code=${verifyCode}`)),
        ],
        COLOR.blurple,
      ),
    ],
    { ephemeral: true },
  );
}

/**
 * Codes people have to retype off a phone screen, so no 0/O or 1/I/l.
 * Six characters from a 30-letter alphabet is comfortably unguessable for
 * something that expires the moment it's used.
 */
const CODE_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';

function makeVerifyCode() {
  const bytes = crypto.getRandomValues(new Uint8Array(6));
  let out = '';
  for (const b of bytes) out += CODE_ALPHABET[b % CODE_ALPHABET.length];
  return `INTEL-${out}`;
}

/**
 * The bio route. The Worker has no PSN credentials, so it cannot read an About
 * Me itself — the scan job does the check as its first act and refuses to go
 * any further if the code isn't there.
 */
async function verify(interaction, env, ctx, userId) {
  const member = await db.memberByDiscordId(env, userId);
  if (!member) return errorReply('You have not registered yet. Run `/register` with your PSN ID first.');
  if (member.verified_at) {
    return errorReply(`**${md(member.psn_online_id)}** is already verified. Use \`/update\` to rescan.`);
  }

  const running = await db.hasRunningUpdate(env, member.psn_account_id);
  if (running) return errorReply('Already checking. Give it a minute.');

  ctx.waitUntil(dispatchScan(env, userId, interaction.token, { first: true, verify: true }));

  // EPHEMERAL, and this is not cosmetic. This reply names the member's verify
  // code, and without the flag Discord posts it to the channel — so the one
  // secret standing between a stranger and somebody else's PSN account gets
  // read out to everyone present. Martin caught it on a live registration.
  //
  // /register has always been private. This reply was written later, the flag
  // was never carried across, and nothing failed loudly enough to notice.
  return reply(
    [
      container(
        [
          text(
            `## Checking **${md(member.psn_online_id)}**\n\n` +
              `Looking for your code in your PSN About Me. If it's there, your first scan starts ` +
              `straight away.\n\n` +
              `**Leave the code in your bio until this finishes.** The check runs at the start of ` +
              `the scan, not now. Take it out early and the scan stops before it reaches the ` +
              `board.\n\n` +
              `First scans are the slow ones - **15 to 30 minutes**, because nothing about your ` +
              `library is cached yet. Every update after this takes two or three.\n\n` +
              `-# Only you can see this message.`,
          ),
        ],
        COLOR.green,
      ),
    ],
    { ephemeral: true },
  );
}

/**
 * Manage Server is the mod bit. Discord hands the caller's permissions to the
 * interaction already, so this needs no API call and no role id in config -
 * and no stale role id to rot, which is the trap HUNTER_ROLE_ID fell into.
 */
const MANAGE_GUILD = 1n << 5n;
const isMod = (interaction) =>
  (BigInt(interaction.member?.permissions ?? '0') & MANAGE_GUILD) === MANAGE_GUILD;

/**
 * Mod tooling. Impersonation in a community this size gets spotted in minutes
 * and is socially expensive — the real problem was that it could not be UNDONE.
 * This turns a permanent mess into a thirty-second annoyance.
 */
async function unlink(interaction, env, targetId) {
  if (!isMod(interaction)) return errorReply('That one is for mods only.');

  if (!targetId) return errorReply('Tell me who to unlink.');

  const removed = await db.unlinkMember(env, targetId);
  if (!removed) return errorReply('That person is not registered.');

  return reply(
    [
      container(
        [
          text(
            `Unlinked <@${targetId}> from **${md(removed.psn_online_id)}**.\n\n` +
              `-# The name is free again and they can re-register. Their library and scan\n` +
              `history went with them, so the board re-prices on the next rescore.`,
          ),
        ],
        COLOR.orange,
      ),
    ],
    { ephemeral: true },
  );
}

/**
 * Mark a game as having trophies nobody can earn any more.
 *
 * PSN cannot tell us this and never will — a trophy dies when a server is
 * switched off or an event ends, and Sony's API returns the identical row for
 * "impossible now" and "nobody has bothered". So it is a human judgement, and
 * this records whose.
 *
 * EVERY EDITION with the same title is flagged, not just the one that resolves.
 * Server closures do not respect platform boundaries: when the Black Flag
 * servers went, they went for PS3 and PS4 alike. Flagging one edition and
 * leaving the others clean is the failure mode that makes the warning
 * untrustworthy, and untrustworthy is the same as absent.
 *
 * An empty note clears the flag, so the same command undoes itself — there is
 * no /unflag to remember, and a mod who over-flagged can fix it in seconds.
 */
/**
 * Flag or clear ONE trophy, and roll the result up onto its game.
 *
 * WHY THE ROLLUP. A mod who marks "Fireworks Fanatic" broken has said the game
 * cannot be completed; making them run /flag a second time to say the same
 * thing again is how a game ends up with a dead trophy and no warning on it.
 * So the game's flag is DERIVED: on while it has at least one flagged trophy,
 * off the moment the last one is cleared. A trophy that gets fixed takes the
 * warning down with it, which hand-managed flags never would.
 *
 * NO POINTS MOVE. Martin's rule and it is settled: "we cant take points away
 * from people for earning something that no longer achievable." Nothing in
 * jobs/rescore.mjs reads trophies.unobtainable, and nothing should.
 *
 * NO CLOSING DATE HERE. A countdown is a property of a shutdown, which kills a
 * whole game rather than one trophy. Accepting a date and quietly ignoring it
 * would be the same class of bug parseClosingDate exists to prevent, so it is
 * refused out loud.
 */
/**
 * Their Twitch channel. /twitch
 *
 * ONLY THEY CAN SET IT. A member telling the board they stream is the whole
 * consent step for everything downstream: it is what turns on the faster
 * trophy pop while they are on air, and it is what a "live now" strip would
 * read from later. Nobody gets to switch that on for somebody else, which is
 * why there is no member option on this command for mods.
 */
/**
 * The games a hunter means to play next. /wishlist
 *
 * THE ONLY LIST ON THIS BOARD SOMEBODY HAS TO TYPE, and it is the one thing no
 * API can be asked for. What you own and what you finished are facts PSN
 * reported; what you INTEND to play is not a fact about the past.
 *
 * SELF ONLY, like /twitch and /setgame. It is their plan and it goes on their
 * channel; nobody adds a game to somebody else's evening.
 *
 * WHAT MAKES IT WORTH HAVING is what sits beside each row. A wishlist is a
 * list. A wishlist where every game carries what it pays here, how many of us
 * own it and how many have finished it is a pitch, and that column exists
 * nowhere else.
 *
 * Bare shows the list, which is also how somebody finds out what is on it
 * before deciding what to remove.
 */
async function wishlist(env, userId, add, remove) {
  const me = await db.memberByDiscordId(env, userId);
  if (!me) {
    return errorReply('You are not on the board yet. `/register` with your PSN ID first.');
  }

  const missing = () =>
    errorReply('The wishlist table is not in the database yet. Run migration `030-wishlist.sql`.');
  const isMissing = (err) => /no such table|wishlist/i.test(String(err?.message ?? ''));

  let rows;
  try {
    rows = await db.wishlist(env, me.psn_account_id);
  } catch (err) {
    if (isMissing(err)) return missing();
    throw err;
  }

  const wanted = String(add ?? '').trim();
  const dropping = String(remove ?? '').trim();

  if (wanted && dropping) {
    return errorReply('One at a time. Add a game or take one off, not both in the same command.');
  }

  // ------------------------------------------------------------- adding ---
  if (wanted) {
    /**
     * TWELVE, and the cap is the point rather than a limit somebody hit. A list
     * of twelve is a plan; a list of fifty is a library, and a panel 318 pixels
     * wide can show neither the fifty nor a reason to care about any of them.
     */
    if (rows.length >= WISHLIST_MAX) {
      return errorReply(
        `Your list is full at ${WISHLIST_MAX} games. Take one off with ` +
          '`/wishlist remove:` before adding another.',
      );
    }

    const game = await db.gameById(env, wanted);
    if (!game) {
      return errorReply(
        'Pick a game from the dropdown rather than typing it. It has to be one the board has ' +
          'already seen, or there is nothing to price it with.',
      );
    }

    let added;
    try {
      added = await db.addWish(env, me.psn_account_id, game.np_comm_id);
    } catch (err) {
      if (isMissing(err)) return missing();
      throw err;
    }

    if (!added) return errorReply(`**${md(game.title)}** is already on your list.`);

    /**
     * The reply is the pitch, not a receipt. "Added" tells them nothing they did
     * not know; what it is worth here and how many of us are already in it is
     * the reason the list exists.
     */
    const owners = Number(game.local_started) || 0;
    return reply(
      [
        container(
          [
            text(
              `### Added ${md(game.title)}\n` +
                `**${n(game.max_points)}** points at 100% &middot; ` +
                (owners > 1
                  ? `${n(owners)} of us own it`
                  : owners === 1
                    ? 'nobody else here owns it yet'
                    : 'nobody here owns it yet') +
                `\n\n-# ${rows.length + 1} of ${WISHLIST_MAX} on your list. ` +
                'It shows on your hunter page and on your Twitch panel.',
            ),
          ],
          COLOR.green,
        ),
      ],
      { ephemeral: true },
    );
  }

  // ----------------------------------------------------------- removing ---
  if (dropping) {
    const row = rows.find((r) => r.np_comm_id === dropping);
    if (!row) {
      return errorReply('That game is not on your list. Pick one from the dropdown.');
    }

    try {
      await db.removeWish(env, me.psn_account_id, dropping);
    } catch (err) {
      if (isMissing(err)) return missing();
      throw err;
    }

    return reply(
      [
        container(
          [text(`### Removed ${md(row.title)}\n-# ${rows.length - 1} left on your list.`)],
          COLOR.grey,
        ),
      ],
      { ephemeral: true },
    );
  }

  // -------------------------------------------------------- showing it ----
  if (!rows.length) {
    return reply(
      [
        container(
          [
            text(
              '### Nothing on your list\n' +
                'Add games you mean to play next with `/wishlist add:`.\n\n' +
                '-# They show on your hunter page, and on your Twitch panel if you have one, ' +
                'with what each is worth here beside it.',
            ),
          ],
          COLOR.grey,
        ),
      ],
      { ephemeral: true },
    );
  }

  const lines = rows.map((g) => {
    const owners = Number(g.local_started) || 0;
    const done = Number(g.finished_here) || 0;
    const mine = Number(g.my_progress);
    return (
      `**${md(g.title)}**${clockMark(g)} - **${n(g.max_points)}** points &middot; ` +
      (owners > 1 ? `${n(owners)} of us own it` : 'nobody else here owns it') +
      (done ? `, ${n(done)} finished` : '') +
      (Number.isFinite(mine) && mine > 0 ? ` &middot; you are ${mine}% in` : '')
    );
  });

  return reply(
    [
      container(
        [
          text(
            `## Your list\n-# ${rows.length} of ${WISHLIST_MAX} games\n\n` +
              lines.join('\n') +
              '\n\n-# `/wishlist remove:` takes one off.',
          ),
        ],
        COLOR.blurple,
      ),
    ],
    { ephemeral: true },
  );
}

/**
 * Chat picks what the streamer plays next. /vote
 *
 * The streamer opens it here, viewers vote on the Twitch panel, the streamer
 * closes it here. Designed with Martin on 21 September; the rules are in
 * shared/votes.mjs.
 *
 *   /vote start:<list|backlog|random>   open one
 *   /vote end:True                      close it and post the result
 *   /vote add: / remove:                manage the backlog
 *   /vote                               where things stand
 *
 * SELF ONLY. It is their channel and their panel.
 *
 * THE RESULT IS POSTED IN THE CHANNEL, not whispered, because a vote chat took
 * part in is news. Everything else is ephemeral.
 *
 * NOTHING GOES ON THE OVERLAY. People vote on the next stream as often as this
 * one, so the streamer runs /setgame when they actually start the winner.
 */
async function vote(env, userId, { start, end, add, remove }) {
  const me = await db.memberByDiscordId(env, userId);
  if (!me?.psn_account_id || !me.last_update_at) {
    return errorReply('You are not on the board yet. `/register` with your PSN ID first.');
  }

  const missing = () =>
    errorReply('The votes tables are not in the database yet. Run migration `038-votes.sql`.');
  const isMissing = (err) => /no such table/i.test(String(err?.message ?? ''));
  const guard = async (fn) => {
    try {
      return await fn();
    } catch (err) {
      if (isMissing(err)) return missing();
      throw err;
    }
  };

  const asked = [start !== undefined, end === true, add !== undefined, remove !== undefined]
    .filter(Boolean).length;
  if (asked > 1) {
    return errorReply('One thing at a time: start a vote, end it, or change the backlog.');
  }

  // ----------------------------------------------------------- backlog ---
  if (add !== undefined || remove !== undefined) {
    return guard(async () => {
      const rows = await db.voteBacklog(env, me.psn_account_id);
      if (add !== undefined) {
        if (rows.length >= BACKLOG_MAX) {
          return errorReply(
            `Your backlog is full at ${BACKLOG_MAX} games. Take one off with \`/vote remove:\` first.`,
          );
        }
        const game = await db.gameById(env, String(add));
        if (!game) return errorReply('Pick a game from the dropdown rather than typing it.');
        /**
         * NEVER A BROKEN GAME. Martin: "never put in a broken game that is
         * flagged by our system". Chat voting somebody into a game that cannot
         * be finished is a stream wasted.
         */
        if (!(await db.isFinishable(env, game.np_comm_id))) {
          return errorReply(
            `**${md(game.title)}** is flagged as having trophies you cannot get any more, ` +
              'so it cannot go in a backlog vote.',
          );
        }
        const added = await db.addBacklog(env, me.psn_account_id, game.np_comm_id);
        if (!added) return errorReply(`**${md(game.title)}** is already in your backlog.`);
        return reply(
          [container([text(
            `### Added ${md(game.title)} to your backlog\n` +
              `-# ${rows.length + 1} of ${BACKLOG_MAX}. \`/vote start: Backlog\` puts them to chat.`,
          )], COLOR.green)],
          { ephemeral: true },
        );
      }
      const row = rows.find((r) => r.np_comm_id === String(remove));
      if (!row) return errorReply('That game is not in your backlog. Pick one from the dropdown.');
      await db.removeBacklog(env, me.psn_account_id, row.np_comm_id);
      return reply(
        [container([text(`### Removed ${md(row.title)}\n-# ${rows.length - 1} left in your backlog.`)], COLOR.grey)],
        { ephemeral: true },
      );
    });
  }

  return guard(async () => {
    const latest = await db.latestVote(env, me.psn_account_id);
    const open = latest && !latest.closed_at ? latest : null;

    // ---------------------------------------------------------- starting ---
    if (start !== undefined) {
      if (!VOTE_SOURCES[start]) return errorReply('Pick where the games come from: list, backlog or random.');
      if (open) {
        return errorReply('You already have a vote open. Close it with `/vote end: True` first.');
      }
      /**
       * The panel finds its streamer by Twitch channel. A vote from somebody
       * with no channel linked would open, take votes from nobody, and look
       * like the feature is broken.
       */
      if (!me.twitch_id) {
        return errorReply(
          'Your Twitch channel is not linked, so your panel cannot show a vote. ' +
            'Run `/twitch` with your channel name first.',
        );
      }

      let ids = [];
      if (start === 'list') {
        ids = (await db.wishlist(env, me.psn_account_id)).map((g) => g.np_comm_id);
      } else if (start === 'backlog') {
        ids = (await db.voteBacklog(env, me.psn_account_id))
          .filter((g) => Number(g.finishable) === 1)
          .map((g) => g.np_comm_id);
      } else {
        ids = (await db.randomUnfinished(env, me.psn_account_id)).map((g) => g.np_comm_id);
      }
      ids = [...new Set(ids)].slice(0, MAX_OPTIONS);

      if (ids.length < MIN_OPTIONS) {
        const how = {
          list: 'Add games with `/wishlist add:`.',
          backlog: 'Add games with `/vote add:`.',
          random: 'Every game you own is finished or flagged, which is a problem most people would like to have.',
        }[start];
        return errorReply(`A vote needs at least ${MIN_OPTIONS} games and there ${ids.length === 1 ? 'is' : 'are'} ${ids.length}. ${how}`);
      }

      await db.openVote(env, me.psn_account_id, start, ids);
      const titles = await db.gameTitles(env, ids);
      return reply(
        [container([text(
          `### Vote open: ${VOTE_SOURCES[start].label}\n` +
            ids.map((id) => `- ${md(titles.get(id) ?? id)}`).join('\n') +
            '\n\n-# It is on your Twitch panel now. Viewers see the results once they have voted. ' +
            'Close it with `/vote end: True` whenever you are ready; there is no timer.',
        )], COLOR.blurple)],
        { ephemeral: true },
      );
    }

    // ------------------------------------------------------------ ending ---
    if (end === true) {
      if (!open) return errorReply('You have no vote open. Start one with `/vote start:`.');
      const options = parseOptions(open.options);
      const t = tally(options, await db.voteCounts(env, open.id));
      await db.closeVote(env, open.id, t.winner, t.total);
      const titles = await db.gameTitles(env, options);
      const name = (id) => md(titles.get(id) ?? id);

      const headline = !t.total
        ? `### Nobody voted\n**${md(me.psn_online_id)}**'s vote closed with no votes in.`
        : t.winner
          ? `### Chat has spoken: ${name(t.winner)}\n` +
            `**${md(me.psn_online_id)}** is playing it next.`
          : `### It is a tie\n${t.tied.map(name).join(' and ')} finished level. ` +
            `**${md(me.psn_online_id)}** gets the deciding vote.`;
      const lines = t.rows
        .map((r) => `${r.id === t.winner ? '🏆' : '▫️'} ${name(r.id)} - **${r.percent}%** (${n(r.votes)})`)
        .join('\n');
      return reply([
        container([text(
          `${headline}\n\n${lines}\n\n-# ${n(t.total)} vote${t.total === 1 ? '' : 's'} on the Twitch panel.`,
        )], t.winner ? COLOR.green : COLOR.blurple),
      ]);
    }

    // ------------------------------------------------------ where it is ---
    const backlog = await db.voteBacklog(env, me.psn_account_id);
    let status = '### No vote open\nStart one with `/vote start:` and pick where the games come from.';
    if (open) {
      const options = parseOptions(open.options);
      const t = tally(options, await db.voteCounts(env, open.id));
      const titles = await db.gameTitles(env, options);
      status =
        `### Vote open: ${VOTE_SOURCES[open.source]?.label ?? open.source}\n` +
        t.rows.map((r) => `- ${md(titles.get(r.id) ?? r.id)} - ${n(r.votes)}`).join('\n') +
        `\n\n-# ${n(t.total)} so far. \`/vote end: True\` closes it.`;
    }
    const bl = backlog.length
      ? backlog.map((g) => `- ${md(g.title)}${Number(g.finishable) === 1 ? '' : ' ⚠️ flagged, will be skipped'}`).join('\n')
      : 'Empty. Add games with `/vote add:`.';
    return reply(
      [container([text(`${status}\n\n**Your backlog** (${backlog.length} of ${BACKLOG_MAX})\n${bl}`)], COLOR.blurple)],
      { ephemeral: true },
    );
  });
}

/**
 * Personal goals. /goal
 *
 * Asked for by PrimalxFear: "im close to 200k, and set that as a goal for end
 * of month... or set completion rate goal till end of year".
 *
 * SELF ONLY, like /wishlist. Everybody can SEE everybody's goals on the hunter
 * page, which is the point, but nobody sets one for somebody else.
 *
 * Three shapes, the same as /wishlist:
 *   /goal for: target: [by:]   sets one
 *   /goal remove:              takes one off
 *   /goal                      shows them
 *
 * The starting number is read off the members row at the moment it is set, so
 * "how far have I come" is measured from today and not from zero.
 */
async function goal(env, userId, { kind, target, by, remove }) {
  const me = await db.memberByDiscordId(env, userId);
  if (!me?.psn_account_id || !me.last_update_at) {
    return errorReply('You are not on the board yet. `/register` with your PSN ID first.');
  }

  const missing = () =>
    errorReply('The goals table is not in the database yet. Run migration `037-goals.sql`.');
  const isMissing = (err) => /no such table|goals/i.test(String(err?.message ?? ''));

  let rows;
  try {
    rows = await db.goals(env, me.psn_account_id);
  } catch (err) {
    if (isMissing(err)) return missing();
    throw err;
  }

  const setting = kind !== undefined || target !== undefined || by !== undefined;
  const dropping = String(remove ?? '').trim();

  if (setting && dropping) {
    return errorReply('One at a time. Set a goal or take one off, not both in the same command.');
  }

  // ------------------------------------------------------------ setting ---
  if (setting) {
    if (!GOAL_KINDS[kind] || target === undefined) {
      return errorReply(
        'A goal needs both `for:` (what it is) and `target:` (the number). ' +
          'For example `/goal for: Points target: 200000 by: 30/09/2026`.',
      );
    }

    const active = rows.filter((g) => goalStatus(g, me).state === 'active');
    if (active.length >= MAX_ACTIVE_GOALS) {
      return errorReply(
        `You have ${MAX_ACTIVE_GOALS} goals running, which is the most at once. ` +
          'Finish one or take one off with `/goal remove:` first.',
      );
    }

    const typed = String(by ?? '').trim();
    const deadline = typed ? parseDeadline(typed) : null;
    if (typed && deadline === null) {
      return errorReply('That date did not make sense. Write it like `31/12/2026`.');
    }
    const problem = goalProblem({ kind, target: Number(target), deadline, member: me });
    if (problem) return errorReply(problem);

    const startValue = currentValue(kind, me);
    try {
      await db.addGoal(env, me.psn_account_id, {
        kind, target: Number(target), startValue, deadline,
      });
    } catch (err) {
      if (isMissing(err)) return missing();
      throw err;
    }

    const gap = Number(target) - startValue;
    const days = deadline ? Math.max(1, Math.ceil((deadline - Date.now()) / 86_400_000)) : null;
    return reply(
      [
        container(
          [
            text(
              `### Goal set: ${goalTitle({ kind, target: Number(target) })}\n` +
                `You are on **${goalAmount(kind, startValue)}**, so that is ` +
                `**${goalAmount(kind, gap)}** to go` +
                (days
                  ? ` in **${n(days)}** day${days === 1 ? '' : 's'}, about ` +
                    `**${goalRateAmount(kind, gap / days)}** a day.`
                  : ', with no deadline.') +
                '\n\n-# It shows on your hunter page for everyone to see, and the bot ' +
                'posts in the channel when you get there.',
            ),
          ],
          COLOR.green,
        ),
      ],
      { ephemeral: true },
    );
  }

  // ----------------------------------------------------------- removing ---
  if (dropping) {
    const row = rows.find((g) => String(g.id) === dropping);
    if (!row) return errorReply('That goal is not one of yours. Pick one from the dropdown.');
    try {
      await db.removeGoal(env, me.psn_account_id, row.id);
    } catch (err) {
      if (isMissing(err)) return missing();
      throw err;
    }
    return reply(
      [container([text(`### Removed: ${goalTitle(row)}`)], COLOR.grey)],
      { ephemeral: true },
    );
  }

  // -------------------------------------------------------- showing them --
  if (!rows.length) {
    return reply(
      [
        container(
          [
            text(
              '### No goals yet\n' +
                'Set one with `/goal`, for example ' +
                '`/goal for: Points target: 200000 by: 30/09/2026`.\n\n' +
                '-# Points, completion, platinums, completed games or trophies. ' +
                'The date is optional. Goals show on your hunter page for everyone to see.',
            ),
          ],
          COLOR.grey,
        ),
      ],
      { ephemeral: true },
    );
  }

  const lines = rows.slice(0, 12).map((g) => {
    const s = goalStatus(g, me);
    const mark = s.state === 'reached' ? '✅' : s.state === 'missed' ? '⌛' : '🎯';
    const tail =
      s.state === 'active'
        ? `${Math.floor(s.percent)}% of the way · ${goalAmount(g.kind, s.remaining)} to go` +
          (s.daysLeft !== null ? ` · ${n(s.daysLeft)} days left` : '') +
          (s.pace === 'on' ? ' · on pace' : s.pace === 'behind' ? ' · behind pace' : '')
        : s.state === 'reached'
          ? 'reached'
          : `ran out of time on ${goalAmount(g.kind, s.current)}`;
    return `${mark} **${md(s.title)}** - ${tail}`;
  });

  return reply(
    [
      container(
        [
          text(
            `## Your goals\n\n${lines.join('\n')}\n\n` +
              '-# `/goal remove:` takes one off. They show on your hunter page too.',
          ),
        ],
        COLOR.blurple,
      ),
    ],
    { ephemeral: true },
  );
}

/**
 * Pin the overlay to a game. /setgame
 *
 * THE BUG THIS IS A FAIL-SAFE FOR. The bar's game comes from PSN, never from
 * the Twitch category: the poll takes the first entry in the recently-played
 * list, which PSN orders by `lastUpdatedDateTime`. That timestamp does not move
 * until a trophy pops. So somebody loading up a DLC in a game they finished
 * eighteen months ago streams under the name of whatever they last earned
 * something in, until the session's first trophy drags the order back. Martin:
 * "sometimes people come back to a dlc and it wont update for ages".
 *
 * SELF ONLY, like /twitch. Somebody else's overlay is on somebody else's
 * canvas, and nobody gets to relabel it.
 *
 * IT TAKES EFFECT AT ONCE. The overlay reads the pin straight off the row, so
 * the bar changes on its next refresh whether or not PSN has noticed, whether
 * or not Twitch says they are live, and whether or not the poll has run. That
 * is the point: this command exists for the case where no other source knows
 * yet. Martin, 2 October: "change the game instantly, even if they aint
 * playing that game".
 *
 * ONE THING CLEARS IT BY ITSELF: a trophy landing in a different game, which is
 * proof they moved on. Going off air used to clear it too and no longer does -
 * setting it before going live is the normal way to use it, and the live check
 * was taking it away again. Running it bare is the manual way off.
 */
async function setGame(env, userId, npCommId) {
  const me = await db.memberByDiscordId(env, userId);
  if (!me) {
    return errorReply('You are not on the board yet. `/register` with your PSN ID first.');
  }

  const wanted = String(npCommId ?? '').trim();

  const clear = async (heading, body, colour) => {
    try {
      await db.setGamePin(env, me.psn_account_id, null);
    } catch (err) {
      if (/live_pin|no such column/i.test(String(err?.message ?? ''))) {
        return errorReply(
          'The pin columns are not in the database yet. Run migration `027-game-pin.sql`.',
        );
      }
      throw err;
    }
    return reply([container([text(`### ${heading}\n${body}`)], colour)], { ephemeral: true });
  };

  // Bare means take it off, the same way a bare /twitch stops watching a
  // channel. A separate /unsetgame would be a second command to learn for the
  // thing people do least often.
  if (!wanted) {
    return clear(
      'Back to automatic',
      'The bar follows PSN again, whatever you pick up next.\n\n' +
        '-# It updates when your first trophy of the session lands. Run `/setgame` with a ' +
        'game if you would rather not wait.',
      COLOR.grey,
    );
  }

  /**
   * Checked against THEIR library, not against `games`. The overlay reads the
   * pinned game out of member_games, so a game they do not own would leave the
   * bar with a name and no numbers - and an autocomplete can be typed into
   * rather than picked from.
   */
  const mine = await db
    .myGamesForPin(env, me.psn_account_id, '', 500)
    .catch(() => null);

  if (mine === null) {
    return errorReply(
      'The pin columns are not in the database yet. Run migration `027-game-pin.sql`.',
    );
  }

  const picked = mine.find((g) => g.np_comm_id === wanted);
  if (!picked) {
    return errorReply(
      'Pick a game from the dropdown rather than typing it. It has to be one the board has ' +
        'already scanned for you, or the bar has a name and no numbers.',
    );
  }

  try {
    await db.setGamePin(env, me.psn_account_id, picked.np_comm_id);
  } catch (err) {
    if (/live_pin|no such column/i.test(String(err?.message ?? ''))) {
      return errorReply(
        'The pin columns are not in the database yet. Run migration `027-game-pin.sql`.',
      );
    }
    throw err;
  }

  return reply(
    [
      container(
        [
          text(
            `### Bar set to ${md(picked.title)}\n` +
              `**${md(picked.platform || 'PlayStation')}** · ${picked.progress ?? 0}% · ` +
              `${n(picked.earned_total ?? 0)} of ${n(picked.trophy_count ?? 0)} trophies\n\n` +
              'The bar changes on its next refresh, about ten seconds, whether or not PSN has ' +
              'caught up and whether or not you are live yet.\n\n' +
              '-# It stays until you earn a trophy in something else. `/setgame` on its own ' +
              'takes it off now.',
          ),
        ],
        COLOR.green,
      ),
    ],
    { ephemeral: true },
  );
}

/**
 * A pasted link, a bare name, or a typo, reduced to a login or to null.
 *
 * People paste the whole URL, so take the whole URL. Twitch names are letters,
 * digits and underscores, 4 to 25 characters; anything else is a mistake and
 * saying so beats storing it and wondering later why the live check never
 * matches.
 */
function twitchLogin(raw) {
  const login = String(raw ?? '')
    .trim()
    .replace(/^https?:\/\//i, '')
    .replace(/^(www\.)?twitch\.tv\//i, '')
    .split(/[/?#]/)[0]
    .toLowerCase();
  return /^[a-z0-9_]{4,25}$/.test(login) ? login : null;
}

/**
 * /twitch, which is four commands wearing one name.
 *
 * Bare, or with a channel, it is the member's own and always has been. The three
 * mod options were added when nine members turned out to have a login and no
 * numeric id: `/twitch` only started resolving the id when the panel needed one,
 * so everybody who linked before that had done everything right and still had a
 * panel reading "Channel not linked".
 *
 * THEY ARE OPTIONS ON /twitch RATHER THAN A SEPARATE MOD COMMAND because they
 * are the same subject, and a second command is a second thing to remember for
 * the rare case. `/flag` sets the precedent: one command, mod options on it.
 */
async function twitch(interaction, env, userId, o = {}) {
  if (o.list) return twitchList(interaction, env);
  if (o.sync) return twitchSync(interaction, env);
  if (o.member) return twitchFor(interaction, env, o.member, o.channel);
  return twitchSelf(env, userId, o.channel);
}

async function twitchSelf(env, userId, channel) {
  const me = await db.memberByDiscordId(env, userId);
  if (!me) {
    return errorReply('You are not on the board yet. `/register` with your PSN ID first.');
  }

  const raw = String(channel ?? '').trim();

  if (!raw) {
    if (!me.twitch_login) {
      return reply(
        [
          container(
            [
              text(
                '### No channel set\nRun `/twitch channel:yourname` and the overlay will react ' +
                  'faster while you are live.\n' +
                  '-# Nothing about you is posted anywhere. It is used to know when to watch ' +
                  'for your trophies.',
              ),
            ],
            COLOR.grey,
          ),
        ],
        { ephemeral: true },
      );
    }
    await db.setTwitch(env, me.psn_account_id, null);
    return reply(
      [
        container(
          [text(`### Channel removed\n**${md(me.twitch_login)}** is no longer watched.`)],
          COLOR.green,
        ),
      ],
      { ephemeral: true },
    );
  }

  const login = twitchLogin(raw);
  if (!login) {
    return errorReply(
      `**${md(raw)}** is not a Twitch channel name. Give me the bit after twitch.tv/, or the ` +
        'whole link and I will take it apart.',
    );
  }

  const taken = await db.memberByTwitch(env, login);
  if (taken && taken.psn_account_id !== me.psn_account_id) {
    return errorReply(
      `**${md(login)}** is already set by somebody else on the board. If that is your channel, ` +
        'say so in the server and a mod will sort it.',
    );
  }

  /**
   * Resolve the numeric channel id at the same moment, because that is what the
   * Twitch panel matches on and this is the only point where somebody is
   * actually waiting for an answer. A null is harmless: the live check fills it
   * in the next time they stream.
   */
  const id = await channelId(env, login);
  await db.setTwitch(env, me.psn_account_id, login, id);

  return reply(
    [
      container(
        [
          text(
            `### Watching ${md(login)}\n` +
              'While you are live, the bot checks for your trophies far more often, so the pop ' +
              'lands seconds after the trophy instead of when your update runs.\n\n' +
              '-# Nothing is posted anywhere and nothing appears on the site. Run `/twitch` ' +
              'with no channel to stop.',
          ),
        ],
        COLOR.blurple,
      ),
    ],
    { ephemeral: true },
  );
}

/**
 * Set or clear somebody else's channel. /twitch member:@them channel:name
 *
 * THIS IS A TEXT BOX ABOUT SOMEBODY ELSE'S IDENTITY, which is the exact shape of
 * thing the Twitch panel deleted on purpose - a broadcaster typing a PSN name
 * could type anyone's. The difference that makes this acceptable is who is
 * holding the box: a mod, in a server where they can see which human is which,
 * with the change visible and reversible in one command. The panel's box was
 * held by a stranger, stored on Twitch's side, and could not be cleared from
 * here at all.
 *
 * IT REFUSES TO TAKE A CHANNEL OFF SOMEBODY rather than reassigning it, even for
 * a mod. Two members holding one channel means the live check writes one of them
 * and the panel resolves whichever row comes back first, which is a bug that
 * looks like nothing until somebody's board shows a stranger's trophies. Naming
 * the holder and asking for one more command is the whole cost of never doing
 * that silently.
 */
async function twitchFor(interaction, env, targetId, channel) {
  if (!isMod(interaction)) return errorReply('That one is for mods only.');

  const them = await db.memberByDiscordId(env, targetId);
  if (!them) {
    return errorReply(`<@${targetId}> is not on the board yet. They need to \`/register\` first.`);
  }

  const raw = String(channel ?? '').trim();

  if (!raw) {
    if (!them.twitch_login) {
      return errorReply(`**${md(them.psn_online_id)}** has no channel set, so there is nothing to remove.`);
    }
    await db.setTwitch(env, them.psn_account_id, null);
    return reply(
      [
        container(
          [
            text(
              `### Channel removed\n**${md(them.twitch_login)}** is no longer linked to ` +
                `**${md(them.psn_online_id)}**.\n\n` +
                '-# Their panel will say the channel is not linked until somebody sets it again.',
            ),
          ],
          COLOR.green,
        ),
      ],
      { ephemeral: true },
    );
  }

  const login = twitchLogin(raw);
  if (!login) {
    return errorReply(
      `**${md(raw)}** is not a Twitch channel name. Give me the bit after twitch.tv/, or the ` +
        'whole link and I will take it apart.',
    );
  }

  const taken = await db.memberByTwitch(env, login);
  if (taken && taken.psn_account_id !== them.psn_account_id) {
    return errorReply(
      `**${md(login)}** is already linked to **${md(taken.psn_online_id)}**.\n\n` +
        'Two members cannot hold one channel. The panel would resolve whichever row came back ' +
        'first. Clear the old one first, then set this one again.',
    );
  }

  const id = await channelId(env, login);
  await db.setTwitch(env, them.psn_account_id, login, id);

  return reply(
    [
      container(
        [
          text(
            `### ${md(them.psn_online_id)} → ${md(login)}\n` +
              (id
                ? 'Linked, id resolved. Their Twitch panel will find them and the fast trophy ' +
                  'poll will run while they are live.'
                : 'Linked, but Twitch did not answer with a channel id just now. The fast poll ' +
                  'works; the **panel will not find them until the id lands**. Run ' +
                  '`/twitch sync:True` in a minute, or it fills itself in next time they stream.'),
          ),
        ],
        id ? COLOR.blurple : COLOR.grey,
      ),
    ],
    { ephemeral: true },
  );
}

/**
 * Bring every linked channel up to date. /twitch sync:True
 *
 * ONE REQUEST, NOT SEVENTY-FIVE. helix/users takes a hundred lookups at a time,
 * so the whole board costs one call and finishes well inside the three seconds a
 * Discord interaction gets. Resolving them one at a time would not.
 *
 * IT ASKS BY ID WHERE THERE IS ONE. A Twitch id is permanent and a login is not,
 * so somebody who renames their channel keeps working on the panel (which
 * matches on the id) and silently vanishes from the live check (which matches on
 * the login). Nothing reports that. Asking Twitch what the id is called now is
 * the only way it ever gets noticed.
 */
async function twitchSync(interaction, env) {
  if (!isMod(interaction)) return errorReply('That one is for mods only.');

  if (!env.TWITCH_CLIENT_ID || !env.TWITCH_CLIENT_SECRET) {
    return errorReply('There are no Twitch credentials set, so there is nothing to ask.');
  }

  const rows = await db.membersWithTwitch(env);
  if (!rows.length) return errorReply('Nobody on the board has a channel set.');

  const id = (r) => String(r.twitch_id ?? '').trim();
  const login = (r) => String(r.twitch_login ?? '').trim().toLowerCase();

  const found = await lookupChannels(env, {
    ids: rows.filter((r) => id(r)).map(id),
    logins: rows.filter((r) => !id(r)).map(login),
  });

  if (!found.byId.size && !found.byLogin.size) {
    return errorReply('Twitch answered with nothing at all. Try again in a minute.');
  }

  /**
   * Ids already spoken for, so a resolve cannot hand one channel to two members.
   * Two rows with the same twitch_id makes the panel's lookup pick whichever
   * comes back first, which shows a stranger's board and looks like nothing is
   * wrong.
   */
  const claimed = new Set(rows.filter((r) => id(r)).map(id));

  const filled = [];
  const renamed = [];
  const missing = [];
  const clashed = [];

  for (const r of rows) {
    const hit = id(r) ? found.byId.get(id(r)) : found.byLogin.get(login(r));

    if (!hit) {
      missing.push(r);
      continue;
    }

    if (!id(r)) {
      if (claimed.has(hit.id)) {
        clashed.push(r);
        continue;
      }
      claimed.add(hit.id);
      filled.push({ row: r, hit });
      continue;
    }

    if (hit.login !== login(r)) renamed.push({ row: r, hit });
  }

  for (const { row, hit } of [...filled, ...renamed]) {
    await db.setTwitch(env, row.psn_account_id, hit.login, hit.id);
  }

  const names = (list, of = (x) => x.psn_online_id) =>
    list.map((x) => md(String(of(x)))).join(', ');

  const lines = [
    `### Synced ${n(rows.length)} channel${rows.length === 1 ? '' : 's'}`,
  ];

  if (filled.length) {
    lines.push(
      `**${n(filled.length)} panel${filled.length === 1 ? '' : 's'} fixed.** ` +
        'they had a channel but no id, so their panel said it was not linked.\n' +
        `-# ${names(filled, (x) => x.row.psn_online_id)}`,
    );
  }

  if (renamed.length) {
    lines.push(
      `**${n(renamed.length)} renamed.** Twitch says these channels are called something else ` +
        'now, so the live check had stopped finding them.\n' +
        `-# ${renamed.map((x) => `${md(x.row.twitch_login)} → ${md(x.hit.login)}`).join(', ')}`,
    );
  }

  if (clashed.length) {
    lines.push(
      `**${n(clashed.length)} left alone.** The channel is already linked to somebody else, ` +
        'so giving them the same id would point two members at one panel.\n' +
        `-# ${names(clashed, (x) => x.psn_online_id)}`,
    );
  }

  if (missing.length) {
    lines.push(
      `**${n(missing.length)} Twitch does not know.** The name is a typo, or the account is ` +
        'gone. Nothing was changed.\n' +
        `-# ${missing.map((r) => `${md(r.psn_online_id)} (${md(r.twitch_login)})`).join(', ')}`,
    );
  }

  const changed = filled.length + renamed.length;
  if (!changed && !missing.length && !clashed.length) {
    lines.push('Everything was already correct. Nothing to do.');
  }

  return reply(
    [container([text(lines.join('\n\n'))], changed ? COLOR.green : COLOR.grey)],
    { ephemeral: true },
  );
}

/** Who is linked, and who only looks linked. /twitch list:True */
async function twitchList(interaction, env) {
  if (!isMod(interaction)) return errorReply('That one is for mods only.');

  const rows = await db.membersWithTwitch(env);
  if (!rows.length) return errorReply('Nobody on the board has a channel set.');

  /**
   * The broken ones come first, out of the query. A list where the problem is
   * on line thirty is a list nobody reads to the end of.
   */
  const broken = rows.filter((r) => !String(r.twitch_id ?? '').trim());
  const CAP = 30;

  const line = (r) =>
    String(r.twitch_id ?? '').trim()
      ? `${md(r.psn_online_id)} → ${md(r.twitch_login)}`
      : `⚠️ ${md(r.psn_online_id)} → ${md(r.twitch_login)} (no id)`;

  const shown = rows.slice(0, CAP).map(line);
  if (rows.length > CAP) shown.push(`-# …and ${n(rows.length - CAP)} more.`);

  const head = broken.length
    ? `### ${n(rows.length)} linked, ${n(broken.length)} broken\n` +
      'The ⚠️ rows have a channel but no Twitch id, so the fast trophy poll works and their ' +
      '**panel says the channel is not linked**. `/twitch sync:True` fixes them.'
    : `### ${n(rows.length)} linked, all resolved\nEvery channel has an id, so every panel finds its hunter.`;

  return reply(
    [container([text(`${head}\n\n${shown.join('\n')}`)], broken.length ? COLOR.grey : COLOR.green)],
    { ephemeral: true },
  );
}

/**
 * Their own overlay links. /overlay
 *
 * NO GENERATOR PAGE, AND THAT IS THE POINT OF DOING IT HERE. The tool people
 * used before this one needs a website where you type your PSN ID into a box,
 * because it has no idea who you are. This does: they are already registered,
 * so the bot knows their name and hands back a link that is already right.
 *
 * EPHEMERAL. The links hold nothing secret, since everything on the overlay is
 * on the website anyway, but a channel filling up with other people's browser
 * source URLs is noise and somebody would eventually paste the wrong one.
 */
async function overlay(env, userId, { position, board }) {
  const me = await db.memberByDiscordId(env, userId);
  if (!me) {
    return errorReply('You are not on the board yet. `/register` with your PSN ID first.');
  }

  const site = env.SITE_URL || 'https://platinumintel.co.uk';
  const who = encodeURIComponent(me.psn_online_id);

  /**
   * Whitelisted here as well as in the page. Discord only ever sends one of the
   * choices the command was registered with, but this link is going into
   * somebody's OBS, where being wrong is invisible until they are live.
   */
  const params = [];
  if (position === 'top') params.push('pos=top');
  if (board === 'hide') params.push('mid=0');
  const qs = params.length ? '?' + params.join('&') : '';

  const bar = site + '/overlay/' + who + qs;
  // `?scale=` or `&scale=`, depending on whether the link already carries
  // anything. Getting this wrong hands somebody a link that silently ignores
  // the size they asked for.
  const joiner = params.length ? '&' : '?';
  const pop = site + '/overlay/' + who + '/pop';

  return reply(
    [
      container(
        [
          text('## Your overlay\nTwo browser sources. In OBS: **+ > Browser**.'),
          separator(),
          /**
           * THE SOURCE IS THE WHOLE CANVAS, and that is the fix for the only
           * part of this anybody has got stuck on.
           *
           * It used to say "width 1920, height 44", which made the height a
           * function of the scale: ask for a bigger bar and you also had to
           * work out a new height, retype it, and then reset the transform,
           * because OBS keeps the old bounding box and quietly squashes the
           * bigger page back into it. JFL__Leon did the first two and not the
           * third, and the bar "just stays the same basically".
           *
           * The bar is position:fixed against the bottom or top edge and
           * everything else on the page is transparent, so a source the size of
           * the canvas puts it exactly where a 44 pixel one did and never needs
           * touching again. The scale becomes one number in a URL, which is
           * what it was always meant to be.
           */
          text(
            '### The bar\n```\n' + bar + '\n```\n' +
              '**Set the source to the same size as your canvas**, 1920 by 1080 for most ' +
              'people. The bar pins itself to the ' +
              (position === 'top' ? 'top' : 'bottom') + ' edge' +
              (board === 'hide' ? ', with the middle section hidden' : '') +
              ' and the rest of it is transparent, so there is no height to work out.' +
              '\n-# Untick "Shutdown source when not visible" or it blanks between scenes.',
          ),
          text(
            '### Making it bigger\n' +
              'Add `' + joiner + 'scale=125` to the end of the bar link for a quarter bigger, ' +
              '`' + joiner + 'scale=150` for half again. Anything from 70 to 200 works, and ' +
              'nothing else needs changing.' +
              '\n-# If it looks identical afterwards, OBS is still holding the old size. ' +
              'Right click the source, Transform, Reset Transform.',
          ),
          text(
            '### The trophy pop\n```\n' + pop + '\n```\n' +
              '**Width 560, height 140.** Put it anywhere. It is empty until a trophy lands.' +
              '\n-# To place it, point the source at `' + pop + '?test=gold` first. That ' +
              'loops a fake card so you can drag it where you want it. Swap `gold` for ' +
              '`platinum`, `silver` or `bronze`, then set the URL back when you are done.',
          ),
          separator(),
          text(
            '-# Neither source names this server. They are your numbers, and the only way ' +
              'anybody finds out where they come from is you telling them.\n' +
              '-# The game on the bar comes from PlayStation, not from your Twitch ' +
              'category. If it is showing the wrong one, `/setgame` fixes it and takes ' +
              'itself off again.',
          ),
        ],
        COLOR.blurple,
      ),
    ],
    { ephemeral: true },
  );
}

async function flagTrophy(env, userId, { match, edition, trophyId, note, closesAt }) {
  if (closesAt) {
    return errorReply(
      'A closing date belongs to a whole game, not one trophy. ' +
        'Run `/flag` again with the date and no trophy.',
    );
  }

  /**
   * BLANK MEANS EVERY EDITION, exactly as it does for a game flag.
   *
   * This used to refuse: "this title has several editions, pick a version".
   * JFL__Leon found it immediately and was right to complain. Regional stacks
   * are separate np_comm_ids, so WWE All Stars had two and plenty of titles
   * have eight, and a mod flagging one broken trophy had to run the command
   * once per stack. Worse, the version dropdown could not tell the stacks apart
   * anyway, so it was asking for a choice it had not made possible.
   *
   * A shutdown kills every stack, so the default now matches the game flag:
   * leave version blank and the trophy is flagged wherever it exists under that
   * title. Naming a version still scopes it to that one.
   *
   * The reference edition is only used to work out WHICH trophy is meant. The
   * dropdown hands back an id, ids are per np_comm_id, so the id is resolved to
   * a name in the most-owned edition and the name is what travels.
   */
  const editions = await db.gameVersions(env, match.title);
  const reference = edition ?? editions[0] ?? match;
  const scoped = Boolean(edition);

  /**
   * EVERY TROPHY, for a game that is wholly gone.
   *
   * XDefiant is the case that earned this: entirely online, servers closed June
   * 2025, and the page said "some trophies here can no longer be earned" over a
   * list where every row looked perfectly normal. Clicking into a dead game
   * made it read as less serious than the row that got you there.
   *
   * Handled before the single-trophy path because there is no id to resolve and
   * no name to match across stacks: it is every row in scope, full stop.
   */
  if (String(trophyId) === ALL_TROPHIES) {
    const changed = await db.setAllTrophies(
      env,
      { title: match.title, npCommId: scoped ? reference.np_comm_id : null },
      { on: Boolean(note), note: note || null, by: note ? userId : null },
    );

    await db.setUnobtainable(env, match.title, {
      on: Boolean(note),
      note: note || null,
      by: note ? userId : null,
      closesAt: null,
      npCommId: scoped ? reference.np_comm_id : null,
    });

    const whereAll = scoped
      ? `**${reference.title}** on **${reference.platform ?? 'PlayStation'}**`
      : `**${match.title}**`;

    return reply(
      [
        container(
          [
            text(
              note
                ? `### \u26a0\ufe0f ${match.title} is gone\n` +
                  `All **${n(changed)}** trophies in ${whereAll} are flagged as no longer ` +
                  `earnable.\n\n-# ${note}\n\n` +
                  'The game now says nothing in it can be earned, rather than "some trophies", ' +
                  'and every trophy carries the mark.\n' +
                  '-# Nobody loses points for having earned them. Run `/flag` with the same ' +
                  'game and no note to clear it.'
                : `### Cleared\nAll **${n(changed)}** trophies in ${whereAll} are earnable ` +
                  'again, and the game is completable.',
            ),
          ],
          note ? COLOR.red : COLOR.green,
        ),
      ],
      { ephemeral: true },
    );
  }

  const row = await db.trophyRow(env, reference.np_comm_id, trophyId);
  if (!row) {
    return errorReply(
      'I could not find that trophy in that edition. Pick it from the dropdown rather than typing it.',
    );
  }
  const name = row.name || `Trophy #${trophyId}`;

  const moved = scoped
    ? await db.setTrophyUnobtainable(env, reference.np_comm_id, trophyId, {
        on: Boolean(note), note: note || null, by: note ? userId : null,
      })
      ? 1
      : 0
    : row.name
      ? await db.setTrophyUnobtainableByName(env, match.title, row.name, {
          on: Boolean(note), note: note || null, by: note ? userId : null,
        })
      : // An unnamed trophy cannot be matched across stacks, so it is flagged
        // where it was picked and the reply says so rather than pretending.
        (await db.setTrophyUnobtainable(env, reference.np_comm_id, trophyId, {
          on: Boolean(note), note: note || null, by: note ? userId : null,
        }))
        ? 1
        : 0;

  if (!moved) {
    return errorReply(`I could not find **${name}** to change. Nothing was touched.`);
  }

  /**
   * The rollup, over every edition that could have been touched.
   *
   * A game's flag is derived from its trophies, so flagging across stacks means
   * bringing each of those games into line. Counts come back in one query and
   * are read from the table rather than inferred from what was just written:
   * two mods flagging the same title at once would otherwise disagree.
   */
  const affected = scoped ? [reference] : editions.length ? editions : [match];
  const counts = new Map(
    (await db.deadCountsByEdition(env, affected.map((e) => e.np_comm_id)))
      .map((r) => [r.np_comm_id, r]),
  );

  for (const e of affected) {
    const c = counts.get(e.np_comm_id);
    const dead = Number(c?.dead) || 0;
    await db.setUnobtainable(env, e.title ?? match.title, {
      on: dead > 0,
      note: dead
        ? dead === 1
          ? `${c.one || 'One trophy'} can no longer be earned.`
          : `${dead} trophies can no longer be earned.`
        : null,
      by: dead ? userId : null,
      closesAt: null,
      npCommId: e.np_comm_id,
    });
  }

  const touched = affected.filter((e) => (Number(counts.get(e.np_comm_id)?.dead) || 0) > 0).length;
  const where = scoped
    ? `**${reference.title}** on **${reference.platform ?? 'PlayStation'}**`
    : `**${match.title}**`;
  const spread = scoped
    ? ' on that edition only, others untouched.'
    : moved > 1
      ? ` across all **${moved}** editions of the title.`
      : '.';

  if (!note) {
    return reply(
      [
        container(
          [
            text(
              `### Trophy cleared\n**${name}** is earnable again in ${where}${spread}` +
                (touched
                  ? `\n\n-# ${touched} edition${touched === 1 ? '' : 's'} still ` +
                    `${touched === 1 ? 'has' : 'have'} other flagged trophies, so ` +
                    `${touched === 1 ? 'it keeps its' : 'they keep their'} warning.`
                  : '\n\n-# That was the last one, so the game is completable again.'),
            ),
          ],
          COLOR.green,
        ),
      ],
      { ephemeral: true },
    );
  }

  return reply(
    [
      container(
        [
          text(
            `### ⚠️ ${name}\n` +
              `No longer earnable in ${where}${spread}\n\n` +
              `-# ${note}\n\n` +
              `The warning now shows everywhere ${scoped ? 'that edition' : 'the game'} appears.\n` +
              '-# Nobody loses points for having earned it. Run `/flag` with the same trophy and ' +
              'no note to clear this.',
          ),
        ],
        COLOR.red,
      ),
    ],
    { ephemeral: true },
  );
}


async function flagGame(interaction, env, userId, { title, note, closes, version, trophy, rename, shovelware }) {
  // MANAGE_MESSAGES, not MANAGE_GUILD.
  //
  // Martin made JFL__Leon a mod and he still could not run this. The gate was
  // copied from /unlink, which wants Manage Server because it rewrites who
  // somebody IS on the board. A normal Mod role does not carry Manage Server,
  // and should not have to: flagging a game is moderating content, the same
  // authority as deleting a message.
  //
  // Manage Server still passes, because anybody who has it can already do
  // strictly more than this.
  const perms = BigInt(interaction.member?.permissions ?? '0');
  const MANAGE_MESSAGES = 1n << 13n;
  const MANAGE_GUILD = 1n << 5n;
  const allowed = (perms & MANAGE_MESSAGES) === MANAGE_MESSAGES ||
    (perms & MANAGE_GUILD) === MANAGE_GUILD;
  if (!allowed) {
    return errorReply(
      'That one needs Manage Messages. Ask an admin to add it to your mod role.',
    );
  }

  const match = await db.findGame(env, title);
  if (!match) return errorReply(`I have no game called **${title}**.`);

  const clean = String(note ?? '').trim().slice(0, 300);

  /**
   * WHICH EDITION.
   *
   * Empty means every edition, which is what this command has always done and
   * is right for a server shutdown. A chosen version is a mod saying "only this
   * list", which they could not say before — Sea of Thieves on PS4 can die
   * while the PS5 list carries on.
   *
   * The value is an np_comm_id straight out of the dropdown, so it is checked
   * against the database rather than trusted: a mod can type into an
   * autocomplete box instead of picking from it, and a typo must not silently
   * flag nothing.
   */
  let edition = null;
  const wanted = String(version ?? '').trim();
  if (wanted) {
    edition = await db.gameById(env, wanted);
    if (!edition) {
      return errorReply(
        `**${wanted}** is not an edition I know. Pick one from the dropdown rather than typing it.`,
      );
    }
    if (String(edition.title).toLowerCase() !== String(match.title).toLowerCase()) {
      return errorReply(
        `That version is **${edition.title}**, not **${match.title}**. Pick the game again.`,
      );
    }
  }

  /**
   * RENAMING A GAME. `/flag <game> namechange:<what it should say>`
   *
   * Sony's own abbreviations are what land in `games.title` and Leon found two
   * that are simply wrong. There was no way to fix one: a hand edit in the D1
   * console loses to the scan's upsert the next time anybody who owns the game
   * runs /update.
   *
   * OWNER ONLY, and Martin asked for that in the same breath as the feature -
   * "i think only i should do it :)". It is a different kind of authority from
   * the rest of this command. A wrong flag is a warning nobody needed and the
   * game still works; a wrong rename is a game seventy people can no longer
   * find by typing its name, on a board where the autocomplete, the versions
   * dropdown and the flag itself all group BY NAME.
   *
   * `DISCORD_OWNER_ID` is the gate. Until it is set the fallback is Manage
   * Server, which the mod gate above does not require - so a Manage Messages
   * mod is still refused on an unconfigured deploy, and the feature is not
   * dead on arrival either.
   */
  const wantsRename = rename != null && String(rename).trim() !== '';
  if (wantsRename) {
    /**
     * NOT ALONGSIDE A FLAG. Accepting `namechange:` with `note:` and quietly
     * doing one of them is the same class of bug parseClosingDate refuses a bad
     * date for: the owner believes they did two things and finds out later they
     * did one.
     */
    if (clean || String(closes ?? '').trim() || String(trophy ?? '').trim()) {
      return errorReply(
        'One thing at a time. `namechange:` renames the game and nothing else, so run it on ' +
          'its own and flag afterwards.',
      );
    }

    const owner = String(env.DISCORD_OWNER_ID ?? '').trim();
    const isOwner = owner
      ? String(userId) === owner
      : (perms & MANAGE_GUILD) === MANAGE_GUILD;
    if (!isOwner) {
      return errorReply(
        'Renaming a game is owner only. Flagging is not, so the rest of `/flag` still works.',
      );
    }

    /**
     * The undo, spelled as a word rather than as an empty box, because an empty
     * `namechange:` is indistinguishable from not passing it at all and this
     * command already means something else with everything blank.
     */
    const raw = String(rename).trim();
    const undo = /^(reset|revert|original|psn)$/i.test(raw);

    if (!undo) {
      // Newlines and backticks would break the card it is printed on, and a
      // 300-character "title" is somebody pasting the wrong thing.
      if (/[\r\n`]/.test(raw)) {
        return errorReply('A title cannot contain line breaks or backticks.');
      }
      if (raw.length > 120) {
        return errorReply(`That is ${raw.length} characters. Titles cap at 120.`);
      }
    }

    let moved;
    try {
      moved = await db.renameGame(
        env,
        { title: match.title, npCommId: edition?.np_comm_id ?? null },
        undo ? null : raw,
      );
    } catch (err) {
      /**
       * Migration 026 adds the two columns this needs. Every other feature that
       * arrived with a migration carries this seatbelt, and the message names
       * the file rather than printing SQLite at somebody.
       */
      if (/title_psn|title_locked|no such column/i.test(String(err?.message ?? ''))) {
        return errorReply(
          'The rename columns are not in the database yet. Run migration ' +
            '`026-title-override.sql` and try again.',
        );
      }
      throw err;
    }

    if (!moved.length) return errorReply(`I have no game called **${md(match.title)}**.`);

    const scope = edition
      ? ` on **${md(edition.platform ?? 'PlayStation')}** only.`
      : moved.length > 1
        ? ` - all **${moved.length}** editions of the title.`
        : '.';

    return reply(
      [
        container(
          [
            text(
              (undo
                ? `### Name reset\n**${md(match.title)}** is back to what PSN calls it, ` +
                  `**${md(moved[0].title)}**${scope}`
                : `### Renamed\n**${md(match.title)}** now reads **${md(raw)}**${scope}`) +
                (undo
                  ? ''
                  : `\n\n-# PSN still calls it ${md(moved[0].title_psn || 'the same thing')}, ` +
                    'and the next scan will not overwrite this.' +
                    '\n-# `/flag <game> namechange:reset` puts it back.') +
                '\n\n-# Pages cache for five minutes, so give the site a moment.',
            ),
          ],
          undo ? COLOR.grey : COLOR.green,
        ),
      ],
      { ephemeral: true },
    );
  }

  /**
   * SWITCHING A GAME'S POINTS OFF. `/flag <game> shovelware:True`
   *
   * Martin, 30 November, on Stroke The Cat: *"its shovelware and needs the
   * points fixing"*, and he was right. 93% of owners platinum it and it still
   * paid 1,151 points, because three DLC bronzes sit at 0.1% - which is not
   * "0.1% could do it" but "99.9% never bought the kitten pack". PSN
   * denominates a DLC trophy against base-game owners, so for shovelware that
   * figure measures purchases and nothing else, and no rarity rule can tell
   * the two apart. Migration 044 has the whole working.
   *
   * MOD LEVEL, like the rest of this command, which is what was asked for -
   * *"mods cna just flag it and make it nill ?"*. Worth knowing that it is a
   * different KIND of authority from the unobtainable flag beneath it: that
   * one is a factual claim a mod can be checked on, this one is a judgement
   * that takes points off members who already earned them. If that ever turns
   * out to want narrowing, it is the same owner gate the rename above uses,
   * and nothing else changes.
   */
  if (shovelware != null) {
    /**
     * NOT ALONGSIDE A FLAG, for the reason the rename gives: a mod who passes
     * two things and gets one of them silently has been lied to.
     */
    if (clean || String(closes ?? '').trim() || String(trophy ?? '').trim() || wantsRename) {
      return errorReply(
        'One thing at a time. `shovelware:` switches a game\'s points off and nothing else, ' +
          'so run it on its own.',
      );
    }

    const lock = shovelware === true || String(shovelware).toLowerCase() === 'true';
    let touched;
    try {
      touched = await db.setPointsLocked(env, match.title, {
        on: lock,
        by: String(userId),
        npCommId: edition?.np_comm_id ?? null,
      });
    } catch (err) {
      // The seatbelt every migration-backed feature since 019 carries.
      if (/points_locked|no such column/i.test(String(err?.message ?? ''))) {
        return errorReply(
          'The shovelware columns are not in the database yet. Run migration ' +
            '`044-shovelware-lock.sql` and try again.',
        );
      }
      throw err;
    }

    if (!touched.length) return errorReply(`I have no game called **${md(match.title)}**.`);

    const scope = edition
      ? ` on **${md(edition.platform ?? 'PlayStation')}** only.`
      : touched.length > 1
        ? ` - all **${touched.length}** editions of the title.`
        : '.';
    const was = touched.reduce((n, g) => n + (Number(g.max_points) || 0), 0);

    return reply(
      [
        container(
          [
            text(
              (lock
                ? `### Points switched off\n**${md(match.title)}** no longer pays${scope}`
                : `### Points switched back on\n**${md(match.title)}** scores normally again${scope}`) +
                (lock && was
                  ? `\n\nIt was worth **${was.toLocaleString('en-GB')}** points.`
                  : '') +
                '\n\n-# Nothing has moved yet. Run Actions -> Admin -> rescore to re-price ' +
                'the board, then the change shows everywhere.' +
                (lock
                  ? '\n-# It also stops counting toward completion, in both directions.' +
                    '\n-# `/flag <game> shovelware:False` puts it back.'
                  : ''),
            ),
          ],
          lock ? COLOR.grey : COLOR.green,
        ),
      ],
      { ephemeral: true },
    );
  }

  /**
   * A bad date STOPS the whole command.
   *
   * The alternative — store the note and quietly drop the date — is the worst
   * outcome available: the mod believes they set a countdown, the countdown
   * never appears, and nobody finds out until the servers go off.
   */
  const parsed = parseClosingDate(closes);
  if (!parsed.ok) return errorReply(`That closing date did not work. ${parsed.reason}`);

  const closesAt = parsed.at;

  // A single trophy takes a different path entirely — different table, no
  // closing date, and a rollup onto the game afterwards.
  const wantsTrophy = String(trophy ?? '').trim();
  if (wantsTrophy) {
    return flagTrophy(env, userId, { match, edition, trophyId: wantsTrophy, note: clean, closesAt });
  }

  /**
   * A DATE ALONE DOES NOT KILL THE GAME. `/flag <game> closes:2027-03-15` means
   * "you have until March", not "it is over" — so `unobtainable` stays 0 and the
   * nightly rescore flips it when the day actually arrives. Only a note, which
   * is a moderator saying "this is broken now", sets the dead flag.
   */
  /**
   * A DATE MEANS "NOT YET", EVEN WITH A NOTE.
   *
   * This read `on: Boolean(clean)`, so a mod writing the obvious thing —
   * `/flag <game> closes:2027-03-15 note:"Servers shut down, online trophies
   * go with them"` — marked the game unobtainable THAT NIGHT, a year and a half
   * early, and the countdown they thought they were setting never mattered
   * because the game was already dead.
   *
   * The note is now the REASON for the countdown. The game stays fully playable
   * until the date, and `jobs/rescore.mjs` already prefers a stored note over
   * its own generated sentence when the clock runs out — so the mod's words are
   * what members read on the night it dies, which is the version worth having.
   *
   * A note with NO date still means "broken now", because that is a moderator
   * saying it is already gone. The case this drops — dead today AND closing in
   * March — was incoherent: once a game is dead, its closing date changes
   * nothing about how it renders or scores.
   */
  const editions = await db.setUnobtainable(env, match.title, {
    on: Boolean(clean) && !closesAt,
    note: clean || null,
    by: clean || closesAt ? userId : null,
    closesAt,
    npCommId: edition?.np_comm_id ?? null,
  });

  if (!clean && !closesAt) {
    /**
     * A BARE CLEAR CLEARS THE TROPHIES TOO.
     *
     * It did not, and said it had. `/flag <game>` with nothing else printed
     * "Flag cleared - completable again" in green while every flagged trophy in
     * the game kept its warning on every page, because this branch only ever
     * touched the games row. That is a false success, which is worse than an
     * error: nobody goes looking for a bug they have been told is fixed.
     *
     * "This game is fine now" can only mean everything in it is fine — and the
     * rollup agrees, since a game holding a flagged trophy is one the trophy
     * path would immediately re-flag anyway. Leaving the two out of step just
     * meant the next /flag on that game undid this one.
     */
    const lifted = await db.clearTrophyFlags(env, {
      title: match.title,
      npCommId: edition?.np_comm_id ?? null,
    });

    return reply(
      [
        container(
          [
            text(
              `### Flag cleared\n**${match.title}** is completable again` +
                (edition
                  ? ` on **${edition.platform ?? 'PlayStation'}**.`
                  : editions > 1 ? ` - all ${editions} editions.` : '.') +
                (lifted
                  ? `\n\n${lifted} flagged troph${lifted === 1 ? 'y' : 'ies'} cleared with it.`
                  : '') +
                `\n\n-# Run \`/flag\` with a note to put it back.` +
                `\n-# Pages cache for five minutes, so give the site a moment.`,
            ),
          ],
          COLOR.green,
        ),
      ],
      { ephemeral: true },
    );
  }

  // Two different messages, because they are two different situations and a mod
  // who set a countdown should not be told the game is dead.
  const spread = edition
    ? ` on **${edition.platform ?? 'PlayStation'}** only - other editions are untouched.`
    : editions > 1
      ? ` - applied to all **${editions}** editions of the title.`
      : '.';

  if (closesAt) {
    return reply(
      [
        container(
          [
            text(
              `### ⏳ ${match.title} is on the clock\n` +
                `**${closingLabel(closesAt)}**, and it stays fully playable until then` +
                spread +
                // The reason, when one was given. It shows beside the countdown
                // on the game page already, and it becomes the note members
                // read on the night the clock runs out.
                (clean ? `\n\n> ${clean}` : '') +
                `\n\nIt will show a countdown everywhere it appears, and it rises up ` +
                `\`/contested\` as the date gets closer. The night it passes, the bot marks ` +
                `it unobtainable on its own` +
                (clean ? `, using those words.` : '.') +
                `\n\n-# Nothing is unobtainable yet. Run \`/flag\` with a note and no date ` +
                `to mark it broken now, or with nothing else to clear it.`,
            ),
          ],
          COLOR.orange,
        ),
      ],
      { ephemeral: true },
    );
  }

  return reply(
    [
      container(
        [
          text(
            `### ⚠️ ${match.title} flagged\n> ${clean}\n\n` +
              `This shows on \`/game\`, in the backlog, and on the card whenever somebody ` +
              `starts or finishes it` +
              spread +
              `\n\n-# Recorded against you. Run \`/flag\` with no note to clear it.`,
          ),
        ],
        COLOR.orange,
      ),
    ],
    { ephemeral: true },
  );
}

async function runUpdate(interaction, env, ctx, userId) {
  const member = await db.memberByDiscordId(env, userId);
  if (!member) return errorReply('You are not registered yet. Run `/register` with your PSN ID.');

  const running = await db.hasRunningUpdate(env, member.psn_account_id);
  if (running) return errorReply('You already have an update running. Give it a minute.');

  ctx.waitUntil(dispatchScan(env, userId, interaction.token));

  // Which queue this member is actually standing in. A first-timer waits behind
  // other first-timers; everyone else waits behind other repeat updates. The
  // two never block each other, which is the entire point of the split.
  const lane = laneFor(member);
  const firstScan = lane === 'first';

  // Only scans in YOUR lane are ahead of you. Counting the other lane's
  // three-hour first scan against a two-minute refresh is how a queue estimate
  // becomes a lie.
  const active = (await db.activeScans(env)).filter(
    (s) => s.psn_online_id !== member.psn_online_id && Boolean(s.first_scan) === firstScan,
  );

  let kind = firstScan ? 'first' : 'now';
  let body = firstScan
    ? 'This one takes a while: a few minutes, or a couple of hours if you own thousands of games. ' +
      'You can close Discord, it carries on without you.'
    : 'Your results show up here when it is done.';

  if (active.length) {
    const ahead = active[0];
    const mins = Math.max(1, Math.round((Date.now() - ahead.started_at) / 60000));

    // The database only knows about scans that have STARTED. Anyone waiting
    // behind them is queued at GitHub, invisible from here — so ask GitHub.
    // Without this, the twelfth person in line is told "one person is ahead of
    // you", waits an hour, and reasonably concludes the bot is broken.
    const waiting = await queueDepth(env, lane);
    const position = Math.max(active.length, waiting) + 1;
    // First scans are the long ones; repeat updates are 2-4 minutes.
    const eta = position * (firstScan ? 25 : 3);

    kind = 'queue';
    body =
      `You're **${ordinal(position)}** in line, roughly **${eta} minutes**.\n` +
      `**${md(ahead.psn_online_id)}** is scanning now, ${mins} minute${mins === 1 ? '' : 's'} in.\n` +
      (firstScan
        ? '-# This is your first scan, so it is a long one. You can close Discord.'
        : // Discord only lets a reply be changed for fifteen minutes.
          eta > 10
          ? '-# Your results will be in the updates channel.'
          : '-# Your results show up here when it is your turn.');
  }

  /*
   * The nightly rescore shares this queue, so an update asked for while it runs waits for it
   * and nothing in the database says so. Martin sat looking at "Scanning" for four minutes.
   */
  if (!active.length && !firstScan && (await runsInWorkflow(env, 'nightly.yml'))) {
    kind = 'queue';
    body = 'Every score is being worked out again right now. Yours goes straight after, usually within five minutes.';
  }

  // Private, wherever they ran it. The finished card goes to #updates instead —
  // so someone hammering /update in #general fills #updates, not the channel
  // people are trying to talk in.
  const said = { now: 'Scanning your trophies', first: 'Your first scan', queue: 'You are in the queue' }[kind];
  return reply([waitingPicture(kind, said), text(body)], { ephemeral: true });
}

/**
 * How many scans are queued or running, straight from GitHub Actions.
 *
 * GitHub is the actual queue — `concurrency: queue: max` holds pending runs
 * there, and D1 never sees them because a row is only written once a scan
 * starts. Returns 0 on any failure: a wrong queue estimate is a far smaller
 * problem than /update falling over because the GitHub API had a moment.
 */
async function runsInWorkflow(env, file, timeoutMs = 800) {
  try {
    // HARD TIMEOUT. Discord gives an interaction three seconds, total. This
    // call is a nicety — it turns "queued" into "you're 4th, about 12 minutes"
    // — and a nicety must never be allowed to blow the deadline for the reply
    // itself. If GitHub is slow, we say nothing rather than saying nothing at
    // all, which is what a missed deadline actually looks like to the member:
    // "Kraken didn't respond in time".
    const res = await fetch(
      `https://api.github.com/repos/${env.GITHUB_REPO}/actions/workflows/${file}/runs` +
        `?per_page=30&exclude_pull_requests=true`,
      {
        signal: AbortSignal.timeout(timeoutMs),
        headers: {
          Authorization: `Bearer ${env.GITHUB_TOKEN}`,
          Accept: 'application/vnd.github+json',
          'User-Agent': 'platinum-intel-bot',
        },
      },
    );
    if (!res.ok) return null;
    const { workflow_runs = [] } = await res.json();
    return workflow_runs.filter((r) => r.status === 'queued' || r.status === 'in_progress').length;
  } catch {
    // null, not 0 — "I could not find out" and "nothing is running" lead to
    // opposite decisions in chooseLane(), and conflating them is how an
    // unreachable GitHub turns into a first scan stuck behind five updates.
    return null;
  }
}

/**
 * How many scans are queued or running in a lane, straight from GitHub Actions.
 *
 * GitHub is the actual queue — `concurrency: queue: max` holds pending runs
 * there, and D1 never sees them because a row is only written once a scan
 * starts. Returns 0 on any failure: a wrong queue estimate is a far smaller
 * problem than /update falling over because the GitHub API had a moment.
 */
const queueDepth = async (env, lane = 'update') =>
  (await runsInWorkflow(env, lane === 'first' ? 'scan-first.yml' : 'scan.yml')) ?? 0;

/**
 * Your position, plus whoever is directly above and below you.
 *
 * One either side, not two: five cards is a wall rather than an answer, and the
 * two extra were people nobody is racing. Knowing who is four hundred points
 * behind and closing motivates as much as knowing who you are chasing.
 */
async function rank(env, target) {
  const member = await db.memberByDiscordId(env, target);
  if (!member) return errorReply('That member is not on the board yet.');

  const neighbours = await db.neighbours(env, member.rank ?? 1, 1);
  // rankedCount, not memberCount. memberCount includes anyone registered but
  // mid-first-scan, which made /rank say "4th of 6" while the board underneath
  // it said "5 hunters" — and fed a wrong total into the tier boundaries.
  const total = await db.rankedCount(env);
  const buttons = [
    nearButton(member.psn_online_id),
    button('Refresh my stats', 'do:update', STYLE.PRIMARY),
    button('Share to channel', `share:rank:${target}`, STYLE.SECONDARY),
  ];

  // The picture from their page, when it still says the same as the board.
  const at = neighbours.findIndex((m) => m.discord_id === member.discord_id);
  const pic = rankPicture(member, {
    total,
    above: neighbours[at - 1] ?? null,
    below: neighbours[at + 1] ?? null,
    stamp: await db.linkCard(env, member.psn_account_id),
  });
  if (pic) {
    return reply([...pic, row(...buttons, button('View profile', `profile:${member.discord_id}`))], { ephemeral: true });
  }

  const cards = neighbours.map((m, i) =>
    memberCard(m, {
      total,
      highlight: m.discord_id === member.discord_id,
      above: neighbours[i - 1] ?? null,
      showTier: true,
    }),
  );

  return reply(
    [
      text(`**${md(member.psn_online_id)}** - ${ordinal(member.rank)} of ${n(total)}`),
      ...cards,
      row(...buttons),
    ],
    { ephemeral: true },
  );
}

/**
 * The FAQ, on demand.
 *
 * The same dropdown that lives on the home page, summoned anywhere. Costs
 * nothing to have both: the home page is where a new member finds it, and this
 * is what somebody types when they are already mid-argument in #general.
 */
function faq(env) {
  return reply(
    [
      container(
        [
          text('### Platinum Intel FAQ\nPick a topic. The answer comes back just to you.'),
          selectMenu('faq', 'Choose a topic…', faqOptions()),
        ],
        COLOR.blurple,
      ),
    ],
    { ephemeral: true },
  );
}

/**
 * Where you are on the board: a way to it, rather than a copy of part of it.
 *
 * This used to print the five either side. Martin took it out once the website could open
 * on your own row, because every name wrapped and the site is always right. /rank still says
 * who is just ahead and just behind.
 *
 * Buttons on messages from before that still call it, whoever's they are.
 */
async function leaderboard(env, viewerId) {
  const total = await db.rankedCount(env);
  if (!total) return errorReply('Nobody is on the board yet.');
  const me = await db.memberByDiscordId(env, viewerId);

  return reply(
    [
      text(me?.rank ? `You are **${ordinal(me.rank)}** of ${n(total)}.` : `**${n(total)}** hunters on the board.`),
      row(
        me?.rank
          ? nearButton(me.psn_online_id, 'Find me')
          : linkButton('Open the board', 'https://platinumintel.co.uk/leaderboard'),
        ...(env.DISCORD_GUILD_ID && env.DISCORD_LEADERBOARD_CHANNEL_ID
          ? [linkButton(
              '#leaderboard',
              `https://discord.com/channels/${env.DISCORD_GUILD_ID}/${env.DISCORD_LEADERBOARD_CHANNEL_ID}`,
            )]
          : []),
        ...(me?.rank ? [button('My rank', `rank:${viewerId}`)] : []),
      ),
    ],
    { ephemeral: true },
  );
}

/**
 * The website's scan feature, brought into Discord — except it knows who is
 * asking, so it shows what the game is worth to YOU with anything already
 * earned subtracted.
 */
/**
 * A title squeezed into a custom_id. Discord allows 100 characters and
 * "gamever:" spends eight of them; the rest is encoded so a colon or a space in
 * a game name cannot break the split. Cutting an encoded string can leave a
 * dangling "%2" that decodeURIComponent throws on, so the cut is made on whole
 * escapes.
 */
function customIdTitle(title) {
  const encoded = encodeURIComponent(String(title ?? ''));
  if (encoded.length <= 80) return encoded;
  return encoded.slice(0, 80).replace(/%[0-9A-Fa-f]?$/, '');
}

/**
 * "Worth to you", and this card meant the word "you" for the first time today.
 *
 * The trophy sums are the game's price list. Rarity is shared, so any two
 * members holding the same trophies produce the same figure — Martin and
 * JFL__Leon both read 1,400 on Borderlands 2 and compared notes, which is how
 * this was found. The real answers were 980 and 1,274.
 *
 * `/backlog` has always multiplied before printing a number, with a comment
 * saying why. This card, whose heading is literally the word "you", never did.
 *
 * PER-TROPHY VALUES STAY RAW and must. A trophy's worth is a property of the
 * trophy, identical for everybody; multiplying a 1-point trophy by anybody's
 * completion floors it to nothing and the top-three list turns into zeroes.
 * The line is: a trophy HAS a worth, a member BANKS a fraction of it.
 *
 * An unregistered member gets the raw figures, because there is no completion
 * to apply and a card that silently showed a stranger somebody else's currency
 * would be worse than one that shows the game's own.
 */
function worthLine(member, banked, fullValue, remaining, boost = { full: 0, left: 0 }) {
  const c = Number(member?.completion);
  if (!Number.isFinite(c) || c <= 0 || c >= 100) {
    return (
      `**Worth to you:** ${n(banked)} of ${n(fullValue)} points earned` +
      (remaining > 0 ? `\n-# ${n(remaining)} still on the table` : '')
    );
  }
  const left = applyCompletion(remaining, c, boost.left);
  return (
    `**Worth to you:** ${n(applyCompletion(banked, c, boost.full - boost.left))} of ` +
    `${n(applyCompletion(fullValue, c, boost.full))} points earned` +
    // The working, in the same shape /rank already uses. Without it the number
    // looks like it shrank for no reason, and the multiplier is the single
    // thing about this board that most needs explaining.
    `\n-# ${n(fullValue - boost.full)} rarity points \u00d7 ${pct(c)} completion` +
    (boost.full > 0 ? ` + ${n(boost.full)} time boost` : '') +
    (left > 0 ? ` \u00b7 ${n(left)} still on the table` : '')
  );
}

async function game(env, query, userId, pinned = null) {
  const member = await db.memberByDiscordId(env, userId);

  // Two lookups, because a title is not a game. PSN gives every edition its own
  // np_comm_id — GTA V on PS3, PS4 and PS5 are three separate trophy lists that
  // happen to share a name — and findGame() returned whichever one sorted
  // first. Martin got the PS3 list with no way out of it.
  //
  // So: resolve the NAME loosely (people type "gta v"), then resolve the
  // EDITION deliberately. `pinned` is set once somebody has picked one from the
  // dropdown; otherwise gameVersions() decides — the edition YOU own, else the
  // one most of the server owns, because that is the one being talked about.
  let found = pinned ? await db.gameById(env, pinned) : null;
  if (!found) {
    const match = await db.findGame(env, query);
    if (!match) {
      return errorReply(
        `Nobody here has played anything called **${query}** yet, so I have no rarity data for it. ` +
          'Once one member owns it, it shows up for everyone.',
      );
    }
    found = match;
  }

  const versions = await db.gameVersions(env, found.title, member?.psn_account_id ?? null);
  if (!pinned && versions.length > 1 && versions[0].np_comm_id !== found.np_comm_id) {
    found = (await db.gameById(env, versions[0].np_comm_id)) ?? found;
  }

  const trophies = await db.gameTrophies(env, found.np_comm_id);
  const mine = member ? await db.memberGame(env, member.psn_account_id, found.np_comm_id) : null;
  const earned = new Set(mine ? JSON.parse(mine.earned_ids || '[]') : []);

  const remaining = trophies.filter((t) => !earned.has(t.trophy_id));
  const worth = remaining.reduce((sum, t) => sum + (t.points || 0), 0);
  // What the whole game is worth at 100%, and what this member has taken out of
  // it so far. Martin: "i want it saying you have x amount out of x amount so
  // people can see how much the games worth still." A bare "worth to you"
  // figure answers what is left without ever saying what it is left OF, so a
  // big number and a nearly-finished game look identical.
  const fullValue = trophies.reduce((sum, t) => sum + (t.points || 0), 0);
  const banked = fullValue - worth;
  const boostIn = (list) => list.reduce((sum, t) => sum + (Number(t.boost) || 0), 0);
  const plat = trophies.find((t) => t.type === 'platinum');

  // PSN has told us nothing about this game — either it is old enough that Sony
  // stopped computing rarity, or new enough that it hasn't started. Its points
  // are estimates, and the card must say so. Rendering an unknown as
  // "0.00% earned · Ultra rare" is the worst of both: it looks like hard data
  // AND it claims the rarest band on PlayStation for a trophy we know nothing
  // about.
  const estimated = !trophies.some((t) => Number(t.earned_rate) > 0);

  const rarityOf = (t) =>
    Number(t.earned_rate) > 0
      ? `${pct(t.earned_rate)} earned · ${RARITY_BANDS[rarityBand(t.earned_rate)]}` +
        (found.local_started > 0 ? ` · ${n(t.local_earned ?? 0)}/${n(found.local_started)} here` : '')
      : 'rarity not published · estimated';

  const top = [...remaining]
    .sort((a, b) => (b.points || 0) - (a.points || 0))
    .slice(0, 3)
    .map(
      (t, i) =>
        // `name` is null until the scan has backfilled it — see backfillNames()
        // in jobs/scan.mjs. Printing it raw is where "1. null · bronze" came
        // from. A game gets its names on the next scan that touches it, so this
        // fallback is temporary for any given game but must never render null.
        `**${i + 1}.** ${t.name || `Trophy #${t.trophy_id}`} · *${t.type}*\n` +
        `-# ${rarityOf(t)} · **+${n(t.points)} point${t.points === 1 ? '' : 's'}**`,
    );

  const owners = await db.gameOwners(env, found.np_comm_id);

  return reply(
    [
      container(
        [
          section(
            [
              `## ${found.title}${clockMark(found)}\n-# ${found.platform ?? 'PlayStation'} · ${n(found.trophy_count)} trophies`,
              worthLine(member, banked, fullValue, worth, { full: boostIn(trophies), left: boostIn(remaining) }) +
                (mine ? `\n**Your progress:** ${mine.progress}%` : '\n**Your progress:** not started'),
              plat
                ? `**Plat rarity:** ${Number(plat.earned_rate) > 0
                    ? `${pct(plat.earned_rate)} · ${RARITY_BANDS[rarityBand(plat.earned_rate)]}`
                    : 'not published by PSN'}`
                : '',
            ].filter(Boolean),
            thumbnail(found.icon_url || FALLBACK_AVATAR, found.title),
          ),
          // Above the points, deliberately. Somebody deciding whether to start
          // a game needs to know it cannot be finished BEFORE they read what it
          // is worth, not in a footnote underneath.
          // A DEADLINE GOES HERE TOO, and it is the more useful of the two.
          // "Cannot be finished" stops somebody starting; "you have 12 days"
          // starts them tonight. This card is where that decision gets made.
          ...(closingState(found) === CLOSING
            ? [text(
                `> ### ${isUrgent(found.closes_at) ? '⏳' : '🕒'} This one ${closingLabel(found.closes_at)}\n` +
                  `> Everything in it is still earnable until then.${
                    found.unobtainable_note ? ` ${found.unobtainable_note}` : ''
                  }`,
              )]
            : []),
          ...(found.unobtainable
            ? [text(
                `> ### ⚠️ Some trophies here cannot be earned\n> ${
                  found.unobtainable_note || 'Flagged by a mod. Ask in chat for the detail.'
                }`,
              )]
            : []),
          separator(),
          text(['**Biggest earners left**', ...top].join('\n')),
          separator(),
          ...(estimated
            ? [text(
                '-# **PSN has not published rarity for this game.** Every value above is an ' +
                  'estimate. What a typical trophy is worth, and is deliberately on the low ' +
                  'side, because guessing high is how a leaderboard gets farmed. New releases ' +
                  'usually get real figures within a few weeks and this corrects itself.',
              )]
            : []),
          text(
            `-# ${n(owners.completed)} of ${n(owners.total)} members here have 100%'d this` +
              (owners.fastest ? ` · first was **${owners.fastest}**` : ''),
          ),
          // Local rarity is invisible unless the card says it out loud — the
          // points just quietly differ from what PSNProfiles would tell you,
          // and that reads as a bug rather than as the system working.
          // Layer two, said out loud. Without this the points just quietly
          // differ from PSNProfiles and it reads as a bug rather than as the
          // best part of the system.
          ...(found.local_started > 1
            ? [text(
                `-# **${n(found.local_started)}** members here own this. Every trophy is worth ` +
                  'more while people are still stuck on it, and settles back to its normal ' +
                  'value once everyone who owns it has finished, so somebody else picking ' +
                  'this up right now makes it worth more to you.',
              )]
            : []),
          // A select menu has to sit alone in its own ActionRow — Discord
          // rejects the whole message if a button shares the row.
          ...(versions.length > 1
            ? [
                selectMenu(
                  `gamever:${customIdTitle(found.title)}`,
                  'Different version?',
                  versions.slice(0, 25).map((v) => ({
                    label: `${v.platform || 'PlayStation'} · ${n(v.trophy_count)} trophies`,
                    value: v.np_comm_id,
                    description:
                      (v.mine ? 'You own this one' : `${n(v.owners)} here own it`) +
                      (v.np_comm_id === found.np_comm_id ? ' · showing now' : ''),
                  })),
                ),
              ]
            : []),
          row(button("Who's played it", `owners:${found.np_comm_id}`)),
        ],
        COLOR.blurple,
      ),
    ],
    { ephemeral: true },
  );
}

const SORT_LABEL = {
  value: 'biggest prize first',
  nearly: 'closest to finished first',
  quick: 'most points per trophy left',
  rare: 'rarest platinum first',
  // batzclaw's idea. The other four all assume you want the biggest thing you
  // can find; this one assumes you want to clear the shelf.
  small: 'smallest jobs first',
};

/**
 * What to play next. The old bot told you your backlog was 280 games and left
 * you to it; this ranks them by what finishing them is actually worth.
 */
/**
 * A private copy of the standing #contested board.
 *
 * Same query, same card, no member argument — being stuck is a property of the
 * server rather than of whoever asked. Kept ephemeral like everything else so
 * running it in #general does not bury the chat.
 */
async function contested(env) {
  const rows = rankContested(await db.contested(env));
  return reply([contestedBlocks(rows, { standing: false })], { ephemeral: true });
}

async function backlog(env, userId, sort) {
  const member = await db.memberByDiscordId(env, userId);
  if (!member) return errorReply('You are not registered yet. Run `/register` with your PSN ID.');

  const rows = await db.backlog(env, member.psn_account_id, sort, 5);
  if (!rows.length) {
    return errorReply('Nothing unfinished on record yet. Run `/update` first.');
  }

  // Worth TO THIS MEMBER, not the game's raw worth. `remaining_points` is the
  // rarity value; what actually lands in their score is that multiplied by
  // their completion. Showing the raw figure would promise a 70.41% member 249
  // points and then pay them 175 — on the one card in the whole bot whose job
  // is to make finishing things look worth doing.
  //
  // Still an UNDERSTATEMENT, and deliberately so: finishing a game also lifts
  // completion, which re-prices the entire library. We can't price that here
  // without storing the completion numerator and denominator, so the card
  // promises the floor and the update pays more. Better that way round.
  const worth = (g) => applyCompletion(g.remaining_points, member.completion, g.remaining_boost);

  const lines = rows.map((g, i) => {
    const band = g.plat_rate != null ? ` · ${RARITY_BANDS[rarityBand(g.plat_rate)]}` : '';
    const value = worth(g);
    // The warning rides on the title, because this is the one card that is
    // actively telling somebody to go and finish a game — recommending a
    // 100%-impossible game without saying so is the worst thing it could do.
    const warn = g.unobtainable ? ' ⚠️' : '';
    return (
      `**${i + 1}. ${g.title}**${warn} - +${n(value)} point${value === 1 ? '' : 's'}\n` +
      `-# ${n(g.remaining_trophies)} troph${g.remaining_trophies === 1 ? 'y' : 'ies'} left · ${g.progress}% done${band}` +
      (g.unobtainable ? `\n-# ⚠️ ${g.unobtainable_note || 'Has unobtainable trophies.'}` : '')
    );
  });

  // The line that makes it more than a to-do list.
  const projected = member.points + rows.slice(0, 3).reduce((s, g) => s + worth(g), 0);
  const wouldBe = await db.rankForPoints(env, projected);
  const gain = (member.rank ?? 0) - wouldBe;
  const passed = gain > 0 ? await db.membersBetween(env, wouldBe, member.rank) : [];

  return reply(
    [
      container(
        [
          text(
            `## ${md(member.psn_online_id)}'s backlog\n` +
              `-# ${n(member.projects - member.completed)} unfinished · ${SORT_LABEL[sort] ?? SORT_LABEL.value}\n\n` +
              lines.join('\n\n'),
          ),
          separator(),
          text(
            gain > 0
              ? `-# Finishing the top 3 would put you at **${ordinal(wouldBe)}** - up ${gain} place${gain === 1 ? '' : 's'}` +
                (passed.length ? `, past ${passed.slice(0, 2).map((p) => `**${md(p.psn_online_id)}**`).join(' and ')}.` : '.')
              : `-# Finishing the top 3 keeps you at **${ordinal(member.rank)}** - nobody close enough to catch.`,
          ),
          ...(member.completion < 100
            ? [text(
                `-# Worth at your ${pct(member.completion)} completion, and finishing these raises it, ` +
                  'so every other game you own pays more too.',
              )]
            : []),
          // Every sort, with the one you're looking at highlighted. The default
          // had no button at all, so clicking any of the others was a one-way
          // trip — you could never get back to the biggest-prize list without
          // running the command again.
          //
          // FIVE IS THE CEILING: Discord allows five buttons per ActionRow, so
          // a sixth sort needs a second row rather than another entry here.
          row(
            ...[
              ['Biggest prize', 'value'],
              ['Nearly done', 'nearly'],
              ['Best value', 'quick'],
              ['Rarest first', 'rare'],
              ['Smallest', 'small'],
            ].map(([label, key]) =>
              button(label, `bl:${key}`, key === (sort ?? 'value') ? STYLE.PRIMARY : STYLE.SECONDARY),
            ),
          ),
        ],
        COLOR.green,
      ),
      // Private, like everything else except the board itself. #leaderboard is
      // the one public surface; a hundred members running /backlog in #general
      // would bury the conversation the server exists for.
    ],
    { ephemeral: true },
  );
}

/** The profile in words, for when there is no picture or it no longer agrees with the board. */
async function profileWords(env, m, total) {
  const tier = TIERS[tierFor(m.rank, total)];
  const [best, finished] = await Promise.all([
    db.bestGame(env, m.psn_account_id),
    db.recentlyFinished(env, m.psn_account_id),
  ]);

  const lines = [
    // "4th — Silver". The "of 5" was noise: the leaderboard already says how
    // many people are on it, and a card should read like a name badge.
    `**${ordinal(m.rank)}** - ${tier.name}`,
    `**Points** ${n(m.points)}  ·  **Completion** ${pct(m.completion)}`,
    `**Games** ${n(m.projects)} started, ${n(m.completed)} finished`,
  ];

  // Show the working. The score is rarity points x completion, and a member who
  // can see both halves understands instantly why finishing old games pays —
  // which no amount of explaining in #rules ever achieves.
  if (m.raw_points > 0 && m.completion < 100) {
    const boost = boostWithin(m.raw_points, m.points, m.completion);
    lines.push(
      `-# ${n(m.raw_points - boost)} rarity points × ${pct(m.completion)} completion${
        boost > 0 ? `, plus about ${n(boost)} in time boosts` : ''}. ` +
        `${n(m.raw_points - m.points)} still waiting in the backlog.`,
    );
  }

  if (m.rarest_name || m.rarest_game) {
    lines.push(
      `**Rarest owned** ${Number(m.rarest_rate).toFixed(2)}%` +
        (m.rarest_game ? ` - ${m.rarest_game}` : ''),
    );
  }
  if (best) lines.push(`**Best game** ${best.title} - ${n(best.points)} pts at ${best.progress}%`);

  const blocks = [
    container(
      [
        section(
          [`## ${md(m.psn_online_id)}`, trophyLine(m), lines.join('\n')],
          thumbnail(m.avatar_url || FALLBACK_AVATAR, m.psn_online_id),
        ),
      ],
      tier.color,
    ),
  ];

  if (finished.length) {
    blocks.push(
      container(
        [text(`### Recently finished\n${finished.map((f) => `✅ ${f.title}${f.platform ? ` · ${f.platform.replace(/,/g, ' / ')}` : ''}`).join('\n')}`)],
        COLOR.green,
      ),
    );
  }
  return blocks;
}

/**
 * A member's profile — the stuff that doesn't fit on a leaderboard row.
 *
 * Used to just re-render /rank, which was pointless when you had clicked it
 * FROM /rank. What people actually want to know about somebody is not their
 * position, which they can already see, but what they have done: the rarest
 * thing they own, their best game, what they have been finishing lately.
 *
 * And when you look at someone else, the most useful section is the last one —
 * games you BOTH own where they are further ahead. That turns "they are better
 * than me" into "here are four games where they know something I don't", which
 * is the seed of the co-op idea.
 */
async function profile(env, targetId, viewerId) {
  const m = await db.memberByDiscordId(env, targetId);
  if (!m) return errorReply('That member is not on the board yet.');

  const total = await db.rankedCount(env);
  const pic = profilePicture(m, { total, stamp: await db.linkCard(env, m.psn_account_id, 'profile') });
  const blocks = pic ? [pic] : await profileWords(env, m, total);

  // Only when looking at somebody else, and only if you actually overlap.
  if (viewerId && viewerId !== targetId) {
    const me = await db.memberByDiscordId(env, viewerId);
    if (me?.psn_account_id) {
      const ahead = await db.aheadOfMe(env, m.psn_account_id, me.psn_account_id);
      if (ahead.length) {
        blocks.push(
          container(
            [
              text(
                `### Where they're ahead of you\n` +
                  ahead
                    .map((a) => `▫️ **${a.title}** - them ${a.their_progress}%, you ${a.my_progress}%`)
                    .join('\n'),
              ),
            ],
            COLOR.orange,
          ),
        );
      }
    }
  }

  blocks.push(
    row(
      button(viewerId === targetId ? 'My rank' : 'Their rank', `rank:${targetId}`),
      nearButton(m.psn_online_id, viewerId === targetId ? "Who's near me" : "Who's near them"),
      linkButton('Full page', `https://platinumintel.co.uk/hunter/${encodeURIComponent(m.psn_online_id)}`),
    ),
  );

  return reply(blocks, { ephemeral: true });
}

// ------------------------------------------------------------ components ---

async function handleComponent(interaction, env, ctx) {
  // `share:rank:123` has two colons, so the rest is kept intact rather than
  // split away and lost.
  const [action, ...rest] = interaction.data.custom_id.split(':');
  const arg = rest.join(':');
  const userId = interaction.member?.user?.id ?? interaction.user?.id;

  switch (action) {
    case 'faq': {
      // A select menu sends its choice in data.values, not in the custom_id —
      // the custom_id is fixed for the life of the message.
      const chosen = interaction.data.values?.[0];
      const body = faqSection(chosen, env);
      if (!body) return errorReply('That topic has moved. Try the dropdown again.');
      return reply([container([text(body)], COLOR.blurple)], { ephemeral: true });
    }
    case 'lb':
      return leaderboard(env, userId);
    case 'bl':
      return { ...update((await backlog(env, userId, arg)).data.components) };
    case 'profile':
      return profile(env, arg, userId);
    case 'rank':
      return rank(env, arg);
    case 'do':
      return runUpdate(interaction, env, ctx, userId);
    case 'share': {
      // The escape hatch from everything being private: /rank is ephemeral, so
      // this is how you put your card in the channel deliberately rather than
      // by default.
      const [, target] = arg.split(':');
      const card = await rank(env, target || userId);
      return { type: REPLY.MESSAGE, data: { ...card.data, flags: 32768 } };
    }
    case 'gamecard':
      // From the #new-projects and #completed cards. The np_comm_id is carried
      // straight through, so the edition somebody actually played is the
      // edition they get — no title search, nothing to guess wrong.
      return game(env, '', userId, arg);
    case 'gamever': {
      // The value carries the np_comm_id, which IS the edition — so nothing
      // needs re-searching. The title in the custom_id is only there to give
      // game() something to fall back on if the row has since been deleted.
      const chosen = interaction.data.values?.[0];
      if (!chosen) return errorReply('Nothing picked. Try the dropdown again.');
      let title = arg;
      try {
        title = decodeURIComponent(arg);
      } catch {
        // A truncated custom_id can end mid-escape. The title is only a
        // fallback here anyway — the chosen np_comm_id is what matters.
      }
      const card = await game(env, title, userId, chosen);
      return { ...update(card.data.components) };
    }
    case 'owners': {
      const list = await db.gameOwnerList(env, arg, 15);
      return reply(
        [
          container(
            [
              text(
                `### Played by\n${list
                  .map((o) => `${o.progress === 100 ? '✅' : '▫️'} **${md(o.psn_online_id)}** - ${o.progress}%`)
                  .join('\n')}`,
              ),
            ],
            COLOR.orange,
          ),
        ],
        { ephemeral: true },
      );
    }
    case 'changelog':
      return changelog(env, Number(arg));
    default:
      return errorReply('That button has expired.');
  }
}

/** What actually changed in an update, straight from the database. */
async function changelog(env, updateId) {
  const rows = await db.changelogFor(env, updateId);
  if (!rows.length) {
    return reply(
      [
        container(
          [
            text(
              `### Nothing changed in Update No. ${updateId}\n\n` +
                `No new trophies since the previous scan, so there's nothing to list. ` +
                `Your points can still move on an update like this. Trophies you already ` +
                `own shift in rarity as other players earn them.`,
            ),
          ],
          COLOR.grey,
        ),
      ],
      { ephemeral: true },
    );
  }

  const total = await db.changelogCount(env, updateId);
  const icon = { new: '🆕', completed: '✅', progress: '📈' };
  /**
   * "100% → 100%" IS TRUE AND READS AS A BUG. PrimalxFear reported it twice, on
   * 23 September and again on 5 October: "Minecraft: PlayStation(R)4 Edition
   * Set 2 - 100% -> 100% - +1 trophies - +445 pts".
   *
   * Nothing is wrong with it. He had finished every trophy the list held, Sony
   * added one, he earned that too, and he is at 100% of a bigger list than
   * before. The percentage genuinely did not move; the game underneath it grew.
   * The September fix was to the SCORING of those DLC trophies - which worked,
   * hence the +445 - and this line was left saying the same number twice.
   *
   * So an arrow is only drawn when something moved. Same rule the rank line has
   * carried since it would otherwise have printed "3rd → 3rd".
   */
  const lines = rows.map((c) => {
    const what =
      c.kind === 'new'
        ? `started (${c.progress_to}%)`
        : c.progress_from === c.progress_to
          ? `${c.progress_to}%`
          : `${c.progress_from}% → ${c.progress_to}%`;
    const gained = c.trophies_gained > 0 ? ` · +${n(c.trophies_gained)} trophies` : '';
    const worth = c.points_gained > 0 ? ` · +${n(c.points_gained)} pts` : '';
    return `${icon[c.kind] ?? '•'} **${c.title}** - ${what}${gained}${worth}`;
  });

  // Ruthless about length. A first scan can change thousands of games and
  // Discord allows 4,000 characters, so build up to the limit and stop.
  const kept = [];
  let used = 0;
  for (const line of lines) {
    if (used + line.length + 1 > 3400) break;
    kept.push(line);
    used += line.length + 1;
  }
  const hidden = total - kept.length;

  return reply(
    [
      container(
        [
          text(`### Update No. ${updateId}: what changed`),
          text(kept.join('\n')),
          text(
            hidden > 0
              ? `-# Showing the ${kept.length} most valuable of ${n(total)} games changed.`
              : `-# ${n(total)} game${total === 1 ? '' : 's'} changed.`,
          ),
        ],
        COLOR.blurple,
      ),
    ],
    { ephemeral: true },
  );
}

/**
 * The dropdown, on every keystroke.
 *
 * Discord fires this the moment the field is focused and again as they type,
 * and gives us three seconds to answer. So the cost that matters is not "per
 * command" but "per letter", multiplied by every mod who ever opens /flag.
 */
const GAME_FIELDS = new Set(['game', 'title']);
/**
 * `/rivals` offers PEOPLE, not games, and `remove` offers only the people
 * already on your list — so taking somebody off is picking from what is there
 * rather than remembering how they spell their PSN ID.
 */
const MEMBER_FIELDS = new Set(['add', 'remove']);

/**
 * How long a game takes, which decides its time boost. Mods only.
 *
 * WITH NOTHING TO CHANGE IT JUST ANSWERS, because "why has this got no boost" is
 * the question a mod is asked and this is where they look.
 *
 * ONE EDITION AT A TIME, unlike /flag. GTA V on PS5 is twelve minutes for anybody
 * who carried their PS4 save over, so a time for one list is wrong for the other.
 */
async function gameTime(interaction, env, userId, { title, version, hours, idle, reset }) {
  const perms = BigInt(interaction.member?.permissions ?? '0');
  // Manage Messages or Manage Server, the same as /flag.
  if (!(perms & (1n << 13n)) && !(perms & (1n << 5n))) {
    return errorReply('That one needs Manage Messages. Ask an admin to add it to your mod role.');
  }

  const match = await db.findGame(env, title);
  if (!match) return errorReply(`I have no game called **${md(title)}**.`);

  let id = String(version ?? '').trim();
  if (!id) {
    const editions = await db.gameVersions(env, match.title);
    if (editions.length > 1) {
      return errorReply(
        `**${md(match.title)}** has ${editions.length} versions and they can take different ` +
          'times. Run it again and pick one in `version`.',
      );
    }
    id = editions[0]?.np_comm_id ?? match.np_comm_id;
  }
  let game = await db.gameById(env, id);
  if (!game) return errorReply('That is not a version I know. Pick one from the dropdown rather than typing it.');
  if (String(game.title).toLowerCase() !== String(match.title).toLowerCase()) {
    return errorReply(`That version is **${md(game.title)}**, not **${md(match.title)}**. Pick the game again.`);
  }
  if (!('time_typed' in game)) {
    return errorReply('The time boost is not in the database yet. Run Actions -> Admin -> migrate first.');
  }

  const back = reset === true;
  if ([hours != null, idle != null, back].filter(Boolean).length > 1) {
    return errorReply('One thing at a time. Use `hours`, `idle` or `reset`, not two of them together.');
  }
  const typed = hours == null ? undefined : Math.round(Number(hours) * 10) / 10;
  if (typed !== undefined && !(typed >= 1 && typed <= 5000)) {
    return errorReply('`hours` has to be between 1 and 5,000.');
  }
  if (typed !== undefined && !isTimed(game.platform)) {
    return errorReply('The time boost is PS4 and PS5 for now. PS3 and Vita are coming later.');
  }

  const changing = typed !== undefined || idle != null || back;
  if (changing) {
    await db.setGameTime(env, id, {
      hours: back ? null : typed,
      idle: back ? false : idle ?? undefined,
      by: userId,
    });
    game = await db.gameById(env, id);
  }

  const due = Number(game.max_points) > 0 ? timeBoost(game) : 0;
  const paid = Number(game.boost) || 0;
  const time = gameHours(game);
  const people = Number(game.time_people) || 0;
  const lines = [`### ${md(game.title)}\n${md(game.platform ?? 'PlayStation')}`];

  if (Number(game.time_idle) === 1) lines.push('**Idle game.** No time boost.');
  else if (time === null) lines.push('**No time yet**, so no boost.');
  else if (time === 0) lines.push('**Under 10 hours** for everybody here who finished it, so no boost.');
  else {
    lines.push(
      `**${n(Math.round(time))} hours**, ` +
        (game.time_typed != null
          ? 'typed in by a mod.'
          : people
            ? `from ${n(people)} ${people === 1 ? 'person' : 'people'} here who finished it and stopped.`
            : 'from the other version of it, which has the same number of trophies.'),
    );
    lines.push(
      due
        ? `**+${n(due)}** points for finishing the main game.`
        : Number(game.max_points) > 0
          ? 'Under 20 hours, so no boost.'
          : 'This game pays no points, so it gets no boost either.',
    );
  }
  if (due !== paid) {
    lines.push(
      `-# It is paying +${n(paid)} until the board is re-priced, at 3am or with Actions -> Admin -> rescore.`,
    );
  }
  if (changing && !back) lines.push('-# `reset:True` puts it back to our own members\u2019 time.');

  return reply([container([text(lines.join('\n\n'))], changing ? COLOR.green : COLOR.grey)], { ephemeral: true });
}

/** /flag's dependent dropdowns: both read the options already chosen. /time shares the first. */
const FLAG_FIELDS = new Set(['version', 'trophy']);

/**
 * The sentinel the trophy dropdown hands back for "every trophy in this game".
 *
 * A star rather than a number, because every real value in that field is a
 * trophy id and PSN ids are integers. Nothing a member could type collides
 * with it, and nothing in the database can either.
 */
const ALL_TROPHIES = '*';

/**
 * TWO LETTERS BEFORE WE ASK THE DATABASE.
 *
 * A focused-but-empty box already has a good answer — their own library — and
 * a single letter has no good answer at all: "a" matches a third of the games
 * ever released and the twenty-five it returns are a lottery. Both of those
 * cases now cost one small indexed read instead of a search, and the search
 * only runs once the mod has typed enough for it to mean something.
 */
const MIN_QUERY = 2;

/**
 * The supporter star. Mods only.
 *
 * COSMETIC, AND THE REPLY SAYS SO OUT LOUD. Every time a mod runs this they are
 * told, in the confirmation, that it changes nothing about points or rank —
 * because the pressure to make supporters "worth something" arrives later, it
 * always sounds reasonable at the time, and the place to hold the line is where
 * the decision is actually made rather than in a comment nobody opens.
 *
 * THE NUMBER IS A TOTAL, NOT AN INCREMENT. Running it twice with the same value
 * leaves the same result. A mod re-running a command after Discord times out is
 * the most ordinary thing in the world and it must never double anybody's star.
 */
async function setSupporterStar(interaction, env, targetId, months) {
  const actor = interaction.member?.permissions ?? '0';
  if ((BigInt(actor) & 8192n) !== 8192n) {
    return errorReply('That command is for mods.');
  }

  const m = Math.max(0, Math.floor(Number(months) || 0));
  const member = await db.memberByDiscordId(env, targetId);
  if (!member) {
    return errorReply('That member is not on the board yet. They need to register first.');
  }

  const changed = await db.setSupporter(env, targetId, m);
  if (!changed) return errorReply('Nothing was updated. Is that member registered?');

  const tier = supporterTier(m);
  return reply(
    [
      container(
        [
          text(
            m === 0
              ? `Removed the supporter star from **${md(member.psn_online_id)}**.`
              : `⭐ **${md(member.psn_online_id)}** is now a **${tier.name}** supporter ` +
                `at ${m} month${m === 1 ? '' : 's'}.`,
          ),
          text(
            '-# Cosmetic only. It changes nothing about their points, rank, tier or ' +
              'position on the board.',
          ),
        ],
        m === 0 ? COLOR.grey : COLOR.green,
      ),
    ],
    { ephemeral: true },
  );
}

/**
 * Rivals. A private watchlist of up to five hunters.
 *
 * ONE COMMAND FOR ALL OF IT. `/rivals` shows the board; `/rivals add:` and
 * `/rivals remove:` change it and then show the board, because the thing you
 * want after editing a list is to see the list. Splitting this into subcommands
 * would make somebody learn a verb before they could look at anything.
 *
 * EPHEMERAL, ALWAYS. A watchlist is nobody else's business, and "who is
 * watching me" is a question this board should not be able to answer out loud.
 * Nothing about rivals appears on the website for the same reason.
 *
 * THE RULES LIVE IN shared/rivals.mjs, not here — so the answers are the same
 * however this is reached, and every one of them can be tested without building
 * a fake Discord interaction.
 */
async function rivals(env, viewerId, add, remove) {
  const me = await db.memberByDiscordId(env, viewerId);
  if (!me) {
    return errorReply('You are not on the board yet. `/register` with your PSN ID first.');
  }

  let ids = parseRivals(me.rivals);
  let note = '';

  // Resolve by PSN online id, which is what the autocomplete offers and what
  // somebody would type from memory. Stored as account ids, so a rename on PSN
  // cannot silently drop somebody off a list.
  const target = async (name) => (name ? db.memberByOnlineId(env, String(name).trim()) : null);

  if (add) {
    const them = await target(add);
    const res = addRival(ids, them?.psn_account_id, {
      self: me.psn_account_id,
      name: them ? md(them.psn_online_id) : 'They',
    });
    if (res.error) return errorReply(res.error);
    ids = res.ids;
    await db.setRivals(env, viewerId, serialiseRivals(ids));
    note = `Now watching **${md(them.psn_online_id)}**.`;
  }

  if (remove) {
    const them = await target(remove);
    const res = removeRival(ids, them?.psn_account_id, {
      name: them ? md(them.psn_online_id) : 'They',
    });
    if (res.error) return errorReply(res.error);
    ids = res.ids;
    await db.setRivals(env, viewerId, serialiseRivals(ids));
    note = `Stopped watching **${md(them.psn_online_id)}**.`;
  }

  const [rows, total] = await Promise.all([db.rivalRows(env, ids), db.rankedCount(env)]);

  if (!rows.length) {
    return reply(
      [
        container(
          [
            text('## Your rivals\nNobody yet.'),
            text(
              'Add up to ' + MAX_RIVALS + ' hunters with `/rivals add` and this becomes a ' +
                'little board of just them and you: the people you are actually racing, ' +
                'without the other sixty-odd in the way.\n' +
                '-# Only you can see this message. The list itself shows on your hunter page.',
            ),
          ],
          COLOR.blurple,
        ),
      ],
      { ephemeral: true },
    );
  }

  return reply(
    [
      text(
        `## Your rivals\n-# ${rows.length} of ${MAX_RIVALS} · ${ordinal(me.rank)} of ` +
          `${n(total)} overall${note ? ` · ${note}` : ''}`,
      ),
      ...rivalBlocks(me, rows, total),
      text(
        '-# Only you can see this message; the list shows on your hunter page. '
          + '`/rivals add` or `/rivals remove` to change it.',
      ),
    ],
    { ephemeral: true },
  );
}

/**
 * Every edition of the game somebody has typed into the `game` box.
 *
 * THE PICKERS WERE STRICTER THAN THE COMMAND, and that is the whole bug.
 * `/flag` resolves its game with findGame(), which falls back to a LIKE, so it
 * finds a title however it was typed. The version and trophy dropdowns matched
 * `title = ?` exactly. So a mod could type a game the command would happily
 * flag, and get "No options match your search" out of both dropdowns with no
 * clue why.
 *
 * JFL__Leon on Uncharted 2, which is where this came from: "bot cant find any
 * trophies or versions for uncharted 2 ps3". The box in his screenshot has the
 * game in it. The dropdown underneath is empty.
 *
 * A title only reaches the game dropdown if somebody here owns it, so anything
 * older or more obscure has to be typed by hand, and by hand is exactly when
 * the trademark sign, the colon and the capitals stop matching. The exact
 * lookup stays first because it is the common path and it cannot pick the
 * wrong game; the fallback runs only when it finds nothing.
 */
async function editionsFor(env, title) {
  const exact = await db.gameVersions(env, title);
  if (exact.length) return exact;

  // Same resolution the command will use, so the dropdown can never offer a
  // different game from the one that ends up flagged.
  const guess = await db.findGame(env, title);
  return guess?.title ? db.gameVersions(env, guess.title) : [];
}

async function handleAutocomplete(interaction, env) {
  const option = interaction.data.options?.find((o) => o.focused);

  // Answer only for fields we actually populate. A future option with
  // autocomplete switched on and no handler should return an empty list, not
  // silently get a list of game titles.
  const isMember = interaction.data.name === 'rivals' && MEMBER_FIELDS.has(option?.name);
  const isFlagField = ['flag', 'time'].includes(interaction.data.name) && FLAG_FIELDS.has(option?.name);
  /**
   * /setgame shares the option NAME with /flag and /game and means something
   * different by it: those want a title, this wants one np_comm_id, because a
   * pin is an instruction about a single trophy list. Checked before the
   * GAME_FIELDS branch or it would quietly get titles from the whole database.
   */
  const isPin = interaction.data.name === 'setgame' && option?.name === 'game';
  /**
   * `remove` is the one wishlist field with its own list: the games already on
   * theirs. Offering the whole catalogue to remove from would be offering an
   * error message. `add` falls through to the ordinary game search below.
   */
  const isWishDrop = interaction.data.name === 'wishlist' && option?.name === 'remove';
  const isWishAdd = interaction.data.name === 'wishlist' && option?.name === 'add';
  // Their own goals and nothing else, the same reasoning as the wishlist.
  const isGoalDrop = interaction.data.name === 'goal' && option?.name === 'remove';
  // The backlog: add offers their own unfinished games, remove offers the backlog.
  const isVoteAdd = interaction.data.name === 'vote' && option?.name === 'add';
  const isVoteDrop = interaction.data.name === 'vote' && option?.name === 'remove';
  if (!option
    || !(isMember || isFlagField || isPin || isWishDrop || isWishAdd || isGoalDrop
         || isVoteAdd || isVoteDrop
         || GAME_FIELDS.has(option.name))) {
    return { type: REPLY.AUTOCOMPLETE, data: { choices: [] } };
  }

  const focused = String(option.value ?? '').trim();

  /**
   * The version and trophy pickers read the options already filled in.
   *
   * Discord sends every option's current value on an autocomplete interaction,
   * not just the focused one, which is the whole reason a dependent dropdown is
   * possible without storing anything between keystrokes.
   */
  if (isFlagField) {
    const valueOf = (name) =>
      String(interaction.data.options?.find((o) => o.name === name)?.value ?? '').trim();
    const title = valueOf('game');

    // Nothing to scope to. An empty list with no game chosen is the honest
    // answer — the alternative is offering every edition of every game.
    if (!title) return { type: REPLY.AUTOCOMPLETE, data: { choices: [] } };

    if (option.name === 'version') {
      const editions = await editionsFor(env, title);
      return {
        type: REPLY.AUTOCOMPLETE,
        data: {
          choices: editions
            .filter((e) => !focused || `${e.platform} ${e.title}`.toLowerCase()
              .includes(focused.toLowerCase()))
            .slice(0, 25)
            .map((e) => ({
              /**
               * The id tail is on the label because without it two stacks of
               * one game are indistinguishable: WWE All Stars and WWE All Stars
               * (JP) are the same platform with the same trophy count, so the
               * dropdown offered two identical lines. The owner count is what
               * usually says which one the server actually plays, and the id is
               * what makes them tellable apart when it does not.
               */
              name: `${e.platform ?? 'PlayStation'} · ${n(e.trophy_count)} trophies · ` +
                `${n(e.owners)} here · ${String(e.np_comm_id).slice(-8)}`.slice(0, 100),
              value: e.np_comm_id.slice(0, 100),
            })),
        },
      };
    }

    /**
     * The trophy picker, which no longer demands a version first.
     *
     * It used to answer "Pick a version first, this title has several editions"
     * whenever a title had stacks, which is most of them. That was wrong twice
     * over: it made a mod flag the same broken trophy once per regional stack,
     * and the version dropdown could not tell those stacks apart anyway.
     *
     * A trophy id only means something inside one np_comm_id, so the list still
     * has to come from one edition. It comes from the MOST-OWNED one, which
     * gameVersions already sorts first, and flagTrophy then matches on the
     * trophy's NAME across the rest.
     */
    const chosen = valueOf('version');
    const editions = chosen ? null : await editionsFor(env, title);
    const npCommId = chosen || editions?.[0]?.np_comm_id;
    if (!npCommId) return { type: REPLY.AUTOCOMPLETE, data: { choices: [] } };

    /**
     * "Every trophy" sits at the top of the list a mod is already typing into,
     * rather than being a sixth option on the command or, worse, what an empty
     * field happens to mean. It is one click and it cannot be done by accident.
     *
     * Twenty-four trophies below it, because Discord's ceiling is twenty-five
     * choices and this takes one of them.
     */
    const rows = await db.searchTrophies(env, npCommId, focused, 24);
    return {
      type: REPLY.AUTOCOMPLETE,
      data: {
        choices: [
          { name: '⚠️ Every trophy in this game', value: ALL_TROPHIES },
          ...rows.map((t) => ({
            name: `${t.unobtainable ? '⚠️ ' : ''}${t.name || `Trophy #${t.trophy_id}`} · ${t.type}`
              .slice(0, 100),
            value: String(t.trophy_id).slice(0, 100),
          })),
        ],
      },
    };
  }

  if (isWishAdd) {
    /**
     * The whole catalogue rather than their own library, because a game you do
     * not own yet is exactly the sort of thing that belongs on a list of what
     * you will play next. The value is an np_comm_id, not a title - see
     * searchGamesForWish().
     */
    const rows = await db.searchGamesForWish(env, focused, 25).catch(() => []);
    return {
      type: REPLY.AUTOCOMPLETE,
      data: {
        choices: rows.slice(0, 25).map((g) => ({
          name: `${g.title} · ${g.platform || 'PlayStation'} · ${n(g.max_points)} pts · ` +
            `${n(g.local_started)} here`.slice(0, 100),
          value: String(g.np_comm_id).slice(0, 100),
        })),
      },
    };
  }

  if (isVoteAdd || isVoteDrop) {
    const userId = interaction.member?.user?.id ?? interaction.user?.id;
    const me = userId ? await db.memberByDiscordId(env, userId) : null;
    if (!me?.psn_account_id) return { type: REPLY.AUTOCOMPLETE, data: { choices: [] } };

    if (isVoteDrop) {
      const rows = await db.voteBacklog(env, me.psn_account_id).catch(() => []);
      return {
        type: REPLY.AUTOCOMPLETE,
        data: {
          choices: rows
            .filter((g) => !focused || String(g.title).toLowerCase().includes(focused.toLowerCase()))
            .slice(0, 25)
            .map((g) => ({ name: String(g.title).slice(0, 100), value: String(g.np_comm_id).slice(0, 100) })),
        },
      };
    }

    // Their own library, unfinished first. The add itself refuses broken games.
    const rows = await db.myGamesForPin(env, me.psn_account_id, focused, 40).catch(() => []);
    return {
      type: REPLY.AUTOCOMPLETE,
      data: {
        choices: rows
          .filter((g) => (Number(g.progress) || 0) < 100)
          .slice(0, 25)
          .map((g) => ({
            name: `${g.title} · ${g.platform || 'PlayStation'} · ${g.progress ?? 0}%`.slice(0, 100),
            value: String(g.np_comm_id).slice(0, 100),
          })),
      },
    };
  }

  if (isGoalDrop) {
    const userId = interaction.member?.user?.id ?? interaction.user?.id;
    const me = userId ? await db.memberByDiscordId(env, userId) : null;
    if (!me?.psn_account_id) return { type: REPLY.AUTOCOMPLETE, data: { choices: [] } };

    const rows = await db.goals(env, me.psn_account_id).catch(() => []);
    return {
      type: REPLY.AUTOCOMPLETE,
      data: {
        choices: rows
          .map((g) => ({ g, s: goalStatus(g, me) }))
          .filter(({ s }) => !focused || s.title.toLowerCase().includes(focused.toLowerCase()))
          .slice(0, 25)
          .map(({ g, s }) => ({
            name: `${s.title} · ${
              s.state === 'active' ? `${Math.floor(s.percent)}%` : s.state === 'reached' ? 'reached' : 'ended'
            }`.slice(0, 100),
            value: String(g.id),
          })),
      },
    };
  }

  if (isWishDrop) {
    const userId = interaction.member?.user?.id ?? interaction.user?.id;
    const me = userId ? await db.memberByDiscordId(env, userId) : null;
    if (!me?.psn_account_id) return { type: REPLY.AUTOCOMPLETE, data: { choices: [] } };

    const rows = await db.wishlist(env, me.psn_account_id).catch(() => []);
    return {
      type: REPLY.AUTOCOMPLETE,
      data: {
        choices: rows
          .filter((g) => !focused || String(g.title).toLowerCase().includes(focused.toLowerCase()))
          .slice(0, 25)
          .map((g) => ({
            name: `${g.title} · ${n(g.max_points)} pts`.slice(0, 100),
            value: String(g.np_comm_id).slice(0, 100),
          })),
      },
    };
  }

  if (isPin) {
    const userId = interaction.member?.user?.id ?? interaction.user?.id;
    const me = userId ? await db.memberByDiscordId(env, userId) : null;
    if (!me?.psn_account_id) return { type: REPLY.AUTOCOMPLETE, data: { choices: [] } };

    const rows = await db.myGamesForPin(env, me.psn_account_id, focused, 25).catch(() => []);
    return {
      type: REPLY.AUTOCOMPLETE,
      data: {
        choices: rows.slice(0, 25).map((g) => ({
          // The platform and the progress are what tell two stacks of one game
          // apart, and they are the two things somebody pinning a game already
          // has in their head.
          name: `${g.title} · ${g.platform || 'PlayStation'} · ${g.progress ?? 0}%`.slice(0, 100),
          value: String(g.np_comm_id).slice(0, 100),
        })),
      },
    };
  }

  if (isMember) {
    const userId = interaction.member?.user?.id ?? interaction.user?.id;
    const me = userId ? await db.memberByDiscordId(env, userId) : null;

    // Removing: offer what is actually on the list. The whole table is seventy
    // rows, so both branches are a scan of nothing.
    if (option.name === 'remove') {
      const rows = await db.rivalRows(env, parseRivals(me?.rivals));
      return {
        type: REPLY.AUTOCOMPLETE,
        data: {
          choices: rows
            .filter((r) => !focused || r.psn_online_id.toLowerCase().includes(focused.toLowerCase()))
            .slice(0, 25)
            .map((r) => ({ name: r.psn_online_id.slice(0, 100), value: r.psn_online_id.slice(0, 100) })),
        },
      };
    }

    // Adding: everybody on the board except yourself and the ones already on
    // the list, because offering them is offering an error message.
    const already = new Set(parseRivals(me?.rivals));
    const rows = await db.searchMembers(env, focused, 25 + already.size + 1);
    return {
      type: REPLY.AUTOCOMPLETE,
      data: {
        choices: rows
          .filter((r) => r.psn_account_id !== me?.psn_account_id && !already.has(r.psn_account_id))
          .slice(0, 25)
          .map((r) => ({
            name: `${r.psn_online_id} · ${ordinal(r.rank)}`.slice(0, 100),
            value: r.psn_online_id.slice(0, 100),
          })),
      },
    };
  }

  // Empty box, or barely started: offer their own library rather than the
  // shortest titles in the database, which is what produced a dropdown of
  // "%" and "67".
  let games = [];
  if (focused.length < MIN_QUERY) {
    const userId = interaction.member?.user?.id ?? interaction.user?.id;
    const me = userId ? await db.memberByDiscordId(env, userId) : null;
    if (me?.psn_account_id) games = await db.myRecentGames(env, me.psn_account_id, 25);
    // Nothing to fall back on — a mod with no games registered. Better an empty
    // dropdown than a full table scan for one letter.
    if (!games.length) return { type: REPLY.AUTOCOMPLETE, data: { choices: [] } };
  } else {
    games = await db.searchGames(env, focused, 25);
  }

  return {
    type: REPLY.AUTOCOMPLETE,
    data: {
      choices: games.map((g) => ({
        name: g.title.slice(0, 100),
        value: g.title.slice(0, 100),
      })),
    },
  };
}

// -------------------------------------------------------------- dispatch ---

/**
 * Put someone on the board by hand, skipping verification. Mods only.
 *
 * Verification exists so nobody can claim somebody else's PSN account, and
 * bypassing it is a real decision rather than a convenience — so it is recorded
 * as `grandfathered`, and the reply says plainly that no proof was taken. When
 * a mod adds twenty friends at launch, that is exactly what happened, and the
 * database should not pretend otherwise.
 *
 * The first scan still has to succeed: the PSN online ID is only a string until
 * Sony confirms an account by that name exists and is public. A typo here does
 * not create a fake member, it creates a member whose first scan fails loudly.
 */
async function addMember(interaction, env, ctx, targetId, psnId) {
  const actor = interaction.member?.permissions ?? '0';
  if ((BigInt(actor) & 32n) !== 32n) {
    return errorReply('That command is for mods.');
  }

  const cleanId = String(psnId ?? '').trim();
  if (!/^[A-Za-z0-9_-]{3,16}$/.test(cleanId)) {
    return errorReply(
      `**${cleanId}** does not look like a PSN online ID. They are 3-16 characters, ` +
        'letters, numbers, hyphens and underscores only.',
    );
  }

  const existing = await db.memberByDiscordId(env, targetId);
  if (existing) {
    return errorReply(
      `<@${targetId}> is already on the board as **${md(existing.psn_online_id)}**. ` +
        'Use `/unlink` first if it needs changing.',
    );
  }

  const taken = await db.claimBlockedBy(env, cleanId);
  if (taken) {
    return errorReply(`**${cleanId}** is already claimed by <@${taken.discord_id}>.`);
  }

  await db.createVerifiedMember(env, { discordId: targetId, onlineId: cleanId });
  ctx.waitUntil(dispatchScan(env, targetId, null, { first: true }));

  return reply(
    [
      container(
        [
          text(
            `## ${cleanId} added\n\n` +
              `<@${targetId}> is on the board and their first scan is queued. It reads their ` +
              `whole library, so it can take a while. The result lands in ` +
              `<#${env.DISCORD_UPDATES_CHANNEL_ID}>.\n\n` +
              `-# Added by a mod, so no PSN ownership check was done. Recorded as ` +
              `\`grandfathered\`. If the name is misspelled the scan will fail rather than ` +
              `score the wrong person; \`/unlink\` and try again.`,
          ),
        ],
        COLOR.green,
      ),
    ],
    { ephemeral: true },
  );
}

/**
 * Which lane a member's scan belongs in.
 *
 * TWO QUEUES, and the reason is arithmetic. Every scan logs in as the same PSN
 * account, so they cannot all run at once — but a single queue means a
 * newcomer's three-hour first scan sits in front of everyone who just wants to
 * refresh. With ~100 people arriving, all of them needing a first scan, one
 * queue is days long and person number sixty is told they are sixtieth and
 * leaves.
 *
 * So: first scans get their own lane and never block anybody. A repeat update
 * is two to four minutes because only games whose trophy count actually moved
 * are re-fetched.
 *
 * This is the single source of truth for the rule. db.activeScans() derives the
 * same thing in SQL for the queue message; keep them agreeing.
 */
const laneFor = (member) => (member?.last_update_at ? 'update' : 'first');

/**
 * Which lane to actually FIRE this scan into — which is not always the lane the
 * member belongs to.
 *
 * Martin's rule: both lanes should chew through updates when no first scan is
 * happening, and a first scan arriving should wait out the update in front of
 * it and then go next.
 *
 * That falls out of one decision made here. A repeat update prefers its own
 * lane, but when the fast lane is busy and the slow lane is completely idle it
 * borrows the slow lane instead — otherwise half the server's scanning capacity
 * sits doing nothing while people wait.
 *
 * "Completely idle" is doing the work. The moment a first scan is queued or
 * running, the slow lane stops taking overflow, so the most a first scan ever
 * waits behind is the one update already in flight — two to four minutes. No
 * reordering needed, and GitHub's queue is strictly FIFO so none is possible.
 *
 * On any GitHub failure this returns the member's own lane. Overflow is an
 * optimisation; the cost of getting it wrong is a first scan stuck behind a
 * pile of updates, and the cost of skipping it is a slightly longer wait.
 */
async function chooseLane(env, member) {
  const own = laneFor(member);
  if (own === 'first') return 'first';

  const [fast, slow] = await Promise.all([
    // Generous timeouts: this runs in waitUntil, after the member already has
    // their reply, so it is not on the three-second interaction deadline.
    runsInWorkflow(env, 'scan.yml', 3000),
    runsInWorkflow(env, 'scan-first.yml', 3000),
  ]);

  if (fast === null || slow === null) return 'update';
  return fast > 0 && slow === 0 ? 'first' : 'update';
}

/** Hand the slow work to GitHub Actions, which has no subrequest cap. */
async function dispatchScan(env, discordId, interactionToken, extra = {}) {
  const member = await db.memberByDiscordId(env, discordId);
  const lane = await chooseLane(env, member);

  const res = await fetch(`https://api.github.com/repos/${env.GITHUB_REPO}/dispatches`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${env.GITHUB_TOKEN}`,
      Accept: 'application/vnd.github+json',
      'User-Agent': 'platinum-intel-bot',
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      // Separate event types rather than one with a lane flag, because GitHub
      // concurrency groups are per WORKFLOW — two files is what actually buys
      // two independent queues. `lane` here is the lane being FIRED INTO, which
      // for an overflowing update is not the lane it belongs to.
      event_type: lane === 'first' ? 'trophy-first-scan' : 'trophy-scan',
      client_payload: {
        discord_id: discordId, interaction_token: interactionToken, lane, ...extra,
      },
    }),
  });
  if (!res.ok) console.error(`Dispatch failed (${res.status}): ${await res.text()}`);
}
