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
 * WHETHER THIS JOB IS WORTH RUNNING AT ALL IS STILL OPEN. scan.mjs says
 * "trophy rarity moves like a glacier -- a game that was 3% last month is 3%
 * this month". There is no rarity history table, so that has never been tested.
 * This job was built to test it and its first run produced no measurement
 * whatsoever (see THE FIRST RUN below). Run it a fortnight, read `moved` out of
 * kv.rarity_sweep, and THEN decide whether to keep it. Do not tune it before
 * there is data.
 *
 * ---------------------------------------------------------------------------
 * THE FIRST RUN, 31 December 2026, and why this file was rewritten.
 *
 * It swept 0 games, burned 1,651 PSN calls, reported success, and buried the
 * backlog. Three separate faults, all of them mine:
 *
 * 1. IT CALLED THE WRONG ENDPOINT, AND ALWAYS HAD. It used titleTrophies(),
 *    which is psn-api's getTitleTrophies and returns trophy DEFINITIONS:
 *
 *      TitleThinTrophy = Pick<Trophy, "trophyId" | "trophyHidden" | "trophyType"
 *                                   | "trophyName" | "trophyDetail"
 *                                   | "trophyIconUrl" | "trophyGroupId">
 *
 *    There is no trophyEarnedRate in that shape. The filter looking for it
 *    removed every trophy of every game, so each one was counted "empty" and
 *    skipped. Nothing errored, because nothing went wrong -- the job asked a
 *    question the endpoint cannot answer and accepted the silence.
 *
 *    Worldwide rarity lives ONLY on the user-scoped endpoint:
 *
 *      UserThinTrophy = Pick<Trophy, ... | "trophyRare" | "trophyEarnedRate" | ...>
 *
 *    scan.mjs already states this division correctly in its own comments. This
 *    job was written against the wrong half of it.
 *
 * 2. THE TESTS CONFIRMED THE BUG. Seven of them, all passing, "verified by four
 *    deliberate breaks", against a job that could never work -- because the
 *    mock returned a shape the real endpoint is structurally incapable of
 *    returning. A test suite written from the same wrong assumption as the code
 *    tests the assumption, not the code. The fixture under test/fixtures/ is now
 *    pinned to the real response shape, and a test asserts the title-scoped
 *    response does NOT carry rarity, so this exact mistake fails loudly.
 *
 * 3. IT BURIED THE BACKLOG. Every game it touched was stamped `refreshed_at`,
 *    including the 1,651 it read nothing from, so owned games over 30 days
 *    stale appeared to FALL while actually rising. See migration 046: being
 *    tried now sets `rarity_tried_at`, and only a real read sets `refreshed_at`.
 *
 * THE QUEUE WAS ALSO 89% RUBBISH, which is a fourth thing nobody had noticed.
 * The queue ran on `local_started > 0`, and that counter is written by the
 * rescore, which only writes games that still HAVE owners -- so a game falling
 * to zero owners kept its old count forever. 1,777 games claimed owners they
 * did not have. Because nobody owned them, nothing ever scanned them, so they
 * were also the STALEST games in the table, which in an oldest-first queue put
 * them permanently at the front: 1,594 of the first 1,800. The counter is fixed
 * (rescore.mjs writeLocalCounts) and the queue below no longer trusts it on its
 * own -- it requires a real owner, because it now needs one anyway.
 * ---------------------------------------------------------------------------
 *
 * WHY IT NEEDS AN OWNER. Worldwide rarity is exposed only through
 * getUserTrophiesEarnedForTitle, which is scoped to a member. The rates it
 * returns are a property of the GAME, not of the member -- identical whoever
 * you ask through -- which is the assumption scan.mjs is already built on. So
 * the queue carries a few owners per game and asks through one of them. An
 * owner whose profile has gone private, or who has since hidden or deleted the
 * game, raises PsnPrivateError (psn.mjs maps both 403 and 404 to it); that
 * costs a call and moves to the next owner rather than burning the game's turn.
 *
 * WHAT IT DOES NOT TOUCH, and these matter:
 *
 *   - `trophies.points`. Pricing belongs to the rescore, for the same reason
 *     scan.mjs writes points on INSERT only and never ON CONFLICT: a trophy's
 *     value depends on what the whole server has earned, and no job that looks
 *     at one game at a time can see that. This writes rarity; 03:00 prices it.
 *   - The owner's own progress. The response carries `earned` and
 *     `earnedDateTime` for the member it was fetched through. That member is an
 *     arbitrary stand-in picked by a query, not somebody who asked to be
 *     scanned, and member_games belongs to scan.mjs. Only earned_rate is read.
 *   - New trophies. A game that gained DLC is the `grown` path's job in
 *     scan.mjs, which has a member and can price what it inserts. Inserting an
 *     unpriced trophy here would put a zero on the board until the rescore.
 *   - `trophy_count` and `max_points`. Both are derived, by the rescore, from
 *     the trophies that actually exist.
 */

import { D1 } from './lib/d1.mjs';
import { PsnClient, PsnPrivateError, PsnBudgetError } from './lib/psn.mjs';
import { ratesFrom, countMoved } from './lib/rarity.mjs';

const env = process.env;

/**
 * Stop before the 03:00 rescore.
 *
 * This is now enforced inside the rate limiter as well as between games (see
 * limiter.deadlineAt below). Checking the clock only between games let the
 * first run overrun by ten minutes, because the limiter's sleep happens inside
 * the PSN call: the loop checks, decides it has time, and then blocks for a
 * quarter of an hour. The budget is a budget now rather than a hope.
 */
const BUDGET_MS = Number(env.SWEEP_BUDGET_MINUTES || 155) * 60 * 1000;

/** A ceiling on calls as well as minutes, so a fast night cannot overrun the share. */
const CALL_BUDGET = Number(env.SWEEP_CALL_BUDGET || 1800);

/**
 * How many owners to carry per game.
 *
 * Three is enough to survive a private profile and a hidden game on the same
 * title without making the queue query expensive. A game whose three owners all
 * refuse gets `rarity_tried_at` and comes round again, rather than being
 * retried forever at the head of the queue.
 */
const OWNERS_PER_GAME = 3;

const db = new D1({
  accountId: env.CF_ACCOUNT_ID,
  databaseId: env.CF_D1_DATABASE_ID,
  apiToken: env.CF_API_TOKEN,
});

const started = Date.now();
const deadline = started + BUDGET_MS;

const stored = await db.getState('psn_tokens');
const psn = new PsnClient({
  npsso: env.PSN_NPSSO || undefined,
  refreshToken: stored?.refreshToken,
  onTokens: (state) => db.setState('psn_tokens', state),
});
await psn.authenticate();
psn.limiter.deadlineAt = deadline;

/**
 * Does `games.rarity_tried_at` exist yet?
 *
 * Migrations are applied by hand from the Actions tab, so the job can land
 * before 046 does. Same tolerant pattern as scan.mjs uses for
 * `size_disagreements`: ask once, fall back to behaviour that still works.
 */
const hasTriedColumn = await (async () => {
  try {
    await db.query('SELECT rarity_tried_at FROM games LIMIT 1');
    return true;
  } catch (err) {
    if (/no such column/i.test(err.message)) {
      console.log('games.rarity_tried_at is missing - run migration 046. Ordering by refreshed_at alone.');
      return false;
    }
    throw err;
  }
})();

/**
 * Oldest first, and only games somebody here actually owns RIGHT NOW.
 *
 * `points_locked` games are skipped outright: the rescore zeroes them whatever
 * their rarity says, so re-reading one is a PSN call spent to change nothing.
 *
 * The EXISTS clause is not redundant with `local_started > 0` even though the
 * counter is fixed. It is what makes the next line -- the owner join -- total:
 * a game that reaches the loop without an owner has nobody to ask through, and
 * there is no point spending a row on it. `earned_total > 0` is the rescore's
 * own definition of an owner (Martin, 12 October: "0% games shouldnt effect
 * you"), so the two agree by construction.
 *
 * Ordering is on the later of the two timestamps. `refreshed_at` is when rarity
 * was last READ; `rarity_tried_at` is when it was last ATTEMPTED. A game that
 * fails loses its turn without claiming to be fresh. See migration 046.
 */
const ageExpr = hasTriedColumn
  ? 'MAX(g.refreshed_at, COALESCE(g.rarity_tried_at, 0))'
  : 'g.refreshed_at';

const rows = await db.query(
  `WITH q AS (
     SELECT g.np_comm_id, g.title, g.platform, ${ageExpr} AS age
       FROM games g
      WHERE g.local_started > 0
        AND COALESCE(g.points_locked, 0) = 0
        AND EXISTS (SELECT 1 FROM member_games mg
                     WHERE mg.np_comm_id = g.np_comm_id
                       AND COALESCE(mg.earned_total, 0) > 0)
      ORDER BY age ASC
      LIMIT ?)
   SELECT np_comm_id, title, platform, age, psn_account_id FROM (
     SELECT q.np_comm_id, q.title, q.platform, q.age, mg.psn_account_id,
            ROW_NUMBER() OVER (
              PARTITION BY q.np_comm_id
              ORDER BY (mg.hidden_at IS NULL) DESC, mg.scanned_at DESC
            ) AS rn
       FROM q
       JOIN member_games mg ON mg.np_comm_id = q.np_comm_id
      WHERE COALESCE(mg.earned_total, 0) > 0)
    WHERE rn <= ${OWNERS_PER_GAME}
    ORDER BY age ASC, rn ASC`,
  [CALL_BUDGET],
);

/** Collapse the owner rows back into one entry per game, owners in rank order. */
const queue = [];
const byId = new Map();
for (const r of rows) {
  let game = byId.get(r.np_comm_id);
  if (!game) {
    game = { np_comm_id: r.np_comm_id, title: r.title, platform: r.platform, age: r.age, owners: [] };
    byId.set(r.np_comm_id, game);
    queue.push(game);
  }
  game.owners.push(r.psn_account_id);
}

console.log(
  `Rarity sweep: ${queue.length} games queued, oldest ` +
    `${Math.round((Date.now() - (queue[0]?.age ?? Date.now())) / 86400000)} days old. ` +
    `Budget ${CALL_BUDGET} calls / ${Math.round(BUDGET_MS / 60000)} min.`,
);

let read = 0;
let moved = 0;
let unreadable = 0;
let failed = 0;
let stoppedEarly = null;
let biggestMove = { title: null, delta: 0 };

for (const game of queue) {
  if (Date.now() > deadline) {
    stoppedEarly = `Time budget reached after ${read} read.`;
    break;
  }
  if (psn.requestCount >= CALL_BUDGET) {
    stoppedEarly = `Call budget reached after ${read} read.`;
    break;
  }

  let rates = null;
  let lastError = null;

  for (const owner of game.owners) {
    try {
      const trophies = await psn.earnedForTitle(owner, game.np_comm_id, game.platform);
      const found = ratesFrom(trophies);
      if (found.length) {
        rates = found;
        break;
      }
      /**
       * A real response carrying no rarity at all. Not worth asking another
       * owner: the rates are a property of the game, so a second owner would
       * get the same empty answer. Delisted, or a region that no longer
       * answers.
       */
      break;
    } catch (err) {
      if (err instanceof PsnBudgetError) {
        stoppedEarly = `Time budget reached mid-game after ${read} read.`;
        break;
      }
      lastError = err;
      if (err instanceof PsnPrivateError) continue; // private, hidden or deleted - try the next owner
      break; // anything else is the game's problem, not this owner's
    }
  }

  if (stoppedEarly) break;

  if (rates) {
    try {
      const delta = await writeRates(game.np_comm_id, rates);
      if (delta > 0) {
        moved += 1;
        if (delta > biggestMove.delta) biggestMove = { title: game.title, delta };
      }
      read += 1;
      await markRead(game.np_comm_id);
    } catch (err) {
      failed += 1;
      await markTried(game.np_comm_id).catch(() => {});
      console.error(`  x ${game.title ?? game.np_comm_id}: write failed: ${err.message}`);
    }
  } else {
    /**
     * Nothing was read. The game loses its turn -- otherwise it stays the
     * oldest forever and starves everything behind it -- but it is NOT marked
     * refreshed, because its rarity is exactly as stale as it was. This is the
     * distinction the first run did not make.
     */
    if (lastError) {
      failed += 1;
      console.error(`  x ${game.title ?? game.np_comm_id}: ${lastError.message}`);
    } else {
      unreadable += 1;
    }
    await markTried(game.np_comm_id).catch(() => {});
  }

  if ((read + unreadable + failed) % 100 === 0) {
    console.log(`  ${read + unreadable + failed}/${queue.length} (${psn.requestCount} PSN calls, ${moved} moved)`);
  }
}

if (stoppedEarly) {
  console.log(`${stoppedEarly} The rest are still the oldest, so they go first tomorrow.`);
}

const mins = Math.round((Date.now() - started) / 60000);
console.log(
  `Swept ${read} games in ${mins} min using ${psn.requestCount} PSN calls. ` +
    `${moved} had rarity move, ${unreadable} returned nothing, ${failed} failed.`,
);
if (biggestMove.title) {
  console.log(`Biggest mover: ${biggestMove.title} (${biggestMove.delta} trophies changed rate).`);
}

/**
 * `moved` out of `read` is the number this job exists to produce.
 *
 * If it stays near zero over a fortnight, rarity really does move like a
 * glacier, the cadence was never the problem, and this job should be switched
 * off rather than left running out of habit. A run where `read` is 0 says
 * nothing either way -- that is what the first run was, and reading it as
 * "rarity does not move" would have been the wrong conclusion drawn from a bug.
 */
await db.setState('rarity_sweep', {
  at: Date.now(),
  read,
  moved,
  unreadable,
  failed,
  calls: psn.requestCount,
  minutes: mins,
  stoppedEarly: stoppedEarly ?? null,
});

/**
 * Write the new rates, and report how many actually changed.
 *
 * Only trophies we already hold are touched. `WHERE trophy_id IN (...)` does
 * that for free: a DLC trophy PSN knows about and we do not simply matches
 * nothing, which is the behaviour the header note describes.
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
  const changed = countMoved(rates, old);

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

/** Rarity was actually read. This is the timestamp staleness is measured from. */
function markRead(npCommId) {
  const now = Date.now();
  return hasTriedColumn
    ? db.run('UPDATE games SET refreshed_at = ?, rarity_tried_at = ? WHERE np_comm_id = ?', [now, now, npCommId])
    : db.run('UPDATE games SET refreshed_at = ? WHERE np_comm_id = ?', [now, npCommId]);
}

/**
 * The game was tried and gave nothing back.
 *
 * It loses its turn so the queue keeps moving, but `refreshed_at` is left
 * alone, because its rarity is as old as it ever was and every staleness figure
 * on the board reads that column.
 *
 * Without the column -- migration 046 not yet applied -- there is nowhere to
 * record the attempt, and the choice is between starving the queue and lying
 * about freshness. It starves: a stuck game at the head of the queue is visible
 * in the logs, whereas a quietly buried backlog is what caused all this.
 */
function markTried(npCommId) {
  if (!hasTriedColumn) return Promise.resolve();
  return db.run('UPDATE games SET rarity_tried_at = ? WHERE np_comm_id = ?', [Date.now(), npCommId]);
}
