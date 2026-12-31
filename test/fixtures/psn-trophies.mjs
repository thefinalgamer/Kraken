/**
 * Trophy response shapes, pinned to what psn-api actually returns.
 *
 * WHY THIS FILE EXISTS. The first rarity sweep shipped with seven passing tests
 * against a job that could never work. The job asked the TITLE-scoped endpoint
 * for worldwide rarity, which that endpoint does not carry, and the test mock
 * handed it rarity anyway -- because the mock was written from the same wrong
 * belief as the code. A test built on the code's own assumption tests the
 * assumption. The job swept 0 games on its only run.
 *
 * So the field lists below are not written from memory. They are copied from
 * psn-api's own type definitions, and `fieldsFromInstalledPsnApi()` reads those
 * definitions back out of node_modules so a test can prove the copy is still
 * true. If Sony or psn-api change the shape, a test fails and says so, instead
 * of a job quietly reading undefined four thousand times a night.
 *
 * From psn-api 2.11.x, dist/index.d.ts:
 *
 *   TitleThinTrophy = Pick<Trophy, "trophyId" | "trophyHidden" | "trophyType"
 *                                | "trophyName" | "trophyDetail"
 *                                | "trophyIconUrl" | "trophyGroupId">
 *
 *   UserThinTrophy  = Pick<Trophy, "trophyId" | "trophyHidden" | "earned"
 *                                | "earnedDateTime" | "trophyType" | "trophyRare"
 *                                | "trophyEarnedRate" | "trophyProgressTargetValue"
 *                                | "trophyRewardImageUrl" | "trophyRewardName">
 *
 * Note what is in exactly one of them. `trophyEarnedRate` and `trophyRare` are
 * user-scoped only. `trophyName` and `trophyDetail` are title-scoped only.
 * That split is the whole reason scan.mjs calls both endpoints, and the reason
 * the sweep -- which wants rarity and not names -- must call the user one.
 *
 * And note the TYPE: trophyEarnedRate is a STRING ("12.3"), not a number.
 * Anything comparing it to a numeric column has to convert first.
 */

import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';

export const TITLE_THIN_FIELDS = [
  'trophyId',
  'trophyHidden',
  'trophyType',
  'trophyName',
  'trophyDetail',
  'trophyIconUrl',
  'trophyGroupId',
];

export const USER_THIN_FIELDS = [
  'trophyId',
  'trophyHidden',
  'earned',
  'earnedDateTime',
  'trophyType',
  'trophyRare',
  'trophyEarnedRate',
  'trophyProgressTargetValue',
  'trophyRewardImageUrl',
  'trophyRewardName',
];

/**
 * Read the two Pick lists straight out of the installed psn-api typings.
 *
 * Returns null when the typings cannot be found, so the suite still runs
 * somewhere without node_modules rather than failing for the wrong reason. CI
 * runs `npm ci` before `npm test`, so there it is always found and the
 * comparison really happens.
 */
export function fieldsFromInstalledPsnApi() {
  let src;
  try {
    const require = createRequire(import.meta.url);
    src = readFileSync(require.resolve('psn-api/dist/index.d.ts'), 'utf8');
  } catch {
    return null;
  }
  const pick = (name) => {
    const m = new RegExp(`type ${name} = Pick<Trophy,([^>]*)>`).exec(src);
    if (!m) return null;
    return [...m[1].matchAll(/"([^"]+)"/g)].map((x) => x[1]);
  };
  const title = pick('TitleThinTrophy');
  const user = pick('UserThinTrophy');
  return title && user ? { title, user } : null;
}

/**
 * What getUserTrophiesEarnedForTitle returns: the shape the sweep reads.
 *
 * A small real game -- platinum plus three -- with rates as the strings PSN
 * sends. The `earned` flags belong to whichever member the call was made
 * through and the sweep deliberately ignores them; they are here because the
 * real response carries them and a fixture that quietly drops fields is how
 * the last one went wrong.
 */
export const userTrophies = () => [
  {
    trophyId: 0,
    trophyHidden: false,
    earned: true,
    earnedDateTime: '2026-03-14T20:11:42Z',
    trophyType: 'bronze',
    trophyRare: 3,
    trophyEarnedRate: '48.6',
  },
  {
    trophyId: 1,
    trophyHidden: false,
    earned: true,
    earnedDateTime: '2026-03-15T09:02:07Z',
    trophyType: 'silver',
    trophyRare: 2,
    trophyEarnedRate: '21.4',
  },
  {
    trophyId: 2,
    trophyHidden: true,
    earned: false,
    trophyType: 'gold',
    trophyRare: 1,
    trophyEarnedRate: '6.9',
  },
  {
    trophyId: 3,
    trophyHidden: false,
    earned: false,
    trophyType: 'platinum',
    trophyRare: 0,
    trophyEarnedRate: '4.2',
  },
];

/**
 * What getTitleTrophies returns: names and art, and NO rarity at all.
 *
 * This is the shape the broken sweep was filtering for `trophyEarnedRate`.
 * Every trophy failed that filter, every game was counted empty, and the run
 * reported success. Kept here so a test can assert the absence.
 */
export const titleTrophies = () => [
  {
    trophyId: 0,
    trophyHidden: false,
    trophyType: 'bronze',
    trophyName: 'First Steps',
    trophyDetail: 'Complete the tutorial.',
    trophyIconUrl: 'https://image.api.playstation.com/trophy/np/x.PNG',
    trophyGroupId: 'default',
  },
  {
    trophyId: 1,
    trophyHidden: false,
    trophyType: 'silver',
    trophyName: 'Halfway There',
    trophyDetail: 'Reach chapter five.',
    trophyIconUrl: 'https://image.api.playstation.com/trophy/np/y.PNG',
    trophyGroupId: 'default',
  },
  {
    trophyId: 2,
    trophyHidden: true,
    trophyType: 'gold',
    trophyName: 'No Stone Unturned',
    trophyDetail: 'Find every collectible.',
    trophyIconUrl: 'https://image.api.playstation.com/trophy/np/z.PNG',
    trophyGroupId: 'default',
  },
  {
    trophyId: 3,
    trophyHidden: false,
    trophyType: 'platinum',
    trophyName: 'Mastered',
    trophyDetail: 'Earn every other trophy.',
    trophyIconUrl: 'https://image.api.playstation.com/trophy/np/p.PNG',
    trophyGroupId: 'default',
  },
];
