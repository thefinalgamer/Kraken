/**
 * The update scan — everything `!update` used to do.
 *
 * Runs on a GitHub Actions runner rather than in the Worker, because a full
 * scan makes hundreds of PSN calls over several minutes and Cloudflare's free
 * tier caps a Worker at 50 subrequests per invocation.
 *
 * How the cost stays low
 * ---------------------
 * Two caches do the heavy lifting:
 *
 *  1. Game trophy definitions and worldwide earn rates are IDENTICAL for every
 *     member, so they live in a shared table with a 30-40 day TTL. The first
 *     member to touch a stale game pays the one call that refreshes it for the
 *     whole server. In a hunting community libraries overlap heavily, so this
 *     gets cheaper the more members you have.
 *
 *  2. A member's own earned trophies are only re-fetched for games whose
 *     earned count actually moved, which the cheap title-list call tells us for
 *     free.
 *
 * Points are then recomputed for EVERY game from stored earned ids against
 * current cached rarity — no API calls at all. That is what produces "points
 * drift": trophies you already own quietly devalue as the rest of the world
 * catches up, which is exactly what the old bot did and why a member could earn
 * three trophies and still lose a thousand points.
 */

import { D1 } from './lib/d1.mjs';
import { PsnClient, PsnPrivateError } from './lib/psn.mjs';
import {
  isUnrated, explainDelta, completionWeight, applyCompletion, scoreGameTrophies,
} from '../shared/scoring.mjs';
import { memberCompletion } from './lib/completion.mjs';
import {
  MARK_WINDOW_SQL, COUNT_WINDOW_SQL, streamWindow, sweepable,
  streamWindows, MEMBER_WINDOWS_SQL, SWEEP_WINDOW_MS,
} from '../shared/on-stream.mjs';
import { settleLocalRarity } from './lib/settle.mjs';
import { settleConsoles } from './lib/consoles.mjs';
import { drawCards, drawProfiles, drawBoard, drawUpdate, drawGame } from './lib/cards.mjs';
import { settleGoals } from './lib/goals.mjs';
import { settleRarest } from './lib/rarest.mjs';
import { titleProgress } from './lib/progress.mjs';
import { checkNames, saveNames } from './lib/identity.mjs';
import { searchKey } from '../shared/search.mjs';
import {
  postUpdateResult,
  postProjects,
  postGroupCompletions,
  postUpdateFailure,
  postMovements,
  postGoalsReached,
  publishLeaderboard,
  warnTokenExpiry,
  syncTierRoles,
} from './lib/discord.mjs';

/**
 * How long cached rarity stays good for.
 *
 * Was 14 days, which turned out to be far too eager: a member's whole library
 * is first scanned on one day, so it all expires on one day, and that update
 * grinds through the entire stale budget. Trophy rarity moves like a glacier —
 * a game that was 3% last month is 3% this month — so a month costs nothing in
 * accuracy and roughly halves the background refreshing.
 */
const GAME_CACHE_TTL_MS = Number(process.env.GAME_CACHE_TTL_DAYS || 30) * 24 * 60 * 60 * 1000;

/**
 * EVERY GAME GETS ITS OWN LIFETIME: 30 days, plus up to 10 more.
 *
 * A flat 30 days does not spread the refreshing out, it repeats whatever
 * clumping already exists. A whole library is fetched on one day, so a month
 * later it all expires on one day, and a month after that it does it again.
 * Primal, 19 October: updates that had taken ten seconds for a month took
 * three minutes, then fifteen, with nothing new earned -- all 1,169 of his
 * games had been fetched in the same few days in September and came due
 * together. The same week had 4,000-odd games across the board due on two
 * consecutive days.
 *
 * So each game adds 0-10 days to the TTL, worked out from its own id. Games
 * fetched on the same day now come due across ten days instead of one, and
 * because the extra is fixed per game the spread widens every cycle rather
 * than collapsing back.
 *
 * ONLY EVER LONGER, NEVER SHORTER. A 25-35 range would have made a third of
 * the September clump stale the moment this shipped -- the exact pile-up it
 * exists to prevent. Rarity forty days old is as good as thirty.
 *
 * Derived from the id rather than random at write time so it needs no new
 * column and no migration, and it applies to the games already stored the
 * moment it deploys -- the existing clumps start breaking up immediately.
 */
const GAME_CACHE_JITTER_MS = Number(process.env.GAME_CACHE_JITTER_DAYS ?? 10) * 24 * 60 * 60 * 1000;

/** A stable number in [0, 1) for a game id. FNV-1a; nothing clever needed. */
function idFraction(id) {
  let h = 0x811c9dc5;
  for (let i = 0; i < id.length; i++) {
    h ^= id.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0) / 0x100000000;
}

/** This game's rarity lifetime: the base TTL plus its own share of the jitter. */
const gameTtlMs = (npCommId) => GAME_CACHE_TTL_MS + Math.floor(idFraction(npCommId) * GAME_CACHE_JITTER_MS);

/**
 * Most stale-rarity refreshes allowed in a single update. Games the member has
 * actually played are never subject to this — they're always scanned. This only
 * caps the background job of keeping rarity current, so no single update can
 * balloon back to first-scan length.
 */
const STALE_REFRESH_BUDGET = Number(process.env.STALE_REFRESH_BUDGET) || 150;

/**
 * How long an ESTIMATED game stays good for — one whose trophies PSN has
 * published no rarity for, so its points come from UNRATED_FALLBACK.
 *
 * Much shorter than the normal TTL, because the two things that land in this
 * bucket behave very differently. Old PS3 titles will never get figures and
 * re-checking them is nearly free (there are only ~150). New releases —
 * Assassin's Creed Black Flag Resynced was the one that made this obvious —
 * get real rarity within weeks of launch, and on a 30-day cache they would sit
 * on a guess for a month after the truth was available.
 *
 * Checking every three days costs a handful of calls and means a new game is
 * priced properly almost as soon as Sony prices it.
 */
const ESTIMATE_TTL_MS = Number(process.env.ESTIMATE_TTL_DAYS || 3) * 24 * 60 * 60 * 1000;

/**
 * How many games may have their trophy NAMES fetched in a single scan.
 *
 * `earnedForTitle` — the one call this scan makes per game — returns rarity and
 * earned state but NOT trophy names. Only `titleTrophies` returns those, and
 * until now nothing in the codebase called it, so `trophies.name` was never
 * populated for anything this build scanned. That is the whole cause of
 * "1. null · bronze" on /game and of rarest_name staying null after a scan;
 * the queries were always fine, the column was simply empty.
 *
 * Names are immutable, so a game pays this exactly once ever and then never
 * again for anybody. The cap exists so the first pass over a large library
 * doesn't double that scan's call count — the remainder is picked up by the
 * next update, and by other members who own the same games.
 */
const NAME_BACKFILL_PER_SCAN = Number(process.env.NAME_BACKFILL_PER_SCAN || 60);

/**
 * How many consecutive disagreements before a game stops jumping the queue.
 *
 * Three, not one, because the first disagreement IS how a real DLC drop looks
 * and it deserves its immediate rescan. Three gives a genuinely grown game two
 * further chances to settle before the scan stops believing it, which covers a
 * rescan that failed on a timeout or a private profile rather than on the data.
 *
 * It only ever counts up on a game that was rescanned and still disagreed, so
 * a correct game cannot drift into it.
 */
const MISMATCH_LIMIT = Number(process.env.SIZE_MISMATCH_LIMIT || 3);

/**
 * A PSN profile's About Me, for the bio verification code.
 *
 * psn-api has shuffled this between the top level and a nested `profile` object
 * across versions, so check both rather than break on a dependency bump.
 */
async function readAboutMe(psn, onlineId) {
  try {
    const res = await psn.profile(onlineId);
    return String(res?.aboutMe ?? res?.profile?.aboutMe ?? '');
  } catch (err) {
    console.error('Could not read About Me', err);
    return '';
  }
}

const env = process.env;
const db = new D1({
  accountId: env.CF_ACCOUNT_ID,
  databaseId: env.CF_D1_DATABASE_ID,
  apiToken: env.CF_API_TOKEN,
});

async function main() {
  // Trimmed, because this arrives from a hand-typed Actions input as often as
  // from the Worker. A trailing space is invisible in the input box AND in the
  // error message, so an id that looks identical to the one in the database
  // silently matches nothing — which reads as "this member doesn't exist" and
  // sends you hunting for a deleted row that was never deleted.
  const discordId = String(env.TARGET_DISCORD_ID ?? '').trim();
  const interactionToken = env.INTERACTION_TOKEN || null;

  if (!/^\d{5,}$/.test(discordId)) {
    console.error(
      `"${env.TARGET_DISCORD_ID}" is not a Discord user id. ` +
        'Enable Developer Mode, right-click the member, Copy User ID. It is a long number. ' +
        '(A PSN name or a channel id will not work.)',
    );
    process.exit(1);
  }

  const member = await db.one('SELECT * FROM members WHERE discord_id = ?', [discordId]);
  if (!member) {
    // Quoted deliberately: whitespace and lookalike characters are the usual
    // cause, and neither shows up in a bare printout.
    console.error(`No registered member for discord id "${discordId}" (${discordId.length} chars)`);
    const known = await db.query(
      'SELECT discord_id, psn_online_id FROM members ORDER BY psn_online_id',
    );
    console.error(
      known.length
        ? `Registered members:\n${known.map((m) => `  ${m.discord_id}  ${m.psn_online_id}`).join('\n')}`
        : 'There are no registered members at all.',
    );
    process.exit(1);
  }

  const psn = await connect();
  const started = Date.now();

  // /register writes a provisional row with a `pending:` placeholder, because
  // the Worker has no PSN credentials. Resolving it here is what actually
  // validates that the account exists and its trophies are public.
  if (member.psn_account_id.startsWith('pending:')) {
    const account = await psn.findAccount(member.psn_online_id);
    if (!account) {
      await db.run('DELETE FROM members WHERE discord_id = ?', [discordId]);
      throw new Error(
        `No PSN account called "${member.psn_online_id}". Check the spelling and register again.`,
      );
    }
    // Ownership check, and the reason this happens BEFORE anything is written:
    // without it, /register was first-come-first-served and anyone could claim
    // anyone. The Worker can't read a PSN profile — no credentials — so the
    // check lands here, as the first thing the scan does.
    //
    // Only runs for the bio route. The "link with Discord" route has already
    // set verified_at, because Discord made them sign in to Sony directly and
    // that is stronger evidence than a string in a bio.
    if (member.verify_code && !member.verified_at) {
      const aboutMe = await readAboutMe(psn, account.onlineId);
      if (!aboutMe.toUpperCase().includes(member.verify_code.toUpperCase())) {
        throw new Error(
          `Couldn't find \`${member.verify_code}\` in ${account.onlineId}'s About Me. ` +
            `Add it (Profile → Edit Profile → About Me), give PSN a minute to catch up, ` +
            `then run \`/verify\` again.`,
        );
      }
      await db.run(
        "UPDATE members SET verified_at = ?, verify_method = 'bio', verify_code = NULL WHERE discord_id = ?",
        [Date.now(), discordId],
      );
      member.verified_at = Date.now();
      console.log(`Verified ${account.onlineId} via About Me code`);
    }

    await db.run(
      'UPDATE members SET psn_account_id = ?, psn_online_id = ?, avatar_url = ? WHERE discord_id = ?',
      [account.accountId, account.onlineId, https(account.avatarUrl), discordId],
    );
    member.psn_account_id = account.accountId;
    member.psn_online_id = account.onlineId;
    member.avatar_url = https(account.avatarUrl);
    console.log(`Resolved ${account.onlineId} to account ${account.accountId}`);
  }

  // The global "Update No." — counts every update ever run across the server.
  await db.run(
    'INSERT INTO updates (psn_account_id, discord_id, started_at, status) VALUES (?,?,?,?)',
    [member.psn_account_id, discordId, started, 'running'],
  );
  const { id: updateNo } = await db.one(
    'SELECT id FROM updates WHERE psn_account_id = ? ORDER BY id DESC LIMIT 1',
    [member.psn_account_id],
  );

  // Captured BEFORE the scan, because scanMember() writes last_update_at as its
  // final act. A first scan marks a member's entire library as newly started —
  // Pelziowo joining would announce 15,411 games he finished with years ago —
  // so #new-projects has to know the difference.
  const isFirstScan = !member.last_update_at;

  try {
    const result = await scanMember(psn, member, updateNo);
    result.updateNo = updateNo;
    result.durationSeconds = Math.round((Date.now() - started) / 1000);
    // What this update is a delta OF. Captured above, before scanMember writes
    // last_update_at as its final act, so it is the PREVIOUS one.
    result.since = member.last_update_at ?? null;

    await finaliseUpdate(updateNo, result, member);

    /**
     * CLASSIFY WHAT WE JUST WROTE, BEFORE ANYBODY IS TOLD ABOUT IT.
     *
     * The scan is what puts rows in `member_trophies`, so it is the earliest
     * honest moment to say which of them were earned on camera. Leaving it to
     * the five minute sweep meant the update card went out first and read "0
     * earned live" about a stream that had just produced fourteen.
     *
     * Same window, same SQL, same file as the sweep and the live poll --
     * shared/on-stream.mjs -- because three copies of a window definition is
     * three chances to disagree.
     *
     * Best effort on purpose. The scan is finished and saved by this point, and
     * a failure here must cost a badge on a card, never a member's library.
     */
    /**
     * EVERY STREAM SINCE THEY LAST LOOKED, not just the newest. Migration 031.
     * The card still describes the newest one -- that is the stream people
     * want to hear about -- but the marking covers every stored window, so a
     * Monday stream updated on Wednesday counts. The stored rows are best
     * effort: no table means the pair of columns, which is the old behaviour.
     */
    const window = streamWindow(member);
    const stored = await db
      .query(MEMBER_WINDOWS_SQL, [member.psn_account_id, Date.now() - SWEEP_WINDOW_MS])
      .catch(() => []);
    for (const w of streamWindows(member, stored)) {
      if (window && w.from === window.from) continue; // marked below, with its count
      await db
        .run(MARK_WINDOW_SQL, [member.psn_account_id, w.from, w.to])
        .catch((err) => console.error('Could not mark an older stream:', err?.message ?? err));
    }
    if (window && sweepable(window)) {
      try {
        await db.run(MARK_WINDOW_SQL, [member.psn_account_id, window.from, window.to]);
        const row = await db.one(COUNT_WINDOW_SQL, [
          member.psn_account_id, window.from, window.to,
        ]);
        result.onStream = { count: Number(row?.n) || 0, ...window };
      } catch (err) {
        console.error('Could not mark the stream window:', err?.message ?? err);
      }
    }

    const movements = await recomputeRanks();

    /**
     * Their PS5, PS4 and PS3 scores, so those move with /update like All-time
     * does rather than waiting for 3am. This member only, see consoles.mjs.
     * Best effort: the scan is saved, and these boards decide nobody's rank.
     */
    try {
      await settleConsoles(db, { accountId: member.psn_account_id });
    } catch (err) {
      console.error('Could not update the console boards (the scan is saved):', err?.message ?? err);
    }

    // Rarest this week on the front page. Decoration, so it can only ever cost a log line.
    try {
      await settleRarest(db);
    } catch (err) {
      console.error('Could not work out the rarest this week (the scan is saved):', err?.message ?? err);
    }

    // Everything past this point is ANNOUNCING the result, not producing it.
    // The scan is done and the database is written; a Discord problem must not
    // undo that. This exact case bit us once — a six-hour scan of a 15,000-game
    // library finished cleanly and was then marked "failed" because the bot
    // lacked Send Messages permission in one channel. Data safe, run red,
    // update row wrongly flagged, and no obvious way to tell the difference.
    //
    // So: announce on a best-effort basis, log loudly if it fails, and let the
    // job succeed regardless. A missing message is a nuisance. A lost scan is
    // six hours and a member's whole library.
    const announce = async (what, fn) => {
      try {
        await fn();
      } catch (err) {
        const missingAccess = /Missing Access|50001|403/.test(String(err?.message ?? ''));
        console.error(
          `WARNING: ${what} could not be posted to Discord — the scan itself was fine.\n` +
            `  ${err?.message ?? err}` +
            (missingAccess
              ? '\n  This looks like a permissions problem. Give the bot View Channel, ' +
                'Send Messages, Embed Links and Read Message History on that channel.'
              : ''),
        );
      }
    };

    await announce('the update card', () => postUpdateResult({
      member, result, interactionToken, draw: (stream) => drawUpdate(db, member, result, stream),
    }));

    // #new-projects and #completed. Reads only what the scan already wrote, so
    // it costs one query and cannot affect the result either way.
    await announce('the project cards', () =>
      postProjects(db, member, result, { first: isFirstScan, draw: drawGame }),
    );
    await announce('the DLC cards', () =>
      postGroupCompletions(db, member, result, { first: isFirstScan }),
    );
    if (movements.length) await announce('the rank movements', () => postMovements(movements));

    /**
     * Goals this scan pushed over the line. Settled here, after the ranks, so
     * the numbers it reads are the ones just written. Wrapped like everything
     * announced: a goal is a decoration and must never mark a good scan red.
     */
    await announce('the goals', async () => {
      const reached = await settleGoals(db, { accountId: member.psn_account_id });
      if (reached.length) await postGoalsReached(reached);
    });

    // Rewrite the living board in #leaderboard. Everyone is on it, split across
    // as many messages as it takes, each edited in place rather than reposted.
    await announce('the leaderboard', async () => {
      const board = await db.query(
        `SELECT discord_id, psn_online_id, avatar_url, points, completion, rank, prev_rank
           FROM members
          WHERE rank IS NOT NULL AND last_update_at IS NOT NULL
          ORDER BY rank ASC`,
      );

      // Only whoever actually moved, plus the member who just scanned — a full
      // pass costs one Discord call per member and a tier change is rare.
      //
      // EXCEPT when the board has grown. Tier boundaries are percentages, so
      // one new member can push somebody from Gold to Silver without their rank
      // moving at all. That is invisible to the movements list, so a change in
      // the member count forces a full pass.
      const lastSize = Number(await db.getState('tier_role_board_size', 0)) || 0;
      const fullPass = board.length !== lastSize;
      if (fullPass) await db.setState('tier_role_board_size', board.length);

      await announce('the tier roles', () =>
        syncTierRoles(
          board,
          fullPass
            ? null
            : new Set([member.discord_id, ...movements.map((mv) => mv.discordId)]),
        ),
      );
      await publishLeaderboard(board, {
        get: (k, fallback) => db.getState(k, fallback),
        set: (k, v) => db.setState(k, v),
      }, { draw: drawBoard });
    });

    /**
     * The picture on a link to their page, last because nobody is waiting for it. Theirs,
     * and up to a dozen people they moved past. Any more than that are caught up tonight.
     */
    try {
      const who = {
        accountId: member.psn_account_id,
        moved: movements.slice(0, 12).map((mv) => mv.onlineId),
      };
      await drawCards(db, who);
      await drawProfiles(db, who);
    } catch (err) {
      console.error('Could not draw their link picture (the scan is saved):', err?.message ?? err);
    }

    const daysLeft = psn.daysUntilReauth();
    if (daysLeft !== null && daysLeft <= 3) {
      await announce('the token expiry warning', () => warnTokenExpiry(daysLeft));
    }

    console.log(
      `Update No. ${updateNo} for ${member.psn_online_id}: ` +
        `${result.gamesChanged} games changed, ${psn.requestCount} PSN calls, ` +
        `${result.durationSeconds}s`,
    );
  } catch (err) {
    const status = err instanceof PsnPrivateError ? 'private' : 'failed';
    await db.run('UPDATE updates SET status = ?, finished_at = ? WHERE id = ?', [
      status,
      Date.now(),
      updateNo,
    ]);
    if (status === 'private') {
      await db.run('UPDATE members SET last_scan_ok = 0 WHERE discord_id = ?', [discordId]);
    }

    // Tell the member, in Discord, before the job dies. Otherwise their
    // "queued" message sits there forever and the bot just looks broken.
    await postUpdateFailure({ member, updateNo, error: err, interactionToken });

    throw err;
  }
}

// ---------------------------------------------------------------- auth -----

async function connect() {
  const stored = await db.getState('psn_tokens');
  const psn = new PsnClient({
    npsso: env.PSN_NPSSO || undefined,
    refreshToken: stored?.refreshToken,
    onTokens: (state) => db.setState('psn_tokens', state),
  });
  await psn.authenticate();
  psn.refreshTokenExpiresAt = (await db.getState('psn_tokens'))?.refreshTokenExpiresAt;
  return psn;
}

// ---------------------------------------------------------------- scan -----

async function scanMember(psn, member, updateNo) {
  const accountId = member.psn_account_id;

  // WHAT THE MEMBER WAS LAST TOLD, not what they are worth right now.
  //
  // These differ, and the difference is the whole economy. The rescore job
  // rewrites members.points every time it runs — that is how local rarity
  // reaches the board — so diffing against the live row silently cancels out
  // every change caused by somebody else. Martin earned eight trophies on a
  // game his brother owns, the rescore correctly took three points off Wilko,
  // and Wilko's next update reported "Points: 0" because by then the loss was
  // already on both sides of the subtraction.
  //
  // Diffing against the last REPORTED figures instead means anything that
  // happened between two updates surfaces on the next one, bucketed by
  // explainDelta() as `drift` — which is exactly what it is.
  //
  // NULL means this member has not been reported to since the column existed,
  // so fall back to the live row. That understates one update for everybody
  // currently on the board and is correct from then on; the alternative is
  // inventing a first-update delta out of history nobody recorded.
  const before = {
    platinum: member.platinum,
    gold: member.gold,
    silver: member.silver,
    bronze: member.bronze,
    completion: member.reported_completion ?? member.completion,
    points: member.reported_points ?? member.points,
    // The rarity sum before the completion multiplier. Older rows predate the
    // column, so fall back to the stored score rather than reading zero and
    // reporting the member's entire library as this session's gain.
    rawPoints: member.reported_raw_points ?? member.raw_points ?? member.points,
    projects: member.projects,
    completed: member.completed,
  };

  const summary = await psn.summary(accountId);
  const titles = await psn.titles(accountId);

  // Sanity check. If the summary says this member owns trophies but their game
  // list comes back empty, something is wrong with the request rather than with
  // the account — fail loudly instead of quietly writing a card full of zeroes.
  /**
   * AND THE SAME CHECK AGAINST WHAT WE ALREADY KNOW, which is the one that
   * would have caught SC0TSMENN and ceejayxbloo.
   *
   * 5 October, forty-nine minutes apart, both of them: PSN answered BOTH calls
   * with nothing. The guard below compares one PSN call against another, so
   * two calls agreeing on zero sailed straight through it, and the scan wrote
   * nine zeroes over a member with 263 games and 85.32% completion.
   *
   * WHY IT LOOKED FINE AFTERWARDS, and why nobody noticed for six days: the
   * nightly rescore owns `points`, `raw_points` and `completion` and rebuilt
   * all three from the games that were still sitting there untouched. It does
   * not own the other six columns, and nothing else writes them, so the board
   * showed 451,808 points beside 0 trophies and 0/0 games until somebody
   * looked at row eight.
   *
   * A MEMBER WITH TROPHIES CANNOT GO TO ZERO. PSN only lets you delete a list
   * you have earned nothing in, so "they had 263 games yesterday and have none
   * today" is never the account and always the request. The stored row is the
   * better witness here, and unlike a second PSN call it cannot be having the
   * same bad minute.
   */
  /**
   * COUNTED, NOT READ OFF THE SUMMARY. The summary is the thing that gets
   * flattened, so asking it "did they have games?" fails exactly when it
   * matters: SC0TSMENN was wiped on 28 September, and from the 29th onwards
   * his own row agreed he had nothing. Six more scans sailed through on that.
   *
   * `member_games` is the record that survived all of it - 263 rows, still
   * there, still correct, through every one of those scans. It is the witness
   * to use.
   */
  const heldGames = Number(
    (await db.one('SELECT COUNT(*) AS c FROM member_games WHERE psn_account_id = ?', [accountId]))?.c,
  ) || 0;

  const knownGames = Math.max(Number(member.projects) || 0, heldGames);
  const knownTrophies =
    (Number(member.platinum) || 0) + (Number(member.gold) || 0) +
    (Number(member.silver) || 0) + (Number(member.bronze) || 0);

  if (titles.length === 0 && (knownGames > 0 || knownTrophies > 0)) {
    throw new Error(
      `${member.psn_online_id} has ${knownGames} games and ${knownTrophies} trophies on the ` +
        `board, and PSN just returned an empty library. A member with trophies cannot go to ` +
        `zero, so this is the request failing rather than the account changing. Nothing was ` +
        `written. Run /update again in a few minutes.`,
    );
  }

  const summaryTrophies = sumTrophies(summary?.earnedTrophies);
  if (summaryTrophies > 0 && titles.length === 0) {
    throw new Error(
      `${member.psn_online_id} has ${summaryTrophies} trophies but PSN returned no games. ` +
        `The trophy summary call worked and the titles call did not, so this is a request ` +
        `problem, not a private profile.`,
    );
  }

  /**
   * WHAT PSN SAYS THEY HOLD, AGAINST WHAT IT WILL SHOW US. Migration 042.
   *
   * Hiding is the one thing left that a newcomer can do to flatter themselves:
   * PSN lets you hide a game you are part way through, with none of the 0%
   * limit that makes deleting harmless, and somebody who hides before they
   * register arrives with those games simply absent. There is no history to
   * compare against, so nothing else on this board can see it.
   *
   * These two calls answer different questions and ought to agree. A gap is
   * trophies PSN counts on the profile and will not list a game for.
   *
   * A NUMBER, NOT AN ACCUSATION. Sony delists games, regional stacks get
   * restructured, and one short response drops titles for a scan. It is stored
   * so Martin can look, exactly as migration 036 is, and nothing member-facing
   * reads it.
   *
   * Best-effort on purpose: the column arrives in 042 and a database that has
   * not run it must lose this, never the scan.
   */
  const visibleTrophies = titles.reduce((n, t) => n + sumTrophies(t.earnedTrophies), 0);
  await db
    .run(
      `UPDATE members SET summary_trophies = ?, visible_trophies = ?, hidden_checked_at = ?
        WHERE psn_account_id = ?`,
      [summaryTrophies, visibleTrophies, Date.now(), member.psn_account_id],
    )
    .catch(() => {});

  const priorRows = await db.query(
    'SELECT np_comm_id, earned_total, progress, points, scanned_at, earned_ids ' +
      'FROM member_games WHERE psn_account_id = ?',
    [accountId],
  );
  const prior = new Map(priorRows.map((r) => [r.np_comm_id, r]));

  /**
   * GAMES THE MEMBER HAS DELETED FROM THEIR OWN PSN PROFILE.
   *
   * PSN lets you remove a trophy list you have earned nothing in. Shinlight did
   * that with Hawken on 19 September and it stayed on his Kraken profile,
   * because the scan only ever upserts what PSN RETURNS and has no concept of a
   * game going away. Third time this month the same blind spot has bitten:
   * Warhawk was trophy rows PSN dropped, unlinkMember was a whole library, and
   * this is one game.
   *
   * TWO GUARDS, AND BOTH ARE LOAD-BEARING.
   *
   * `earned_total = 0` is the one that makes this safe. A row with nothing
   * earned holds no trophy, no point and no completion, so removing it cannot
   * cost anybody anything -- and if PSN lists the game again tomorrow, the next
   * scan simply re-adds it. Pruning on "PSN did not mention it" alone would be
   * dangerous: one short response and somebody loses real progress.
   *
   * The empty-list check is the second. `titles` coming back empty is a broken
   * request, not an empty library -- there is a louder check for that case a
   * few lines above -- and pruning off it would delete every 0% row the member
   * has. Cheap insurance against the one failure that would be unrecoverable.
   *
   * It costs one query per scan against rows already in memory, and on almost
   * every scan it finds nothing and writes nothing.
   */
  if (titles.length) {
    const stillThere = new Set(titles.map((t) => t.npCommunicationId));
    const deleted = priorRows
      .filter((r) => Number(r.earned_total || 0) === 0 && !stillThere.has(r.np_comm_id))
      .map((r) => r.np_comm_id);

    if (deleted.length) {
      // One id per row, plus the account id, so the page is one under the cap.
      const perChunk = D1.chunkSize(1) - 1;
      for (let i = 0; i < deleted.length; i += perChunk) {
        const slice = deleted.slice(i, i + perChunk);
        await db.run(
          `DELETE FROM member_games
            WHERE psn_account_id = ?
              AND COALESCE(earned_total, 0) = 0
              AND np_comm_id IN (${slice.map(() => '?').join(',')})`,
          [accountId, ...slice],
        );
      }
      console.log(
        `  ${deleted.length} game${deleted.length === 1 ? '' : 's'} removed: ` +
          'nothing was earned in them and PSN no longer lists them.',
      );
      for (const id of deleted) prior.delete(id);
    }
    /**
     * GAMES THAT WENT MISSING BUT HAVE TROPHIES IN THEM.
     *
     * The other half of the same set. PSN lets a member HIDE a trophy list, and
     * a hidden list is not returned by the API -- so from here it looks exactly
     * like the deleted ones above. Somebody sitting on a 40% game they would
     * rather nobody saw can hide it and watch their PSN percentage rise.
     *
     * IT GAINS THEM NOTHING HERE. The prune above refuses to touch a row with
     * anything earned in it, so a hidden game keeps its row and keeps counting
     * in both halves of their completion. This does not close a hole; it makes
     * one visible.
     *
     * AND "NOT RETURNED" IS NOT "HIDDEN". Sony delisted Warhawk's operation
     * packs outright, regional stacks get restructured, and a short response
     * drops things too. So this records WHEN it went missing and leaves the
     * date alone on later scans: how long it has been gone is the part that
     * means anything, and one day is probably Sony while a fortnight is not.
     *
     * SEPARATE AND GUARDED, like every column added since migration 019.
     * `hidden_at` arrives in 036, and a database that has not run it must lose
     * this quietly rather than take the whole scan down.
     */
    try {
      const hidden = priorRows
        .filter((r) => Number(r.earned_total || 0) > 0 && !stillThere.has(r.np_comm_id))
        .map((r) => r.np_comm_id);

      const markChunk = D1.chunkSize(2) - 1;
      for (let i = 0; i < hidden.length; i += markChunk) {
        const slice = hidden.slice(i, i + markChunk);
        // COALESCE, so a game missing for a fortnight keeps the date it went.
        await db.run(
          `UPDATE member_games SET hidden_at = COALESCE(hidden_at, ?)
            WHERE psn_account_id = ?
              AND np_comm_id IN (${slice.map(() => '?').join(',')})`,
          [Date.now(), accountId, ...slice],
        );
      }

      // Anything that came back stops being missing. Small query, indexed by
      // member, and almost always returns nothing at all.
      const flagged = await db.query(
        'SELECT np_comm_id FROM member_games WHERE psn_account_id = ? AND hidden_at IS NOT NULL',
        [accountId],
      );
      const returned = flagged
        .map((r) => r.np_comm_id)
        .filter((id) => stillThere.has(id));

      const clearChunk = D1.chunkSize(1) - 1;
      for (let i = 0; i < returned.length; i += clearChunk) {
        const slice = returned.slice(i, i + clearChunk);
        await db.run(
          `UPDATE member_games SET hidden_at = NULL
            WHERE psn_account_id = ?
              AND np_comm_id IN (${slice.map(() => '?').join(',')})`,
          [accountId, ...slice],
        );
      }

      if (hidden.length) {
        console.log(
          `  ${hidden.length} game${hidden.length === 1 ? '' : 's'} not returned by PSN ` +
            'but holding earned trophies. See tools/hiding.sql.',
        );
      }
      if (returned.length) {
        console.log(`  ${returned.length} previously missing game(s) are back.`);
      }
    } catch (err) {
      // Migration 036 has not run. The scan does not care.
      if (!/hidden_at|no such column/i.test(String(err?.message ?? ''))) throw err;
    }
  }

  // Which games need work, and why.
  const needsEarnedScan = [];
  const gameRows = [];
  for (const t of titles) {
    const was = prior.get(t.npCommunicationId);
    const earnedTotal = sumTrophies(t.earnedTrophies);
    gameRows.push(t);

    /**
     * PSN'S PROGRESS DISAGREEING WITH OURS IS A REASON ON ITS OWN.
     *
     * MRTheChez had Diablo IV twice and Kraken showed 83% on one stack and 72%
     * on the other, with the SAME twenty-six trophies on both. Same trophies
     * cannot be two percentages. Diablo added DLC: the list went from 38
     * trophies to 46, so twenty-six of them stopped being 83% and became 72%.
     * His earned count never moved, so `earned_total` still matched, so nothing
     * ever looked at the game again and the old figure sat there for months.
     *
     * The right answer was in hand the whole time. `getUserTitles` returns
     * `progress` for every game on every scan and it is Sony's own weighted
     * figure -- authoritative, free, and until now read only when some OTHER
     * reason had already triggered a scan of that game.
     *
     * A member gaining nothing is the ordinary case; a member gaining nothing
     * while their percentage moves means the game changed underneath them, and
     * that is exactly when the stored row is wrong.
     */
    /**
     * CLAMPED, BECAUSE SONY SOMETIMES SAYS MORE THAN ALL OF IT.
     *
     * PrimalxFear, 14 September: *"Minecraft: PlayStation 4 Edition Set 2 --
     * 102% -> 100%"*, and *"this keeps happening with multiple games"*, with
     * MRTheChez seeing the same. 102% is Sony's own figure: when a DLC pack
     * lands, PSN's weighted progress can overshoot until their side settles.
     * It is their arithmetic, not ours, and we were printing it verbatim on
     * update cards and profiles.
     *
     * A percentage of a trophy list cannot exceed the list, so it is clamped
     * where it enters the job rather than at each of the places that draw it.
     *
     * THE COMPARISON IS CLAMPED TOO, or a game Sony left at 102 would disagree
     * with the stored 100 on every update and be deep-scanned every time for no
     * new information. Growth is detected by definedTrophies against
     * trophy_count -- a count, not a percentage -- and is unaffected.
     */
    // Sony's figure, unless Sony says 0 beside trophies earned - see
    // lib/progress.mjs. Fixed on the title object itself, so the rollup's
    // completed count further down reads the corrected figure too.
    t.progress = titleProgress(t);
    const drifted = was && was.progress !== t.progress;

    if (!was || was.earned_total !== earnedTotal || was.scanned_at == null || drifted) {
      needsEarnedScan.push(t);
    }
  }

  // Refresh any globally-stale game definitions. Shared across all members.
  const now = Date.now();
  const estimateCutoff = Date.now() - ESTIMATE_TTL_MS;
  const estimated = new Set();
  const freshness = new Map();
  /** np_comm_id -> how many trophies we think the game has. */
  const known = new Map();
  /** np_comm_id -> consecutive scans where PSN's count disagreed with ours. */
  const disagreements = new Map();
  /** np_comm_id -> the name, console and picture we hold for it. */
  const identities = new Map();
  // Migration 045 may not have run. Asked once per process, not once per
  // member, and the scan simply goes back to its old behaviour without it
  // rather than dying on an unknown column halfway through a run.
  const hasMismatchColumn = await mismatchColumnExists();
  // Games whose trophy rows have no names. `earnedForTitle` does not return
  // them — only `titleTrophies` does — and until now nothing called it, so
  // `trophies.name` was never written for anything scanned by this build. See
  // backfillNames().
  const unnamed = new Set();
  // Chunked, because D1 rejects any statement with more than 100 bound
  // parameters and a member with 800 games would otherwise build an IN()
  // clause with 800 of them.
  const CHUNK = D1.chunkSize(1);
  for (let i = 0; i < gameRows.length; i += CHUNK) {
    const slice = gameRows.slice(i, i + CHUNK);
    const cached = await db.query(
      `SELECT g.np_comm_id, g.refreshed_at, g.estimated, g.trophy_count,
              g.title, g.title_psn, g.platform, g.icon_url,
              ${hasMismatchColumn ? 'g.size_disagreements,' : '0 AS size_disagreements,'}
              EXISTS (SELECT 1 FROM trophies t
                       WHERE t.np_comm_id = g.np_comm_id AND t.name IS NOT NULL) AS has_names,
              -- ALL-OR-NOTHING AGAIN. has_names answers "has this game ever
              -- been named", which is false only for a game nobody has ever
              -- named -- so a game that gained eight DLC trophies after its
              -- base game was named looked fully named and never asked PSN for
              -- the new ones. MRTheChez, 13 September: Borderlands 4's two new
              -- stacks "placed with 0 points in the base game section". They
              -- had no name and no group id, and a NULL group id reads as the
              -- base game. Same shape as the Zenless bug: a check that can only
              -- see an empty set cannot see a set that grew.
              -- (No backticks in here. A backtick inside a SQL comment inside a
              -- template literal has broken this file five times.)
              EXISTS (SELECT 1 FROM trophies t
                       WHERE t.np_comm_id = g.np_comm_id
                         AND (t.name IS NULL OR t.group_id IS NULL)) AS name_gaps
         FROM games g
        WHERE g.np_comm_id IN (${placeholders(slice.length)})`,
      slice.map((t) => t.npCommunicationId),
    );
    for (const r of cached) {
      freshness.set(r.np_comm_id, r.refreshed_at);
      known.set(r.np_comm_id, Number(r.trophy_count) || 0);
      identities.set(r.np_comm_id, r);
      disagreements.set(r.np_comm_id, Number(r.size_disagreements) || 0);
      if (r.estimated) estimated.add(r.np_comm_id);
      if (!r.has_names || r.name_gaps) unnamed.add(r.np_comm_id);
    }
  }

  // Every update checks the names, consoles and pictures of everything this member
  // owns, so a wrong one lasts until the next update and not for a month. Before
  // anything below reads the titles, because a crossed answer is corrected here.
  const { fixes, crossed } = checkNames(gameRows, identities);
  if (crossed) console.log(`  PSN crossed the names of ${crossed} game(s). Kept the ones we had.`);
  if (fixes.length) console.log(`  ${await saveNames(db, fixes)} game name(s) or console(s) corrected.`);

  /**
   * A GAME THAT HAS GROWN IS STALE, WHATEVER THE CLOCK SAYS.
   *
   * Pelziowo streamed Zenless Zone Zero, earned seven DLC trophies, and scored
   * nothing for any of them. Leon spotted it from the outside in one line:
   * *"Looks like your system hasnt got the new zenless dlc trophies yet. He is
   * 111/104 lol"*. One hundred and eleven earned in a game the board thought
   * had one hundred and four.
   *
   * The definitions were written before Sony added the DLC, and twelve members
   * own the game, so `refreshed_at` was never thirty days old and the write was
   * skipped on every scan since. Seven trophies nothing had ever heard of --
   * unpriced on the streamers board, unpriced on the main board, and showing on
   * his profile as a fraction over one.
   *
   * The signal was already in hand and unread. `getUserTitles` returns
   * `definedTrophies` for every game on every scan, so PSN tells us the size of
   * each trophy list before we decide whether to look at it. If that disagrees
   * with what is stored, the list has changed and the definitions are wrong,
   * however recently they were fetched.
   *
   * BOTH GUARDS MATTER. `defined > 0` because a PSN response missing the field
   * must not mark the entire library stale and turn one update into a full
   * rescan. `stored > 0` because a game nobody has ever scanned is handled by
   * `!freshness.has()` a line below, and would otherwise be counted twice.
   */
  /**
   * A GAME THAT NEVER STOPS GROWING IS NOT GROWING.
   *
   * The comparison above settles a real DLC drop in one rescan: PSN says 13,
   * we hold 11, we fetch, and now both say 13. It cannot settle a record where
   * Sony's two endpoints describe DIFFERENT GAMES under one id -- PSN says 13,
   * we hold 111, we fetch, and it still says 13 against 111. See
   * claude/swapped-game-titles.md.
   *
   * Left alone, those games are marked grown on every scan forever, and a
   * grown game deliberately SKIPS THE BUDGET QUEUE. So the handful of broken
   * records were costing a PSN call each, per owner, per scan, indefinitely --
   * out of the same budget the rarity sweep needs.
   *
   * Counting consecutive disagreements separates the two without a second
   * source of truth. Agreement resets to zero, so a genuine DLC drop can never
   * accumulate: the scan that spots it also fixes it. Only a record that still
   * disagrees AFTER being rescanned climbs.
   */
  const sizeMismatch = new Map();
  for (const t of gameRows) {
    const defined = sumTrophies(t.definedTrophies);
    const stored = known.get(t.npCommunicationId) ?? 0;
    if (!(defined > 0 && stored > 0)) continue;
    sizeMismatch.set(t.npCommunicationId, defined !== stored);
  }

  /** Records that disagree and have gone on disagreeing. Not rescanned on sight. */
  const stuck = new Set(
    [...sizeMismatch]
      .filter(([id, differs]) => differs && (disagreements.get(id) ?? 0) >= MISMATCH_LIMIT)
      .map(([id]) => id),
  );

  const grown = new Set(
    [...sizeMismatch]
      .filter(([id, differs]) => differs && !stuck.has(id))
      .map(([id]) => id),
  );
  if (grown.size) console.log(`  ${grown.size} game(s) changed size since we last looked`);
  if (stuck.size) {
    console.log(
      `  ${stuck.size} game(s) have disagreed with PSN ${MISMATCH_LIMIT}+ times ` +
        'and are no longer rescanned on sight. See tools/size-mismatch.sql.',
    );
  }

  /**
   * Written back BEFORE the scan rather than after, because the scan is the
   * thing being judged. A game counted here at 1 gets rescanned in this same
   * run; if that rescan works, the next member to look finds the numbers equal
   * and resets it. If it does not work, the next member finds 1 and makes it 2.
   * Counting afterwards would compare against the write we just made and never
   * move.
   */
  if (hasMismatchColumn) await recordSizeAgreement(sizeMismatch, disagreements);

  const stale = new Set(
    gameRows
      .filter((t) => {
        if (grown.has(t.npCommunicationId)) return true;
        const by = estimated.has(t.npCommunicationId)
          ? estimateCutoff
          : now - gameTtlMs(t.npCommunicationId);
        return (freshness.get(t.npCommunicationId) ?? 0) < by;
      })
      .map((t) => t.npCommunicationId),
  );

  // ONE call per game, not two. The user-earned endpoint returns every trophy
  // in the title — earned or not — each carrying trophyEarnedRate and
  // trophyRare. So it answers "what did they earn" and "how rare is it" at the
  // same time, and the separate definitions call is redundant.
  //
  // A game needs that call if the member's earned count moved (their progress
  // changed) or the cached rarity has gone stale (the world moved). Everything
  // else is answered from the database for free.
  /**
   * A GROWN GAME IS SCANNED, NOT QUEUED.
   *
   * `staleOnly` below is capped by STALE_REFRESH_BUDGET so an update cannot
   * balloon into a full rescan, which is right for rarity going gently out of
   * date. A game that changed SIZE is a different thing: the member is holding
   * trophies nothing has a definition for and a percentage computed against the
   * wrong denominator. That is wrong now, not slightly old, so it skips the
   * queue.
   *
   * There are never many. It only ever fires the once per game after Sony ships
   * a DLC, and only for members who own it.
   */
  const changedIds = new Set([
    ...needsEarnedScan.map((t) => t.npCommunicationId),
    ...grown,
  ]);
  const changed = gameRows.filter((t) => changedIds.has(t.npCommunicationId));

  // Stale rarity is refreshed on a BUDGET, oldest first.
  //
  // Without this, a member's whole library goes stale on the same day — 14 days
  // after their first scan — and every fortnightly update costs as much as the
  // first one did. Capping it means updates stay in the 2-3 minute range
  // forever, and rarity rolls through the library a slice at a time instead.
  //
  // Popular games are kept fresh for nothing by other members' scans; this
  // budget really only matters for titles a single member owns.
  const staleOnly = gameRows
    .filter((t) => !changedIds.has(t.npCommunicationId) && stale.has(t.npCommunicationId))
    .sort(
      (a, b) =>
        (freshness.get(a.npCommunicationId) ?? 0) - (freshness.get(b.npCommunicationId) ?? 0),
    )
    .slice(0, STALE_REFRESH_BUDGET);

  // Self-heal. A scan that dies partway can leave a game recorded in
  // member_games with no matching rows in `trophies` — progress saved, rarity
  // never written. Those games then score zero forever, because they are
  // neither "changed" nor "stale" and nothing would ever look at them again.
  // Points quietly collapse and no error is raised anywhere.
  const orphans = await db.query(
    `SELECT mg.np_comm_id
       FROM member_games mg
       LEFT JOIN trophies t ON t.np_comm_id = mg.np_comm_id
      WHERE mg.psn_account_id = ? AND mg.earned_total > 0
      GROUP BY mg.np_comm_id
     HAVING COUNT(t.trophy_id) = 0`,
    [accountId],
  );
  const orphanIds = new Set(orphans.map((r) => r.np_comm_id));
  const repairs = gameRows.filter(
    (t) =>
      orphanIds.has(t.npCommunicationId) &&
      !changedIds.has(t.npCommunicationId) &&
      !staleOnly.some((s) => s.npCommunicationId === t.npCommunicationId),
  );
  if (repairs.length) {
    console.log(`  repairing ${repairs.length} games with missing rarity data`);
  }

  const toScan = [...changed, ...staleOnly, ...repairs];
  const deferred = stale.size - changedIds.size - staleOnly.length;

  const estimateMinutes = Math.max(1, Math.ceil(toScan.length / (psn.limiter.max / 15)));
  console.log(
    `${member.psn_online_id}: ${titles.length} games — ${toScan.length} to scan ` +
      `(${changed.length} changed, ${staleOnly.length} stale rarity` +
      (deferred > 0 ? `, ${deferred} deferred to next update` : '') +
      `) — roughly ${estimateMinutes} min`,
  );

  const changelog = [];
  const stats = { unrated: 0, gamesWithUnrated: 0, named: 0 };
  let done = 0;
  // Fetching names costs one extra PSN call per game, so it is capped per scan.
  // Names never change, so a game only ever pays this once and the backlog
  // drains across successive updates rather than blocking any single one.
  let nameBudget = NAME_BACKFILL_PER_SCAN;
  for (const t of toScan) {
    // Only write the shared rarity rows when they're actually absent or stale.
    // The PSN response carries them regardless, but re-writing rows another
    // member already cached burns D1's daily write allowance for nothing — and
    // for a big library that allowance is the binding constraint, not the API.
    const needsRarityWrite =
      !freshness.has(t.npCommunicationId) || stale.has(t.npCommunicationId);
    // A game needs names if it has none stored, or if we have never seen it at
    // all. Only ever true once per game across the whole server.
    /**
     * A GROWN GAME JUMPS THE NAME QUEUE, for the same reason it jumps the
     * rarity queue. The budget exists so a backlog of never-named games drains
     * gently across updates; a game that gained trophies THIS session is
     * holding rows with no name and no group right now, and one of them is
     * probably what the member just earned. There are never many -- it is once
     * per game after Sony ships a DLC.
     */
    const grownNow = grown.has(t.npCommunicationId);
    const needsNames =
      grownNow ||
      (nameBudget > 0 &&
        (unnamed.has(t.npCommunicationId) || !freshness.has(t.npCommunicationId)));
    if (needsNames && !grownNow) nameBudget -= 1;
    const entry = await scanGame(
      psn, accountId, t, prior.get(t.npCommunicationId), needsRarityWrite, stats, needsNames,
    );
    if (entry) changelog.push(entry);
    if (++done % 50 === 0) console.log(`  ${done}/${toScan.length} games`);
  }

  /**
   * THE GAMES THAT ARE ALREADY BROKEN, which the fix above does not reach.
   *
   * Once the growth fix has pulled a DLC's trophies in, the stored count
   * matches PSN again -- so the game is no longer "grown", is not stale, and
   * has no reason to be scanned at all. Borderlands 4 would have sat there with
   * two nameless stacks in the base game section for as long as nobody earned
   * anything in it.
   *
   * So the gaps get their own pass: no earned call, no rarity write, just the
   * one names call that fills in the name and the pack. Capped by whatever is
   * left of the same budget, so a member with a hundred half-named games pays
   * for a few of them per update and the rest drain over the next few.
   */
  const scanned = new Set(toScan.map((t) => t.npCommunicationId));
  const gaps = gameRows.filter(
    (t) => !scanned.has(t.npCommunicationId) && unnamed.has(t.npCommunicationId),
  );
  let filled = 0;
  for (const t of gaps) {
    if (nameBudget <= 0) break;
    nameBudget -= 1;
    filled += 1;
    await backfillNames(psn, t, stats);
  }
  if (gaps.length) {
    console.log(
      `  ${filled} game(s) with missing names or packs filled in` +
        (gaps.length > filled ? `, ${gaps.length - filled} left for next time` : ''),
    );
  }

  if (stats.named) {
    console.log(`  fetched trophy names for ${stats.named} games`);
  }

  if (stats.unrated) {
    console.log(
      `  ${stats.unrated} unrated trophies (0.00%) across ${stats.gamesWithUnrated} games ` +
        `— scored as 0, see DEFAULT_SCORING.unratedPoints`,
    );
  }

  // Settle local rarity for the games this session actually moved.
  //
  // This is layer two finally reaching people in real time. Earning a trophy
  // makes it commoner here, which makes it worth less to everybody else who
  // holds it — and until now that only happened at 03:00, which is exactly why
  // Martin's Black Flag test showed Wilko losing nothing. Scoped to the changed
  // games so it costs a second rather than the rescore's several minutes; the
  // nightly job still recounts the whole board and remains the authority.
  //
  // Deliberately BEFORE recomputeMemberPoints(), so the member in front of us
  // is priced against the counts their own play just changed.
  await settleLocalRarity(db, changelog.map((c) => c.np_comm_id), { skipAccountId: accountId });

  // Recompute every game's points from stored ids against current rarity.
  // Pure database work — this is where drift shows up.
  const pointsByGame = await recomputeMemberPoints(accountId);

  // Price the new trophies at what they are worth NOW, after the settle. Until
  // this runs every changelog entry says points_gained: 0.
  await priceTheChangelog(changelog);

  // Which DLC packs, or base games, finished this session. Batched the same way
  // and for the same reason: a handful of queries after the loop beats one per
  // game inside it.
  await findCompletedGroups(accountId, changelog);

  const totals = await rollUp(summary, titles, pointsByGame, accountId);
  const pointsEarned = changelog.reduce((n, c) => n + c.points_gained, 0);
  const delta = explainDelta({
    earnedRaw: pointsEarned,
    rawBefore: before.rawPoints,
    rawAfter: totals.rawPoints,
    completionBefore: before.completion,
    completionAfter: totals.completion,
  });

  if (changelog.length) {
    await db.batchInsert(
      'update_changelog',
      ['update_id', 'np_comm_id', 'title', 'kind', 'trophies_gained', 'points_gained', 'progress_from', 'progress_to'],
      changelog.map((c) => [
        updateNo, c.np_comm_id, c.title, c.kind,
        c.trophies_gained, c.points_gained, c.progress_from, c.progress_to,
      ]),
    );
  }

  return {
    before,
    after: totals,
    delta,
    changelog,
    gamesChanged: changelog.length,
    repaired: repairs.length,
    /**
     * WHICH GAMES GOT BIGGER, so the card can say why the completion moved.
     *
     * PrimalxFear, 14 September: *"you get minus points when its getting over
     * 100% and get them back when its back to 100%"*. He had not started
     * anything -- Sony added a DLC to a game he had already finished, those
     * trophies joined his completion denominator, and his whole library
     * re-priced down until he earned them. The card told him "starting a game
     * adds trophies you haven't earned yet", which is the right arithmetic
     * attached to the wrong cause, and reads like the board inventing a
     * penalty.
     */
    grew: gameRows
      .filter((t) => grown.has(t.npCommunicationId))
      .map((t) => ({
        title: t.trophyTitleName,
        added: Math.max(0, sumTrophies(t.definedTrophies) - (known.get(t.npCommunicationId) ?? 0)),
      })),
  };
}

/**
 * Fill in trophy names, details and icons for one game.
 *
 * A second PSN call, and the only place in the codebase that calls
 * `titleTrophies`. It is worth the call because the name is what makes a
 * trophy a thing rather than a row: "Biggest earners left" and the rarest-trophy
 * brag line on /rank are both unreadable without it.
 *
 * Only ever runs for a game with no names stored, so the cost is one call per
 * game across the entire server, forever — not one per member per game.
 *
 * Never throws. A missing name is cosmetic; a scan that dies trying to fetch
 * one is not.
 */
/**
 * Does `games.size_disagreements` exist yet? Asked once per process.
 *
 * The scan runs on a schedule and migrations are run by hand from Actions, so
 * there is always a window where the code is newer than the database. Every
 * other column this file reads has been there for months; this one may not be
 * there for minutes or for days. Finding out once is cheaper than a try/catch
 * around a query that runs for every chunk of every member.
 */
let mismatchColumnMemo = null;
async function mismatchColumnExists() {
  if (mismatchColumnMemo !== null) return mismatchColumnMemo;
  try {
    await db.query('SELECT size_disagreements FROM games LIMIT 1');
    mismatchColumnMemo = true;
  } catch (err) {
    if (!/no such column/i.test(String(err?.message ?? ''))) throw err;
    console.log('  migration 045 has not run; size-mismatch tracking is off.');
    mismatchColumnMemo = false;
  }
  return mismatchColumnMemo;
}

/**
 * Count up on disagreement, back to zero on agreement.
 *
 * Two statements rather than a CASE over the whole table, because only the
 * games this member actually owns were measured. A game nobody looked at this
 * run must keep whatever count it already had, and a blanket UPDATE would
 * quietly reset the lot.
 */
async function recordSizeAgreement(sizeMismatch, disagreements) {
  const bump = [];
  const reset = [];
  for (const [id, differs] of sizeMismatch) {
    if (differs) bump.push(id);
    else if ((disagreements.get(id) ?? 0) > 0) reset.push(id);
  }

  const CHUNK = D1.chunkSize(1);
  for (let i = 0; i < bump.length; i += CHUNK) {
    const slice = bump.slice(i, i + CHUNK);
    await db.run(
      `UPDATE games SET size_disagreements = size_disagreements + 1
        WHERE np_comm_id IN (${placeholders(slice.length)})`,
      slice,
    );
  }
  for (let i = 0; i < reset.length; i += CHUNK) {
    const slice = reset.slice(i, i + CHUNK);
    await db.run(
      `UPDATE games SET size_disagreements = 0
        WHERE np_comm_id IN (${placeholders(slice.length)})`,
      slice,
    );
  }
}

async function backfillNames(psn, title, stats = null) {
  try {
    const defs = await psn.titleTrophies(
      title.npCommunicationId,
      title.trophyTitlePlatform,
    );
    const named = defs.filter((t) => t.trophyName);
    if (!named.length) return;

    // name/detail/icon only. Rarity and points are owned by the earned-trophies
    // path and the rescore job respectively, and must not be touched here.
    // group_id rides along on the SAME call. It was being thrown away, which
    // is why Minecraft arrived as 136 trophies in one heap while the console
    // shows a base game and eight expansion packs. See migrations/012.
    const cols = ['np_comm_id', 'trophy_id', 'name', 'detail', 'icon_url', 'group_id'];
    const perChunk = D1.chunkSize(cols.length);
    for (let i = 0; i < named.length; i += perChunk) {
      const slice = named.slice(i, i + perChunk);
      await db.run(
        `INSERT INTO trophies (${cols.join(',')})
         VALUES ${slice.map(() => '(?,?,?,?,?,?)').join(',')}
         ON CONFLICT(np_comm_id, trophy_id) DO UPDATE SET
           name = excluded.name,
           detail = excluded.detail,
           icon_url = excluded.icon_url,
           group_id = excluded.group_id`,
        slice.flatMap((t) => [
          title.npCommunicationId,
          t.trophyId,
          t.trophyName ?? null,
          t.trophyDetail ?? null,
          t.trophyIconUrl ?? null,
          t.trophyGroupId ?? 'default',
        ]),
      );
    }
    if (stats) stats.named += 1;
    await namePacks(psn, title, named);
  } catch (err) {
    console.error(`  could not fetch trophy names for ${title.trophyTitleName}:`, err.message);
  }
}

/**
 * What this game's DLC packs are CALLED.
 *
 * The trophies now land in the right pack -- that was the group_id fix -- and
 * the page still headed the new ones "DLC 5" and "DLC 6", because the pack
 * names live in their own table and only the backfill job ever wrote it. So a
 * DLC stayed unnamed until somebody pressed a button in Actions.
 *
 * ONLY THE PACKS THAT ARE MISSING, and only when there are any: one query
 * against a table with a few thousand rows, then at most one PSN call. A game
 * whose packs are all named costs the query and nothing else, and the base
 * game is never asked about -- every game has a "default" group and the page
 * calls it "Base game" without being told.
 *
 * Never throws, same as its caller: a pack with no name renders as "DLC 5",
 * which is worse than "Mad Ellie and the Vault of the Damned" and much better
 * than a scan that died fetching it.
 */
async function namePacks(psn, title, defs) {
  try {
    const wanted = new Set(
      defs.map((t) => t.trophyGroupId).filter((g) => g && g !== 'default'),
    );
    if (!wanted.size) return;

    const have = await db.query(
      'SELECT group_id FROM trophy_groups WHERE np_comm_id = ?',
      [title.npCommunicationId],
    );
    for (const r of have) wanted.delete(r.group_id);
    if (!wanted.size) return;

    const groups = await psn.titleTrophyGroups(
      title.npCommunicationId,
      title.trophyTitlePlatform,
    );
    if (!groups.length) return;

    const cols = ['np_comm_id', 'group_id', 'name', 'icon_url', 'fetched_at'];
    const perChunk = D1.chunkSize(cols.length);
    const now = Date.now();
    for (let i = 0; i < groups.length; i += perChunk) {
      const slice = groups.slice(i, i + perChunk);
      await db.run(
        `INSERT INTO trophy_groups (${cols.join(',')})
         VALUES ${slice.map(() => '(?,?,?,?,?)').join(',')}
         ON CONFLICT(np_comm_id, group_id) DO UPDATE SET
           name = excluded.name,
           icon_url = excluded.icon_url,
           fetched_at = excluded.fetched_at`,
        slice.flatMap((gr) => [
          title.npCommunicationId,
          gr.trophyGroupId ?? 'default',
          gr.trophyGroupName ?? null,
          gr.trophyGroupIconUrl ?? null,
          now,
        ]),
      );
    }
    console.log(`  named ${wanted.size} DLC pack(s) for ${title.trophyTitleName}`);
  } catch (err) {
    console.error(`  could not fetch pack names for ${title.trophyTitleName}:`, err.message);
  }
}

/**
 * The title as it should be stored.
 *
 * PSN SHIPS TRAILING WHITESPACE and we stored it verbatim. Uncharted 2 on PS3
 * came down as "Uncharted 2: Among Thieves\u2122 " with a space on the end,
 * and it broke JFL__Leon's /flag in a way nobody could see: the game dropdown
 * offered it, he picked it, and the version and trophy dropdowns underneath
 * came back empty. Discord trims what it sends, so the trimmed value no longer
 * equalled the stored title, and every exact match on that title missed.
 *
 * It also quietly splits groups. The autocomplete groups by title, so one game
 * with a stray space is two entries in the list, both looking identical, which
 * is the same symptom the WWE stacks had for a completely different reason.
 *
 * Runs of whitespace collapse to one space as well, which catches the
 * non-breaking spaces PSN uses in a handful of Japanese titles. `|| null`
 * because an empty title must stay NULL rather than become the empty string,
 * which the autocomplete already has a filter for.
 */
/**
 * PSN's name for the TROPHY LIST, not the game.
 *
 * Leon, 1 January: "WipEout HD Trophies > WipEout HD". He found two; there are
 * 944. PSN hands back "Battlefield 4 Trophies", "Fallout Shelter Trophy Set",
 * "Foreclosed base game trophy set", "CATHERINE Trophy" -- the name of the
 * trophy SET rather than the thing people played -- and we have been printing
 * it verbatim on every game page and feeding it to search.
 *
 * Stripped here rather than fixed in the database, because the database needs
 * `title_locked` to make a correction stick, and locking a title also freezes
 * its artwork (see the icon note in the upsert below). Locking 944 games would
 * trade a naming bug for a worse art bug. Doing it at the point of ingestion
 * needs no locks, survives re-scans, and covers every game added from now on.
 *
 * THE SINGULAR FORM IS NOT SAFE ON ITS OWN. "Big Buck Hunter: Ultimate Trophy"
 * is genuinely called that. PSN lists it as "...Ultimate Trophy Trophies", so
 * stripping the PLURAL gets it right and stripping the singular would not --
 * which is why the two are separate rules and the singular carries a list of
 * titles it must not touch. Add to that list rather than weakening the regex.
 *
 * `title_psn` keeps the raw value either way, so nothing here loses data and
 * any bad strip is visible and reversible.
 */
const KEEPS_ITS_TROPHY = [
  'big buck hunter: ultimate trophy',
];

/**
 * " Trophies", " Trophy Set", " All Trophies." and friends. Never the bare word.
 *
 * THE LEADING \s+ IS LOAD-BEARING. An earlier version allowed the separator to
 * be empty, which let the optional "all" match the end of a real word:
 * "Firewall Trophy Set" became "Firew" and "Horror Pinball Trophy Set" became
 * "Horror Pinb". The suffix has to start at whitespace or at the start of the
 * string, so "all" can only ever be its own word.
 */
const TROPHY_SUFFIX =
  /(?:\s+|^)(?:[\-\u2013\u2014:,]\s*)?(?:(?:the\s+)?base\s+game\s+)?(?:all\s+)?troph(?:y|ies)(?:\s+set)?\s*\.?$/i;

export function stripTrophySuffix(s) {
  const t = String(s ?? '').trim();
  if (!t) return t;

  const m = TROPHY_SUFFIX.exec(t);
  if (!m) return t;

  // Singular "Trophy" with nothing after it can be part of a real name.
  const singular = /troph(?:y)(?:\s*\.)?\s*$/i.test(m[0]) && !/set/i.test(m[0]);
  if (singular && KEEPS_ITS_TROPHY.includes(t.toLowerCase())) return t;

  /*
   * Trailing separators go too. "Duskfade - Trophy Set" and "Interaction Isn't
   * Explicit。- Trophy Set" both leave a dangling dash otherwise, because the
   * match starts at the space before "Trophy" rather than at the dash.
   */
  const stripped = t.slice(0, m.index).replace(/[\s\-\u2013\u2014:,]+$/, '').trim();
  // Never strip a title down to nothing: a game called only "Trophies" keeps it.
  return stripped || t;
}

const cleanTitle = (s) =>
  stripTrophySuffix(String(s ?? '').replace(/\s+/g, ' ').trim()) || null;

/**
 * A title that can go in a NOT NULL column.
 *
 * 22 September: Pelziowo's scan died on game 152 of 15,482 with
 * "NOT NULL constraint failed: games.title". PSN had returned a title with no
 * `trophyTitleName` at all, cleanTitle turned that into null, and the insert
 * took the whole run down -- twelve minutes of scanning lost to one nameless
 * game.
 *
 * A game with no name is a nuisance; a scan that stops is an outage. So the id
 * stands in, which is ugly and visible and fixes itself the next time PSN
 * answers properly. The upsert below knows to treat that stand-in as "no name"
 * and keep whatever real title the row already had.
 */
const titleOrId = (title) =>
  cleanTitle(title?.trophyTitleName) ?? String(title?.npCommunicationId ?? 'Unknown game');

/**
 * Scan one game for one member, in a single PSN call.
 *
 * `getUserTrophiesEarnedForTitle` returns EVERY trophy in the title, whether
 * earned or not, and each one carries trophyEarnedRate and trophyRare. That
 * single response therefore populates three things at once: the shared game
 * record, the shared rarity data, and this member's earned list. The separate
 * getTitleTrophies call this used to make was pure duplication.
 */
async function scanGame(
  psn, accountId, title, was, needsRarityWrite = true, stats = null, needsNames = false,
) {
  let trophies;
  try {
    trophies = await psn.earnedForTitle(
      accountId,
      title.npCommunicationId,
      title.trophyTitlePlatform,
    );
  } catch (err) {
    if (err instanceof PsnPrivateError) return null; // delisted or region-locked
    throw err;
  }
  if (!trophies.length) return null;

  // Visibility on unrated trophies — PSN returns 0.00% for anything it has no
  // rarity figure for, and those score nothing by design. Worth knowing how
  // much of a member's library that covers.
  if (stats) {
    const unrated = trophies.filter((t) => isUnrated(t.trophyEarnedRate)).length;
    if (unrated) {
      stats.unrated += unrated;
      stats.gamesWithUnrated += 1;
    }
  }

  // Scored a whole game at a time, not trophy by trophy, because two of the
  // rules need the rest of the game in view: the floor of 1 for easy trophies
  // in real games, and the estimate for games PSN has no rarity for at all.
  // See scoreGameTrophies().
  const rated = scoreGameTrophies(
    trophies.map((t) => ({
      id: t.trophyId,
      type: t.trophyType ?? null,
      hidden: t.trophyHidden ? 1 : 0,
      rate: t.trophyEarnedRate != null ? Number(t.trophyEarnedRate) : null,
      earned: Boolean(t.earned),
      // PSN sends the date with every earned trophy and we used to discard it.
      // It costs nothing to keep — same response, same call — and it cannot be
      // recovered later without rescanning everybody. See
      // migrations/006-trophy-timestamps.sql for what it is eventually for.
      earnedAt: t.earned && t.earnedDateTime ? Date.parse(t.earnedDateTime) : null,
    })),
  );

  // -- shared game record + rarity ------------------------------------------
  // Skipped entirely when another member already cached this game recently.
  // The PSN response carries the rarity either way, but re-writing rows that
  // haven't changed burns D1's 100,000-writes-a-day allowance for nothing —
  // and on a large library that allowance binds long before the API does.
  if (needsRarityWrite) {
    // ON CONFLICT, not INSERT OR REPLACE. REPLACE deletes the row and writes a
    // new one, which would silently reset `local_started` to its default every
    // time a game's rarity was refreshed — quietly destroying the local rarity
    // data on the most-played games first.
    await db.run(
      `INSERT INTO games
         (np_comm_id, np_service_name, title, platform, icon_url,
          trophy_count, has_platinum, max_points, estimated, completion_weight,
          refreshed_at, title_search)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?)
       ON CONFLICT(np_comm_id) DO UPDATE SET
         np_service_name = excluded.np_service_name,
         /*
          * A LOCKED TITLE IS NOT OVERWRITTEN.
          *
          * Sony's own abbreviations land in this column and some of them are
          * wrong enough to be unreadable. /flag namechange: lets the owner
          * fix one, and this line is what makes the fix stick: without it the
          * next /update by anybody who owns the game quietly restores Sony's
          * name. A hand edit in the D1 console loses to exactly this clause,
          * which is why the command exists at all.
          *
          * NO BACKTICKS IN HERE. This comment is inside a template literal, so
          * one would close the string and take the rest of the statement with
          * it - which is exactly what happened while this was being written.
          *
          * title_psn is written EITHER WAY, locked or not, so the original is
          * never lost and a rename is always undoable. See migration 026.
          */
         /*
          * A NAMELESS GAME NEVER OVERWRITES A NAMED ONE. When PSN sends no
          * title, titleOrId() puts the np_comm_id in, and that stand-in must
          * not replace a title we already hold -- see titleOrId above.
          */
         title_psn = CASE WHEN excluded.title = games.np_comm_id THEN games.title_psn
                          ELSE excluded.title END,
         title = CASE WHEN games.title_locked = 1 THEN games.title
                      WHEN excluded.title = games.np_comm_id AND TRIM(COALESCE(games.title, '')) <> ''
                        THEN games.title
                      ELSE excluded.title END,
         /*
          * THE SEARCH KEY FOLLOWS THE TITLE, CONDITION FOR CONDITION.
          *
          * This is the same CASE as the line above with title_search in place
          * of title, and it has to stay that way: the key is what /games and
          * every autocomplete actually match on, so a branch where the two
          * disagree is a game that is displayed under one name and findable
          * under another. Keeping a locked title while taking Sony's key would
          * mean /flag namechange appeared to work and quietly broke search for
          * that game.
          *
          * EDIT THEM TOGETHER. If you add a condition to the title CASE above,
          * add it here. test/search.test.mjs asserts the two carry the same
          * number of WHEN branches for exactly this reason.
          */
         title_search = CASE WHEN games.title_locked = 1 THEN games.title_search
                             WHEN excluded.title = games.np_comm_id AND TRIM(COALESCE(games.title, '')) <> ''
                               THEN games.title_search
                             ELSE excluded.title_search END,
         platform = excluded.platform,
         /*
          * THE PICTURE IS PART OF THE NAME, so the lock has to cover both.
          *
          * Leon, 30 December, on a row that had just been renamed by hand:
          * "leons now say dirt but showing wrong photo". The title read DIRT5
          * and the icon was still ZJ the Ball's.
          *
          * Both come down from PSN in the SAME object, so when a record is
          * mislabelled the icon is mislabelled with it -- see
          * claude/swapped-game-titles.md. Locking the title and leaving this
          * line unconditional meant a repaired game kept its correct name and
          * had the wrong art written back over it on the very next scan.
          *
          * One branch, not three. The other two cases in the title CASE are
          * about a MISSING title, where PSN sent the id instead of a name; an
          * icon has no equivalent stand-in to defend against. This is why the
          * drift guard in test/search.test.mjs compares title against
          * title_search only.
          */
         /*
          * THE ICON LOCK, NARROWED. Leon, 30 December: "leons now say dirt but
          * showing wrong photo" -- a game whose name had been repaired was
          * still wearing the wrong art, because every scan wrote the icon back
          * from a response that is crossed in the same way the name was. So
          * the lock held the icon on any title_locked row.
          *
          * That was too broad, and it cost 18 games. Locking a title is how a
          * NAME gets repaired, but plenty of those rows never had the right
          * ART to protect -- Enter the Gungeon, repaired 1 January, is stuck
          * wearing DIRT5's, and nothing in the table holds its real icon. The
          * lock welded the correct name to the wrong picture, permanently.
          *
          * So it only holds an icon that is demonstrably the game's OWN. PSN's
          * older icon URLs embed the owning np_comm_id, which is the same
          * signal tools/crossed-records.sql detects crossings with: if the
          * stored icon carries this row's id, it is right and worth defending;
          * if it carries somebody else's, it is wrong already and a fresh
          * value cannot be worse. Newer psnobj URLs embed the id too.
          *
          * A repaired icon therefore stays repaired, and a wrong one gets
          * another chance every scan instead of never.
          */
         icon_url = CASE WHEN games.title_locked = 1
                          AND INSTR(games.icon_url, games.np_comm_id) > 0
                         THEN games.icon_url
                         ELSE excluded.icon_url END,
         /*
          * trophy_count IS NOT WRITTEN HERE EITHER, for the same reason as
          * max_points directly below it.
          *
          * This column is the size of the whole game. The value a scan holds is
          * rated.length: the length of ONE member's trophy list. So whichever
          * member refreshed most recently decided how big the game was for
          * everybody who looks at it.
          *
          * WHAT IT COST. Diablo IV, 18 September: six owners and 46 trophy rows
          * across a base game and two packs, every row named, priced, and being
          * earned. The header said 36, which is the base game plus the first
          * pack exactly. Somebody whose list stopped at 36 scanned after
          * somebody whose list reached 46, and the page spent weeks telling six
          * people the game had ten fewer trophies than it was scoring them out
          * of.
          *
          * The rows we hold ARE the game: they are what the page draws and what
          * completion_weight is summed from. So the count is derived from them,
          * by the two jobs that can see every member at once. On a first INSERT
          * the scan's figure is still used, which is right, because a game
          * nobody here owns has no rows to count but its own.
          */
         has_platinum = excluded.has_platinum,
         /*
          * max_points IS NOT WRITTEN HERE, for exactly the reason points is not
          * written on the trophies upsert a few lines down. A scan prices with
          * local rarity switched OFF, because one member's scan cannot see what
          * the whole server has earned. The blended figure is the rescore's and
          * the settle's to write.
          *
          * WHAT IT COST. Shinlight, 18 September, on FINAL FANTASY XV: the page
          * header said 3,778 points for a full completion while the DLC folders
          * underneath added up to 9,633. Both numbers were ours. The trophies
          * carried the blend; this column carried whatever the last person to
          * refresh that game's rarity happened to compute without it, so the
          * header flipped between two currencies depending on who scanned last.
          *
          * A game that has just gained trophies gets its total back within the
          * day: settleLocalRarity() re-totals every game the session touched,
          * and the nightly rescore re-totals anything else that moved. On a
          * first INSERT the scan's figure is still used, which is right -- a
          * game nobody here owns has no local evidence to blend in yet.
          */
         estimated = excluded.estimated,
         completion_weight = excluded.completion_weight,
         refreshed_at = excluded.refreshed_at`,
      [
        title.npCommunicationId,
        title.npServiceName ?? null,
        titleOrId(title),
        title.trophyTitlePlatform ?? null,
        https(title.trophyTitleIconUrl),
        rated.length,
        rated.some((t) => t.type === 'platinum') ? 1 : 0,
        rated.reduce((n, t) => n + t.points, 0),
        // Flagged so the next scan re-checks it in days rather than a month.
        rated.some((t) => t.estimated) ? 1 : 0,
        // What this game contributes to a member's completion denominator.
        // Stored here so the rescore job can recompute completion from the
        // database — before this, only a full rescan could move the number.
        rated.reduce((n, t) => n + completionWeight({ [t.type]: 1 }), 0),
        Date.now(),
        // The typeable copy of the title, written in the same statement so the
        // two can never drift apart. See shared/search.mjs and migration 043.
        searchKey(titleOrId(title)),
      ],
    );

    // ON CONFLICT rather than INSERT OR REPLACE, because this endpoint doesn't
    // return trophy names — replacing would wipe the ones backfillNames() has
    // filled in.
    const cols = ['np_comm_id', 'trophy_id', 'type', 'hidden', 'earned_rate', 'points'];
    const perChunk = D1.chunkSize(cols.length);
    for (let i = 0; i < rated.length; i += perChunk) {
      const slice = rated.slice(i, i + perChunk);
      await db.run(
        `INSERT INTO trophies (${cols.join(',')})
         VALUES ${slice.map(() => '(?,?,?,?,?,?)').join(',')}
         ON CONFLICT(np_comm_id, trophy_id) DO UPDATE SET
           type = excluded.type,
           hidden = excluded.hidden,
           earned_rate = excluded.earned_rate`,
      // NOTE: `points` is deliberately NOT updated on conflict, and neither is
      // local_earned. Once local rarity is live, a trophy's value depends on
      // what the whole server has earned, so it belongs to the rescore job
      // which sees every member at once. A scan writing a global-only figure
      // here would undo the blend for whichever games that member happened to
      // touch — and two members would disagree about what one trophy is worth
      // depending on who scanned last. New rows still get a sensible global
      // value on insert, which is exactly right: a game nobody here owns has no
      // local evidence yet.
        slice.flatMap((t) => [
          title.npCommunicationId, t.id, t.type, t.hidden, t.rate, t.points,
        ]),
      );
    }
  }

  if (needsNames) await backfillNames(psn, title, stats);

  // -- this member's progress ----------------------------------------------
  const mine = rated.filter((t) => t.earned);
  const earnedIds = mine.map((t) => t.id);
  const counts = { platinum: 0, gold: 0, silver: 0, bronze: 0 };
  for (const t of mine) if (counts[t.type] !== undefined) counts[t.type]++;
  /**
   * AND IF PSN'S TITLE ENTRY TOLD US NOTHING, ASK THE TROPHIES WE JUST FETCHED.
   *
   * Shinlight, 17 October: "With my last update I got a game that gone from
   * 100% to 0%. The game is Monster of the Deep: Final Fantasy XV Chinese
   * Stack." He had all 36 of 36, and the row still said 36 — only the
   * percentage went.
   *
   * `titleProgress` repairs the case where Sony sends progress 0 beside counts
   * that disagree. It cannot repair the case where Sony sends NOTHING: no
   * name, no earned counts, no defined counts. With no counts to weigh it hands
   * back the zero, honestly, because the title list gave it nothing better.
   *
   * But we are inside scanGame(), and the per-game trophy call in front of us
   * DID work — that is where the 36 came from. So when the list entry is empty
   * and our own fetch found trophies, the same arithmetic runs against the
   * better source. Nothing new is invented: it is titleProgress again, over
   * counts we did the counting for.
   *
   * One row in the database had this, which is why it is a repair and not an
   * alarm. The degraded entry is also why his changelog line read
   * NPWR14023_00 instead of a name.
   */
  // Clamped at the top of the scan; belt and braces for any path that reaches
  // scanGame() with a title object from somewhere else.
  let progress = titleProgress(title);
  if (progress === 0 && mine.length) {
    const defined = { platinum: 0, gold: 0, silver: 0, bronze: 0 };
    for (const t of rated) if (defined[t.type] !== undefined) defined[t.type]++;
    progress = titleProgress({ progress: 0, earnedTrophies: counts, definedTrophies: defined });
  }
  const points = mine.reduce((n, t) => n + t.points, 0);

  // The span between their first and last trophy in this game. NULL when
  // unknown — a row scanned before this existed, or a game with no dated
  // trophies — which must never be confused with "finished in no time".
  const stamps = mine.map((t) => t.earnedAt).filter((n) => Number.isFinite(n));
  const firstEarned = stamps.length ? Math.min(...stamps) : null;
  const lastEarned = stamps.length ? Math.max(...stamps) : null;

  await db.run(
    `INSERT OR REPLACE INTO member_games
       (psn_account_id, np_comm_id, progress, earned_total,
        earned_platinum, earned_gold, earned_silver, earned_bronze,
        earned_ids, points, last_played_at, first_earned_at, last_earned_at,
        scanned_at)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    [
      accountId, title.npCommunicationId, progress, earnedIds.length,
      counts.platinum, counts.gold, counts.silver, counts.bronze,
      JSON.stringify(earnedIds), points,
      title.lastUpdatedDateTime ? Date.parse(title.lastUpdatedDateTime) : null,
      firstEarned, lastEarned,
      Date.now(),
    ],
  );

  /**
   * THE TROPHY LOG. See migrations/016-trophy-log.sql.
   *
   * PSN hands over earnedDateTime for every earned trophy on every scan and
   * this function has always parsed it, used it to derive the game's first and
   * last dates, and dropped the rest. These are those dropped dates.
   *
   * ONLY WHAT IS NEW, not the whole list. A member who already had this game
   * gets rows for the trophies they did not have last time, which is a handful.
   *
   * A GAME SEEN FOR THE FIRST TIME IS CAPPED TO 90 DAYS, and that is a cost
   * decision rather than a tidiness one. Without it, one newcomer's first scan
   * writes their entire history: MRTheChez has 1,512 games, which is tens of
   * thousands of rows in a single job, and the board already runs at roughly
   * half of D1's monthly write allowance. Ninety days is also all the strip
   * will ever show, so nothing useful is lost by not writing the rest.
   *
   * IT NEVER THROWS. A scan that dies because a migration has not been run yet
   * would take the nightly job down over a decoration. Missing table, missing
   * column, anything: log it and carry on. The site renders the strip only when
   * there are rows, so silence here is invisible rather than broken.
   */
  try {
    let previouslyHad = null;
    if (was?.earned_ids) {
      try {
        const ids = JSON.parse(was.earned_ids);
        if (Array.isArray(ids)) previouslyHad = new Set(ids);
      } catch {
        // A mangled column means we cannot tell what is new, so treat the game
        // as unseen and let the 90-day cap decide. Never guess "all of it".
      }
    }

    const CAP_MS = 90 * 24 * 60 * 60 * 1000;
    const floor = Date.now() - CAP_MS;

    const fresh = mine.filter(
      (t) =>
        Number.isFinite(t.earnedAt) &&
        (previouslyHad ? !previouslyHad.has(t.id) : t.earnedAt >= floor),
    );

    /**
     * CHUNKED, AND IT WAS NOT, WHICH COST A MEMBER THE WHOLE FEATURE.
     *
     * This built one statement with four bound parameters per trophy. D1
     * rejects any statement past its parameter ceiling, so at four per row the
     * limit is twenty-two trophies, and the whole insert failed the moment
     * somebody had a decent session. Not partially. All of it.
     *
     * IT FAILED IN SILENCE, which is why it lasted. The catch below exists so a
     * decoration cannot take a nightly scan down, and it did its job perfectly:
     * the error went to a line in an Actions log nobody reads, the scan carried
     * on, and every other number on the board stayed correct.
     *
     * WHO IT HIT, and why it looked like something else entirely. JFL__Leon
     * earns trophies one or two at a time through the live poll, so he was
     * always under the limit and his purple worked. YT-WilkoX put 47 trophies
     * into ASTRO BOT in one session: 188 parameters, rejected, every time. He
     * had ZERO rows in the trophy log, ever, so nothing could be marked as
     * earned on stream and the streaming board would never have seen him.
     *
     * Martin found it by streaming from a PS5 and asking why his brother had no
     * purple. Three wrong theories in, the query that settled it returned no
     * rows at all rather than unflagged ones.
     */
    if (fresh.length) {
      // OR IGNORE, because a rescan of the same game re-offers trophies that
      // are already logged and their recorded date is the one to keep.
      const PER = D1.chunkSize(4);
      for (let i = 0; i < fresh.length; i += PER) {
        const part = fresh.slice(i, i + PER);
        await db.run(
          'INSERT OR IGNORE INTO member_trophies ' +
            '(psn_account_id, np_comm_id, trophy_id, earned_at) VALUES ' +
            part.map(() => '(?,?,?,?)').join(','),
          part.flatMap((t) => [accountId, title.npCommunicationId, t.id, t.earnedAt]),
        );
      }
    }
  } catch (err) {
    console.log(`  trophy log skipped for ${title.npCommunicationId}: ${err.message}`);
  }

  const gained = earnedIds.length - (was?.earned_total ?? 0);
  if (was && gained === 0 && was.progress === progress) return null; // rarity-only refresh

  // WHICH trophies are new, not how many points they were worth a moment ago.
  //
  // This used to return `Math.max(0, points - was.points)` and that comparison
  // was between two different currencies. `points` is computed here with local
  // rarity switched OFF (scanGame passes local = null on purpose, because a
  // scan cannot see the whole server), while `was.points` was written by the
  // rescore WITH the multiplier applied. On any game the server is stuck on,
  // the new unboosted figure is smaller than the old boosted one, the
  // subtraction goes negative, Math.max clamps it to zero — and the member is
  // told they earned nothing.
  //
  // That is exactly what happened to JFL__Leon: a bronze on Sea of Thieves, a
  // game with a live multiplier, reported as "you earned nothing this session"
  // while 1,587 points arrived as drift.
  //
  // So the ids travel instead, and settleUp() prices them once the settle job
  // has written the final numbers. The trophies are the fact; the price is
  // whatever it is by the time everything has run.
  const before = new Set(safeJson(was?.earned_ids, []));
  const newIds = earnedIds.filter((id) => !before.has(id));

  /**
   * NEW TO US IS NOT THE SAME AS NEW TO THEM, and telling #completed otherwise
   * cost a channel a small flood.
   *
   * 16 September: six members were announced as finishing Minecraft's
   * Expansion Pack 22 and Sea of Thieves' Season 16 within a day of each
   * other. Martin: *"all these finished this game ages ago but still coming up
   * with finished today"*. Nothing had been earned. The DLC fixes the day
   * before had finally taught the board about trophies those members had held
   * for months -- no definitions, so no rows, so `before` did not contain them
   * -- and the moment they arrived, every one of them looked like tonight's
   * work.
   *
   * PSN dates every earned trophy, and we already read it. So a trophy is NEWS
   * only if it was earned since we last looked at this game for this member;
   * anything older is the board catching up with itself, which is a database
   * event and not an achievement.
   *
   * `new_trophy_ids` is untouched, because it is the right answer to a
   * different question: those trophies genuinely are new to the score, and
   * they should be priced and paid. Only the ANNOUNCEMENTS read the fresh set.
   *
   * A row with no `scanned_at` is from before that column existed. Fourteen
   * days is the fallback: long enough not to swallow a real session, short
   * enough not to reopen this.
   */
  const lastLooked = Number(was?.scanned_at) || Date.now() - 14 * 24 * 60 * 60 * 1000;
  const earnedAt = new Map(mine.map((t) => [t.id, Number(t.earnedAt)]));
  const freshIds = newIds.filter((id) => {
    const at = earnedAt.get(id);
    // No date from PSN at all: treat it as news rather than silently swallowing
    // somebody's actual trophy. PS3 titles occasionally arrive this way.
    return !Number.isFinite(at) || at >= lastLooked;
  });

  return {
    np_comm_id: title.npCommunicationId,
    title: titleOrId(title),
    kind: !was ? 'new' : progress === 100 && was.progress !== 100 ? 'completed' : 'progress',
    trophies_gained: gained,
    new_trophy_ids: newIds,
    fresh_trophy_ids: freshIds,
    points_gained: 0, // priced later, see priceTheChangelog()
    progress_from: was?.progress ?? 0,
    progress_to: progress,
  };
}

/**
 * What the trophies earned this session are actually worth.
 *
 * Runs AFTER settleLocalRarity(), which is the whole point. By then
 * trophies.points holds the final blended value for every game that moved, so
 * summing the new ids gives a figure that matches the member's score instead of
 * a snapshot taken half way through the job.
 *
 * Anything the new trophies do not explain stays in `drift`, which is correct:
 * the rest of the movement really is other people playing.
 */
/**
 * Which trophy GROUPS a member finished this session.
 *
 * Martin: *"dlcs when someone completed it, say x completed x dlc?"*. The whole
 * thing was already in the database and unused. Migration 012 put
 * `trophies.group_id` on every trophy -- "default" for the base game, "001",
 * "002" per add-on -- and `trophy_groups` holds each pack's real name and icon,
 * filled by backfill-names. 1,142 of the 1,144 owned games with DLC already
 * have their pack names. Nothing new has to be fetched or stored.
 *
 * IT ALSO CLOSES A GAP NOBODY HAD NAMED. The existing #completed card fires at
 * 100% of the whole TITLE, so somebody who plats the base game of a title with
 * expansions they do not own gets total silence. That is a real achievement
 * going unmarked, and it comes free once groups can be detected at all.
 *
 * ONLY ON A GAME WITH MORE THAN ONE GROUP. On a single-group game "finished the
 * base game" and "finished the game" are the same event, and the 100% card
 * already says it. Two messages for one thing is worse than either.
 *
 * BATCHED, LIKE priceTheChangelog. A query per game inside the scan loop would
 * be thousands of round trips on a large library; three queries afterwards is
 * the same answer. And it reads what the scan has already written, so the
 * "after" state comes from the database rather than being carried through the
 * whole job in memory.
 *
 * NEVER ON A FIRST SIGHTING. A game we have never seen has no "before", so
 * nothing about it can have been completed THIS session -- announcing a pack
 * somebody finished three years ago is the same mistake as announcing a stream
 * that ended yesterday.
 */
async function findCompletedGroups(accountId, changelog) {
  const candidates = changelog.filter((c) => c.kind !== 'new' && c.new_trophy_ids?.length);
  if (!candidates.length) return;

  const ids = candidates.map((c) => c.np_comm_id);
  const byGame = new Map(candidates.map((c) => [c.np_comm_id, c]));

  /** np_comm_id -> Map(group_id -> Set(trophy_id)) */
  const groups = new Map();
  for (let i = 0; i < ids.length; i += 80) {
    const slice = ids.slice(i, i + 80);
    const rows = await db.query(
      `SELECT np_comm_id, trophy_id, COALESCE(group_id, 'default') AS group_id
         FROM trophies
        WHERE np_comm_id IN (${slice.map(() => '?').join(',')})`,
      slice,
    );
    for (const r of rows) {
      if (!groups.has(r.np_comm_id)) groups.set(r.np_comm_id, new Map());
      const g = groups.get(r.np_comm_id);
      if (!g.has(r.group_id)) g.set(r.group_id, new Set());
      g.get(r.group_id).add(Number(r.trophy_id));
    }
  }

  // What they hold NOW, as the scan has just written it.
  const held = new Map();
  for (let i = 0; i < ids.length; i += 80) {
    const slice = ids.slice(i, i + 80);
    const rows = await db.query(
      `SELECT np_comm_id, earned_ids FROM member_games
        WHERE psn_account_id = ? AND np_comm_id IN (${slice.map(() => '?').join(',')})`,
      [accountId, ...slice],
    );
    for (const r of rows) {
      held.set(r.np_comm_id, new Set((safeJson(r.earned_ids, []) ?? []).map(Number)));
    }
  }

  const finished = [];
  for (const [npCommId, packs] of groups) {
    // One group means the 100% card already covers it.
    if (packs.size < 2) continue;

    const entry = byGame.get(npCommId);
    const after = held.get(npCommId);
    if (!entry || !after) continue;

    // Before = what they hold now, minus what they earned this session.
    const gained = new Set(entry.new_trophy_ids.map(Number));
    // Earned since we last looked, rather than merely new to our records. See
    // the note on fresh_trophy_ids in changelogEntry().
    const justEarned = new Set((entry.fresh_trophy_ids ?? entry.new_trophy_ids).map(Number));
    const complete = (ids_, without) =>
      ids_.size > 0 && [...ids_].every((id) => after.has(id) && !(without && gained.has(id)));

    // How many of this game's groups are still unfinished afterwards, so a base
    // game card can say what is left rather than implying the game is done.
    const remaining = [...packs.values()].filter((t) => !complete(t, false)).length;

    for (const [groupId, trophyIds] of packs) {
      if (!complete(trophyIds, false)) continue;   // not finished now
      if (complete(trophyIds, true)) continue;     // was already finished before
      // Finished MONTHS ago and only just written down. Not news.
      if (![...trophyIds].some((id) => justEarned.has(id))) continue;
      finished.push({
        np_comm_id: npCommId, group_id: groupId, size: trophyIds.size, remaining,
      });
    }
  }

  if (!finished.length) return;

  // The pack names, which is the only part that is not already in hand.
  const names = new Map();
  const gameIds = [...new Set(finished.map((f) => f.np_comm_id))];
  for (let i = 0; i < gameIds.length; i += 80) {
    const slice = gameIds.slice(i, i + 80);
    const rows = await db.query(
      `SELECT np_comm_id, group_id, name, icon_url FROM trophy_groups
        WHERE np_comm_id IN (${slice.map(() => '?').join(',')})`,
      slice,
    );
    for (const r of rows) names.set(`${r.np_comm_id} ${r.group_id}`, r);
  }

  for (const f of finished) {
    const meta = names.get(`${f.np_comm_id} ${f.group_id}`);
    const entry = byGame.get(f.np_comm_id);
    (entry.groups_completed ??= []).push({
      group_id: f.group_id,
      base: f.group_id === 'default',
      // "Pack 2" beats nothing at all, and beats a bare "001" by a mile. The
      // name is nullable on purpose -- see migration 012.
      name: meta?.name || (f.group_id === 'default' ? 'the base game' : `Pack ${f.group_id}`),
      icon_url: meta?.icon_url || null,
      size: f.size,
      remaining: f.remaining,
    });
  }

  const packs = finished.filter((f) => f.group_id !== 'default').length;
  console.log(
    `  ${finished.length} group(s) completed this session (${packs} DLC, ${finished.length - packs} base)`,
  );
}

async function priceTheChangelog(changelog) {
  const games = changelog.filter((c) => c.new_trophy_ids?.length);
  if (!games.length) return;

  // Paged at 80 for D1's 100-parameter ceiling. A repeat update touches a
  // handful of games; a first scan can touch thousands, and a card that fails
  // to render because one statement was too wide is a silent loss.
  const priceOf = new Map();
  const ids = games.map((c) => c.np_comm_id);
  for (let i = 0; i < ids.length; i += 80) {
    const slice = ids.slice(i, i + 80);
    const rows = await db.query(
      `SELECT np_comm_id, trophy_id, points FROM trophies
        WHERE np_comm_id IN (${slice.map(() => '?').join(',')})`,
      slice,
    );
    for (const r of rows) priceOf.set(`${r.np_comm_id} ${r.trophy_id}`, r.points ?? 0);
  }

  for (const c of changelog) {
    let total = 0;
    for (const id of c.new_trophy_ids ?? []) {
      total += priceOf.get(`${c.np_comm_id} ${id}`) ?? 0;
    }
    c.points_gained = total;
  }
}

/**
 * Recompute this member's points for every game from stored earned ids against
 * the current cached rarity. No PSN calls — this is a join.
 */
async function recomputeMemberPoints(accountId) {
  const rows = await db.query(
    `SELECT mg.np_comm_id, mg.earned_ids, mg.points AS was_points,
            (SELECT json_group_array(json_array(t.trophy_id, t.points))
               FROM trophies t WHERE t.np_comm_id = mg.np_comm_id) AS defs
       FROM member_games mg
      WHERE mg.psn_account_id = ?`,
    [accountId],
  );

  const byGame = new Map();
  const updates = [];
  for (const row of rows) {
    const earned = new Set(safeJson(row.earned_ids, []));
    const defs = safeJson(row.defs, []);
    let points = 0;
    for (const [trophyId, pts] of defs) if (earned.has(trophyId)) points += pts || 0;
    byGame.set(row.np_comm_id, points);
    updates.push([points, accountId, row.np_comm_id, row.was_points ?? null]);
  }

  // Only write rows whose value actually moved. On a repeat update almost
  // nothing has, so this turns hundreds of writes into a handful.
  let written = 0;
  for (const [points, acct, game, was] of updates) {
    if (points === was) continue;
    await db.run(
      'UPDATE member_games SET points = ? WHERE psn_account_id = ? AND np_comm_id = ?',
      [points, acct, game],
    );
    written++;
  }
  if (written) console.log(`  ${written}/${updates.length} game scores changed`);
  return byGame;
}

/**
 * The rarest trophy this member actually owns.
 *
 * One query, run once per scan and cached on the members row, because doing
 * it per card render would mean this join four times for a single
 * /leaderboard page.
 *
 * Unrated trophies (0.00%) are excluded deliberately — PSN reports 0 for
 * anything it has no figure for, and "0.00%" would win this contest every
 * time while meaning nothing. See DEFAULT_SCORING.unratedPoints.
 */
async function findRarestTrophy(accountId) {
  try {
    const row = await db.one(
      `SELECT t.name, t.earned_rate, g.title
         FROM member_games mg
         JOIN trophies t ON t.np_comm_id = mg.np_comm_id
         LEFT JOIN games g ON g.np_comm_id = mg.np_comm_id
        WHERE mg.psn_account_id = ?
          AND t.earned_rate > 0
          AND EXISTS (
                SELECT 1 FROM json_each(mg.earned_ids) je
                 WHERE je.value = t.trophy_id
              )
        ORDER BY t.earned_rate ASC
        LIMIT 1`,
      [accountId],
    );
    return row ?? null;
  } catch (err) {
    // A missing rarest trophy is a cosmetic loss, not a failed scan.
    console.error('Could not resolve rarest trophy', err);
    return null;
  }
}

// ------------------------------------------------------------- rollups -----

async function rollUp(summary, titles, pointsByGame, accountId) {
  const earned = summary?.earnedTrophies ?? {};
  const completed = titles.filter((t) => (t.progress ?? 0) === 100).length;

  // Completion now comes from the database rather than from PSN's title list,
  // because worthless games have to be excluded and only the database knows
  // which those are. Same weights as before — Sony's values with the PLATINUM
  // EXCLUDED, see completionWeight() — just filtered. One definition, shared
  // with the rescore job, in lib/completion.mjs.
  const { completion } = await memberCompletion(db, accountId);

  let rawPoints = 0;
  for (const p of pointsByGame.values()) rawPoints += p;

  // memberCompletion() already floors to two places.
  const completionPct = completion;

  return {
    platinum: earned.platinum ?? 0,
    gold: earned.gold ?? 0,
    silver: earned.silver ?? 0,
    bronze: earned.bronze ?? 0,
    completion: completionPct,
    // Two numbers, deliberately. `rawPoints` is what the trophies are worth;
    // `points` is what this member actually banks at their current completion.
    // Storing both is what lets an update say "+14,203 because your completion
    // went from 49.00% to 52.10%" instead of showing an unexplained jump on
    // games nobody touched.
    rawPoints,
    points: applyCompletion(rawPoints, completionPct),
    projects: titles.length,
    completed,
  };
}

async function finaliseUpdate(updateNo, result, member) {
  const { before, after, delta } = result;
  await db.run(
    `UPDATE updates SET
       finished_at = ?, d_platinum = ?, d_gold = ?, d_silver = ?, d_bronze = ?,
       d_projects = ?, d_completed = ?, d_completion = ?, d_points = ?,
       points_earned = ?, points_backlog = ?, points_drift = ?, games_changed = ?,
       duration_seconds = ?, status = 'done'
     WHERE id = ?`,
    [
      Date.now(),
      after.platinum - before.platinum,
      after.gold - before.gold,
      after.silver - before.silver,
      after.bronze - before.bronze,
      after.projects - before.projects,
      after.completed - before.completed,
      Math.round((after.completion - before.completion) * 100) / 100,
      delta.net,
      delta.earned,
      delta.backlog,
      delta.drift,
      result.gamesChanged,
      result.durationSeconds,
      updateNo,
    ],
  );

  const rarest = await findRarestTrophy(member.psn_account_id);

  await db.run(
    `UPDATE members SET
       platinum = ?, gold = ?, silver = ?, bronze = ?,
       completion = ?, points = ?, raw_points = ?, projects = ?, completed = ?,
       reported_points = ?, reported_raw_points = ?, reported_completion = ?,
       rarest_name = ?, rarest_rate = ?, rarest_game = ?,
       last_update_at = ?, last_scan_ok = 1
     WHERE discord_id = ?`,
    [
      after.platinum, after.gold, after.silver, after.bronze,
      after.completion, after.points, after.rawPoints, after.projects, after.completed,
      // The same three numbers again, under different names. `points` is what
      // this member is worth and the rescore will overwrite it freely; these
      // are what the card in front of them says, and only an update may change
      // them. The gap between the two pairs is what the next update reports as
      // drift — see migrations/009-reported-snapshot.sql.
      after.points, after.rawPoints, after.completion,
      rarest?.name ?? null, rarest?.earned_rate ?? null, rarest?.title ?? null,
      Date.now(), member.discord_id,
    ],
  );

  if (rarest) {
    console.log(`  rarest owned: ${rarest.name} (${rarest.earned_rate}%) — ${rarest.title ?? '?'}`);
  }
}

/** Re-rank everyone and return who moved, for the #leaderboard feed. */
async function recomputeRanks() {
  const rows = await db.query(
    'SELECT discord_id, psn_online_id, points, rank FROM members ORDER BY points DESC, psn_online_id ASC',
  );

  const movements = [];
  for (let i = 0; i < rows.length; i++) {
    const newRank = i + 1;
    const oldRank = rows[i].rank;
    if (oldRank !== newRank) {
      await db.run('UPDATE members SET prev_rank = rank, rank = ? WHERE discord_id = ?', [
        newRank,
        rows[i].discord_id,
      ]);
      if (oldRank != null) {
        movements.push({
          discordId: rows[i].discord_id,
          onlineId: rows[i].psn_online_id,
          from: oldRank,
          to: newRank,
          direction: newRank < oldRank ? 'up' : 'down',
        });
      }
    }
  }
  return movements;
}

// ---------------------------------------------------------------- utils ----

/**
 * Store image URLs as https, because that is the only way they can be shown.
 *
 * PSN hands out avatars on two plain-http hosts - static-resource.np.community
 * and psn-rsc.prod.dl - and game art on two https ones. The site is https and a
 * Twitch panel is https, so an http image is mixed content: silently upgraded
 * by some browsers, blocked outright by others, and never simply loaded.
 *
 * Fixing it here means the database stops accumulating rows that cannot be
 * rendered. `functions/_lib/page.js` has the same upgrade for everything
 * already stored; this is the end that stops the pile growing.
 */
const https = (url) => {
  const raw = String(url ?? '').trim();
  if (!raw) return null;
  if (raw.startsWith('https://')) return raw;
  if (raw.startsWith('http://')) return `https://${raw.slice(7)}`;
  return null;
};

const placeholders = (n) => Array.from({ length: n }, () => '?').join(',');

/**
 * A progress percentage, as a percentage: 0 to 100, never more. See the note on
 * the drift check for why Sony sometimes hands us 102.
 */
function pct(v) {
  return Math.max(0, Math.min(100, Number(v) || 0));
}

function sumTrophies(t = {}) {
  return (t.platinum ?? 0) + (t.gold ?? 0) + (t.silver ?? 0) + (t.bronze ?? 0);
}

function sumByType(trophies) {
  const out = { platinum: 0, gold: 0, silver: 0, bronze: 0 };
  for (const t of trophies) if (t.earned && out[t.trophyType] !== undefined) out[t.trophyType]++;
  return out;
}

function safeJson(text, fallback) {
  try {
    return JSON.parse(text ?? '');
  } catch {
    return fallback;
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
