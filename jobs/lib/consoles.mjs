/**
 * The PS5, PS4, PS3 and Vita boards, worked out once a night and stored.
 *
 * THE RULE (Martin, 30 December 2026): "its going to be leaderboard but only
 * ps5 games". Same scoring as All-time, fed one console's games. Nothing here
 * is a new rule: the points are member_games.points as the rescore just wrote
 * them, the completion filter is the one in completion.mjs, and the multiplier
 * is applyCompletion() itself.
 *
 * STACKS. The PS4 and PS5 versions of a game are separate trophy lists with
 * separate np_comm_ids. Both pay on All-time, and each one counts only on the
 * board it belongs to. That needs no code: they are different rows.
 *
 * ONE LIST ON SEVERAL CONSOLES is the case that does. games.platform names them
 * all ("PS3,PSVITA,PS4") and there is one platinum between them, so it counts
 * once, on the newest console named. About 500 games.
 *
 * VITA IS ASKED LAST, though it is newer than the PS3. Martin added it on 31
 * December, when the PS3 board was already live, and putting it ahead would have
 * taken 41 shared games off people's PS3 scores overnight. So the Vita board is the
 * games you could only play on a Vita.
 *
 * THIS NEVER WRITES TO members. Discord ranks and roles come from All-time and
 * nothing else.
 */

import { D1 } from './d1.mjs';
import { applyCompletion } from '../../shared/scoring.mjs';
import { earnedBoostSql } from '../../shared/times.mjs';

/**
 * The order a shared list is claimed in, and the order the tabs run in.
 *
 * PSN writes "PSVITA". LIKE ignores case, so '%Vita%' finds it.
 */
export const CONSOLES = ['PS5', 'PS4', 'PS3', 'Vita'];

/**
 * Totals per console: everybody in one pass, or one member.
 *
 * THE TWO CONDITIONS IN `earned` AND `defined` ARE completion.mjs's, moved from
 * the WHERE into a CASE because trophies, projects and completed must count
 * every game while completion must not. test/consoles.test.mjs holds the two
 * definitions together.
 */
const totalsSql = (where) => `
  SELECT mg.psn_account_id, m.psn_online_id,
         CASE ${CONSOLES.map((c) => `WHEN g.platform LIKE '%${c}%' THEN '${c}'`).join(' ')} END AS console,
         COALESCE(SUM(mg.points), 0) AS raw_points,
         COALESCE(SUM(${earnedBoostSql()}), 0) AS boost,
         COALESCE(SUM(CASE WHEN g.max_points > 0 AND mg.earned_total > 0
                THEN mg.earned_gold * 90 + mg.earned_silver * 30 + mg.earned_bronze * 15
                ELSE 0 END), 0) AS earned,
         COALESCE(SUM(CASE WHEN g.max_points > 0 AND mg.earned_total > 0
                THEN g.completion_weight ELSE 0 END), 0) AS defined,
         COALESCE(SUM(mg.earned_total), 0) AS trophies,
         COUNT(*) AS projects,
         COALESCE(SUM(CASE WHEN mg.progress = 100 THEN 1 ELSE 0 END), 0) AS completed
    FROM members m
    JOIN member_games mg ON mg.psn_account_id = m.psn_account_id
    JOIN games g ON g.np_comm_id = mg.np_comm_id
   WHERE m.last_update_at IS NOT NULL${where}
   GROUP BY mg.psn_account_id, console
  HAVING console IS NOT NULL`;

export const CONSOLES_SQL = totalsSql('');
export const MEMBER_CONSOLES_SQL = totalsSql(' AND m.psn_account_id = ?');

const STORED_SQL = `
  SELECT c.psn_account_id, c.console, c.raw_points, c.completion, c.points,
         c.trophies, c.projects, c.completed, c.rank, c.prev_rank, m.psn_online_id
    FROM member_consoles c
    LEFT JOIN members m ON m.psn_account_id = c.psn_account_id`;

const COLUMNS = [
  'psn_account_id', 'console', 'raw_points', 'completion', 'points',
  'trophies', 'projects', 'completed', 'rank', 'prev_rank',
];

const keyOf = (r) => `${r.psn_account_id}|${r.console}`;

/** One member's totals on one console, scored. */
function score(r) {
  const defined = Number(r.defined) || 0;
  const pct = defined ? ((Number(r.earned) || 0) / defined) * 100 : 0;
  // Floored to two places, never rounded, as memberCompletion() does.
  const completion = Math.floor(pct * 100) / 100;
  const raw = Number(r.raw_points) || 0;
  return {
    psn_account_id: r.psn_account_id,
    psn_online_id: r.psn_online_id,
    console: r.console,
    raw_points: raw,
    completion,
    points: applyCompletion(raw, completion, r.boost),
    trophies: Number(r.trophies) || 0,
    projects: Number(r.projects) || 0,
    completed: Number(r.completed) || 0,
  };
}

/**
 * Scored rows in, ranked rows out.
 *
 * Ordered by points and then by name, the same as recomputeRanks(). Compared as
 * plain strings because SQLite does, and a tie that settled one way on All-time
 * and the other way here would look like a bug.
 *
 * A member with no points on a console gets no row, so they are not on the
 * board and have no badge for it.
 */
function rank(scored) {
  return CONSOLES.flatMap((name) =>
    scored
      .filter((r) => r.console === name && r.points > 0)
      .sort((a, b) =>
        b.points - a.points ||
        (a.psn_online_id < b.psn_online_id ? -1 : a.psn_online_id > b.psn_online_id ? 1 : 0))
      .map((r, i) => ({ ...r, rank: i + 1 })));
}

/** Totals in, ranked rows out. Pure, so the ordering is testable on its own. */
export const rankConsoles = (totals) => rank(totals.map(score));

/**
 * Work out every console board and store what changed.
 *
 * prev_rank only moves when rank does, exactly as on All-time, so an arrow
 * stays up until the next time that person moves rather than for one night.
 *
 * WITH AN accountId it reads only that member's games, keeps everybody else's
 * stored score, and ranks the lot again. That is what /update calls: the full
 * pass reads 345,000 rows, which is nothing once a night and a real bill several
 * hundred times a day. Anybody else whose prices the update nudged catches up
 * here at the next rescore.
 *
 * @returns {Promise<{rows: Array, written: number, removed: number}>}
 */
export async function settleConsoles(db, { accountId = null } = {}) {
  // Read first: on a database without migration 046 this throws before the
  // expensive query runs rather than after it.
  const before = await db.query(STORED_SQL);
  const stored = new Map(before.map((r) => [keyOf(r), r]));
  const rows = accountId
    ? rank([
        ...before.filter((r) => r.psn_account_id !== accountId && r.psn_online_id != null),
        ...(await db.query(MEMBER_CONSOLES_SQL, [accountId])).map(score),
      ])
    : rankConsoles(await db.query(CONSOLES_SQL));

  const statements = [];
  let written = 0;
  for (const row of rows) {
    const old = stored.get(keyOf(row));
    stored.delete(keyOf(row));
    const next = {
      ...row,
      prev_rank: old && old.rank !== row.rank ? old.rank : old?.prev_rank ?? null,
    };
    if (old && COLUMNS.every((c) => (old[c] ?? null) === (next[c] ?? null))) continue;
    statements.push(
      `INSERT OR REPLACE INTO member_consoles (${COLUMNS.join(', ')}) ` +
        `VALUES (${COLUMNS.map((c) => D1.lit(next[c])).join(', ')})`,
    );
    written += 1;
  }

  // Whatever is left was on a board last night and is not on it now.
  for (const gone of stored.values()) {
    statements.push(
      `DELETE FROM member_consoles WHERE psn_account_id = ${D1.lit(gone.psn_account_id)} ` +
        `AND console = ${D1.lit(gone.console)}`,
    );
  }

  await db.runBatch(statements);
  return { rows, written, removed: stored.size };
}
