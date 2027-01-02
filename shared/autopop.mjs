/**
 * AUTO POPS. Somebody brings a PS4 save over to the PS5 version and everything
 * they already had unlocks in a few seconds.
 *
 * RabbitSquared, UncleUrbi and Leon, 2 January 2027: nobody should be paid the
 * time boost for that, and nobody who really played the PS5 version should lose
 * it because other people did.
 *
 * A trophy was auto popped when BOTH are true:
 *   1. it unlocked inside TEN MINUTES with at least nine other main game trophies, and
 *   2. before that they already had at least as many on the other version.
 *
 * TEN MINUTES, NOT AN HOUR, and it was measured. Of 299 long games played on one
 * version only, where a PS4 and PS5 auto pop is impossible, 26 still had ten main
 * trophies inside an hour. The real ones land in seconds. Martin: "we will stop most
 * but not all auto pops". Somebody loading saves one at a time gets through.
 *
 * The second rule is what keeps a flying start on a brand new game safe. It compares
 * counts and not trophy ids, because Sony does not promise two versions number their
 * trophies the same way.
 *
 * PS4 AND PS5 ONLY. PS3 pays no time boost yet, so counting it as the other version
 * would mean a trophy brought over from PS3 was paid for nowhere.
 *
 * NO SCORE USES THIS YET. jobs/lib/autopops.mjs makes the list to be checked first.
 */
export const AUTO_POP = { within: 10 * 60_000, atLeast: 10 };

const dated = (list) =>
  (list ?? []).filter((t) => Number.isFinite(t?.at)).sort((a, b) => a.at - b.at);

/**
 * Trophies that came in a burst, whoever they belong to.
 * @returns {Array<{ids: Array, at: number}>}
 */
export function bursts(mine, cfg = AUTO_POP) {
  const a = dated(mine);
  const out = [];
  let end = 0;
  for (let i = 0; i < a.length; i++) {
    while (end < a.length && a[end].at - a[i].at <= cfg.within) end++;
    if (end - i >= cfg.atLeast) out.push({ ids: a.slice(i, end).map((t) => t.id), at: a[i].at });
  }
  return out;
}

/**
 * @param {Array<{id, at}>} mine    their main game trophies on this version, `at` in ms
 * @param {Array<Array<{id, at}>>} others  the same for each other version
 * @returns {Set} ids on this version that were auto popped
 */
export function autoPopped(mine, others, cfg = AUTO_POP) {
  const out = new Set();
  for (const b of bursts(mine, cfg)) {
    // On ONE other version, not added up across several of them.
    const had = Math.max(0, ...(others ?? []).map((o) => dated(o).filter((t) => t.at < b.at).length));
    if (had >= b.ids.length) for (const id of b.ids) out.add(id);
  }
  return out;
}

/**
 * EVERY TROPHY IS PAID ONCE. Takes a member's auto pops on one game and hands back
 * what is really blocked: a trophy only loses its boost here when another version
 * they have it on is paying for it. Popped on all of them, the first one pays.
 *
 * Trophy numbers match between versions. Of every auto pop found on 2 January 2027,
 * four trophies out of thousands were not on the other version too.
 *
 * @param {Array<{id, pays, earned: Iterable, popped: Iterable, at}>} versions
 * @returns {Map} version id -> Set of trophy ids that pay no boost
 */
export function blocked(versions) {
  const out = new Map(versions.map((v) => [v.id, new Set(v.popped ?? [])]));
  const has = new Map(versions.map((v) => [v.id, new Set(v.earned ?? [])]));
  for (const v of [...versions].sort((a, b) => (a.at ?? 0) - (b.at ?? 0))) {
    for (const id of [...out.get(v.id)]) {
      const paid = versions.some((o) => o.id !== v.id && o.pays && has.get(o.id).has(id) && !out.get(o.id).has(id));
      if (!paid) out.get(v.id).delete(id);
    }
  }
  return out;
}
