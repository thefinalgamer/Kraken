/**
 * The PS5, PS4 and PS3 boards, worked out once a night and stored.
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
 * Vita-only games are on no board. They still count on All-time as they always
 * have.
 *
 * THIS NEVER WRITES TO members. Discord ranks and roles come from All-time and
 * nothing else.
 */

import { D1 } from './d1.mjs';
import { applyCompletion } from '../../shared/scoring.mjs';

/** Newest first, which is also the order a shared list is claimed in. */
export const CONSOLES = ['PS5', 'PS4', 'PS3'];

/**
 * Every member's totals on every console, in one pass.
 *
 * THE TWO CONDITIONS IN `earned` AND `defined` ARE completion.mjs's, moved from
 * the WHERE into a CASE because trophies, projects and completed must count
 * every game while completion must not. test/consoles.test.mjs holds the two
 * definitions together.
 */
export const CONSOLES_SQL = `
  SELECT mg.psn_account_id, m.psn_online_id,
         CASE ${CONSOLES.map((c) => `WHEN g.platform LIKE '%${c}%' THEN '${c}'`).join(' ')} END AS console,
         COALESCE(SUM(mg.points), 0) AS raw_points,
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
   WHERE m.last_update_at IS NOT NULL
   GROUP BY mg.psn_account_id, console
  HAVING console IS NOT NULL`;

const STORED_SQL = `
  SELECT psn_account_id, console, raw_points, completion, points,
         trophies, projects, completed, rank, prev_rank
    FROM member_consoles`;

const COLUMNS = [
  'psn_account_id', 'console', 'raw_points', 'completion', 'points',
  'trophies', 'projects', 'completed', 'rank', 'prev_rank',
];

const keyOf = (r) => `${r.psn_account_id}|${r.console}`;

/**
 * Totals in, ranked rows out. Pure, so the ordering can be tested without a
 * database.
 *
 * Ordered by points and then by name, the same as recomputeRanks(). Compared as
 * plain strings because SQLite does, and a tie that settled one way on All-time
 * and the other way here would look like a bug.
 *
 * A member with no points on a console gets no row, so they are not on the
 * board and have no badge for it.
 */
export function rankConsoles(totals) {
  const out = [];
  for (const name of CONSOLES) {
    const board = totals
      .filter((r) => r.console === name)
      .map((r) => {
        const defined = Number(r.defined) || 0;
        const pct = defined ? ((Number(r.earned) || 0) / defined) * 100 : 0;
        // Floored to two places, never rounded, as memberCompletion() does.
        const completion = Math.floor(pct * 100) / 100;
        const raw = Number(r.raw_points) || 0;
        return {
          psn_account_id: r.psn_account_id,
          psn_online_id: r.psn_online_id,
          console: name,
          raw_points: raw,
          completion,
          points: applyCompletion(raw, completion),
          trophies: Number(r.trophies) || 0,
          projects: Number(r.projects) || 0,
          completed: Number(r.completed) || 0,
        };
      })
      .filter((r) => r.points > 0)
      .sort((a, b) =>
        b.points - a.points ||
        (a.psn_online_id < b.psn_online_id ? -1 : a.psn_online_id > b.psn_online_id ? 1 : 0));
    board.forEach((r, i) => out.push({ ...r, rank: i + 1 }));
  }
  return out;
}

/**
 * Work out all three boards and store what changed.
 *
 * prev_rank only moves when rank does, exactly as on All-time, so an arrow
 * stays up until the next time that person moves rather than for one night.
 *
 * @returns {Promise<{rows: Array, written: number, removed: number}>}
 */
export async function settleConsoles(db) {
  // Read first: on a database without migration 046 this throws before the
  // expensive query runs rather than after it.
  const stored = new Map((await db.query(STORED_SQL)).map((r) => [keyOf(r), r]));
  const rows = rankConsoles(await db.query(CONSOLES_SQL));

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
