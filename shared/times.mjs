/**
 * THE TIME BOOST. Long games pay extra, on top of what rarity says.
 *
 * Pelziowo, 30 December: a 93 hour JRPG paid 138 points while Astro's Playroom,
 * six hours, paid 563. Rarity measures how few people did a thing, never how
 * long it took, so this is a second figure rather than a change to the first.
 *
 * Martin's rules, 1 January 2027:
 *
 *   1. A game that takes 20 hours or more gets a boost.
 *   2. 100 points for every full 10 hours. No cap.
 *   3. It is earned through the MAIN GAME trophies, a share with each one, so a
 *      trophy nobody can earn any more never locks somebody out of the rest.
 *   4. DLC pays its own points and no boost.
 *   5. An idle game gets nothing. A mod marks those.
 *
 * HOURS SET THE PRICE, TROPHIES PAY IT OUT. Nobody's own playtime is ever an
 * input to their score: the time is the game's, measured across everybody here
 * who finished it and stopped (jobs/playtime-board.mjs), so leaving a console on
 * overnight is worth nothing.
 *
 * ONE FILE, because the rescore, the settle, the bot and the site all have to
 * agree on it.
 */
export const TIME_BOOST = { from: 20, every: 10, points: 100 };

/** Consoles we have times for. PS3 and Vita come later; PSN has no hours for them. */
export const isTimed = (platform) => /PS4|PS5/.test(String(platform ?? ''));

/** The hours a game goes by: a mod's figure first, then the measured one. */
export function gameHours(game) {
  const typed = Number(game?.time_typed);
  if (game?.time_typed != null && Number.isFinite(typed)) return typed;
  const measured = Number(game?.time_hours);
  return game?.time_hours != null && Number.isFinite(measured) ? measured : null;
}

/** What finishing the main game pays on top, in whole points. */
export function timeBoost(game, cfg = TIME_BOOST) {
  if (Number(game?.time_idle) === 1) return 0;
  const hours = gameHours(game);
  if (hours === null || hours < cfg.from) return 0;
  return Math.floor(hours / cfg.every) * cfg.points;
}

/**
 * Which stopwatch a game wears: 'boost', 'idle', 'none yet', or null for a game
 * we know is under 20 hours. `paid` is games.boost, what the last re-price
 * actually handed out, so the page can never promise points nobody has.
 */
export function timeState(game) {
  if (!(Number(game?.max_points) > 0)) return null;
  if (Number(game?.time_idle) === 1) return 'idle';
  if (Number(game?.boost) > 0) return 'boost';
  return gameHours(game) === null ? 'none yet' : null;
}

/**
 * How much of somebody's points in a game is time boost: their trophies' shares of it.
 *
 * SQL, because trophies.boost is the one record of who earned what and every page that
 * prints a banked figure needs it. `mg` and `g` are the query's own names for
 * member_games and games. CHEAP: a game with no boost is never looked into, and one with
 * a boost reads only the trophies that hunter has.
 */
export const earnedBoostSql = (mg = 'mg', g = 'g') => `CASE WHEN ${g}.boost > 0 THEN (
           SELECT COALESCE(SUM(bt.boost), 0)
             FROM json_each(COALESCE(${mg}.earned_ids, '[]')) be
            CROSS JOIN trophies bt
               ON bt.np_comm_id = ${mg}.np_comm_id AND bt.trophy_id = be.value)
           - ${unpaidBoostSql(mg, g)} ELSE 0 END`;

/**
 * How much of a game's boost this hunter cannot have, because they auto popped the
 * trophies it is on. See shared/autopop.mjs. Nought for nearly everybody.
 *
 * Anything that says what a game is worth TO SOMEBODY takes this off: the full value
 * as well as what they have, or a popped game reads as unfinished at 100%.
 */
export function unpaidBoostSql(mg = 'mg', g = 'g') {
  return `CASE WHEN ${g}.boost > 0 THEN COALESCE((
           SELECT SUM(ut.boost)
             FROM auto_pops ap
            CROSS JOIN json_each(ap.popped) ue
            CROSS JOIN trophies ut ON ut.np_comm_id = ap.np_comm_id AND ut.trophy_id = ue.value
            WHERE ap.psn_account_id = ${mg}.psn_account_id AND ap.np_comm_id = ${mg}.np_comm_id), 0) ELSE 0 END`;
}

/** A game's full value and its boost, as they stand for one hunter. */
export const ownValueSql = (mg = 'mg', g = 'g') =>
  `(${g}.max_points - ${unpaidBoostSql(mg, g)}) AS max_points, (${g}.boost - ${unpaidBoostSql(mg, g)}) AS boost`;

const WEIGHT = { gold: 90, silver: 30, bronze: 15 };

/**
 * Share a boost out across a game's main trophies, in place.
 *
 * Weighted 90/30/15 with nothing on the platinum, the same weights completion
 * uses, because a platinum is handed over for earning the others. Whole points,
 * and they always add up to exactly the boost: the fractions left over go one
 * each to the trophies that were closest to another point.
 *
 * @param {Array<{id, type, group, points}>} trophies
 */
export function shareBoost(trophies, boost) {
  for (const t of trophies) t.boost = 0;
  const total = Math.floor(Number(boost) || 0);
  if (total <= 0) return trophies;

  const main = trophies.filter((t) => (t.group ?? 'default') === 'default');
  if (!main.length) return trophies;
  // A list of nothing but a platinum has no weight at all, so it is shared evenly.
  const flat = !main.some((t) => WEIGHT[t.type]);
  const parts = main.map((t) => ({ t, w: flat ? 1 : WEIGHT[t.type] ?? 0 }));
  const sum = parts.reduce((n, p) => n + p.w, 0);

  let left = total;
  for (const p of parts) {
    const exact = (total * p.w) / sum;
    p.t.boost = Math.floor(exact);
    p.rest = exact - p.t.boost;
    left -= p.t.boost;
  }
  parts.sort((a, b) => b.rest - a.rest || Number(a.t.id) - Number(b.t.id));
  for (let i = 0; i < left; i++) parts[i].t.boost += 1;
  for (const { t } of parts) t.points += t.boost;
  return trophies;
}

/** A time under this much of the other version's was spoiled by auto pops. */
export const SPOILED_UNDER = 1 / 3;

/**
 * The hours every version should go by, once the ones with none borrow.
 *
 * GTA V on PS5 measured twelve minutes, because nearly everybody here moved a PS4
 * save over, so whoever really played it got no boost. Martin, 2 January 2027:
 * "games like gta 5 that need a time use the one on ps4 if the trophy list count is
 * the same". It goes both ways round, and a version nobody has timed borrows too.
 *
 * SAME NUMBER OF TROPHIES OR NOTHING. That is what stops the 2005 Resident Evil 4
 * taking the remake's 72 hours. A time a mod typed is never replaced, and an idle
 * game neither lends nor borrows.
 *
 * @param games [{ np_comm_id, title_search, platform, trophy_count, time_hours, time_typed, time_idle }]
 * @returns Map(np_comm_id -> { hours, from }) where `from` is the version it borrowed, or null
 */
export function versionHours(games) {
  const groups = new Map();
  for (const g of games) {
    if (!isTimed(g.platform) || Number(g.time_idle) === 1) continue;
    const key = `${g.title_search}\u0000${g.trophy_count}`;
    groups.set(key, [...(groups.get(key) ?? []), g]);
  }
  const out = new Map();
  for (const g of games) out.set(g.np_comm_id, { hours: gameHours(g), from: null });
  for (const [key, versions] of groups) {
    if (key.startsWith('null\u0000') || key.startsWith('\u0000') || versions.length < 2) continue;
    for (const g of versions) {
      if (g.time_typed != null) continue;
      const own = gameHours(g);
      const lender = versions
        .filter((v) => v !== g && gameHours(v) >= TIME_BOOST.from)
        .sort((a, b) => (b.time_typed != null) - (a.time_typed != null) || gameHours(b) - gameHours(a))[0];
      if (!lender) continue;
      const theirs = gameHours(lender);
      if (own === null || own < theirs * SPOILED_UNDER) {
        out.set(g.np_comm_id, { hours: theirs, from: lender.np_comm_id });
      }
    }
  }
  return out;
}
