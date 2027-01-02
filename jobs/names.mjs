/**
 * Fill in trophy names, descriptions and icons for games that have none.
 *
 * WHY THIS EXISTS. The scan backfills names as it goes, capped at 60 games per
 * run, and only for games it happened to be scanning anyway. That was the right
 * call for the bot: names cost one extra PSN call each, they never change, and
 * nothing in Discord needs them urgently.
 *
 * Then we counted. 25,608 of 25,928 games have no names at all. 98.8%. At the
 * scan's pace the gap would not close this year, because a repeat update only
 * touches games whose trophy count moved, and those are already named.
 *
 * A trophy list is the whole point of a game page on the website. "Trophy #14"
 * is not a trophy list. So this walks the backlog directly.
 *
 * ORDERED BY HOW MANY MEMBERS OWN THE GAME. Sea of Thieves before a visual
 * novel one person bought in a sale. That is what makes the job useful after
 * the first run rather than the fifth: the pages people will actually open work
 * straight away, and the long tail fills in behind them.
 *
 * RESUMABLE BY CONSTRUCTION. It selects games that have no named trophy, so a
 * game it has finished is a game it will never pick again. Kill it, re-run it,
 * run it four times in a row — it always continues rather than restarting.
 * Nothing needs to remember where it got to.
 *
 * SAFE TO RUN ALONGSIDE ANYTHING. It writes only name, detail and icon_url.
 * Rarity belongs to the scan and points belong to the rescore, and neither
 * column is touched here. The worst a collision can do is waste a PSN call.
 *
 *   Actions -> Admin -> Run workflow -> task: backfill-names
 */

import { D1 } from './lib/d1.mjs';
import { PsnClient } from './lib/psn.mjs';
import { findAutoPops } from './lib/autopops.mjs';

const env = process.env;

// Stop before the RUNNER does. admin.yml sets timeout-minutes: 120, so a
// 300-minute budget never fires and GitHub kills the job instead, which shows
// as a red failed run for work that actually succeeded. 110 leaves ten minutes
// of headroom and lets the job finish on its own terms with a proper summary.
//
// Nothing is lost either way — every game is written as it is named, and the
// next run picks up exactly where this one stopped — but a green tick that
// means "done for now" is worth more than a red cross that means the same.
const BUDGET_MS = Number(env.NAMES_BUDGET_MINUTES || 110) * 60 * 1000;

// How many games to claim at a time. Small enough that the ordering stays
// meaningful as counts change under us, large enough not to spend the run
// asking D1 for more work.
const PAGE = 200;

const db = new D1({
  accountId: env.CF_ACCOUNT_ID,
  databaseId: env.CF_D1_DATABASE_ID,
  apiToken: env.CF_API_TOKEN,
});

const started = Date.now();

async function connect() {
  const stored = await db.getState('psn_tokens');
  const psn = new PsnClient({
    npsso: env.PSN_NPSSO || undefined,
    refreshToken: stored?.refreshToken,
    onTokens: (state) => db.setState('psn_tokens', state),
  });
  await psn.authenticate();
  return psn;
}

/**
 * Games with no named trophy, most-owned first.
 *
 * NOT EXISTS rather than a LEFT JOIN with a NULL check: a game whose trophies
 * are half named is already served by whatever named the other half, and
 * fetching it again would spend a PSN call to write the same rows.
 */
const NEXT_GAMES = `
  SELECT g.np_comm_id, g.title, g.platform, g.local_started, g.trophy_count
    FROM games g
   WHERE NOT EXISTS (
           SELECT 1 FROM trophies t
            WHERE t.np_comm_id = g.np_comm_id AND t.name IS NOT NULL
         )
     AND EXISTS (SELECT 1 FROM trophies t WHERE t.np_comm_id = g.np_comm_id)
   ORDER BY g.local_started DESC, g.trophy_count DESC, g.np_comm_id ASC
   LIMIT ?`;

/**
 * Games that already have names but no group id.
 *
 * WHY THIS EXISTS, and it is a mistake worth writing down. `group_id` was added
 * to the writer at the same time as migration 012, on the assumption that the
 * next backfill run would fill it in. It would not have: the query above
 * selects games with NO NAMED TROPHY, and after the 28 August run every game
 * had names. So the job looked at the backlog, correctly found it empty, and
 * stopped — writing nothing, for exactly the right reason.
 *
 * A backfill has to select on the thing it is backfilling. This one does.
 *
 * AND IT IS FILTERED TO local_started > 0, which the first version was not.
 * That version asked for every game in the table — 26,042 of them — so a run
 * spent its entire 110-minute budget fetching group ids for games nobody here
 * owns and no page will ever draw, and never reached the pack-name pass at all.
 * The website only draws a game page for a game one of us owns. Same reasoning
 * as the "owned" split in the progress report below, and the same reasoning the
 * original naming query was written with; this query simply did not inherit it.
 *
 * It costs the same PSN call as naming did, on the same ~514 games — about
 * sixteen minutes — and it is the same upsert, so running it twice is harmless.
 * Once every owned game has a group id this returns nothing forever.
 */
const NEXT_UNGROUPED = `
  SELECT g.np_comm_id, g.title, g.platform, g.local_started, g.trophy_count
    FROM games g
   WHERE g.local_started > 0
     AND EXISTS (SELECT 1 FROM trophies t WHERE t.np_comm_id = g.np_comm_id)
     AND NOT EXISTS (
           SELECT 1 FROM trophies t
            WHERE t.np_comm_id = g.np_comm_id AND t.group_id IS NOT NULL
         )
   ORDER BY g.local_started DESC, g.trophy_count DESC, g.np_comm_id ASC
   LIMIT ?`;

/**
 * Games that are PARTLY named, or partly grouped.
 *
 * BOTH QUERIES ABOVE ASK AN ALL-OR-NOTHING QUESTION, and that is the same blind
 * spot that cost Pelziowo his Zenless DLC and MRTheChez his Borderlands 4
 * stacks. A game whose base list was named in August and which gained eight DLC
 * trophies in September has names, so the first query skips it; it has group
 * ids, so the second skips it. The eight new rows have neither, and a NULL
 * group id renders as the base game -- which is exactly what he reported:
 * *"Both stacks seem to be placed with 0 points in the base game section"*.
 *
 * The comment on NEXT_GAMES said a half-named game "is already served by
 * whatever named the other half". That was true when trophy lists never
 * changed size. Sony ships DLC, so it is not true any more.
 *
 * Owned games only, same as the group pass and for the same reason: a page is
 * only ever drawn for a game one of us owns.
 */
const NEXT_PARTIAL = `
  SELECT g.np_comm_id, g.title, g.platform, g.local_started, g.trophy_count
    FROM games g
   WHERE g.local_started > 0
     AND EXISTS (
           SELECT 1 FROM trophies t
            WHERE t.np_comm_id = g.np_comm_id
              AND (t.name IS NULL OR t.group_id IS NULL)
         )
   ORDER BY g.local_started DESC, g.trophy_count DESC, g.np_comm_id ASC
   LIMIT ?`;

/** One game's definitions, written straight in. Shared by both fetch paths. */
async function writeNames(game, defs, groupId) {
  const named = defs.filter((t) => t.trophyName);
  if (!named.length) return 0;

  // group_id rides along on the SAME call. It was being thrown away, which is
  // why Minecraft arrived as 136 trophies in one heap while the console shows a
  // base game and eight expansion packs. See migrations/012.
  //
  // groupId is the fallback for a definition that carries none, and it matters:
  // when the pack was asked for BY ID, that id is the only place the answer
  // says which pack these trophies belong to.
  const cols = ['np_comm_id', 'trophy_id', 'name', 'detail', 'icon_url', 'group_id'];
  const perChunk = D1.chunkSize(cols.length);
  for (let i = 0; i < named.length; i += perChunk) {
    const slice = named.slice(i, i + perChunk);
    await db.run(
      `INSERT INTO trophies (${cols.join(',')})
       VALUES ${slice.map(() => '(?,?,?,?,?,?)').join(',')}
       ON CONFLICT(np_comm_id, trophy_id) DO UPDATE SET
         name = excluded.name,
         detail = excluded.detail,
         icon_url = excluded.icon_url,
         group_id = excluded.group_id`,
      slice.flatMap((t) => [
        game.np_comm_id,
        t.trophyId,
        t.trophyName ?? null,
        t.trophyDetail ?? null,
        t.trophyIconUrl ?? null,
        t.trophyGroupId ?? groupId ?? 'default',
      ]),
    );
  }
  return named.length;
}

/** One game's names, written straight in. Mirrors backfillNames() in scan.mjs. */
async function nameGame(psn, game) {
  const defs = await psn.titleTrophies(game.np_comm_id, game.platform);
  return writeNames(game, defs, 'default');
}

/**
 * PSN'S "all" IS NOT ALWAYS ALL.
 *
 * getTitleTrophies takes a trophy group id, and this job has always asked for
 * "all". That is correct for every PS4 and PS5 title here. Warhawk is a PS3
 * game from 2007 whose servers closed years ago: we hold 94 trophy rows for it,
 * gathered from members own trophy lists, and "all" returns definitions for 57
 * of them. The missing 37 are its operation packs.
 *
 * So this is a SECOND attempt, made only for a game the first attempt left with
 * gaps. One call to learn the pack ids, one per pack after that, for the
 * handful of games in that state, once each per run.
 *
 * It reports what PSN said even when it fixes nothing, because "PSN lists one
 * group" and "PSN lists four groups and will not name them" are different
 * problems with different fixes, and the log is the only place that difference
 * is ever visible.
 */
async function nameByPack(psn, game) {
  const groups = await psn.titleTrophyGroups(game.np_comm_id, game.platform);
  const ids = groups.map((g) => g?.trophyGroupId).filter(Boolean);

  let named = 0;
  for (const id of ids) {
    // The base game is what the first attempt already asked for.
    if (id === 'default') continue;
    const defs = await psn.titleTrophies(game.np_comm_id, game.platform, id);
    named += await writeNames(game, defs, id);
  }
  return { packs: ids.length, named };
}

// ------------------------------------------------------------------ run ----

/**
 * Games whose trophies span more than one group, and whose packs are not named.
 *
 * THE SPLIT IS FREE; THE NAMES ARE NOT. `trophyGroupId` arrives on the same
 * call that fetches names and rarity, so knowing that Minecraft has nine groups
 * costs nothing. Knowing that group "004" is called "Expansion Pack 4" is a
 * second endpoint, one call per game.
 *
 * So this runs ONLY for games that actually have packs, and only once each,
 * because a pack name never changes. The base game is skipped: every game has a
 * "default" group and the page calls it "Base game" without asking anybody.
 *
 * IT LOOKS FOR A NON-DEFAULT GROUP RATHER THAN COUNTING GROUPS, and that is the
 * difference between a query that finishes and one that does not.
 *
 * The first version was `GROUP BY np_comm_id HAVING COUNT(DISTINCT group_id) >
 * 1` over the whole join — around a million trophy rows aggregated on every
 * call, with no index that could help, because counting distinct values means
 * visiting all of them. On the 31 August run it returned nothing at all and the
 * pass finished silently, which is exactly how an expensive query fails: not
 * with an error, with an empty result and no clue why.
 *
 * "Has at least one trophy outside the default group" is the same question and
 * `idx_trophies_group` from migration 012 answers it directly — that index
 * covers ONLY non-default groups, so this walks a few thousand DLC rows instead
 * of every trophy on the server.
 */
const NEXT_GROUPS = `
  SELECT t.np_comm_id, g.title, g.platform
    FROM trophies t
    JOIN games g ON g.np_comm_id = t.np_comm_id
   WHERE t.group_id IS NOT NULL
     AND t.group_id <> 'default'
     -- PER PACK, NOT PER GAME. This asked whether the game had ANY row in
     -- trophy_groups, so Borderlands 4 -- named when it had four packs -- was
     -- skipped when Sony shipped a fifth and a sixth, and the page headed them
     -- "DLC 5" and "DLC 6". That is the third place in this codebase where an
     -- all-or-nothing check could not see a set that grew: the Zenless
     -- definitions, the trophy names, and now the pack names. If you are
     -- adding a fourth backfill, ask it "which of these are missing", never
     -- "are any of these present".
     AND NOT EXISTS (
           SELECT 1 FROM trophy_groups tg
            WHERE tg.np_comm_id = t.np_comm_id
              AND tg.group_id = t.group_id)
   GROUP BY t.np_comm_id
   ORDER BY g.local_started DESC, t.np_comm_id ASC
   LIMIT ?`;

/** One game's pack names, written straight in. */
async function nameGroups(psn, game) {
  const groups = await psn.titleTrophyGroups(game.np_comm_id, game.platform);
  if (!groups.length) return 0;

  const cols = ['np_comm_id', 'group_id', 'name', 'icon_url', 'fetched_at'];
  const perChunk = D1.chunkSize(cols.length);
  const now = Date.now();
  for (let i = 0; i < groups.length; i += perChunk) {
    const slice = groups.slice(i, i + perChunk);
    await db.run(
      `INSERT INTO trophy_groups (${cols.join(',')})
       VALUES ${slice.map(() => '(?,?,?,?,?)').join(',')}
       ON CONFLICT(np_comm_id, group_id) DO UPDATE SET
         name = excluded.name,
         icon_url = excluded.icon_url,
         fetched_at = excluded.fetched_at`,
      slice.flatMap((gr) => [
        game.np_comm_id,
        gr.trophyGroupId ?? 'default',
        gr.trophyGroupName ?? null,
        gr.trophyGroupIconUrl ?? null,
        now,
      ]),
    );
  }
  return groups.length;
}

/**
 * How much is left, split two ways.
 *
 * `total` is every game in the database. `owned` is the ones somebody here
 * actually has, and it is the only one that matters: the website only ever
 * shows a game page for a game one of us owns, so once `owned` reaches zero the
 * job is finished for every practical purpose. The remaining thousands are
 * games nobody has touched, sitting in the table because one member owns a
 * bundle or a delisted edition, and naming them changes nothing anybody sees.
 *
 * Written as one query with two conditional sums rather than two queries,
 * because D1 bills on rows read and this scans the same rows either way.
 */
const PROGRESS = `
  SELECT COUNT(*) AS total,
         SUM(CASE WHEN g.local_started > 0 THEN 1 ELSE 0 END) AS owned
    FROM games g
   WHERE NOT EXISTS (
           SELECT 1 FROM trophies t
            WHERE t.np_comm_id = g.np_comm_id AND t.name IS NOT NULL)
     AND EXISTS (SELECT 1 FROM trophies t WHERE t.np_comm_id = g.np_comm_id)`;

/** The same question for group ids, so a run cannot report "nothing left" while
 *  half the job is still outstanding — which is what happened on 31 August. */
const GROUP_PROGRESS = `
  SELECT COUNT(*) AS c FROM games g
   WHERE g.local_started > 0
     AND EXISTS (SELECT 1 FROM trophies t WHERE t.np_comm_id = g.np_comm_id)
     AND NOT EXISTS (
           SELECT 1 FROM trophies t
            WHERE t.np_comm_id = g.np_comm_id AND t.group_id IS NOT NULL)`;

const report = (row, label) => {
  const total = Number(row?.total ?? 0);
  const owned = Number(row?.owned ?? 0);
  if (!total) {
    console.log(`${label}: nothing left. Every game with trophies has names.`);
    return;
  }
  console.log(
    `${label}: ${total.toLocaleString('en-GB')} games still unnamed, ` +
      `${owned.toLocaleString('en-GB')} of them owned by somebody here.`,
  );
  if (!owned) {
    console.log('  Every game anybody here owns is named. The rest is long tail —');
    console.log('  nothing on the website is waiting on it.');
  }
};

/**
 * AUTO POPS FIRST. It borrows this job because this one already has a PSN login and a
 * button to press, and it does nothing once everybody has been checked. A run that had
 * auto pops to look for stops there, so the two can never add up to more than GitHub's
 * two hours. Changes no scores, see lib/autopops.mjs.
 */
try {
  const pops = await findAutoPops(db, connect, { deadline: started + BUDGET_MS });
  if (pops?.looked || pops?.left) {
    console.log(`Auto pops: ${pops.looked} checked, ${pops.found} found, ` +
      `${pops.failed} could not be read, ${pops.left} left. ` +
      (pops.left ? 'Run it again to carry on.' : 'The list is ready.'));
    process.exit(0);
  }
} catch (err) {
  console.error('The auto pop check stopped:', err?.message ?? err);
  process.exit(1);
}

const remaining = await db.one(PROGRESS);
report(remaining, 'Before');
const groupsBefore = Number((await db.one(GROUP_PROGRESS))?.c ?? 0);
if (groupsBefore) {
  // Nearly every row in `games` came from somebody's library, so "owned" is not
  // the small subset it was assumed to be — this number starts in the tens of
  // thousands and comes down a couple of thousand per run. The ordering is what
  // makes that fine: most-owned first, so the games people actually open are
  // done within the first run or two and the long tail fills in behind them.
  console.log(
    `Before: ${groupsBefore.toLocaleString('en-GB')} games have no trophy group ids yet ` +
      '(most-owned first, so the pages people open are done first).',
  );
}
console.log(`Budget ${Math.round(BUDGET_MS / 60000)} minutes, ${env.PSN_RATE_LIMIT || 600} PSN calls per 15 min.\n`);

const psn = await connect();

let done = 0;
let trophies = 0;
let failed = 0;
let empty = 0;
let out = false;

while (!out) {
  const games = await db.query(NEXT_GAMES, [PAGE]);
  if (!games.length) {
    console.log('\nNothing left. Every game with trophies has names.');
    break;
  }

  for (const game of games) {
    if (Date.now() - started > BUDGET_MS) {
      console.log('\nTime budget reached. Run it again to carry on.');
      out = true;
      break;
    }

    try {
      const n = await nameGame(psn, game);
      if (n === 0) {
        // PSN has the game but publishes no names for it. Rare, and permanent —
        // it will be selected again on the next run and skipped again. Cheap
        // enough not to need a marker column.
        empty++;
      } else {
        done++;
        trophies += n;
      }
    } catch (err) {
      failed++;
      console.error(`  x ${game.title}: ${err.message}`);
    }

    if ((done + failed + empty) % 50 === 0) {
      const mins = Math.round((Date.now() - started) / 60000);
      const rate = done / Math.max(1, (Date.now() - started) / 60000);
      console.log(
        `  ${done} named (${trophies} trophies) · ${failed} failed · ${empty} unpublished · ` +
          `${mins} min · ~${Math.round(rate)}/min`,
      );
    }
  }
}

/**
 * Second pass: which group every trophy belongs to.
 *
 * Separate from the loop above rather than merged into its query, because the
 * two answer different questions — "this game has no trophy list" and "this
 * game's trophy list predates group ids" — and a game can be in the second set
 * for years after leaving the first. Merging them would also mean re-fetching
 * every unnamed game a second time the moment either condition changed.
 */
/**
 * The group pass stops at four fifths of the budget, so the pack-name pass
 * below always has room. Without the reserve, a slow or oversized second pass
 * silently eats the third — which is exactly what happened on the 31 August
 * run: it ran the clock out and the names were never fetched, so every DLC on
 * the site read "Pack 1".
 */
const GROUP_BUDGET_MS = BUDGET_MS * 0.8;

let regrouped = 0;
let groupOut = false;
while (!groupOut) {
  const games = await db.query(NEXT_UNGROUPED, [PAGE]);
  if (!games.length) break;

  for (const game of games) {
    if (Date.now() - started > GROUP_BUDGET_MS) {
      console.log('\nTime budget reached during the group pass. Run it again to carry on.');
      groupOut = true;
      break;
    }
    try {
      await nameGame(psn, game);
      regrouped++;
    } catch (err) {
      failed++;
      console.error(`  x groups for ${game.title}: ${err.message}`);
    }
    if (regrouped % 50 === 0) {
      const mins = Math.round((Date.now() - started) / 60000);
      console.log(`  ${regrouped} games grouped · ${mins} min`);
    }
  }
}
if (regrouped) console.log(`\nFilled in trophy groups for ${regrouped} games.`);

/**
 * The gaps pass: games that have SOME names or SOME groups and are missing the
 * rest. Every pass above can only see a game that has none at all.
 *
 * Inside the group pass's budget reserve for the same reason it has one: the
 * pack names below are what stop a DLC heading reading "Pack 1".
 *
 * IT IS NOT RESUMABLE BY CONSTRUCTION THE WAY THE OTHERS ARE, so every game
 * gets ONE ATTEMPT PER RUN and is not looked at again until the next one.
 *
 * The first version only remembered the games PSN returned NOTHING for, and
 * that is not the only way an attempt can achieve nothing. Warhawk holds 94
 * trophy rows and PSN publishes names for 57 of them. The fetch came back with
 * 57 names, counted as a repair, and left the other 37 exactly as NULL as it
 * found them. The query then selected the same game again, and again, for the
 * whole eighty-eight minute reserve: a pass that ran every night, made one PSN
 * call after another, and fixed nothing. It also starved the pack-name pass
 * below it, which is why DLC headings stopped catching up.
 *
 * So the question is no longer "did PSN answer" but "is this game any better
 * off than it was". A game that is not gets named in the log instead of
 * retried, because whatever is wrong with it, another identical fetch is not
 * the cure.
 */
const GAPS_LEFT = `
  SELECT COUNT(*) AS c FROM trophies
   WHERE np_comm_id = ? AND (name IS NULL OR group_id IS NULL)`;

let repaired = 0;
let unfillable = 0;
const seen = new Set();
while (Date.now() - started <= GROUP_BUDGET_MS) {
  const games = await db.query(NEXT_PARTIAL, [PAGE]);
  const batch = games.filter((g) => !seen.has(g.np_comm_id));
  if (!batch.length) break;

  for (const game of batch) {
    if (Date.now() - started > GROUP_BUDGET_MS) break;

    // Marked BEFORE the attempt, so one-attempt-each holds even if it throws.
    seen.add(game.np_comm_id);

    const gaps = async () => Number((await db.one(GAPS_LEFT, [game.np_comm_id]))?.c ?? 0);
    const before = await gaps();
    try {
      const n = await nameGame(psn, game);
      const afterAll = await gaps();

      // Only a game the whole-game list could not finish is worth a second,
      // more expensive look. Most runs never reach this at all.
      const packs = afterAll > 0 ? await nameByPack(psn, game) : null;
      const after = packs ? await gaps() : afterAll;

      if (after < before) repaired += 1;
      if (after > 0) unfillable += 1;

      // One line, both outcomes, every number needed to tell them apart.
      if (packs) {
        console.log(
          `  ${after > 0 ? '!' : '+'} ${game.title}: the whole-game list named ` +
            `${n} and left ${afterAll}. PSN lists ${packs.packs} trophy group(s), ` +
            `and asking each pack by id named ${packs.named} more. ` +
            `${after} row${after === 1 ? '' : 's'} here still have no name or pack.`,
        );
      }
    } catch (err) {
      failed++;
      console.error(`  x gaps for ${game.title}: ${err.message}`);
    }
  }
}
if (repaired) {
  console.log(`\nFilled in missing names or packs for ${repaired} games that had gaps.`);
}
if (unfillable) {
  console.log(
    `${unfillable} game(s) above still have rows PSN would not name. ` +
      'They are not retried this run.',
  );
}

/**
 * Third pass: what the DLC packs are called.
 *
 * AFTER the names, deliberately. Trophy names are what a game page cannot be
 * built without; pack headings are what makes it match the console. If the
 * budget runs out here, the site still works and the next run picks these up —
 * the query selects games with no rows in trophy_groups, so it is resumable by
 * construction exactly like the pass above.
 */
let packs = 0;
let packGames = 0;
while (Date.now() - started <= BUDGET_MS) {
  const games = await db.query(NEXT_GROUPS, [PAGE]);
  if (!games.length) break;

  for (const game of games) {
    if (Date.now() - started > BUDGET_MS) break;
    try {
      const n = await nameGroups(psn, game);
      if (n) {
        packGames++;
        packs += n;
      } else {
        // The endpoint is missing from this version of psn-api, so no game will
        // ever return groups and the loop would spin through every one of them
        // spending a PSN call each. Stop at the first empty answer.
        console.log('  PSN trophy groups unavailable — packs will show as "Pack 1".');
        packGames = -1;
        break;
      }
    } catch (err) {
      console.error(`  x groups for ${game.title}: ${err.message}`);
    }
  }
  if (packGames < 0) break;
}
if (packGames > 0) {
  console.log(`\nNamed ${packs} DLC packs across ${packGames} games.`);
}

const mins = Math.round((Date.now() - started) / 60000);
console.log(
  `\nNamed ${done} games (${trophies} trophies) in ${mins} minutes. ` +
    `${failed} failed, ${empty} have no names published by PSN.`,
);

const left = await db.one(PROGRESS);
report(left, 'After');
const groupsLeft = Number((await db.one(GROUP_PROGRESS))?.c ?? 0);
console.log(
  groupsLeft
    ? `After: ${groupsLeft.toLocaleString('en-GB')} games still have no group ids.`
    : 'After: every game with trophies has group ids. DLC packs are split.',
);

// How many more runs. Measured from THIS run's actual rate rather than a
// guess, so it gets more honest the longer the job goes on, and it counts
// only owned games because those are the ones that gate anything.
const ownedLeft = Number(left?.owned ?? 0);
if (ownedLeft > 0 && done > 0) {
  const perRun = Math.max(1, Math.round((done / Math.max(1, mins)) * (BUDGET_MS / 60000)));
  console.log(
    `\nAt this run's pace (~${perRun.toLocaleString('en-GB')} games per full run), ` +
      `roughly ${Math.ceil(ownedLeft / perRun)} more run${Math.ceil(ownedLeft / perRun) === 1 ? '' : 's'} ` +
      'to finish the games people own.',
  );
}
