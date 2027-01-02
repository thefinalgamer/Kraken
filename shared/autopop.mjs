/**
 * AUTO POPS. Somebody brings a PS4 save over to the PS5 version and everything
 * they already had unlocks in a few minutes.
 *
 * RabbitSquared, UncleUrbi and Leon, 2 January 2027: nobody should be paid the
 * time boost for that, and nobody who really played the PS5 version should lose
 * it because other people did.
 *
 * A trophy was auto popped when BOTH are true:
 *   1. it unlocked inside one hour with at least nine others, and
 *   2. before that hour began they already had at least as many trophies on
 *      another version of the same game.
 *
 * The second is what keeps a flying start on a brand new game safe. It compares
 * counts and not trophy ids, because Sony does not promise two versions number
 * their trophies the same way.
 *
 * NOT USED BY ANY SCORE YET. Only the one person test reads it, see
 * jobs/lib/autopop-test.mjs.
 */
export const AUTO_POP = { within: 60 * 60_000, atLeast: 10 };

/**
 * @param {Array<{id, at}>} mine    their trophies on this version, `at` in ms
 * @param {Array<{id, at}>} others  their trophies on every other version
 * @returns {Set} ids on this version that were auto popped
 */
export function autoPopped(mine, others, cfg = AUTO_POP) {
  const dated = (list) => (list ?? []).filter((t) => Number.isFinite(t?.at)).sort((a, b) => a.at - b.at);
  const a = dated(mine);
  const before = dated(others);
  const out = new Set();
  let end = 0;
  let had = 0;
  for (let i = 0; i < a.length; i++) {
    while (end < a.length && a[end].at - a[i].at <= cfg.within) end++;
    while (had < before.length && before[had].at < a[i].at) had++;
    const size = end - i;
    if (size >= cfg.atLeast && had >= size) for (let j = i; j < end; j++) out.add(a[j].id);
  }
  return out;
}
