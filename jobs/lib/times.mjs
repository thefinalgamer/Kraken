/**
 * Times from the hours job into the games table, and out again as boosts.
 *
 * The hours job (jobs/playtime-board.mjs) talks to PSN and saves what it found in
 * kv. This copies it across during the rescore, so a bad run of that job can
 * never touch a score by itself and a good one lands with the next re-price.
 */
import { D1 } from './d1.mjs';
import { earnedBoostSql, isTimed, timeBoost, versionHours } from '../../shared/times.mjs';

const TIME_COLS = 'time_hours, time_typed, time_idle';

/** False until migration 048 has run, so a push before it costs nothing. */
export async function hasTimes(db) {
  try {
    await db.query('SELECT boost FROM trophies LIMIT 1');
    await db.query(`SELECT boost, ${TIME_COLS} FROM games LIMIT 1`);
    return true;
  } catch (err) {
    if (/no such column/i.test(String(err?.message ?? err))) return false;
    throw err;
  }
}

/**
 * Map(account -> the time boost in their total), for the sums that finish a score.
 * Every account asked for is in it, at nought if they have none. Before migration 048
 * nobody has any.
 */
export async function memberBoosts(db, accounts) {
  const out = new Map(accounts.map((a) => [a, 0]));
  if (!accounts.length) return out;
  try {
    const rows = await db.query(
      `SELECT mg.psn_account_id AS account, SUM(${earnedBoostSql()}) AS boost
         FROM member_games mg
         JOIN games g ON g.np_comm_id = mg.np_comm_id
        WHERE mg.psn_account_id IN (${accounts.map(() => '?').join(',')}) AND g.boost > 0
        GROUP BY mg.psn_account_id`,
      accounts,
    );
    for (const r of rows) out.set(r.account, Number(r.boost) || 0);
  } catch (err) {
    if (!/no such (column|table: auto_pops)/i.test(String(err?.message ?? err))) throw err;
  }
  return out;
}

/**
 * Map("account game" -> boost they are not paid), for one member or for some games.
 * Auto pops, see shared/autopop.mjs. Ask only once the trophies carry their new boosts.
 */
export async function unpaidBoosts(db, { account = null, games = null }) {
  const out = new Map();
  const ask = async (where, params) => {
    for (const r of await db.query(
      `SELECT ap.psn_account_id AS account, ap.np_comm_id AS game, SUM(t.boost) AS unpaid
         FROM auto_pops ap
        CROSS JOIN json_each(ap.popped) e
        CROSS JOIN trophies t ON t.np_comm_id = ap.np_comm_id AND t.trophy_id = e.value
        WHERE ${where} GROUP BY ap.psn_account_id, ap.np_comm_id`, params)) {
      if (Number(r.unpaid) > 0) out.set(`${r.account} ${r.game}`, Number(r.unpaid));
    }
  };
  try {
    if (account !== null) await ask('ap.psn_account_id = ?', [account]);
    else {
      const per = D1.chunkSize(1);
      for (let i = 0; i < games.length; i += per) {
        const part = games.slice(i, i + per);
        await ask(`ap.np_comm_id IN (${part.map(() => '?').join(',')})`, part);
      }
    }
  } catch (err) {
    // Before migration 050, or before 048: nobody has any.
    if (!/no such (table|column)/i.test(String(err?.message ?? err))) throw err;
  }
  return out;
}

/** Map(np_comm_id -> boost) for every game with one, or for the ids given. */
export async function loadBoosts(db, ids = null) {
  const rows = await db.query(
    `SELECT np_comm_id, ${TIME_COLS} FROM games
      WHERE (time_hours IS NOT NULL OR time_typed IS NOT NULL)` +
      (ids ? ` AND np_comm_id IN (${ids.map(() => '?').join(',')})` : ''),
    ids ?? [],
  );
  const boosts = new Map();
  for (const r of rows) {
    const b = timeBoost(r);
    if (b > 0) boosts.set(r.np_comm_id, b);
  }
  return boosts;
}

/**
 * What each game's time should be.
 *
 * The 100% time when there is one, else the main game's. Under two people the job
 * saves no time at all, and the game wears the question mark.
 *
 * ZERO MEANS QUICK. The job never looks at a game nobody has put ten hours into,
 * so a game somebody here finished that is missing from its answer took them less
 * than that. Without this, every short game on the site would say "no time yet".
 * `unlinked` is the exception: long games the job saw and could not match.
 *
 * @param rows     the hours job's rows, see summarise() in playtime-board.mjs
 * @param finished [{ np_comm_id, title_search }] paying PS4 and PS5 games finished here
 */
export function timesFrom(rows, finished, unlinked = []) {
  const want = new Map();
  for (const r of rows) {
    const full = r[6] != null;
    want.set(r[0], { hours: full ? r[6] : r[2] ?? null, people: full ? r[5] : r[1] });
  }
  const lost = new Set(unlinked);
  for (const g of finished) {
    if (want.has(g.np_comm_id) || lost.has(g.title_search)) continue;
    want.set(g.np_comm_id, { hours: 0, people: 0 });
  }
  return want;
}

export async function settleTimes(db) {
  const meta = await db.getState('playtime_clean:meta');
  if (!meta?.parts) return null;
  const rows = [];
  for (let i = 0; i < meta.parts; i++) {
    const part = await db.getState(`playtime_clean:${i}`);
    // Half an answer would wipe the other half's times, so it is all or nothing.
    if (!Array.isArray(part)) return null;
    rows.push(...part);
  }

  const games = await db.query(
    `SELECT np_comm_id, platform, title_search, max_points, time_hours, time_people,
            time_typed, time_idle, trophy_count,
            EXISTS (SELECT 1 FROM member_games mg
                     WHERE mg.np_comm_id = games.np_comm_id AND mg.progress = 100) AS finished
       FROM games
      WHERE max_points > 0 OR time_hours IS NOT NULL`,
  );
  const want = timesFrom(
    rows,
    games.filter((g) => g.finished && g.max_points > 0 && isTimed(g.platform)),
    meta.unlinked,
  );

  // A version with no usable time goes by the other one's. Nobody is counted for a
  // borrowed time, which is how /time knows to say where it came from.
  const borrowed = versionHours(games.filter((g) => g.max_points > 0).map((g) => ({
    ...g, time_hours: want.get(g.np_comm_id)?.hours ?? null,
  })));
  for (const [id, b] of borrowed) if (b.from) want.set(id, { hours: b.hours, people: 0 });

  const writes = [];
  for (const g of games) {
    const { hours, people } = want.get(g.np_comm_id) ?? { hours: null, people: 0 };
    if ((g.time_hours ?? null) === hours && (g.time_people ?? 0) === people) continue;
    writes.push(
      `UPDATE games SET time_hours = ${D1.lit(hours)}, time_people = ${D1.lit(people)} ` +
        `WHERE np_comm_id = ${D1.lit(g.np_comm_id)}`,
    );
  }
  await db.runBatch(writes);
  return { changed: writes.length, timed: [...want.values()].filter((t) => t.hours >= 20).length };
}
