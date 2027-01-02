/**
 * Discord REST posting from the scan job.
 *
 * The Worker replies to the interaction instantly with "queued", then this
 * edits that same message once the scan finishes — so the member sees one
 * message that fills itself in, rather than a wall of bot spam.
 */

import { HOME_BLURB, faqOptions } from '../../shared/faq.mjs';
import {
  configureEmoji,
  tierFor,
  message,
  updateCard,
  updateNotes,
  picture,
  movementLines,
  container,
  text,
  boardBlocks,
  projectBlocks,
  projectNotes,
  groupBlocks,
  contestedBlocks,
  contestedNotes,
  boardNotes,
  weekNotes,
  digestBlocks,
  selectMenu,
  linkButton,
  button,
  separator,
  section,
  thumbnail,
  chunkBoard,
  row,
  n,
  md,
  COLOR,
} from '../../shared/ui.mjs';
import { earnedBoostSql, unpaidBoostSql } from '../../shared/times.mjs';
import { announceable } from '../../shared/on-stream.mjs';
import { CONTESTED_LIMIT } from '../../shared/contested.mjs';
import { goalTitle, amount as goalAmount } from '../../shared/goals.mjs';

const API = 'https://discord.com/api/v10';
const env = process.env;

// The job half reads config from process.env; the Worker half uses its env
// binding. Both must configure the emoji before rendering anything.
configureEmoji(env);

/**
 * @param {Array<{name: string, bytes: Buffer}>} file  pictures to upload with the message (one
 *   may be passed on its own), which the body points at as attachment://name. It turns the request into a form, so the browser-style
 *   FormData sets the content type and we must not.
 */
async function rest(path, { method = 'POST', body, file = null, useBotToken = true } = {}) {
  let payload = body ? JSON.stringify(body) : undefined;
  if (file) {
    const files = [file].flat();
    payload = new FormData();
    payload.append(
      'payload_json',
      JSON.stringify({ ...body, attachments: files.map((f, id) => ({ id, filename: f.name })) }),
    );
    files.forEach((f, i) => payload.append(`files[${i}]`, new Blob([f.bytes], { type: 'image/jpeg' }), f.name));
  }
  const res = await fetch(`${API}${path}`, {
    method,
    headers: {
      ...(file ? {} : { 'Content-Type': 'application/json' }),
      ...(useBotToken ? { Authorization: `Bot ${env.DISCORD_BOT_TOKEN}` } : {}),
    },
    body: payload,
  });

  if (res.status === 429) {
    const retry = (await res.json().catch(() => ({}))).retry_after ?? 1;
    await new Promise((r) => setTimeout(r, (retry + 0.5) * 1000));
    return rest(path, { method, body, file, useBotToken });
  }
  if (!res.ok) {
    throw new Error(`Discord ${method} ${path} failed (${res.status}): ${await res.text()}`);
  }
  return res.status === 204 ? null : res.json();
}

/**
 * Post a picture with its words, or the old text card if that cannot be done.
 *
 * THE TEXT CARD IS THE SEATBELT. No Chrome, a bad picture or a bot that has not been given
 * Attach Files must cost somebody a nice picture and never their update.
 *
 * @param {{jpg: Buffer, alt: string}|null} pic
 * @param {Array} under    what goes beneath the picture
 * @param {Array} instead  the whole message without one
 */
async function postPicture(channel, pic, under, instead) {
  const path = `/channels/${channel}/messages`;
  if (pic?.jpg) {
    try {
      return await rest(path, {
        body: message([picture('attachment://card.jpg', pic.alt), ...under]),
        file: { name: 'card.jpg', bytes: pic.jpg },
      });
    } catch (err) {
      console.error(
        `The picture was refused, posting the text card instead: ${err.message}` +
          (/50013|403|Missing Permissions/.test(err.message)
            ? '\n  Give the bot Attach Files on that channel.'
            : ''),
      );
    }
  }
  return rest(path, { body: message(instead) });
}

/**
 * A message that stays where it is and is edited for ever, as a picture or as words.
 *
 * Tried in this order: edit it to the picture, edit it to the words, post it again. It is
 * only posted again when the old one is GONE. One that refused the edit is still there, and
 * a second copy under it would be worse than an old one.
 *
 * `attachments` is always sent. An edit that does not mention them keeps the old ones, so
 * going back to words would leave last night's picture hanging underneath.
 *
 * @param {object|Array|null} pic  one picture or several, each { jpg, alt }
 * @param {Array|null} instead     the words, or null to throw rather than fall back
 * @returns {Promise<string>} the id of the message, which is new if it had to be posted
 */
async function standing(channel, known, pic, under, instead) {
  const path = `/channels/${channel}/messages`;
  const pics = [pic ?? []].flat();
  const ways = [];
  if (pics.length) {
    const name = (i) => (i ? `card-${i + 1}.jpg` : 'card.jpg');
    ways.push({
      // One gallery each. Several in one gallery become a grid of thumbnails.
      body: message([...pics.map((p, i) => picture(`attachment://${name(i)}`, p.alt)), ...under]),
      file: pics.map((p, i) => ({ name: name(i), bytes: p.jpg })),
    });
  }
  if (instead) ways.push({ body: { ...message(instead), attachments: [] } });

  const attempt = async (send) => {
    let last;
    for (const way of ways) {
      try {
        return await send(way);
      } catch (err) {
        last = err;
        console.log(`  Discord would not take the ${way.file ? 'picture' : 'words'}: ${err.message}`);
        if (/\(404\)|10008/.test(err.message)) break;
      }
    }
    throw last;
  };

  if (known) {
    try {
      await attempt((way) => rest(`${path}/${known}`, { method: 'PATCH', ...way }));
      return known;
    } catch (err) {
      if (!/\(404\)|10008/.test(err.message)) throw err;
    }
  }
  return (await attempt((way) => rest(path, way))).id;
}

/**
 * "3h 20m", "45m". Hours and minutes only: a stream measured in seconds is not
 * a stream, and one measured in days is a stuck `live_since` rather than a
 * fact worth printing.
 */
function streamLength(ms) {
  const mins = Math.max(0, Math.round(Number(ms) / 60000));
  const h = Math.floor(mins / 60);
  const m = mins % 60;
  return h ? `${h}h ${m}m` : `${m}m`;
}

/**
 * Publish a finished update.
 *
 * The result ALWAYS goes to #updates, whichever channel the member happened to
 * run /update in. Martin's call, and the right one: someone spamming /update in
 * #general used to spam #general, and with a hundred members that is how a chat
 * channel dies. Now the noise lands in the channel that exists for it, and the
 * person who ran the command gets a private pointer wherever they are.
 *
 * It also fixes something that was quietly broken: the changelog thread hangs
 * off this message, and threads cannot be created on an ephemeral interaction
 * reply. Posting to a real channel first means the thread always has somewhere
 * to live.
 */
export async function postUpdateResult({ member, result, interactionToken, draw = null }) {
  /**
   * A SCAN THAT FOLLOWS A STREAM SAYS SO.
   *
   * Martin, on the auto-scan a stream end now fires: *"yes have the card a
   * streaming one! thats a good idea still send it to the updates thats fine
   * with me"*. So it is the same channel and the same card underneath -- only
   * the heading changes, and only when there is something true to say.
   *
   * THE CONDITION IS THE COUNT, NOT THE TRIGGER. It reads "finished streaming"
   * because trophies were earned inside the window, not because a cron fired.
   * That means a member who runs /update themselves twenty minutes after going
   * off air gets the streaming heading too, which is correct -- and a stream
   * where nobody earned anything gets the ordinary one, instead of announcing
   * a session that produced nothing.
   */
  const live = Number(result?.onStream?.count) || 0;

  /**
   * "FINISHED" ONLY WHEN THEY HAVE ACTUALLY FINISHED.
   *
   * The card went out reading "Pelziowo finished streaming!" while Pelziowo was
   * three and a half hours into a stream he was still running. The count was
   * right and the duration was right; the verb was a guess.
   *
   * It was a guess because the first version of this could only ever be reached
   * by the scan a stream END fires. Then mid-stream updates started producing a
   * window too -- which was the point of that change -- and the heading was
   * still talking about something that had not happened. `window.live` already
   * knew; nothing was asking it.
   */
  const stillOn = result?.onStream?.live === true;
  const duration = Number(result?.onStream?.durationMs);
  const spell = Number.isFinite(duration) ? streamLength(duration) : null;
  const count = `**${live}** ${live === 1 ? 'trophy' : 'trophies'}`;

  /**
   * AND ONLY IF THE STREAM IS STILL NEWS.
   *
   * Marking looks back three days on purpose: a trophy earned on camera on
   * Sunday is still one when the member updates on Tuesday. Announcing must
   * not. PrimalxFear finished at 20:30 on the 8th, updated at 10:22 the next
   * morning, and the channel was told he had just finished streaming.
   *
   * Same mistake as the tense, one layer up: the card was written when the only
   * way to reach it was a stream that had just ended, so "recent" was an
   * assumption nobody had to state. It stopped being true the moment an
   * ordinary /update could get here.
   */
  const fresh = announceable(result?.onStream);

  const heading = live && fresh
    ? stillOn
      ? `## ${md(member.psn_online_id)} is streaming!\n` +
        `${count} earned live so far` + (spell ? `, ${spell} in` : '')
      : `## ${md(member.psn_online_id)} finished streaming!\n` +
        `${count} earned live` + (spell ? ` over ${spell}` : '')
    : `## ${md(member.psn_online_id)} update finished!`;

  const facts = {
    member,
    updateNo: result.updateNo,
    before: result.before,
    after: result.after,
    delta: result.delta,
    gamesChanged: result.gamesChanged,
    durationSeconds: result.durationSeconds,
    repaired: result.repaired,
    grew: result.grew,
    since: result.since ?? null,
  };

  // The same test the heading uses, so the picture is never purple when the words are not.
  const pic = draw ? await draw(live && fresh ? result.onStream : null).catch(() => null) : null;
  const msg = await postPicture(
    env.DISCORD_UPDATES_CHANNEL_ID,
    pic,
    pic ? updateNotes(facts) : [],
    [container([text(heading)], live ? COLOR.blurple : COLOR.grey), updateCard(facts)],
  );

  if (result.changelog?.length && msg?.id) {
    await postChangelogThread(msg, member, result);
  }

  // Then a private nudge back to whoever ran it. Best-effort: the scan is
  // finished and saved, and a Discord hiccup here must not fail the job.
  if (interactionToken) {
    await pointAtUpdates(interactionToken, member, result, msg, pic).catch((err) =>
      console.error('Could not update the private reply:', err.message),
    );
  }
  return msg;
}

/**
 * Turn the member's own (private) /update reply into their result: the same picture that
 * went to #updates, and the way to the breakdown. Without a picture, a short pointer.
 *
 * A channel mention rather than a message link, because that needs no guild id
 * and Discord renders it as a proper clickable channel either way.
 */
async function pointAtUpdates(interactionToken, member, result, msg, pic = null) {
  const net = result.delta?.net ?? 0;
  const sign = net >= 0 ? '+' : '';
  const line =
    `## Update finished\n\n` +
    `**${sign}${net.toLocaleString('en-GB')} points**` +
    (result.gamesChanged ? ` across ${result.gamesChanged} game${result.gamesChanged === 1 ? '' : 's'}` : '') +
    `.\n\nThe full card is in <#${env.DISCORD_UPDATES_CHANNEL_ID}>` +
    (msg?.id ? '. Click through for the breakdown and changelog.' : '.');

  const path = `/webhooks/${env.DISCORD_APPLICATION_ID}/${interactionToken}/messages/@original`;
  if (pic?.jpg) {
    try {
      const breakdown = msg?.id && env.DISCORD_GUILD_ID
        ? [linkButton('See the breakdown', `https://discord.com/channels/${env.DISCORD_GUILD_ID}/${env.DISCORD_UPDATES_CHANNEL_ID}/${msg.id}`)]
        : [];
      return await rest(path, {
        method: 'PATCH',
        body: message([
          picture('attachment://card.jpg', pic.alt),
          row(...breakdown, button('My rank', `rank:${member.discord_id}`)),
        ]),
        file: { name: 'card.jpg', bytes: pic.jpg },
        useBotToken: false,
      });
    } catch (err) {
      console.error(`The private picture was refused, sending the words: ${err.message}`);
    }
  }
  return rest(path, {
    method: 'PATCH', body: { ...message([container([text(line)], COLOR.green)]), attachments: [] }, useBotToken: false,
  });
}

/**
 * Tell the member their update failed.
 *
 * Without this a failed scan leaves the "queued" message sitting there forever
 * and the member has no idea anything went wrong — they just assume the bot is
 * broken and stop using it. A failure they can see and act on is worth far more
 * than a silent one buried in the Actions log.
 */
export async function postUpdateFailure({ member, updateNo, error, interactionToken }) {
  const isPrivate = error?.name === 'PsnPrivateError' || /not readable|private/i.test(error?.message ?? '');
  const notFound = /No PSN account called/i.test(error?.message ?? '');

  let body;
  if (isPrivate) {
    body =
      `## Couldn't read your trophies\n\n` +
      `**${md(member.psn_online_id)}**'s trophy list isn't public, so PlayStation won't let ` +
      `the bot see it.\n\n` +
      `**On your console:** Settings → Users and Accounts → Privacy → Trophies → **Anyone**\n` +
      `**On the web:** account settings on playstation.com, same option\n\n` +
      `Then run \`/update\` again. Nothing else needs doing.`;
  } else if (notFound) {
    body =
      `## No such PSN account\n\n` +
      `I couldn't find a PlayStation account called **${md(member.psn_online_id)}**.\n\n` +
      `Check the spelling against your profile. It has to match exactly, and run ` +
      `\`/register\` again.`;
  } else {
    body =
      `## Update failed\n\n` +
      `Something went wrong scanning **${md(member.psn_online_id)}**. This is a fault at ` +
      `our end, not yours.\n\n` +
      `\`\`\`\n${String(error?.message ?? 'Unknown error').slice(0, 300)}\n\`\`\`\n` +
      `Your existing stats are untouched. Try \`/update\` again in a few minutes. If it ` +
      `keeps failing, flag it to a mod.`;
  }

  const payload = message([
    container(
      [
        text(body),
        text(`-# Update No. ${updateNo} · ${new Date().toISOString().replace('T', ' ').slice(0, 16)} UTC`),
      ],
      COLOR.red,
    ),
  ]);

  try {
    if (interactionToken) {
      await rest(
        `/webhooks/${env.DISCORD_APPLICATION_ID}/${interactionToken}/messages/@original`,
        { method: 'PATCH', body: payload, useBotToken: false },
      );
    } else if (env.DISCORD_UPDATES_CHANNEL_ID) {
      await rest(`/channels/${env.DISCORD_UPDATES_CHANNEL_ID}/messages`, { body: payload });
    }
  } catch (err) {
    // Never let the error-reporter mask the original error.
    console.error('Could not post the failure card:', err.message);
  }
}

/**
 * The per-game changelog.
 *
 * The old bot posted one message per game — RabbitSquared's first scan fired
 * 280 of them, which is both slow and a hard shove into Discord's rate limits.
 * Same information, batched twenty games to a message.
 */
async function postChangelogThread(msg, member, result) {
  const thread = await rest(`/channels/${msg.channel_id}/messages/${msg.id}/threads`, {
    body: {
      name: `Update No. ${result.updateNo} (${member.psn_online_id})`,
      auto_archive_duration: 1440,
    },
  });

  const icon = { new: '🆕', completed: '✅', progress: '📈' };
  const lines = result.changelog
    .sort((a, b) => b.points_gained - a.points_gained)
    .map(
      (c) =>
        `${icon[c.kind] ?? '•'} **${c.title}** - ` +
        (c.kind === 'new'
          ? `started (${c.progress_to}%)`
          : `${c.progress_from}% → ${c.progress_to}%`) +
        (c.trophies_gained > 0 ? `, +${c.trophies_gained} trophies` : ''),
    );

  const CHUNK = 20;
  for (let i = 0; i < lines.length; i += CHUNK) {
    await rest(`/channels/${thread.id}/messages`, {
      body: message([
        container(
          [text(lines.slice(i, i + CHUNK).join('\n'))],
          i === 0 ? COLOR.blurple : COLOR.grey,
        ),
      ]),
    });
  }
}

/**
 * The movement feed — posted to #updates, NOT #leaderboard.
 *
 * #leaderboard holds the living board and nothing else: you glance at it, you
 * do not scroll it. Movement lines are news and belong with the update cards.
 */
export async function postMovements(movements) {
  const channel = env.DISCORD_UPDATES_CHANNEL_ID;
  if (!channel) return;
  const CHUNK = 15;
  for (let i = 0; i < movements.length; i += CHUNK) {
    await rest(`/channels/${channel}/messages`, {
      body: message([text(movementLines(movements.slice(i, i + CHUNK)))]),
    });
  }
}

/**
 * The one unavoidable chore. PSN's refresh token dies after about two months;
 * this pings the owner three days out so it never fails silently.
 */
export async function warnTokenExpiry(daysLeft) {
  if (!env.DISCORD_OWNER_ID) return;
  const dm = await rest('/users/@me/channels', { body: { recipient_id: env.DISCORD_OWNER_ID } });
  await rest(`/channels/${dm.id}/messages`, {
    body: message([
      container(
        [
          text(
            `## PSN login expires in ${daysLeft} day${daysLeft === 1 ? '' : 's'}\n\n` +
              `Updates will stop working when it does. Takes two minutes to fix:\n\n` +
              `1. Sign in at <https://www.playstation.com> in a browser\n` +
              `2. Visit <https://ca.account.sony.com/api/v1/ssocookie>\n` +
              `3. Copy the \`npsso\` value\n` +
              `4. Paste it into the repo's \`PSN_NPSSO\` secret on GitHub\n\n` +
              `-# This is the only manual step in the whole system. Roughly six times a year.`,
          ),
        ],
        COLOR.red,
      ),
    ]),
  });
}


// ------------------------------------------------------- the living board --

/** Take down messages the board no longer needs. */
async function clearOut(channel, ids) {
  for (const id of ids) {
    await rest(`/channels/${channel}/messages/${id}`, { method: 'DELETE' }).catch(() => {
      /* already gone; nothing to do */
    });
  }
}

/**
 * The #leaderboard channel: EVERY member, always current, edited in place.
 *
 * Not a feed. The old bot posted a line every time anyone moved, so one person
 * climbing twenty places produced twenty messages and everyone below was told
 * they had "fallen" for doing nothing. This is a scoreboard you glance at — the
 * rows simply move.
 *
 * Everyone is shown, deliberately. Martin's reason is the right one: you cannot
 * aim at somebody you cannot see, and picking a target two places above you is
 * most of what makes a leaderboard fun. So it is split into as many messages as
 * it takes, 25 to a message, each one edited rather than reposted.
 *
 * Message ids live in the kv table. If a message is deleted by hand the edit
 * fails, and we post a fresh one and remember that instead — so the board
 * repairs itself rather than going quiet forever.
 */
export async function publishLeaderboard(members, store, { draw = null } = {}) {
  const channel = env.DISCORD_LEADERBOARD_CHANNEL_ID;
  if (!channel) {
    console.log('No DISCORD_LEADERBOARD_CHANNEL_ID set. Skipping the board.');
    return;
  }

  const known = (await store.get('board_message_ids', [])) || [];

  /**
   * AS PICTURES: one message with all of them, where the words needed four.
   *
   * Once it is pictures it stays pictures. A run that cannot draw leaves the last ones up,
   * with their time underneath, because going back would mean posting three new messages
   * and deleting them again an hour later.
   */
  if (draw) {
    const pics = await draw(members);
    if (pics) {
      try {
        const id = await standing(channel, known[0], pics, boardNotes(), null);
        await store.set('board_message_ids', [id]);
        await store.set('board_as_pictures', true);
        await clearOut(channel, known.slice(1));
        console.log(`Board published: ${members.length} hunters in ${pics.length} picture(s).`);
        return;
      } catch (err) {
        console.error(`The board pictures were refused: ${err.message}`);
      }
    }
    if (await store.get('board_as_pictures', false)) {
      console.log('Leaving the last board pictures up.');
      return;
    }
  }

  const chunks = chunkBoard(members);
  const stamp = new Date().toISOString().slice(0, 16).replace('T', ' ');
  const ids = [];

  for (const [i, chunk] of chunks.entries()) {
    const first = i === 0;
    const heading = first
      ? `# Platinum Intel\n-# ${members.length} hunters · rarity points × completion · updated ${stamp} UTC`
      : `-# ranks ${chunk[0].rank}–${chunk[chunk.length - 1].rank}`;

    const body = message([
      text(heading),
      ...boardBlocks(chunk, { total: members.length }),
    ]);

    let id = known[i];
    if (id) {
      try {
        await rest(`/channels/${channel}/messages/${id}`, { method: 'PATCH', body });
      } catch (err) {
        console.log(`Board message ${id} could not be edited (${err.message}) - reposting.`);
        id = null;
      }
    }
    if (!id) {
      const posted = await rest(`/channels/${channel}/messages`, { body });
      id = posted.id;
    }
    ids.push(id);
  }

  // The board shrank — delete the leftovers rather than leaving stale ranks
  // sitting underneath the real ones.
  await clearOut(channel, known.slice(chunks.length));

  await store.set('board_message_ids', ids);
  console.log(`Board published: ${members.length} hunters across ${ids.length} message(s).`);
}

// ------------------------------------------------------------- tier roles ---

/**
 * Give members the Discord role that matches where they are on the board.
 *
 * These roles were handed out by platinum count before Kraken existed, which is
 * why the counts look nothing like the leaderboard — 14 Golds and one Platinum
 * role held by nobody. From now on the role IS the rank: one Platinum, then the
 * top tenth Gold, the next third Silver, everyone else Bronze, exactly as
 * tierFor() computes it for the board.
 *
 * Three things worth knowing before touching this:
 *
 * 1. THE BOT'S ROLE MUST SIT ABOVE ALL FOUR in Server Settings -> Roles.
 *    Discord refuses to add or remove any role positioned above your own, and
 *    it refuses with a 403 that says nothing useful. If nobody's roles ever
 *    change, that is the first thing to check.
 *
 * 2. Roles are resolved BY NAME, not by id. Four ids in config would be four
 *    more things to paste and get wrong, and the names already have to match
 *    the board for the colours to mean anything.
 *
 * 3. Best-effort, always. A completed scan must never be reported as failed
 *    because Discord had a moment while handing out cosmetics.
 */
let roleCache = null;

/**
 * Role names are matched LOOSELY, on letters only.
 *
 * The first attempt compared the exact lowercased name and found nothing,
 * because the roles are called things like "🏆 Platinum" — a mod had put emoji
 * in front to make them stand out in the sidebar, which is an entirely
 * reasonable thing to do to a Discord server and none of the bot's business.
 *
 * So everything that is not a letter is stripped before comparing: emoji,
 * spaces, dashes, brackets, the lot. "🏆 Platinum", "[PLATINUM]" and
 * "· platinum ·" all resolve to the same role, and anybody can redecorate them
 * later without quietly breaking the leaderboard.
 *
 * An exact match wins over a prefix match, so a "Platinum Hunter" role can
 * never shadow the real "Platinum" one.
 */
const roleKey = (name) => String(name ?? '').replace(/[^a-z]/gi, '').toLowerCase();

async function tierRoleIds() {
  if (roleCache) return roleCache;
  const roles = await rest(`/guilds/${env.DISCORD_GUILD_ID}/roles`, { method: 'GET' });

  const find = (tier) =>
    (roles.find((r) => roleKey(r.name) === tier) ??
      roles.find((r) => roleKey(r.name).startsWith(tier)))?.id;

  roleCache = {
    platinum: find('platinum'),
    gold: find('gold'),
    silver: find('silver'),
    bronze: find('bronze'),
  };

  // Print what it actually matched, by the role's REAL name. Emoji in names is
  // exactly the sort of thing that silently resolves to the wrong role, so the
  // log should let you eyeball it rather than trust it.
  const found = Object.entries(roleCache).filter(([, id]) => id);
  if (found.length) {
    console.log(
      `  tier roles resolved: ${found
        .map(([tier, id]) => `${tier} → "${roles.find((r) => r.id === id).name}"`)
        .join(', ')}`,
    );
  }

  const missing = Object.entries(roleCache).filter(([, id]) => !id).map(([k]) => k);
  if (missing.length) {
    console.warn(`  no Discord role named: ${missing.join(', ')}. Those members keep whatever they have`);
  }
  return roleCache;
}

/**
 * @param {Array<{discord_id:string, rank:number}>} ranked - everyone on the board
 * @param {Set<string>|null} only - limit to these discord ids (rank movers), or
 *   null for a full pass. Incremental is the normal case: a scan usually moves
 *   nobody, and a full pass costs one Discord call per member.
 */
export async function syncTierRoles(ranked, only = null) {
  // Say WHY, out loud. The first run of this did nothing at all and printed
  // nothing at all, which is the worst possible combination — there was no way
  // to tell "everyone already had the right role" from "this never ran".
  if (!env.DISCORD_GUILD_ID) {
    console.warn(
      '  tier roles: SKIPPED. DISCORD_GUILD_ID is not set for this job. ' +
        'Add it under Settings -> Secrets and variables -> Actions -> Variables.',
    );
    return { changed: 0, skipped: 0 };
  }
  if (!env.DISCORD_BOT_TOKEN) {
    console.warn('  tier roles: SKIPPED. DISCORD_BOT_TOKEN is not set for this job.');
    return { changed: 0, skipped: 0 };
  }

  let ids;
  try {
    ids = await tierRoleIds();
  } catch (err) {
    console.warn(`  tier roles: SKIPPED. Could not read the server's roles: ${err.message}`);
    return { changed: 0, skipped: 0 };
  }

  const all = Object.values(ids).filter(Boolean);
  if (!all.length) {
    console.warn(
      '  tier roles: SKIPPED. No roles named Platinum, Gold, Silver or Bronze in this server.',
    );
    return { changed: 0, skipped: 0 };
  }

  const total = ranked.length;
  let changed = 0;

  /*
   * TWO COUNTERS, BECAUSE THERE ARE TWO FAULTS AND THEY HAVE NOTHING TO DO
   * WITH EACH OTHER.
   *
   * "missing" is a member Discord will not even look up: they left the server.
   * The board still has them, Discord does not, and there is nothing to fix.
   * "refused" is Discord rejecting the role change itself, which IS a
   * permissions problem and has the explainer below.
   *
   * They used to share one counter, and the explainer fired on the total. So
   * three members who had left the server printed a confident warning about
   * MANAGE ROLES and role order at somebody whose bot has had both, correctly
   * set, for over a month. A diagnostic that names the wrong cause is worse
   * than no diagnostic: it sends people to go and break something that works.
   */
  let missing = 0;
  let refused = 0;

  for (const m of ranked) {
    if (only && !only.has(m.discord_id)) continue;

    const wanted = ids[tierFor(m.rank, total)];
    if (!wanted) continue;

    let current;
    try {
      // Per-member lookup rather than listing the whole guild: listing needs
      // the privileged GUILD_MEMBERS intent, which this bot does not ask for
      // and should not need just to colour a name.
      current = await rest(`/guilds/${env.DISCORD_GUILD_ID}/members/${m.discord_id}`, {
        method: 'GET',
      });
    } catch (err) {
      // Left the server, a stale discord_id, or Discord hiccuping. Logged
      // either way: silence here is what made three routine departures look
      // like a broken bot.
      missing += 1;
      console.warn(`  could not look up ${m.discord_id}: ${err.message}`);
      continue;
    }

    const held = new Set(current.roles ?? []);
    const stale = all.filter((id) => id !== wanted && held.has(id));
    if (held.has(wanted) && !stale.length) continue;

    try {
      if (!held.has(wanted)) {
        await rest(`/guilds/${env.DISCORD_GUILD_ID}/members/${m.discord_id}/roles/${wanted}`, {
          method: 'PUT',
        });
      }
      // Removed AFTER the new one is added, so nobody is briefly tierless — and
      // so a failure halfway leaves them with too many roles rather than none.
      for (const id of stale) {
        await rest(`/guilds/${env.DISCORD_GUILD_ID}/members/${m.discord_id}/roles/${id}`, {
          method: 'DELETE',
        });
      }
      changed += 1;
    } catch (err) {
      refused += 1;
      console.warn(`  could not set roles for ${m.discord_id}: ${err.message}`);
    }
  }

  // Always logged, even when it is zero. "0 updated" means everybody already
  // had the right role; silence means it never ran.
  console.log(
    `  tier roles: ${changed} updated, ${missing} not in the server, ` +
      `${refused} refused by Discord, ${only ? only.size : ranked.length} checked`,
  );
  if (missing && !refused) {
    console.log(
      `  ${missing} member${missing === 1 ? '' : 's'} could not be looked up, and no role ` +
        'change was refused. That is what leaving the server looks like from here: ' +
        'the board still has them, Discord does not. Bot permissions are not involved.',
    );
  }
  if (refused && !changed) {
    // Two different faults, two different fixes, and Discord's codes tell them
    // apart — so read the code rather than guessing. Getting this wrong cost a
    // round trip: the first version blamed role order for a 50001, which is the
    // other problem entirely.
    console.warn(
      '  every role change failed. Discord returns:\n' +
        '    50001 Missing Access      -> the bot lacks the MANAGE ROLES permission.\n' +
        '                                 Server Settings -> Roles -> the bot role ->\n' +
        '                                 Permissions -> turn on "Manage Roles".\n' +
        '    50013 Missing Permissions -> role ORDER. Drag the bot role ABOVE\n' +
        '                                 Platinum/Gold/Silver/Bronze.\n' +
        '  Both are required; having one is not enough.',
    );
  }
  return { changed, skipped: missing + refused, missing, refused };
}

// -------------------------------------------------------------- home page ---

/**
 * The bot's home page — one message, edited in place forever.
 *
 * What a new member sees first. A short explanation of what the board is, live
 * numbers so it never reads like a dead README, and the FAQ behind a dropdown
 * so four walls of text stay one tidy line until somebody wants them.
 *
 * Published by the nightly rescore, so the counts are current without anyone
 * maintaining them. Self-healing in the same way as the leaderboard: if the
 * message is deleted, it posts a new one and remembers the new id.
 */
export async function publishHome(stats, store, { draw = null } = {}) {
  const channel = env.DISCORD_FAQ_CHANNEL_ID;
  if (!channel) return;

  const questions = [
    text('### Questions\nPick a topic. The answer comes back just to you.'),
    selectMenu('faq', 'Choose a topic…', faqOptions()),
  ];
  const links = [
    linkButton('The website', 'https://platinumintel.co.uk'),
    ...(env.DISCORD_GUILD_ID && env.DISCORD_LEADERBOARD_CHANNEL_ID
      ? [linkButton(
          'Open the leaderboard',
          `https://discord.com/channels/${env.DISCORD_GUILD_ID}/${env.DISCORD_LEADERBOARD_CHANNEL_ID}`,
        )]
      : []),
  ];

  const words = [
    container(
      [
        section(
          [
            '# Platinum Intel',
            HOME_BLURB,
          ],
          thumbnail(
            // Ours, off the site. It was a repo variable holding an emoji's
            // address, which is how the octopus would have outlived the rename.
            'https://platinumintel.co.uk/logo-square.png',
            'Platinum Intel',
          ),
        ),
        separator(),
        text(
          `-# **${n(stats.members)}** hunters · **${n(stats.games)}** games tracked · ` +
            `**${n(stats.trophies)}** trophies priced · **${n(stats.platinums)}** platinums between us`,
        ),
        separator(),
        ...questions,
        row(...links),
      ],
      COLOR.blurple,
    ),
  ];

  const known = await store.get('home_message_id', null);
  const pic = draw ? await draw(stats) : null;
  const id = await standing(channel, known, pic, [...questions, row(...links)], words);
  if (id !== known) await store.set('home_message_id', id);
}


// -------------------------------------------------------------- digest -----

/**
 * Post the weekly digest to #updates.
 *
 * A fresh message every Monday rather than one edited in place, unlike the
 * board and the contested page — a digest IS the archive. Scrolling back
 * through Mondays is the point of it.
 */
export async function postWeeklyDigest(week, { draw = null } = {}) {
  /**
   * ITS OWN CHANNEL IF THERE IS ONE, #updates if there is not.
   *
   * The digest went to #updates because that is where the bot already posted,
   * and it drowned: #updates carries a card every time anybody scans, so a
   * card that arrives once a week sits under a fortnight of traffic by the
   * time most people look.
   *
   * That matters more than it sounds, because the digest is not a
   * notification, it is the ARCHIVE. Scrolling back through Mondays is the
   * whole point of it, and you cannot scroll back through Mondays in a channel
   * that gets forty messages a day.
   *
   * The fallback keeps it working with no configuration at all: set
   * DISCORD_DIGEST_CHANNEL_ID and it moves, leave it unset and nothing
   * changes. No deploy can break by half.
   */
  const channel = env.DISCORD_DIGEST_CHANNEL_ID || env.DISCORD_UPDATES_CHANNEL_ID;
  if (!channel || !week) return null;
  return postPicture(channel, draw ? await draw(week) : null, weekNotes(), [digestBlocks(week)]);
}

// ----------------------------------------------------------- contested -----

/**
 * The standing #contested board — one message, edited forever.
 *
 * Same shape as publishHome() and the leaderboard, and for the same reason: a
 * channel where the bot posts a fresh card every time is a channel nobody
 * scrolls back through. One message that is always the current answer is a
 * destination.
 *
 * Published by the rescore, which is exactly the right moment — the rescore is
 * where local rarity is recomputed board-wide, so the numbers on this card are
 * the numbers that were just written, not a snapshot of something older.
 */
export async function publishContested(rows, store, { draw = null } = {}) {
  const channel = env.DISCORD_CONTESTED_CHANNEL_ID;
  if (!channel) {
    console.log('No DISCORD_CONTESTED_CHANNEL_ID set. Skipping #contested.');
    return;
  }

  const known = await store.get('contested_message_id', null);
  const pic = draw && rows?.length ? await draw(rows).catch(() => null) : null;
  // The words have always been ten. The picture is given more, to merge the doubles.
  const id = await standing(channel, known, pic, pic ? contestedNotes() : [], [
    contestedBlocks(rows.slice(0, CONTESTED_LIMIT), { standing: true }),
  ]);
  if (id !== known) await store.set('contested_message_id', id);
}

// ------------------------------------------------- new projects / completed --

/**
 * Announce what somebody started and what they finished.
 *
 * The scan already knows: every changelog entry carries a `kind` of 'new',
 * 'completed' or 'progress', so this needs no extra PSN work — just the server
 * context that makes the card worth reading, which is one query.
 *
 * SKIPPED ON FIRST SCANS, and that is not a filter on what counts as news. A
 * first scan marks a member's ENTIRE LIBRARY as new, because none of it was in
 * member_games a minute ago. Pelziowo joining would post 15,411 games he
 * started years ago. Nothing about that is an announcement.
 *
 * Best-effort throughout. The scan is finished and saved by the time this runs;
 * a Discord outage must cost a message, never the update.
 */
/**
 * Which changelog entries belong in which channel.
 *
 * THE SUBTLE ONE IS `completed`. The scan tags a game `new` when it was not in
 * the library before and `completed` when it WAS and has just crossed 100% — so
 * a game that first appears already finished is only ever tagged `new`, and
 * fell through #completed entirely.
 *
 * Martin caught it in the first real card: Pelziowo's Arcade Archives 2 V'BALL
 * showed "2 own it · 2 finished" on a game he had only just started, because he
 * started and auto-platted it in the same session. It never reached #completed
 * and never would have.
 *
 * Shovelware is not what makes this worth fixing. Somebody who starts Bloodborne
 * on the Friday, plats it on the Sunday and runs /update afterwards is the same
 * case — and that is the post the whole channel exists for.
 *
 * A game can legitimately be BOTH. "Pelziowo started it" and "Pelziowo 100%'d
 * it" are each true and each happened, so it appears in both channels rather
 * than one picking a winner.
 */
/**
 * A GAME FINISHED MONTHS AGO IS NOT FINISHED TODAY.
 *
 * Same trap as the DLC cards on 16 September: when the board finally learns
 * about trophies a member has held for months, every one of them is new to the
 * DATABASE, so a game can cross into 100% on a session where nothing was
 * earned. `fresh_trophy_ids` is the scan's answer to "was any of this actually
 * earned since we last looked" -- see changelogEntry() in scan.mjs.
 *
 * Absent rather than empty means the entry came from an older build, and the
 * old behaviour is the safer guess there: announce it.
 */
const isNews = (c) => !c.fresh_trophy_ids || c.fresh_trophy_ids.length > 0;

export const PROJECT_FILTER = {
  new: (c) => c.kind === 'new',
  completed: (c) =>
    isNews(c) && (c.kind === 'completed' || (c.kind === 'new' && c.progress_to === 100)),
};

/**
 * DLC packs and base games finished this session. #completed, same channel.
 *
 * Same shape as postProjects and the same seatbelts: off entirely when the
 * channel variable is unset, silent on a first scan, and it reads only what the
 * scan has already written so a failure here cannot cost anybody a scan.
 *
 * A FIRST SCAN SAYS NOTHING. Pelziowo joining would otherwise announce every
 * expansion he has ever finished, which is the same mistake #new-projects made
 * before `first` existed.
 */
export async function postGroupCompletions(db, member, result, { first = false } = {}) {
  const channel = env.DISCORD_COMPLETED_CHANNEL_ID;
  if (first || !channel || !result?.changelog?.length) return;

  const items = [];
  for (const c of result.changelog) {
    for (const g of c.groups_completed ?? []) items.push({ ...g, title: c.title });
  }
  if (!items.length) return;

  // Base games first: finishing one is the bigger thing, and on a game with
  // several packs it is what the rest were building towards.
  items.sort((a, b) => Number(b.base) - Number(a.base) || b.size - a.size);

  const blocks = groupBlocks(member, items);
  if (blocks) await rest(`/channels/${channel}/messages`, { body: message([blocks]) });
}

export async function postProjects(db, member, result, { first = false, draw = null } = {}) {
  if (first || !result?.changelog?.length) return;

  // Re-read completion rather than trusting the member object, which was loaded
  // BEFORE the scan ran. Finishing a game is exactly the thing that moves
  // completion, so the stale value would under-report the card by the amount
  // the card is celebrating. One cheap read, and a failure just falls back to
  // the in-memory figure.
  const fresh = await db
    .one('SELECT completion FROM members WHERE psn_account_id = ?', [member.psn_account_id])
    .catch(() => null);
  const who = { ...member, completion: fresh?.completion ?? member.completion };

  const wanted = {
    new: env.DISCORD_NEW_PROJECTS_CHANNEL_ID,
    completed: env.DISCORD_COMPLETED_CHANNEL_ID,
  };

  for (const kind of ['new', 'completed']) {
    const channel = wanted[kind];
    if (!channel) continue; // variable unset. The feature is simply off

    const entries = result.changelog.filter(PROJECT_FILTER[kind]);
    if (!entries.length) continue;

    try {
      const games = await enrichGames(db, who, entries);
      const blocks = projectBlocks(who, kind, games);
      if (blocks) {
        // The best one gets the picture. Anything else in the batch is listed under it.
        const pic = draw ? await draw(kind, who, games[0]).catch(() => null) : null;
        await postPicture(channel, pic, pic ? projectNotes(who, kind, games) : [], [blocks]);
      }
    } catch (err) {
      console.error(`Could not post ${kind} projects:`, err.message);
    }
  }
}

/**
 * The context that turns "Martin started Bloodborne" into something worth
 * reading: what it is worth, how many people here own it, how many have
 * finished it, where this member is in it, and whether it can be finished at
 * all.
 *
 * `completed_here` is counted rather than stored because it is the one figure
 * that changes on somebody else's scan and is cheap to ask for — unlike
 * local_started, which the settle job maintains because rarity depends on it.
 */
async function enrichGames(db, member, entries) {
  const ids = entries.map((e) => e.np_comm_id);

  // Paged at 80, because D1 rejects any statement with more than 100 bound
  // parameters and the account id spends one of them. A member coming back from
  // a fortnight away can easily bring thirty new games; nobody has hit a
  // hundred yet, and a card that silently fails to post is exactly the kind of
  // bug that goes unnoticed for a month.
  const byId = new Map();
  for (let i = 0; i < ids.length; i += 80) {
    const slice = ids.slice(i, i + 80);
    const rows = await db.query(
      `SELECT g.np_comm_id, g.title, g.platform, g.icon_url, g.trophy_count,
              (g.max_points - ${unpaidBoostSql()}) AS max_points, g.local_started, g.estimated,
              g.unobtainable, g.unobtainable_note, g.closes_at,
              mg.progress, mg.earned_total, mg.points AS member_points,
              ${earnedBoostSql()} AS member_boost,
              mg.first_earned_at, mg.last_earned_at,
              (SELECT COUNT(*) FROM member_games x
                WHERE x.np_comm_id = g.np_comm_id AND x.progress = 100) AS completed_here
         FROM games g
         LEFT JOIN member_games mg
           ON mg.np_comm_id = g.np_comm_id AND mg.psn_account_id = ?
        WHERE g.np_comm_id IN (${slice.map(() => '?').join(',')})`,
      [member.psn_account_id, ...slice],
    );
    for (const r of rows) byId.set(r.np_comm_id, r);
  }
  return entries
    .map((e) => {
      const row = byId.get(e.np_comm_id);
      if (!row) return null;
      return { ...row, days_taken: daysBetween(row.first_earned_at, row.last_earned_at) };
    })
    .filter(Boolean)
    // Most valuable first, so anything trimmed for length is the least
    // interesting thing in the batch rather than whatever sorted last.
    .sort((a, b) => (b.max_points ?? 0) - (a.max_points ?? 0));
}

/**
 * How long a game took, from its first trophy to its last.
 *
 * NULL rather than zero when either stamp is missing — a row scanned before
 * migration 006 existed knows nothing about timing, and "took under a day" is a
 * much worse answer than saying nothing at all.
 */
function daysBetween(from, to) {
  if (!Number.isFinite(from) || !Number.isFinite(to) || to < from) return null;
  return Math.floor((to - from) / 86400000);
}

/**
 * Goals somebody just hit. /goal
 *
 * #updates unless DISCORD_GOALS_CHANNEL_ID says otherwise, the same arrangement
 * as the weekly digest. Only ever REACHED goals: a missed one is frozen quietly,
 * because nobody wants their miss announced to the server.
 *
 * The name is bold rather than an @mention. A congratulation should not buzz
 * somebody's phone at three in the morning when the rescore runs.
 */
export async function postGoalsReached(goals) {
  const channel = env.DISCORD_GOALS_CHANNEL_ID || env.DISCORD_UPDATES_CHANNEL_ID;
  if (!channel || !goals?.length) return;
  const DAY = 86_400_000;
  const spare = (g) =>
    g.deadline_at ? Math.max(0, Math.floor((Number(g.deadline_at) - Number(g.reached_at)) / DAY)) : null;
  const lines = goals.map((g) => {
    const days = Math.max(1, Math.round((Number(g.reached_at) - Number(g.created_at)) / DAY));
    return (
      `🎯 **${md(g.psn_online_id)}** hit their goal: **${md(goalTitle(g))}**\n` +
      `-# From ${goalAmount(g.kind, g.start_value)} to ${goalAmount(g.kind, g.final_value)} ` +
      `in ${n(days)} day${days === 1 ? '' : 's'}` +
      (spare(g) !== null ? `, with ${n(spare(g))} day${spare(g) === 1 ? '' : 's'} to spare` : '')
    );
  });
  await rest(`/channels/${channel}/messages`, {
    body: message([container([text(lines.join('\n\n'))], COLOR.green)]),
  });
}
