import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

import { ratesFrom, countMoved } from '../jobs/lib/rarity.mjs';
import {
  userTrophies,
  titleTrophies,
  TITLE_THIN_FIELDS,
  USER_THIN_FIELDS,
  fieldsFromInstalledPsnApi,
} from './fixtures/psn-trophies.mjs';

/**
 * The nightly rarity sweep.
 *
 * PRIMAL AND CHEZ, 7 NOVEMBER. A new game looks over-rewarded for weeks and
 * then its points collapse all at once. MRTheChez lost 4,928 points in a day
 * and asked why. The cause is cadence, not accuracy: a month of drift arrives
 * in one lump because the catalogue only comes round every 30 to 40 days.
 *
 * WHY THIS FILE WAS REWRITTEN. Its first version had seven tests. All seven
 * passed. All seven read the job's SOURCE as a string and matched regexes
 * against it, so they proved the file contained the right words and could not
 * execute a single line. The line that mattered asked the title-scoped
 * endpoint for worldwide rarity, which that endpoint does not carry. The job
 * swept 0 games on its only run, burned 1,651 PSN calls, and reported success.
 *
 * A test that only reads the code can only confirm what the author already
 * believed. The first group below RUNS the real parsing against real response
 * shapes. The rest keep text checks for the things that genuinely are text,
 * like cron lines and concurrency groups.
 */

const job = await readFile(new URL('../jobs/rarity-sweep.mjs', import.meta.url), 'utf8');
const rescore = await readFile(new URL('../jobs/rescore.mjs', import.meta.url), 'utf8');
const yml = await readFile(new URL('../.github/workflows/rarity.yml', import.meta.url), 'utf8');
const nightly = await readFile(new URL('../.github/workflows/nightly.yml', import.meta.url), 'utf8');
const fallback = await readFile(new URL('../.github/workflows/fallback.yml', import.meta.url), 'utf8');

/** Comments stripped, so a guard cannot pass on its own explanation. */
const code = job.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '');

/* ------------------------------------------------------------------ *
 * The bug that got through. These execute.
 * ------------------------------------------------------------------ */

test('a title-scoped response yields no rarity at all', () => {
  /**
   * THIS IS THE TEST THAT WAS MISSING. The old job filtered a getTitleTrophies
   * response for trophyEarnedRate. That field is not in that response, so the
   * filter removed everything, every game was counted empty, stamped and
   * skipped -- silently, because nothing errored.
   *
   * Point this job back at the title endpoint and this fails.
   */
  assert.ok(titleTrophies().length > 0, 'the response is not simply empty');
  assert.deepEqual(ratesFrom(titleTrophies()), [], 'yet it carries no rates');
});

test('a user-scoped response yields a rate for every trophy', () => {
  const rates = ratesFrom(userTrophies());
  assert.equal(rates.length, 4, 'all four trophies carry a rate');
  assert.deepEqual(rates.map((r) => r.id), [0, 1, 2, 3]);
  assert.deepEqual(rates.map((r) => r.rate), [48.6, 21.4, 6.9, 4.2]);
});

test('rates arrive as strings and are stored as numbers', () => {
  /**
   * psn-api types trophyEarnedRate as `string`, because Sony sends "12.3".
   * trophies.earned_rate is numeric. Skip the conversion and every rate looks
   * changed on every run, which makes the one number this job exists to
   * produce -- how many actually moved -- meaningless.
   */
  const raw = userTrophies();
  assert.equal(typeof raw[0].trophyEarnedRate, 'string', 'the fixture is honest about the type');
  for (const r of ratesFrom(raw)) assert.equal(typeof r.rate, 'number');

  const stored = new Map([[0, 48.6], [1, 21.4], [2, 6.9], [3, 4.2]]);
  assert.equal(countMoved(ratesFrom(raw), stored), 0, 'identical rates are not movement');
});

test('movement is counted only for trophies we already hold', () => {
  const rates = ratesFrom(userTrophies());
  const stored = new Map([[0, 48.6], [1, 19.8]]); // we hold two; one has drifted
  assert.equal(countMoved(rates, stored), 1, 'DLC we do not hold is not movement');
});

test('a malformed response cannot poison the write', () => {
  const junk = [
    { trophyId: 0, trophyEarnedRate: 'n/a' },
    { trophyId: 'x', trophyEarnedRate: '5.0' },
    { trophyId: 2, trophyEarnedRate: null },
    { trophyId: 3 },
    null,
  ];
  assert.deepEqual(ratesFrom(junk), [], 'nothing unparseable reaches the UPDATE');
  assert.deepEqual(ratesFrom(undefined), [], 'nor does a missing response throw');
});

test('the fixture still matches the installed psn-api', () => {
  /**
   * The fixtures are hand-copied from psn-api's type definitions, and a
   * hand-copied shape is exactly what went wrong last time. So check the copy
   * against the real thing. CI runs `npm ci` before `npm test`, so the typings
   * are always present there; a machine without node_modules skips rather than
   * failing for the wrong reason.
   */
  const real = fieldsFromInstalledPsnApi();
  if (!real) {
    console.log('  (psn-api typings not installed - shape comparison skipped)');
    return;
  }
  assert.deepEqual([...real.title].sort(), [...TITLE_THIN_FIELDS].sort(),
    'TitleThinTrophy still has the fields the fixture claims');
  assert.deepEqual([...real.user].sort(), [...USER_THIN_FIELDS].sort(),
    'UserThinTrophy still has the fields the fixture claims');
  assert.ok(!real.title.includes('trophyEarnedRate'),
    'and rarity is still absent from the title-scoped response');
  assert.ok(real.user.includes('trophyEarnedRate'),
    'and still present on the user-scoped one');
});

/* ------------------------------------------------------------------ *
 * The job's wiring.
 * ------------------------------------------------------------------ */

test('the sweep asks the endpoint that carries rarity', () => {
  assert.match(code, /psn\.earnedForTitle\(/, 'it calls the user-scoped endpoint');
  assert.doesNotMatch(code, /psn\.titleTrophies\(/, 'and never the title-scoped one');
});

test('the queue carries an owner for every game', () => {
  /**
   * earnedForTitle is scoped to a member, so the queue has to supply one. It
   * cannot take local_started as proof that an owner exists: that counter was
   * wrong on 1,777 games, and because nobody owned those games nothing ever
   * scanned them, so they were also the stalest rows in the table and sat
   * permanently at the head of an oldest-first queue. 1,594 of the first 1,800.
   */
  assert.match(code, /FROM member_games/, 'it joins member_games');
  assert.match(code, /earned_total/, "using the rescore's definition of an owner");
  assert.match(code, /ROW_NUMBER\(\) OVER/, 'and takes more than one, to fall back on');
});

test('a private or hidden owner costs an owner, not the game', () => {
  assert.match(code, /PsnPrivateError/, 'it knows the error');
  assert.match(code, /PsnPrivateError\)\s*continue/, 'and tries the next owner rather than giving up');
});

test('a game that was never read is not marked fresh', () => {
  /**
   * THE FAULT THAT HID THE OTHER TWO. The first run stamped refreshed_at on
   * all 1,651 games it read nothing from, so owned games over 30 days stale
   * appeared to fall while actually rising. Being tried still has to cost a
   * turn -- otherwise a broken game stays oldest forever and starves the queue
   * behind it -- but it must not claim freshness.
   */
  assert.match(code, /function markTried/, 'tried and read are different writes');
  assert.match(code, /function markRead/);
  const tried = /function markTried[\s\S]*?\n}/.exec(code)[0];
  assert.doesNotMatch(tried, /refreshed_at/, 'a failed read never touches refreshed_at');
  assert.match(tried, /rarity_tried_at/, 'it records the attempt separately');
});

test('the queue orders by the later of read and tried', () => {
  assert.match(code, /MAX\(g\.refreshed_at, COALESCE\(g\.rarity_tried_at, 0\)\)/,
    'so a failing game loses its turn without being called fresh');
});

test('the sweep never prices anything', () => {
  /**
   * THE ONE RULE THIS JOB MUST NOT BREAK. A trophy's value depends on what the
   * whole server has earned, which is why scan.mjs writes trophies.points on
   * INSERT only and never ON CONFLICT. A job that looks at one game at a time
   * cannot see the server, so it writes rarity and lets 03:00 do the pricing.
   */
  assert.doesNotMatch(code, /SET[\s\S]{0,60}\bpoints\b/, 'it never writes trophies.points');
  assert.doesNotMatch(code, /max_points/, 'nor games.max_points, which the rescore derives');
  assert.doesNotMatch(code, /trophy_count/, 'nor trophy_count, likewise derived');
  assert.doesNotMatch(code, /INSERT INTO trophies/, 'and it never inserts an unpriced trophy');
});

test('it ignores the stand-in owner\u2019s own progress', () => {
  /**
   * The response carries `earned` and `earnedDateTime` for whichever member
   * the call went through. That member was picked by a query, did not ask to
   * be scanned, and member_games belongs to scan.mjs.
   */
  assert.doesNotMatch(code, /UPDATE member_games/, 'it never writes member_games');
  assert.doesNotMatch(code, /earnedDateTime/, 'and never reads the owner\u2019s dates');
});

test('only trophies we already hold are updated', () => {
  assert.match(code, /AND trophy_id IN \(/, 'the UPDATE is bounded by what we hold');
});

test('locked games are not swept', () => {
  assert.match(code, /points_locked/, 'the rescore zeroes them whatever rarity says');
});

/* ------------------------------------------------------------------ *
 * Budgets and scheduling.
 * ------------------------------------------------------------------ */

test('the time budget is enforced inside the rate limiter', () => {
  /**
   * Checking the clock only between games let the first run overrun by ten
   * minutes: the limiter's sleep happens INSIDE the PSN call, so the loop
   * checks, decides it has time, then blocks for a quarter of an hour.
   */
  assert.match(code, /limiter\.deadlineAt\s*=/, 'the sweep hands the limiter its deadline');
  assert.match(code, /PsnBudgetError/, 'and stops cleanly when a wait would cross it');
});

test('both budgets stop the job, and leftovers keep their place', () => {
  assert.match(code, /psn\.requestCount >= CALL_BUDGET/, 'calls are capped');
  assert.match(code, /Date\.now\(\) > deadline/, 'and so is wall-clock time');
  assert.match(job, /still the oldest, so they go first tomorrow/, 'the rest are not lost');
});

test('the sweep finishes before the rescore that prices it', () => {
  /**
   * THE WHOLE POINT OF THE TIMING. The rescore is what turns rarity into
   * points. A sweep finishing after it sits on a night's work for a full day,
   * which is the staleness this job exists to remove.
   */
  assert.match(nightly, /cron: '0 3 \* \* \*'/, 'the rescore still runs at 03:00');
  const start = yml.match(/cron: '(\d+) (\d+) \* \* \*'/);
  assert.ok(start, 'the sweep has a daily cron');
  const startMins = Number(start[2]) * 60 + Number(start[1]);
  const budget = Number(yml.match(/SWEEP_BUDGET_MINUTES: (\d+)/)[1]);
  assert.ok(
    startMins + budget < 3 * 60,
    `sweep ends at ${startMins + budget} min past midnight, rescore is at 180`,
  );
});

test('the sweep cannot overrun Sony\u2019s budget alongside the fallback', () => {
  /**
   * 200 fast + 450 first + 150 fallback = 800 of the roughly 840 the original
   * bot sustained for years. There is no fourth slice. This job borrows the
   * fallback's 150, and sharing the concurrency group is what makes that
   * actually true: on the schedule they never meet, but a manual dispatch of
   * both would otherwise put the board at 950.
   */
  assert.match(fallback, /PSN_RATE_LIMIT: 150/, 'the fallback owns 150');
  assert.match(yml, /PSN_RATE_LIMIT: 150/, 'the sweep borrows the same 150');
  const group = yml.match(/group: (\S+)/);
  const fallbackGroup = fallback.match(/group: (\S+)/);
  assert.equal(
    group[1],
    fallbackGroup[1],
    'and they share a concurrency group so they can never both hold it',
  );
});

/* ------------------------------------------------------------------ *
 * The counter the queue depends on.
 * ------------------------------------------------------------------ */

test('the rescore zeroes games that lost their last owner', () => {
  /**
   * writeLocalCounts only wrote games present in the `started` map, and that
   * map can only ever contain games somebody still owns -- so a game falling
   * to zero kept its old count forever. 1,777 games claimed owners they did
   * not have, and they were precisely the ones clogging the sweep's queue.
   */
  assert.match(rescore, /UPDATE games SET local_started = 0/, 'it writes the zero');
  assert.match(rescore, /NOT EXISTS \(SELECT 1 FROM member_games/, 'for games with no owner left');
  assert.match(rescore, /COALESCE\(mg\.earned_total, 0\) > 0/,
    'using the same definition of an owner as the count itself');
});
