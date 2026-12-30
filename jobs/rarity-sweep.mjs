/**
 * The nightly rarity sweep.
 *
 * THE REPORT. Primal, 7 November, and Chez agreeing: a new game looks
 * over-rewarded for weeks and then its points collapse all at once. Primal
 * again later: "is there a way to shorten this check?". MRTheChez lost 4,928
 * points across one day and asked why, and the honest answer was that a month
 * of rarity movement had landed on him in a single refresh.
 *
 * WHAT IS ACTUALLY WRONG. Not accuracy -- cadence. Worldwide rarity is only
 * re-read when a member who owns the game is scanned AND the game's own 30-to-
 * 40 day TTL has expired (see gameTtlMs in scan.mjs). So a month of drift is
 * delivered in one lump, to whoever happens to run /update next. The size of
 * the lump IS the cycle length. Halve the cycle and you halve the lump.
 *
 * Note what this does NOT claim. scan.mjs says "trophy rarity moves like a
 * glacier -- a game that was 3% last month is 3% this month", and nothing here
 * contradicts it. Even a glacier delivered once a month arrives as a step.
 * Smoothing is worth doing whether rarity crawls or runs.
 *
 * THE SUMS. 26,916 owned games. The window below allows 1,800 calls, so the
 * catalogue comes round every 15 days instead of 30 to 40. That is the whole
 * change: the same total movement, in half-size pieces, twice as often.
 *
 * WHY 00:00 AND NOT LATER. Two fixed points. The rescore runs at 03:00 and is
 * what actually turns rarity into points, so finishing after it would park a
 * night's work for 24 hours. The weekly fallback runs 04:00 Mondays and owns
 * the last 150 of Sony's budget (200 fast + 450 first + 150 fallback = 800 of
 * roughly 840) -- overlapping it would put the board at 950 and over the line
 * the whole budget was built around. Midnight to three clears both.
 *
 * It is also measurably dead time. Across 60 days, 02:00-05:00 UTC saw about
 * four updates a day between all four hours, averaging under 25 seconds each,
 * against 240 updates and nearly five hours of scanning in 12:00-15:00. This
 * is a UK server; nobody is looking at midnight.
 *
 * WHAT IT DOES NOT TOUCH, and these matter:
 *
 *   - `trophies.points`. Pricing belongs to the rescore, for the same reason
 *     scan.mjs writes points on INSERT only and never ON CONFLICT: a trophy's
 *     value depends on what the whole server has earned, and no job that looks
 *     at one game at a time can see that. This writes rarity; 03:00 prices it.
 *   - New trophies. A game that gained DLC is the `grown` path's job in
 *     scan.mjs, which has a member and can price what it inserts. Inserting an
 *     unpriced trophy here would put a zero on the board until the rescore.
 *   - `trophy_count` and `max_points`. Both are derived, by the rescore, from
 *     the trophies that actually exist.
 *
 * So the worst thing a bad run here can do is leave rarity as stale as it
 * already was.
 */

import { D1 } from './lib/d1.mjs';
import { PsnClient } from './lib/psn.mjs';

const env = process.env;

/**
 * Stop with time to spare before the 03:00 rescore.
 *
 * Starting at 00:00, 170 minutes lands at 02:50. The rate limiter is the real
 * constraint rather than the clock -- 150 calls per 15 minutes is 1,800 in
 * three hours -- but a wall-clock stop is what guarantees the sweep can never
 * still be holding the PSN budget when the rescore wants it.
 */
const BUDGET_MS = Number(env.SWEEP_BUDGET_MINUTES || 170) * 60 * 1000;

/** A ceiling on calls as well as minutes, so a fast night cannot overrun the share. */
const CALL_BUDGET = Number(env.SWEEP_CALL_BUDGET || 1800);

const db = new D1({
  accountId: env.CF_ACCOUNT_ID,
  databaseId: env.CF_D1_DATABASE_ID,
  apiToken: env.CF_API_TOKEN,
});

const started = Date.now();

const stored = await db.getState('psn_tokens');
const psn = new PsnClient({
  npsso: env.PSN_NPSSO || undefined,
  refreshToken: stored?.refreshToken,
  onTokens: (state) => db.setState('psn_tokens', state),
});
await psn.authenticate();

/**
 * Oldest first, and only games somebody here actually owns.
 *
 * `points_locked` games are skipped outright. The rescore zeroes them whatever
 * their rarity says, so re-reading it is a PSN call spent to change nothing --
 * and there are 119 of them, which at this budget is most of an hour.
 */
const queue = await db.query(
  `SELECT np_comm_id, title, platform, refreshed_at
     FROM games
    WHERE local_started > 0
      AND COALESCE(points_locked, 0) = 0
    ORDER BY refreshed_at ASC
    LIMIT ?`,
  [CALL_BUDGET],
);

console.log(
  `Rarity sweep: ${queue.length} games queued, oldest ` +
    `${Math.round((Date.now() - (queue[0]?.refreshed_at ?? Date.now())) / 86400000)} days old. ` +
    `Budget ${CALL_BUDGET} calls / ${Math.round(BUDGET_MS / 60000)} min.`,
);

let done = 0;
let moved = 0;
let empty = 0;
let failed = 0;
let biggestMove = { title: null, delta: 0 };

for (const game of queue) {
  if (Date.now() - started > BUDGET_MS) {
    console.log(`Time budget reached after ${done}. The rest are still the oldest, so they go first tomorrow.`);
    break;
  }
  if (psn.requestCount >= CALL_BUDGET) {
    console.log(`Call budget reached after ${done}.`);
    break;
  }

  try {
    const defs = await psn.titleTrophies(game.np_comm_id, game.platform);
    const rates = defs
      .filter((t) => typeof t.trophyEarnedRate !== 'undefined' && t.trophyEarnedRate !== null)
      .map((t) => ({ id: t.trophyId, rate: Number(t.trophyEarnedRate) }))
      .filter((r) => Number.isFinite(r.rate));

    if (!rates.length) {
      /**
       * A delisted game, a region that no longer answers, or a response with
       * the field missing. Stamped and moved past deliberately -- see the
       * note on the stamp below.
       */
      empty += 1;
      await stamp(game.np_comm_id);
      continue;
    }

    const delta = await writeRates(game.np_comm_id, rates);
    if (delta > 0) {
      moved += 1;
      if (delta > biggestMove.delta) biggestMove = { title: game.title, delta };
    }
    await stamp(game.np_comm_id);
    done += 1;

    if (done % 100 === 0) {
      console.log(`  ${done}/${queue.length} (${psn.requestCount} PSN calls, ${moved} moved)`);
    }
  } catch (err) {
    failed += 1;
    /**
     * STAMPED EVEN ON FAILURE, same reasoning as the fallback job's fairness
     * note. A game that errors every time and keeps its old timestamp stays
     * the oldest forever, so it is picked first on every run and everything
     * behind it starves silently. Being TRIED is enough to lose your turn. It
     * comes round again next cycle, and scan.mjs's own stale path still covers
     * it in the meantime.
     */
    await stamp(game.np_comm_id).catch(() => {});
    console.error(`  x ${game.title ?? game.np_comm_id}: ${err.message}`);
  }
}

const mins = Math.round((Date.now() - started) / 60000);
console.log(
  `Swept ${done} games in ${mins} min using ${psn.requestCount} PSN calls. ` +
    `${moved} had rarity move, ${empty} returned nothing, ${failed} failed.`,
);
if (biggestMove.title) {
  console.log(`Biggest mover: ${biggestMove.title} (${biggestMove.delta} trophies changed rate).`);
}

await db.setState('rarity_sweep', {
  at: Date.now(),
  swept: done,
  moved,
  empty,
  failed,
  calls: psn.requestCount,
  minutes: mins,
});

/**
 * Write the new rates, and report how many actually changed.
 *
 * Only trophies we already hold are touched. `WHERE trophy_id IN (...)` does
 * that for free: a DLC trophy PSN knows about and we do not simply matches
 * nothing, which is the behaviour the header note describes.
 *
 * The count of changed rows is what tells us whether the sweep is earning its
 * budget. If almost nothing ever moves, the cadence is already fine and this
 * job should be slowed down or switched off rather than left running out of
 * habit.
 */
async function writeRates(npCommId, rates) {
  // ONE read for the whole game, not one per chunk. The comparison is only a
  // diagnostic; paying a D1 round trip per 30 trophies for it would roughly
  // double this job's query count for no extra information.
  const before = await db.query(
    'SELECT trophy_id, earned_rate FROM trophies WHERE np_comm_id = ?',
    [npCommId],
  );
  const old = new Map(before.map((r) => [Number(r.trophy_id), r.earned_rate]));
  const changed = rates.filter((r) => old.has(r.id) && old.get(r.id) !== r.rate).length;

  // 3 parameters per trophy (two in the CASE, one in the IN) plus the id.
  const perChunk = D1.chunkSize(3);
  for (let i = 0; i < rates.length; i += perChunk) {
    const slice = rates.slice(i, i + perChunk);
    await db.run(
      `UPDATE trophies
          SET earned_rate = CASE trophy_id ${slice.map(() => 'WHEN ? THEN ?').join(' ')} END
        WHERE np_comm_id = ?
          AND trophy_id IN (${slice.map(() => '?').join(',')})`,
      [
        ...slice.flatMap((r) => [r.id, r.rate]),
        npCommId,
        ...slice.map((r) => r.id),
      ],
    );
  }
  return changed;
}

/** Mark the game as looked at, whatever came back. */
function stamp(npCommId) {
  return db.run('UPDATE games SET refreshed_at = ? WHERE np_comm_id = ?', [
    Date.now(),
    npCommId,
  ]);
}
