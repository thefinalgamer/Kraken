/**
 * THE AUTO POP TEST, FOR MARTIN ONLY. Changes no scores.
 *
 * "okay run the test on me alone" (2 January 2027). Most of his library was
 * scanned before the board kept trophy dates, so they have to be asked for again.
 * This asks for the games he has on two versions where either one pays a time
 * boost, and saves the dates in kv to be read by hand.
 *
 * Runs at the end of his own /update, once. A finished answer is never redone.
 * Delete this file and its one call in scan.mjs when the real thing is built.
 */
import { autoPopped } from '../../shared/autopop.mjs';

export const TEST_MEMBER = 'th3finalgamer--';
export const TEST_KEY = 'autopop_test:1';

export async function autoPopTest(db, psn, member) {
  if (String(member?.psn_online_id ?? '').toLowerCase() !== TEST_MEMBER) return null;
  if ((await db.getState(TEST_KEY))?.done) return null;

  const mine = await db.query(
    `SELECT g.np_comm_id AS id, g.title, g.title_search AS search, g.platform, g.boost
       FROM member_games mg JOIN games g ON g.np_comm_id = mg.np_comm_id
      WHERE mg.psn_account_id = ? AND mg.earned_total > 0 AND g.max_points > 0`,
    [member.psn_account_id],
  );
  const games = new Map();
  for (const g of mine) games.set(g.search, [...(games.get(g.search) ?? []), g]);

  const lists = [];
  let missed = 0;
  for (const versions of games.values()) {
    if (versions.length < 2 || !versions.some((v) => Number(v.boost) > 0)) continue;
    for (const v of versions) {
      try {
        const trophies = await psn.earnedForTitle(member.psn_account_id, v.id, v.platform);
        lists.push({
          ...v,
          earned: trophies
            .filter((t) => t.earned && t.earnedDateTime)
            .map((t) => ({ id: Number(t.trophyId), at: Date.parse(t.earnedDateTime) })),
        });
      } catch {
        missed++;
      }
    }
  }
  for (const v of lists) {
    const others = lists.filter((o) => o.search === v.search && o.id !== v.id).flatMap((o) => o.earned);
    v.popped = [...autoPopped(v.earned, others)];
  }
  await db.setState(TEST_KEY, { done: missed === 0, at: Date.now(), missed, lists });
  return { lists: lists.length, missed };
}
