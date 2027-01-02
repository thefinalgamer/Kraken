/**
 * The live trophy poll.
 *
 * ONE MEMBER, WHILE THEY ARE STREAMING, AT MOST ONCE EVERY TEN SECONDS.
 *
 * Everything in this file is a brake. The feature itself is four lines: ask PSN
 * what they have played recently, notice a trophy count that went up, fetch
 * that game's trophies, write the new ones into `member_trophies` so the pop
 * can find them. The rest is making sure it can never become the thing that
 * takes the board's PSN access away.
 *
 * THE FOUR BRAKES, in the order they apply:
 *
 *   1. NOT LIVE, NOT POLLED. Twitch says who is on air. A browser source left
 *      open on a spare monitor for a fortnight polls nothing.
 *   2. TEN SECONDS PER MEMBER, stored in the database rather than in memory,
 *      because a Worker has no memory between requests and a refreshing page
 *      would otherwise ask on every single load.
 *   3. A GLOBAL CEILING per minute across the whole board, so three streamers
 *      cannot add up to something the nightly scan has to share with.
 *   4. A HARD STOP ON 429. If Sony pushes back the whole feature switches
 *      itself off for fifteen minutes, for everybody, without being asked.
 *
 * NOTHING HERE EVER THROWS INTO A PAGE. Every path returns a short string for
 * the log and swallows its own failures. An overlay on somebody's stream is the
 * worst possible place to find out about an exception.
 */

import { isLive } from './twitch.mjs';
import { accessToken, recentTitles, earnedForTitle } from './psn.mjs';
import { completionPct, withEarnerCounted } from '../../shared/scoring.mjs';

/** How often one member can be looked at. */
export const POLL_EVERY_MS = 10000;

/** How many PSN calls the whole board may make in a minute, for all streams. */
export const CALLS_PER_MINUTE = 30;

/** How long everything stops for when Sony says no. */
export const BACKOFF_MS = 15 * 60 * 1000;

/**
 * Only trophies earned recently are worth writing.
 *
 * A first poll on a member with a long history must not import their whole
 * life into the log. The scan does the history; this does the last few minutes.
 */
const RECENT_MS = 20 * 60 * 1000;

/**
 * Completion over everything EXCEPT the game on screen. The same two sums and the same
 * two conditions as COMPLETION_SQL in jobs/lib/completion.mjs, which explains them.
 * test/live-poll.test.mjs holds the two together.
 */
export const REST_OF_LIBRARY = `
  SELECT COALESCE(SUM(mg.earned_gold * 90 + mg.earned_silver * 30 + mg.earned_bronze * 15), 0) AS earned,
         COALESCE(SUM(g.completion_weight), 0) AS defined
    FROM member_games mg
    JOIN games g ON g.np_comm_id = mg.np_comm_id
   WHERE mg.psn_account_id = ?
     AND g.max_points > 0
     AND mg.earned_total > 0
     AND mg.np_comm_id <> ?`;

const readState = (env, key) =>
  env.DB.prepare('SELECT value, expires_at FROM worker_state WHERE key = ?')
    .bind(key)
    .first()
    .catch(() => null);

const writeState = (env, key, value, expiresAt) =>
  env.DB.prepare(
    `INSERT INTO worker_state (key, value, expires_at) VALUES (?, ?, ?)
       ON CONFLICT(key) DO UPDATE SET value = excluded.value, expires_at = excluded.expires_at`,
  )
    .bind(key, String(value), expiresAt)
    .run()
    .catch(() => {});

/**
 * The global budget, as a counter that resets itself.
 *
 * `expires_at` is the end of the current minute. Reading a row that has expired
 * is the same as reading a zero, so nothing has to sweep it.
 */
async function takeBudget(env) {
  const now = Date.now();
  const row = await readState(env, 'psn_budget');
  const fresh = !row || Number(row.expires_at) <= now;
  const used = fresh ? 0 : Number(row.value) || 0;
  if (used >= CALLS_PER_MINUTE) return false;
  await writeState(env, 'psn_budget', used + 1, fresh ? now + 60000 : Number(row.expires_at));
  return true;
}

async function backedOff(env) {
  const row = await readState(env, 'psn_backoff');
  return Boolean(row && Number(row.expires_at) > Date.now());
}

/**
 * Look at one member, if all four brakes allow it.
 *
 * Returns a one line summary for the log. The caller never waits on this: the
 * overlay fires it and forgets, and whatever it writes is picked up by the next
 * refresh ten seconds later. That is deliberate. A page that waits on PSN is a
 * page that goes blank when PSN is slow.
 */
export async function pollMember(env, member) {
  if (!env.PSN_NPSSO) return 'poll: no credential';
  if (!member?.psn_account_id) return 'poll: no member';
  if (!isLive(member)) return 'poll: not live';

  const now = Date.now();
  const last = Number(member.psn_polled_at) || 0;
  if (now - last < POLL_EVERY_MS) return 'poll: too soon';

  if (await backedOff(env)) return 'poll: backed off';
  if (!(await takeBudget(env))) return 'poll: budget spent';

  /**
   * The clock is stamped BEFORE the work, not after.
   *
   * Two requests arriving in the same second would otherwise both read the old
   * timestamp, both decide they were allowed, and both call PSN. Stamping first
   * means the second one loses.
   */
  await env.DB.prepare('UPDATE members SET psn_polled_at = ? WHERE psn_account_id = ?')
    .bind(now, member.psn_account_id)
    .run()
    .catch(() => {});

  try {
    const token = await accessToken(env);
    const titles = await recentTitles(env, member.psn_account_id, token, 5);
    if (!titles.length) return 'poll: nothing played';

    /**
     * The one title whose earned count does not match what we have stored.
     *
     * `member_games` is the scan's record of where they were. If PSN now says
     * more, something happened since, and that is the only game worth spending
     * the second call on.
     */
    const ids = titles.map((t) => t.npCommunicationId);
    const { results: known = [] } = await env.DB.prepare(
      `SELECT np_comm_id, earned_total FROM member_games
        WHERE psn_account_id = ?
          AND np_comm_id IN (${ids.map(() => '?').join(',')})`,
    )
      .bind(member.psn_account_id, ...ids)
      .all();

    const stored = new Map(known.map((r) => [r.np_comm_id, Number(r.earned_total) || 0]));

    const moved = titles.find((t) => {
      const e = t.earnedTrophies ?? {};
      const total =
        (Number(e.bronze) || 0) + (Number(e.silver) || 0) +
        (Number(e.gold) || 0) + (Number(e.platinum) || 0);
      // A game with no row yet counts as moved: it is one they just started.
      return total > (stored.get(t.npCommunicationId) ?? -1);
    });

    /**
     * WRITE WHAT THEY ARE PLAYING, whether or not a trophy moved.
     *
     * The first title in that list is the game they last touched, and PSN's own
     * counts come with it. Keeping it is what lets the bar follow somebody
     * changing disc rather than waiting for their next update, and it costs
     * nothing: the call has already been made and paid for.
     *
     * DISPLAY ONLY, and deliberately not `member_games`. The scan decides
     * whether to re-fetch a game by comparing its stored count against PSN's,
     * so a fresh count written there would make it skip the game and never
     * award the points. A wrong line on an overlay is a shrug; a wrong score is
     * forever.
     */
    /**
     * THE PIN BEATS PSN'S ORDERING, because PSN's ordering is the bug.
     *
     * `titles` comes back sorted by `lastUpdatedDateTime`, which only moves
     * when a trophy pops. Somebody coming back to a DLC in a game they finished
     * eighteen months ago is therefore shown the LAST game they earned anything
     * in, sometimes for hours, until the first trophy of the session drags the
     * order back. `/setgame` is the fail-safe for that, and this is where it
     * takes effect.
     *
     * THE PINNED GAME MAY NOT BE IN THIS LIST AT ALL. That is the whole point:
     * if PSN had it near the top there would be nothing to fix. So when it is
     * missing, the note carries the id and NOTHING ELSE, and `counts: false`
     * tells the overlay to keep the scan's figures rather than merging zeroes
     * over them. A bar reading 0 / 52 would be a worse lie than the wrong game.
     */
    const pinned = String(member.live_pin ?? '').trim();
    const fromPsn = pinned ? titles.find((t) => t.npCommunicationId === pinned) : null;
    const top = pinned ? fromPsn : titles[0];
    const e = top?.earnedTrophies ?? {};

    /**
     * A TROPHY EARNED IN A DIFFERENT GAME **AFTER THE PIN WAS SET** TAKES IT OFF.
     *
     * THE WORDS "AFTER THE PIN WAS SET" ARE THE WHOLE FIX. Martin, 2 October:
     * "leon /setgame and it changed stright away, but then went back to his old
     * game... he then did set game again and now its not changing".
     *
     * `moved` means "PSN's count is ahead of what `member_games` stores", and
     * `member_games` is written by the SCAN. So any game somebody has earned in
     * since their last /update is ahead, on every poll, for as long as it takes
     * them to run another one. That is not evidence of what they are playing
     * now; it is evidence of what the scan has not caught up with.
     *
     * And it is the same game every time, because `titles` arrives sorted by
     * `lastUpdatedDateTime` and `find` takes the first match - which is exactly
     * the stale game at the top of the recently-played list. So the condition
     * that makes somebody REACH for /setgame was also the condition that tore
     * the pin up ten seconds later. Leon's pin was being cleared on the first
     * poll after every attempt.
     *
     * `lastUpdatedDateTime` is when a trophy last popped in that game, and it
     * comes free with the list we already fetched. Later than the pin means
     * they really have moved on. Earlier means the scan is behind, which is not
     * their problem and must not cost them their pin.
     *
     * NO TIMESTAMP, NO CLEAR, on either side. A stale pin is a nuisance that
     * `/setgame` on its own fixes in three seconds; a pin that will not stick
     * is the bug people have been reporting for a fortnight.
     */
    const pinnedAt = Number(member.live_pin_at) || 0;
    const movedAt = moved ? Date.parse(String(moved.lastUpdatedDateTime ?? '')) : NaN;

    let pinDropped = false;
    if (
      pinned && moved && moved.npCommunicationId !== pinned
      && pinnedAt > 0 && Number.isFinite(movedAt) && movedAt > pinnedAt
    ) {
      await env.DB.prepare(
        'UPDATE members SET live_pin = NULL, live_pin_at = NULL WHERE psn_account_id = ?',
      )
        .bind(member.psn_account_id)
        .run()
        .catch(() => {});
      pinDropped = true;
    }

    /**
     * THE POINTS CARRY OVER BETWEEN POLLS.
     *
     * This write happens every ten seconds and only the counts are cheap enough
     * to recompute that often, so a poll where nothing moved would otherwise
     * blank the points figure it worked out two polls ago and the bar would
     * flicker back to the scan's number.
     *
     * Only for the SAME game. Somebody changing disc gets a clean slate rather
     * than the last game's total sitting under the new game's name.
     */
    // What the note is ABOUT, which is the pin when there is one and PSN's
    // first title otherwise. Everything below keys off this rather than off
    // `top`, because a pin PSN has not caught up with has no `top` at all.
    const showing = pinDropped ? titles[0]?.npCommunicationId ?? null
      : pinned || (top?.npCommunicationId ?? null);

    let carried = null;
    // Their completion, and the rest of their library it was worked out from. Good until
    // their next update, which is when the scan's own figure takes over.
    let heldPct = {};
    try {
      const was = JSON.parse(member.live_play ?? 'null');
      if (was && was.id && was.id === showing && Number.isFinite(was.points)) {
        carried = was.points;
      }
      if (was?.id && was.id === showing && was.rest && was.rest.upto === (Number(member.last_update_at) || 0)) {
        heldPct = { rest: was.rest, completion: was.completion };
      }
    } catch {
      // A mangled column is not worth a poll. It gets overwritten below.
    }

    const counted = pinDropped ? titles[0] : top;
    const ce = counted?.earnedTrophies ?? e;

    const play = counted
      ? {
          id: showing,
          at: now,
          counts: true,
          progress: Number(counted.progress) || 0,
          platinum: Number(ce.platinum) || 0,
          gold: Number(ce.gold) || 0,
          silver: Number(ce.silver) || 0,
          bronze: Number(ce.bronze) || 0,
          points: carried,
          ...heldPct,
        }
      : { id: showing, at: now, counts: false, points: carried };

    await env.DB.prepare('UPDATE members SET live_play = ? WHERE psn_account_id = ?')
      .bind(JSON.stringify(play), member.psn_account_id)
      .run()
      .catch(() => {});

    /**
     * ANYTHING EARNED SINCE THEY WENT LIVE WAS EARNED ON STREAM.
     *
     * THE BUG THIS FIXES. The flag used to be set only on rows this poll
     * inserted itself, which missed almost everything: a trophy the nightly
     * scan wrote when their update ran, a trophy earned in the first minutes
     * before the poll noticed, anything at all outside the twenty minute
     * window. Leon streamed a whole session of 2XKO and not one trophy came
     * out purple.
     *
     * `live_since` is Twitch's own stream start, so this is not a guess. It
     * runs on every poll rather than once, so it heals: whatever wrote the row
     * and whenever it arrived, it gets marked within ten seconds.
     *
     * Reads idx_member_trophies_recent, scoped to one member and one evening,
     * and only touches rows that are not already flagged.
     */
    const since = Number(member.live_since) || 0;
    if (since > 0) {
      await env.DB.prepare(
        `UPDATE member_trophies SET on_stream = 1
          WHERE psn_account_id = ?
            AND earned_at >= ?
            AND COALESCE(on_stream, 0) = 0`,
      )
        .bind(member.psn_account_id, since)
        .run()
        .catch(() => {});
    }

    if (!moved) return 'poll: nothing new';

    const trophies = await earnedForTitle(
      env,
      member.psn_account_id,
      moved.npCommunicationId,
      moved.trophyTitlePlatform,
      token,
    );

    const rows = trophies
      .filter((t) => t.earned && t.earnedDateTime)
      .map((t) => ({ id: Number(t.trophyId), at: Date.parse(t.earnedDateTime) }))
      .filter((t) => Number.isFinite(t.at) && now - t.at < RECENT_MS);

    /**
     * WHAT THE GAME HAS PAID THEM, AS OF NOW.
     *
     * THE BUG: Leon earned two trophies on stream, the trophy count moved, the
     * bar moved, and the points sat at 245 / 295 for ten minutes until he ran
     * /update. Half the segment was live and the other half silently was not,
     * which is worse than neither being live, because the bar looks like it is
     * telling you everything.
     *
     * IT IS A LOOKUP, NOT A CALCULATION, and that distinction is the whole
     * reason this is allowed. The scan prices a game like this:
     *
     *     const points = mine.reduce((n, t) => n + t.points, 0);
     *
     * A plain sum of `trophies.points` over the trophies they hold. Those
     * prices are already in the table, rarity and the local blend included, put
     * there by the rescore. Summing the same column over the same set reaches
     * the same number the scan would, so nothing here decides what anything is
     * worth. member_games is still untouched, which is the rule that matters:
     * the scan compares its stored count against PSN to decide whether to
     * re-fetch, and a live write there would make it skip the game forever.
     *
     * ALL OF IT, NOT A DELTA. An absolute total cannot drift out of step with
     * the scan and cannot double count once /update lands on the same figure.
     *
     * ONLY WHEN THE WHOLE SET IS PRICED. A game the board has never scanned has
     * no rows in `trophies`, and a confident 0 is far worse than a stale 245.
     */
    if (moved.npCommunicationId === play.id) {
      const { results: priced = [] } = await env.DB.prepare(
        `SELECT t.*, g.local_started, g.completion_weight, g.max_points AS game_points
           FROM trophies t
           LEFT JOIN games g ON g.np_comm_id = t.np_comm_id
          WHERE t.np_comm_id = ?`,
      )
        .bind(moved.npCommunicationId)
        .all()
        .catch(() => ({ results: [] }));

      const price = new Map(priced.map((r) => [Number(r.trophy_id), r]));
      const held = trophies.filter((t) => t.earned).map((t) => Number(t.trophyId));

      /**
       * THE ONES THEY JUST EARNED ARE PRICED AS IF THEY HAD NOT.
       *
       * The local multiplier counts how many of US have a trophy, and only a
       * scan recounts it. So for the minutes between the pop and their update,
       * `trophies.points` still holds the price from before they had it --
       * Leon's Sailor of the Merchant Alliance was stored at 695 and settled at
       * 587. Summed as they stand, the bar would climb too far and then drop
       * back when /update landed, which is the sort of number that gets
       * screenshotted. Anything earned since their last scan is corrected the
       * same way the pop corrects it.
       */
      const settledAt = Number(member.last_update_at) || 0;
      const earnedAt = new Map(
        trophies
          .filter((t) => t.earned && t.earnedDateTime)
          .map((t) => [Number(t.trophyId), Date.parse(t.earnedDateTime)]),
      );
      const worth = (id) => {
        const row = price.get(id);
        const points = Number(row.points) || 0;
        const at = Number(earnedAt.get(id));
        return Number.isFinite(at) && at > settledAt
          ? withEarnerCounted(points, row.local_earned, row.local_started, row.boost)
          : points;
      };

      if (held.length && held.every((id) => price.has(id))) {
        // Anything they auto popped pays no boost, the same as in the scan.
        const pops = await env.DB.prepare(
          'SELECT popped FROM auto_pops WHERE psn_account_id = ? AND np_comm_id = ?',
        ).bind(member.psn_account_id, moved.npCommunicationId).first().catch(() => null);
        let popped = new Set();
        try { popped = new Set(JSON.parse(pops?.popped ?? '[]').map(Number)); } catch { /* unreadable: none */ }
        const boostOn = (id) => Number(price.get(id).boost) || 0;
        play.points = held.reduce((sum, id) => sum + worth(id) - (popped.has(id) ? boostOn(id) : 0), 0);
        // How much of that is time boost, which completion does not touch.
        play.boost = held.reduce((sum, id) => sum + (popped.has(id) ? 0 : boostOn(id)), 0);

        /**
         * THEIR COMPLETION, TOO. Leon, 2 January 2027: "account completion % dosnt update
         * on the overlay mid stream". It was left out on the grounds that it does not move
         * all night, and on a stream it does.
         *
         * The board's own sum, lib/completion.mjs, with this one game's trophies swapped
         * for the live ones. The rest of the library is read ONCE per game per update and
         * kept in the note: some of these libraries are 15,000 games and this runs every
         * ten seconds.
         */
        const weight = Number(priced[0]?.completion_weight) || 0;
        if (weight > 0 && Number(priced[0]?.game_points) > 0) {
          if (!play.rest) {
            const rest = await env.DB.prepare(REST_OF_LIBRARY)
              .bind(member.psn_account_id, play.id).first().catch(() => null);
            if (rest) {
              play.rest = { earned: Number(rest.earned) || 0, defined: Number(rest.defined) || 0,
                upto: Number(member.last_update_at) || 0 };
            }
          }
          if (play.rest) {
            play.completion = completionPct(
              play.rest.earned + play.gold * 90 + play.silver * 30 + play.bronze * 15,
              play.rest.defined + weight,
            );
          }
        }
        await env.DB.prepare('UPDATE members SET live_play = ? WHERE psn_account_id = ?')
          .bind(JSON.stringify(play), member.psn_account_id)
          .run()
          .catch(() => {});
      }
    }

    if (!rows.length) return `poll: ${moved.trophyTitleName} moved, nothing recent`;

    /**
     * INSERT OR IGNORE against the log's own primary key.
     *
     * The scan writes the same table from the other direction. Whichever gets
     * there first wins and the other one is a no-op, which is why this needs no
     * coordination with a job running on a completely different machine.
     */
    /**
     * `on_stream = 1`, and this is the only place it is ever set.
     *
     * This function does not run unless Twitch says the member is on air, so a
     * trophy it writes was earned in front of an audience by definition. The
     * nightly scan writes the same table and leaves the flag alone, because it
     * has no idea whether anybody was watching.
     *
     * ON CONFLICT rather than OR IGNORE now: the scan may have got there first
     * with the same row, in which case the row is right but the flag is
     * missing, and this is the only chance to add it.
     */
    await env.DB.batch(
      rows.map((t) =>
        env.DB.prepare(
          `INSERT INTO member_trophies
             (psn_account_id, np_comm_id, trophy_id, earned_at, on_stream)
           VALUES (?, ?, ?, ?, 1)
           ON CONFLICT(psn_account_id, np_comm_id, trophy_id)
             DO UPDATE SET on_stream = 1`,
        ).bind(member.psn_account_id, moved.npCommunicationId, t.id, t.at),
      ),
    );

    return `poll: ${rows.length} recent in ${moved.trophyTitleName}`;
  } catch (err) {
    if (err?.rateLimited) {
      /**
       * EVERYBODY STOPS, not just this member. The limit is on the account, and
       * the account is the board's. Fifteen minutes of no live pops costs
       * nothing next to a scan that cannot run tonight.
       */
      await writeState(env, 'psn_backoff', 'rate limited', Date.now() + BACKOFF_MS);
      return 'poll: rate limited, everything paused for 15 minutes';
    }
    return `poll: failed (${err?.message ?? err})`;
  }
}
