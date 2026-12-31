/**
 * Pulling worldwide rarity out of a PSN trophy response.
 *
 * This is three lines of filtering and it lives in its own file for one
 * reason: jobs/rarity-sweep.mjs runs on import, so nothing inside it can be
 * called from a test. The first version of that job had seven passing tests
 * that read its source code as a string and matched regexes against it. They
 * proved the file CONTAINED the right words. They could not run a single line,
 * and the line that mattered was wrong -- it read rarity off an endpoint that
 * does not return rarity, so every game came back empty and the run reported
 * success.
 *
 * Anything with a right answer belongs on this side of the line, where a test
 * can hand it a real response and check what comes back.
 *
 * THE FIELD IS A STRING. psn-api types trophyEarnedRate as `string` ("12.3"),
 * because that is what Sony sends. `trophies.earned_rate` is numeric. Comparing
 * them without converting makes every rate look changed, every night.
 */

/**
 * @param {Array<object>} trophies - a getUserTrophiesEarnedForTitle response
 * @returns {Array<{id:number, rate:number}>} one entry per trophy that carries
 *   a usable rate; empty when the response carries none, which is what a
 *   title-scoped response always looks like.
 */
export function ratesFrom(trophies) {
  if (!Array.isArray(trophies)) return [];
  return trophies
    .filter((t) => t && t.trophyEarnedRate !== undefined && t.trophyEarnedRate !== null)
    .map((t) => ({ id: Number(t.trophyId), rate: Number(t.trophyEarnedRate) }))
    .filter((r) => Number.isFinite(r.id) && Number.isFinite(r.rate));
}

/**
 * How many of these rates differ from what is already stored.
 *
 * `stored` is a Map of trophyId -> earned_rate. Trophies we do not hold are
 * ignored rather than counted as changes: a game that gained DLC is scan.mjs's
 * problem, and counting its new trophies here would report movement that did
 * not happen.
 *
 * This number is the only evidence that the sweep is worth running. If it
 * stays near zero across a fortnight, rarity moves like a glacier after all
 * and the job should be switched off.
 */
export function countMoved(rates, stored) {
  let n = 0;
  for (const r of rates) {
    if (!stored.has(r.id)) continue;
    if (Number(stored.get(r.id)) !== r.rate) n += 1;
  }
  return n;
}
