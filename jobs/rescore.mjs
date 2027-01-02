/**
 * Re-price the entire board from stored data. NO PSN CALLS AT ALL.
 *
 * Every time the scoring rules change, every number in the database is stale —
 * and the only way to refresh them used to be scanning everybody again. That is
 * fine for a member with 350 games and completely impractical for Pelziowo's
 * 15,411: hours of API calls to recompute something that is already sitting in
 * the database.
 *
 * So this exists. It walks the three layers in order:
 *
 *   1. trophies.points   — re-scored from stored earned_rate under the current
 *                          rules, a whole game at a time (the floor for easy
 *                          trophies in real games, and the estimate for games
 *                          PSN gave us no rarity for, both need the game in view)
 *   2. games.max_points  — the sum of the above
 *   3. member_games.points, then members.raw_points/points/rank
 *
 * Everything is a join over data we already own. A full pass across 500,000
 * trophies and 20,000 games takes a couple of minutes, against many hours for
 * a rescan, and it cannot possibly lose data because it never talks to Sony.
 *
 * Run it from Actions -> Admin -> rescore.
 */

import { D1 } from './lib/d1.mjs';
import { scoreGameTrophies, applyCompletion } from '../shared/scoring.mjs';
import { memberCompletion } from './lib/completion.mjs';
import {
  publishLeaderboard, syncTierRoles, publishHome, publishContested, postGoalsReached,
} from './lib/discord.mjs';
import { settleGoals } from './lib/goals.mjs';
import { settleRarest } from './lib/rarest.mjs';
import { settleConsoles, CONSOLES } from './lib/consoles.mjs';
import { repairNames } from './lib/identity.mjs';
import { hasTimes, loadBoosts, memberBoosts, settleTimes, unpaidBoosts } from './lib/times.mjs';
import { settlePops } from './lib/autopops.mjs';
import { drawCards, drawProfiles, drawBoard, drawHome, drawContested } from './lib/cards.mjs';
import {
  CONTESTED_SQL,
  CONTESTED_MIN_OWNERS,
  CONTESTED_LIMIT,
  rankContested,
} from '../shared/contested.mjs';

const env = process.env;
const db = new D1({
  accountId: env.CF_ACCOUNT_ID,
  databaseId: env.CF_D1_DATABASE_ID,
  apiToken: env.CF_API_TOKEN,
});

const safeJson = (raw, fallback) => {
  try {
    return JSON.parse(raw ?? '');
  } catch {
    return fallback;
  }
};

// ------------------------------------------------------------- trophies ----

/**
 * Re-score every trophy, one game at a time.
 *
 * Paged rather than loaded whole: half a million rows will not fit in a D1
 * response, and would not fit comfortably in memory on a runner either. Games
 * are the natural page boundary because a game is exactly the unit
 * scoreGameTrophies() needs.
 */
/**
 * Count what the SERVER has earned, from scratch.
 *
 * This is the input to local rarity, and it has to be recomputed rather than
 * maintained incrementally: a counter that is nudged up and down by every scan
 * drifts the first time one dies mid-write, and a drifted rarity figure is
 * invisible — it does not error, it just quietly misprices a game forever.
 * Recounting is cheap enough (one pass over member_games) that there is no
 * reason to risk it.
 *
 * Done in memory rather than SQL. The obvious query — a correlated json_each
 * per trophy row — is half a million subqueries and would run for hours.
 */
async function countLocalRarity() {
  const earned = new Map();  // "npCommId\u0000trophyId" -> members holding it
  const started = new Map(); // npCommId -> members owning the game

  let offset = 0;
  const PAGE = 2000;
  for (;;) {
    const rows = await db.query(
      `SELECT np_comm_id, earned_total, earned_ids FROM member_games
        ORDER BY psn_account_id, np_comm_id LIMIT ? OFFSET ?`,
      [PAGE, offset],
    );
    if (!rows.length) break;

    for (const row of rows) {
      /**
       * AN OWNER IS SOMEBODY WHO HAS EARNED SOMETHING IN IT. Martin, 12 October:
       * "0% games shouldnt effect you".
       *
       * This is the other half of that rule, and without it the third exploit
       * PrimalxFear described survives the first half untouched. `local_started`
       * is the denominator of local rarity, so adding yourself to a game as a
       * non-finisher moves what that game pays EVERYBODY who owns it — a lever
       * on other people's scores that costs nothing to pull and needs no
       * deletion to work.
       *
       * Counting only members who have actually earned something takes the
       * lever away: starting a game you never touch now changes nothing for
       * anyone, which is exactly what the rule says it should do.
       *
       * `earned_total` rather than `earned_ids`, because the ids are written by
       * the deep scan and a game can legitimately have a count before it has a
       * list. The count is the cheap signal that is always there.
       */
      if ((Number(row.earned_total) || 0) > 0) {
        started.set(row.np_comm_id, (started.get(row.np_comm_id) ?? 0) + 1);
      }
      for (const id of safeJson(row.earned_ids, [])) {
        const key = `${row.np_comm_id}\u0000${id}`;
        earned.set(key, (earned.get(key) ?? 0) + 1);
      }
    }
    offset += rows.length;
    if (rows.length < PAGE) break;
  }

  console.log(
    `  local rarity: ${started.size} games owned by members, ` +
      `${earned.size} distinct trophies held by at least one`,
  );
  return { earned, started };
}

/**
 * Persist the counts, so /game can show them without recounting.
 *
 * EVERY STATEMENT IS GUARDED BY THE VALUE IT IS ABOUT TO WRITE, and that guard
 * is most of this job's cost.
 *
 * These two updates touch every owned game and every trophy anybody here holds
 * — around seven hundred thousand rows — and they ran unconditionally, every
 * night. That is about twenty-one million writes a month against a fifty
 * million allowance, spent almost entirely on setting numbers to the values
 * they already had: a count only moves when somebody starts or finishes that
 * exact game, which on any given night is a few hundred rows out of the lot.
 *
 * Adding `AND col IS NOT <value>` costs one comparison per row and no extra
 * round trips — the statement count is identical — and turns a nightly rewrite
 * of the whole table into a write of only what changed. Reads go up a shade,
 * which is free: reads sit at four percent of their allowance and writes were
 * at fifty-four.
 *
 * The same guard is already on trophies.points and member_games.points, for
 * the same reason. These two were simply missed.
 */
async function writeLocalCounts({ earned, started }) {
  const byStarted = new Map();
  for (const [game, n] of started) {
    if (!byStarted.has(n)) byStarted.set(n, []);
    byStarted.get(n).push(game);
  }
  const statements = [];
  for (const [n, games] of byStarted) {
    for (let i = 0; i < games.length; i += 200) {
      statements.push(
        `UPDATE games SET local_started = ${D1.lit(n)} WHERE np_comm_id IN (` +
          games.slice(i, i + 200).map((g) => D1.lit(g)).join(',') +
          `) AND local_started IS NOT ${D1.lit(n)}`,
      );
    }
  }

  /**
   * GAMES THAT FELL TO ZERO OWNERS, which the loop above cannot reach.
   *
   * `started` only contains games somebody still owns, so it can only ever
   * write a count that is one or more. A game losing its last owner -- the
   * member left, or their last trophy in it stopped counting under the "0%
   * games shouldnt effect you" rule -- simply stops appearing in the map, and
   * nothing ever sets it to zero. It keeps the count it had on the day it was
   * abandoned, permanently.
   *
   * On 31 December that was 1,777 games claiming 1,795 owners between them that
   * did not exist. It is not a scoring bug -- nobody holds trophies in a game
   * nobody owns, so no member's total moves -- but `local_started` is the
   * "N own it" on every game page, it gates the contested list, and it is what
   * the rarity sweep queued on. Those games are also, necessarily, the stalest
   * rows in the table: nothing scans a game with no owners, so their
   * `refreshed_at` never moves and an oldest-first queue picks them first,
   * every night, forever. The sweep's first run spent 89% of its budget there.
   *
   * Expressed in SQL rather than as "every id not in `started`", because that
   * list is twenty-five thousand ids and the statement would be most of a
   * megabyte of literals. The cost is that the definition of an owner now
   * appears twice: HERE, and in the `earned_total > 0` test in countLocalRarity()
   * above. THEY HAVE TO AGREE. If that rule ever changes, change both.
   *
   * One statement, guarded like the others so it writes only what changed.
   * Measured at 225ms against the live table on 31 December.
   */
  statements.push(
    `UPDATE games SET local_started = 0
      WHERE local_started > 0
        AND NOT EXISTS (SELECT 1 FROM member_games mg
                         WHERE mg.np_comm_id = games.np_comm_id
                           AND COALESCE(mg.earned_total, 0) > 0)`,
  );

  const byEarned = new Map();
  for (const [key, n] of earned) {
    if (!byEarned.has(n)) byEarned.set(n, []);
    byEarned.get(n).push(key.split('\u0000'));
  }
  for (const [n, pairs] of byEarned) {
    for (let i = 0; i < pairs.length; i += 200) {
      statements.push(
        `UPDATE trophies SET local_earned = ${D1.lit(n)} WHERE (np_comm_id, trophy_id) IN (VALUES ` +
          pairs.slice(i, i + 200).map(([g, t]) => `(${D1.lit(g)},${D1.lit(Number(t))})`).join(',') +
          `) AND local_earned IS NOT ${D1.lit(n)}`,
      );
    }
  }
  await db.runBatch(statements);
}

async function rescoreTrophies(local, boosts) {
  const startedAt = Date.now();
  const games = await db.query('SELECT np_comm_id FROM games ORDER BY np_comm_id');

  /**
   * Games a mod has switched off, loaded once rather than joined per page.
   *
   * There are ten of them, so this is a handful of strings in a Set against a
   * column added to 26,000 rows of page query. See migration 044.
   */
  const lockedRows = await db.query('SELECT np_comm_id FROM games WHERE points_locked = 1');
  const locked = new Set(lockedRows.map((r) => r.np_comm_id));
  if (locked.size) console.log(`${locked.size} game(s) locked to zero by a mod.`);
  console.log(`re-scoring ${games.length} games`);

  let changedTrophies = 0;
  let changedGames = 0;
  let estimatedGames = 0;

  // D1 rejects any statement with more than 100 bound parameters, so the page
  // size is dictated by that and not by taste. One id per game = 90 games a
  // round trip. Hardcoding 200 here is what broke the first run.
  const PAGE = D1.chunkSize(1);
  const pending = [];

  // Grouped by value, then sent as ONE request per page.
  //
  // The first version issued a separate HTTP call per distinct value, and there
  // are hundreds of distinct values in a page of 90 games — so a job with a few
  // seconds of real SQL in it took two hours of round trips. Cloudflare is
  // 150ms away; that is the entire cost.
  //
  // Row-value IN matches the primary key (np_comm_id, trophy_id), so each
  // statement is still an indexed lookup rather than a scan.
  const flush = async (rows) => {
    const byValue = new Map();
    for (const [points, gameId, trophyId, boost] of rows) {
      // The boost is written with the points it is part of, or not at all when the
      // database has not had migration 048.
      const set = `points = ${D1.lit(points)}` + (boosts ? `, boost = ${D1.lit(boost)}` : '');
      if (!byValue.has(set)) byValue.set(set, []);
      byValue.get(set).push([gameId, trophyId]);
    }

    const statements = [];
    for (const [set, pairs] of byValue) {
      const PER = 200; // no bound-parameter ceiling now, only statement length
      for (let k = 0; k < pairs.length; k += PER) {
        const part = pairs.slice(k, k + PER);
        statements.push(
          `UPDATE trophies SET ${set} WHERE (np_comm_id, trophy_id) IN (VALUES ` +
            part.map(([g, t]) => `(${D1.lit(g)},${D1.lit(t)})`).join(',') +
            ')',
        );
      }
    }
    await db.runBatch(statements);
  };

  for (let i = 0; i < games.length; i += PAGE) {
    const slice = games.slice(i, i + PAGE);
    const rows = await db.query(
      `SELECT np_comm_id,
              json_group_array(json_array(trophy_id, type, earned_rate, points, group_id${
                boosts ? ', boost' : ''})) AS defs
         FROM trophies
        WHERE np_comm_id IN (${slice.map(() => '?').join(',')})
        GROUP BY np_comm_id`,
      slice.map((g) => g.np_comm_id),
    );

    for (const row of rows) {
      const defs = safeJson(row.defs, []);
      // The whole point of doing this centrally: every trophy in the game is
      // priced against what the entire server has earned, at one instant.
      const scored = scoreGameTrophies(
        defs.map(([id, type, rate, , group]) => ({ id, type, rate, group })),
        undefined,
        local
          ? {
              started: local.started.get(row.np_comm_id) ?? 0,
              earned: new Map(
                defs.map(([id]) => [id, local.earned.get(`${row.np_comm_id}\u0000${id}`) ?? 0]),
              ),
            }
          : null,
        { locked: locked.has(row.np_comm_id), boost: boosts?.get(row.np_comm_id) ?? 0 },
      );
      const wasByeId = new Map(defs.map(([id, , , pts, , boost]) => [id, { points: pts ?? 0, boost: boost ?? 0 }]));

      // Only write trophies whose value actually moved. On a no-op rescore
      // that is zero rows, which matters because D1 charges for writes and a
      // blind rewrite of 500,000 trophies would burn a day's allowance.
      const moved = scored.filter((t) => {
        const was = wasByeId.get(t.id);
        return t.points !== was.points || (boosts && (t.boost ?? 0) !== was.boost);
      });
      if (!moved.length) continue;

      changedGames += 1;
      changedTrophies += moved.length;
      if (scored.some((t) => t.estimated)) estimatedGames += 1;

      for (const t of moved) pending.push([t.points, row.np_comm_id, t.id, t.boost ?? 0]);
    }

    // Written a PAGE at a time rather than a game at a time. The first version
    // grouped by value WITHIN a game, which meant a game holding twelve
    // differently-priced trophies cost twelve round trips to Cloudflare — over
    // a hundred thousand HTTP calls across the board, and hours of runtime for
    // a job that should take minutes.
    //
    // Row-value IN matches on the primary key (np_comm_id, trophy_id), so each
    // statement is an indexed lookup rather than a scan, and 49 trophies fit in
    // one request against D1's 100-parameter ceiling.
    await flush(pending);
    pending.length = 0;

    // Every other page. A silent four-minute gap is indistinguishable from a
    // hung job, and that ambiguity has now cost two runs.
    if (Math.floor(i / PAGE) % 2 === 0) {
      const done = Math.min(i + PAGE, games.length);
      const secs = Math.round((Date.now() - startedAt) / 1000);
      const eta = done ? Math.round((secs / done) * (games.length - done)) : 0;
      console.log(
        `  ${done}/${games.length} games · ${changedTrophies} trophies re-valued · ` +
          `${secs}s elapsed, ~${Math.ceil(eta / 60)} min left`,
      );
    }
  }

  // Keep games.estimated honest, so the scan knows which ones to re-check in
  // days rather than a month. One statement — a game is estimated exactly when
  // none of its trophies has a published rarity, which SQL can answer itself.
  // Guarded, like everything else that touches a whole table nightly. Almost no
  // game changes from estimated to priced on any given night; without the WHERE
  // this rewrote all twenty-six thousand rows to the values they already held.
  await db.run(
    `UPDATE games SET estimated = CASE WHEN NOT EXISTS (
       SELECT 1 FROM trophies t WHERE t.np_comm_id = games.np_comm_id AND t.earned_rate > 0
     ) THEN 1 ELSE 0 END
     WHERE estimated IS NOT (CASE WHEN NOT EXISTS (
       SELECT 1 FROM trophies t WHERE t.np_comm_id = games.np_comm_id AND t.earned_rate > 0
     ) THEN 1 ELSE 0 END)`,
  );

  console.log(
    `  ${changedTrophies} trophies re-valued across ${changedGames} games ` +
      `(${estimatedGames} of them estimated — PSN has no rarity for those)`,
  );
}

// ---------------------------------------------------------------- games ----

/** games.max_points is the sum of its trophies. Recomputed in one statement. */
async function rescoreGames(boosts) {
  // Only the games whose total actually moved. A rescore that re-priced four
  // hundred trophies used to rewrite max_points on all twenty-six thousand
  // games; now it writes the handful whose sum is different.
  await db.run(
    `UPDATE games SET max_points =
       (SELECT COALESCE(SUM(t.points), 0) FROM trophies t WHERE t.np_comm_id = games.np_comm_id)
     WHERE max_points IS NOT
       (SELECT COALESCE(SUM(t.points), 0) FROM trophies t WHERE t.np_comm_id = games.np_comm_id)`,
  );

  // What of that is the time boost, for the pages to show. Summed from the
  // trophies it was shared across, so it is what was paid and not what was due: a
  // locked game and an all-easy one both pay none of it.
  if (boosts) {
    await db.run(
      `UPDATE games SET boost =
         (SELECT COALESCE(SUM(t.boost), 0) FROM trophies t WHERE t.np_comm_id = games.np_comm_id)
       WHERE (boost > 0 OR time_hours >= 20 OR time_typed >= 20)
         AND boost IS NOT
         (SELECT COALESCE(SUM(t.boost), 0) FROM trophies t WHERE t.np_comm_id = games.np_comm_id)`,
    );
  }

  // The completion denominator. Independent of scoring — it is just the game's
  // trophy make-up — but recomputed here so a game added by an older build,
  // before the column existed, cannot sit at zero and quietly drop itself out
  // of everyone's completion.
  // This one changes only when a game gains or loses trophies — a DLC landing,
  // or a first scan filling in a game we knew nothing about — so on most nights
  // the guard makes it write nothing at all.
  await db.run(
    `UPDATE games SET completion_weight = (
       SELECT COALESCE(SUM(CASE t.type
                WHEN 'gold' THEN 90 WHEN 'silver' THEN 30 WHEN 'bronze' THEN 15
                ELSE 0 END), 0)
         FROM trophies t WHERE t.np_comm_id = games.np_comm_id)
     WHERE completion_weight IS NOT (
       SELECT COALESCE(SUM(CASE t.type
                WHEN 'gold' THEN 90 WHEN 'silver' THEN 30 WHEN 'bronze' THEN 15
                ELSE 0 END), 0)
         FROM trophies t WHERE t.np_comm_id = games.np_comm_id)`,
  );
  // The size of the game, counted from the rows we hold rather than taken from
  // whichever member scanned last. See the comment where jobs/scan.mjs stopped
  // writing this column. Guarded like the two above: a game whose trophy list
  // has not changed is not rewritten.
  await db.run(
    `UPDATE games SET trophy_count =
       (SELECT COUNT(*) FROM trophies t WHERE t.np_comm_id = games.np_comm_id)
     WHERE trophy_count IS NOT
       (SELECT COUNT(*) FROM trophies t WHERE t.np_comm_id = games.np_comm_id)`,
  );

  const worthless = await db.one('SELECT COUNT(*) AS c FROM games WHERE max_points = 0');
  const total = await db.one('SELECT COUNT(*) AS c FROM games');
  console.log(`  ${worthless.c} of ${total.c} games still score nothing (all-easy shovelware)`);
}

// -------------------------------------------------------------- members ----

/**
 * One member's games and totals, from stored earned ids against the rarity we
 * just rewrote. Identical arithmetic to the scan's recomputeMemberPoints —
 * deliberately, because if these two ever disagree the board contradicts itself
 * depending on which job ran last.
 */
async function rescoreMember(member) {
  const rows = await db.query(
    `SELECT mg.np_comm_id, mg.earned_ids, mg.points AS was_points,
            (SELECT json_group_array(json_array(t.trophy_id, t.points))
               FROM trophies t WHERE t.np_comm_id = mg.np_comm_id) AS defs
       FROM member_games mg
      WHERE mg.psn_account_id = ?`,
    [member.psn_account_id],
  );

  const unpaid = await unpaidBoosts(db, { account: member.psn_account_id });
  let rawPoints = 0;
  const changed = new Map(); // new value -> the games that now hold it

  for (const row of rows) {
    const earned = new Set(safeJson(row.earned_ids, []));
    const defs = safeJson(row.defs, []);
    let points = 0;
    for (const [trophyId, pts] of defs) if (earned.has(trophyId)) points += pts || 0;
    points -= unpaid.get(`${member.psn_account_id} ${row.np_comm_id}`) ?? 0;
    rawPoints += points;

    // Only rows whose value actually moved. For Lucas that skips 13,334
    // shovelware games sitting at zero before and after.
    if (points !== (row.was_points ?? null)) {
      if (!changed.has(points)) changed.set(points, []);
      changed.get(points).push(row.np_comm_id);
    }
  }

  // Grouped by value and sent in batched requests, same reasoning as the trophy
  // writes: Pelziowo alone has 15,411 rows, and a round trip each would take
  // longer than the entire rest of the job.
  let written = 0;
  const statements = [];
  for (const [points, ids] of changed) {
    const PER = 200;
    for (let i = 0; i < ids.length; i += PER) {
      const part = ids.slice(i, i + PER);
      statements.push(
        `UPDATE member_games SET points = ${D1.lit(points)} ` +
          `WHERE psn_account_id = ${D1.lit(member.psn_account_id)} ` +
          `AND np_comm_id IN (${part.map((g) => D1.lit(g)).join(',')})`,
      );
      written += part.length;
    }
  }
  await db.runBatch(statements);

  // Completion IS recomputed, because it depends on which games are worth
  // nothing and a scoring change moves that line. Same query the scan uses.
  const { completion } = await memberCompletion(db, member.psn_account_id);
  const extra = (await memberBoosts(db, [member.psn_account_id])).get(member.psn_account_id);
  const points = applyCompletion(rawPoints, completion, extra);

  await db.run(
    'UPDATE members SET raw_points = ?, points = ?, completion = ? WHERE discord_id = ?',
    [rawPoints, points, completion, member.discord_id],
  );

  const before = member.points ?? 0;
  const delta = points - before;
  console.log(
    `  ${member.psn_online_id.padEnd(18)} ${String(before).padStart(9)} -> ${String(points).padStart(9)}` +
      `  (${delta >= 0 ? '+' : ''}${delta})  completion ${member.completion} -> ${completion}` +
      `  [${rows.length} games, ${written} rewritten]`,
  );
  return { onlineId: member.psn_online_id, before, after: points };
}

/** Re-rank from the new scores. Same ordering the scan uses. */
async function recomputeRanks() {
  const rows = await db.query(
    'SELECT discord_id, rank FROM members ORDER BY points DESC, psn_online_id ASC',
  );
  for (let i = 0; i < rows.length; i++) {
    if (rows[i].rank !== i + 1) {
      await db.run('UPDATE members SET prev_rank = rank, rank = ? WHERE discord_id = ?', [
        i + 1,
        rows[i].discord_id,
      ]);
    }
  }
}

// ----------------------------------------------------------------- main ----


/**
 * Games whose announced closing date has passed become properly unobtainable.
 *
 * ONE PLACE DECIDES A GAME HAS DIED, and it is here, on a schedule, where it
 * leaves a line in a log. The alternative — every page working out "is the date
 * past yet" as it renders — would have Discord and the website disagreeing for
 * up to a day depending on which one was looked at first, and the whole project
 * rests on those two never disagreeing.
 *
 * The note is only written if a moderator did not leave one, so somebody's own
 * words about a game are never overwritten by a generated sentence.
 */
async function closeExpiredGames() {
  const now = Date.now();
  const due = await db.query(
    `SELECT np_comm_id, title, closes_at, unobtainable_note
       FROM games
      WHERE closes_at IS NOT NULL AND closes_at <= ? AND unobtainable = 0`,
    [now],
  );
  if (!due.length) return 0;

  for (const g of due) {
    const note =
      g.unobtainable_note ||
      `Closed on ${new Date(Number(g.closes_at)).toLocaleDateString('en-GB', {
        day: 'numeric', month: 'long', year: 'numeric',
      })}. Trophies needing the servers can no longer be earned.`;
    await db.run(
      `UPDATE games SET unobtainable = 1, unobtainable_note = ?, flagged_at = ?
        WHERE np_comm_id = ?`,
      [note, now, g.np_comm_id],
    );
    console.log(`  the clock ran out on ${g.title}`);
  }
  return due.length;
}

async function main() {
  const started = Date.now();
  console.log('Rescoring the board from stored data — no PSN calls.\n');

  // Names and consoles first, because the console decides which board a game is on.
  try {
    const renamed = await repairNames(db);
    if (renamed) console.log(`Corrected the name or console of ${renamed} game(s).`);
  } catch (err) {
    console.warn(`Could not check the game names: ${err.message}`);
  }

  // Before anything is priced: a game whose deadline passed overnight is dead
  // for the whole of this run, not from the next one.
  const closed = await closeExpiredGames();
  if (closed) console.log(`${closed} game${closed === 1 ? '' : 's'} passed their closing date.\n`);

  console.log('counting what the server has earned...');
  const local = await countLocalRarity();
  await writeLocalCounts(local);

  /**
   * The time boost. Times first, so a run of the hours job that finished today is
   * in tonight's prices. Null boosts means migration 048 has not run yet, and then
   * everything below prices exactly as it did before there was one.
   */
  let boosts = null;
  if (await hasTimes(db)) {
    try {
      const times = await settleTimes(db);
      if (times) console.log(`times: ${times.timed} games at 20 hours or more, ${times.changed} changed`);
    } catch (err) {
      console.error('Could not read the new times, so the old ones stand:', err.message);
    }
    boosts = await loadBoosts(db);
    console.log(`time boost: ${boosts.size} games`);
    try {
      const popped = await settlePops(db);
      if (popped) console.log(`auto pops: ${popped.size} get no boost for what they popped`);
    } catch (err) {
      console.error('Could not go over the auto pops, so they stand as they were:', err.message);
    }
  } else {
    console.log('No time boost yet: run migrate first.');
  }

  await rescoreTrophies(local, boosts);
  await rescoreGames(boosts);

  const members = await db.query(
    'SELECT discord_id, psn_account_id, psn_online_id, points, completion FROM members ORDER BY points DESC',
  );
  console.log(`\nre-pricing ${members.length} members`);
  for (const m of members) await rescoreMember(m);

  await recomputeRanks();

  /**
   * The PS5, PS4 and PS3 boards, now every member_games.points is final.
   *
   * Best-effort and on its own: All-time is already saved above, and these
   * boards decide nobody's Discord rank. So a database that has not had
   * migration 046 yet gets a line in the log rather than a failed night.
   */
  try {
    const { rows, written, removed } = await settleConsoles(db);
    const sizes = CONSOLES.map((c) => `${c} ${rows.filter((r) => r.console === c).length}`);
    console.log(`\nconsole boards: ${sizes.join(', ')} (${written} rewritten, ${removed} removed)`);
  } catch (err) {
    console.error('Could not work out the console boards (All-time is saved regardless):', err.message);
  }

  /**
   * How many games the website's index lists, for its page numbers. Counted
   * here, once a night, so the page itself never has to count twenty-six
   * thousand rows to print "of 520". Best-effort: without it the index just
   * does not show a last page.
   */
  try {
    const listed = await db.one('SELECT COUNT(*) AS c FROM games WHERE local_started > 0');
    await db.setState('games_listed', Number(listed?.c) || 0);

    /**
     * And the same count with the shovelware filter on, because the index
     * defaults to it. Without this the default view would be the one view with
     * no page numbers, which is the wrong way round.
     *
     * TWO THIRDS OF THE INDEX SCORES NOTHING, and that is the scoring model
     * working rather than a gap: a game pays zero when every trophy in it is
     * earned by more than half the players in the world.
     */
    const paid = await db.one(
      'SELECT COUNT(*) AS c FROM games WHERE local_started > 0 AND max_points > 0',
    );
    await db.setState('games_listed_paid', Number(paid?.c) || 0);
  } catch (err) {
    console.error('Could not count the games index (harmless):', err.message);
  }

  try {
    console.log(`${await settleRarest(db)} hunter(s) in the running for rarest this week.`);
  } catch (err) {
    console.error('Could not work out the rarest this week (harmless):', err.message);
  }

  /**
   * Goals, for everybody, now the numbers are final. A rescore re-prices the
   * whole board, so anybody's points goal can tip over without them playing,
   * and a goal with a date that passed overnight is frozen here.
   *
   * Settling writes the database, so it is outside the Discord try below: a
   * Discord outage must not leave a goal unsettled. Only the post is optional.
   */
  let reachedGoals = [];
  try {
    reachedGoals = await settleGoals(db);
    if (reachedGoals.length) console.log(`${reachedGoals.length} goal(s) reached.`);
  } catch (err) {
    console.error('Could not settle goals (the scores are saved regardless):', err.message);
  }
  if (reachedGoals.length) {
    await postGoalsReached(reachedGoals).catch((err) =>
      console.error('Could not post the goals reached:', err.message),
    );
  }

  // Push the new board out, best-effort. A Discord outage must not make a
  // completed rescore look like a failure — the numbers are already saved.
  try {
    const board = await db.query(
      `SELECT discord_id, psn_online_id, avatar_url, points, completion, rank, prev_rank
         FROM members
        WHERE rank IS NOT NULL AND last_update_at IS NOT NULL
        ORDER BY rank ASC`,
    );
    await publishLeaderboard(board, {
      get: (k, fallback) => db.getState(k, fallback),
      set: (k, v) => db.setState(k, v),
    }, { draw: drawBoard });
    console.log('\n#leaderboard updated.');

    // A full pass here, unlike the scan's incremental one. A rescore re-prices
    // everybody, so any number of people can have crossed a tier boundary, and
    // this is the job that runs when nobody is waiting on it.
    await syncTierRoles(board);
    await db.setState('tier_role_board_size', board.length);

    // Kraken's home page. Refreshed here so the counts on it are never a
    // hand-maintained lie — it is the first thing a new member reads.
    const stats = await db.one(
      `SELECT (SELECT COUNT(*) FROM members WHERE rank IS NOT NULL AND last_update_at IS NOT NULL) AS members,
              (SELECT COUNT(*) FROM games) AS games,
              (SELECT COUNT(*) FROM trophies) AS trophies,
              (SELECT COALESCE(SUM(platinum), 0) FROM members) AS platinums`,
    );
    await publishHome(stats, {
      get: (k, fallback) => db.getState(k, fallback),
      set: (k, v) => db.setState(k, v),
    }, { draw: drawHome });
    console.log('Home page updated.');

    // The contested board, published here because this is the moment local
    // rarity was recomputed board-wide — so the multipliers on the card are the
    // ones just written rather than a snapshot of something older.
    const stuck = rankContested(
      await db.query(CONTESTED_SQL, [CONTESTED_MIN_OWNERS, CONTESTED_LIMIT * 2]),
    );
    await publishContested(stuck, {
      get: (k, fallback) => db.getState(k, fallback),
      set: (k, v) => db.setState(k, v),
    }, { draw: (rows) => drawContested(db, rows) });
    console.log(`#contested updated.`);
  } catch (err) {
    console.error('\nCould not update #leaderboard (the scores are saved regardless):', err.message);
  }

  // The pictures Discord shows with a link. Last, because it is the slowest thing here
  // and the only one nobody would miss.
  try {
    for (const [what, draw] of [['link', drawCards], ['profile', drawProfiles]]) {
      const c = await draw(db);
      console.log(`${what} pictures: ${c.drawn} drawn, ${c.same} unchanged, ${c.failed} failed, ${c.removed} removed`);
    }
  } catch (err) {
    console.error('Could not draw the link pictures (everything else is saved):', err.message);
  }

  console.log(`\nDone in ${Math.round((Date.now() - started) / 1000)}s.`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
