import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

/**
 * The nightly rarity sweep.
 *
 * PRIMAL AND CHEZ, 7 NOVEMBER. A new game looks over-rewarded for weeks and
 * then its points collapse all at once. Primal: *"is there a way to shorten
 * this check?"*. MRTheChez lost 4,928 points across one day and asked why.
 *
 * The cause is cadence rather than accuracy. Worldwide rarity is only re-read
 * when a member who owns the game is scanned AND the game's own 30-to-40 day
 * TTL has expired, so a month of drift is delivered in one lump to whoever
 * runs /update next. The lump IS the cycle length.
 *
 * These read the job and its workflow as text, the same way
 * test/dlc-growth.test.mjs reads scan.mjs, because the job runs on import.
 */
const job = await readFile(new URL('../jobs/rarity-sweep.mjs', import.meta.url), 'utf8');
const yml = await readFile(new URL('../.github/workflows/rarity.yml', import.meta.url), 'utf8');
const nightly = await readFile(new URL('../.github/workflows/nightly.yml', import.meta.url), 'utf8');
const fallback = await readFile(new URL('../.github/workflows/fallback.yml', import.meta.url), 'utf8');

/** Comments stripped, so a guard cannot pass on its own explanation. */
const code = job.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '');

test('the sweep never prices anything', () => {
  /**
   * THE ONE RULE THIS JOB MUST NOT BREAK. A trophy's value depends on what the
   * whole server has earned, which is why scan.mjs writes trophies.points on
   * INSERT only and never ON CONFLICT, and why local rarity lives in the
   * rescore. A job that looks at one game at a time cannot see the server, so
   * it writes rarity and lets 03:00 do the pricing.
   */
  assert.doesNotMatch(code, /SET[\s\S]{0,60}\bpoints\b/, 'it never writes trophies.points');
  assert.doesNotMatch(code, /max_points/, 'nor games.max_points, which the rescore derives');
  assert.doesNotMatch(code, /trophy_count/, 'nor trophy_count, likewise derived');
  assert.doesNotMatch(code, /INSERT INTO trophies/, 'and it never inserts an unpriced trophy');
});

test('only trophies we already hold are updated', () => {
  /**
   * A game that gained DLC belongs to the `grown` path in scan.mjs, which has
   * a member and can price what it inserts. Here, the IN() clause does the
   * filtering for free: a trophy PSN knows about and we do not matches nothing.
   */
  assert.match(code, /UPDATE trophies/, 'it updates');
  assert.match(
    code,
    /WHERE np_comm_id = \?\s*\n\s*AND trophy_id IN \(/,
    'and scopes every write to known trophies of one game',
  );
});

test('a failing game cannot starve the queue behind it', () => {
  /**
   * The fallback job's fairness note, applied to games instead of members. The
   * queue is ordered oldest-first, so a game that errors every run and keeps
   * its old timestamp stays the oldest forever: it is picked first every
   * night, fails again, and everything behind it never gets looked at. Being
   * TRIED is enough to lose your turn.
   */
  assert.match(code, /ORDER BY refreshed_at ASC/, 'oldest first');
  assert.match(
    code,
    /catch \(err\)[\s\S]{0,200}stamp\(game\.np_comm_id\)/,
    'and a failure still stamps the game',
  );
  assert.match(
    code,
    /if \(!rates\.length\)[\s\S]{0,200}stamp\(game\.np_comm_id\)/,
    'as does a response that carried no rates at all',
  );
});

test('locked games are not swept', () => {
  /**
   * The rescore zeroes a points_locked game whatever its rarity says, so
   * re-reading it spends a PSN call to change nothing. There are 119 of them,
   * which at this budget is most of an hour.
   */
  assert.match(code, /COALESCE\(points_locked, 0\) = 0/, 'shovelware is skipped outright');
  assert.match(code, /local_started > 0/, 'and so is anything nobody here owns');
});

test('both budgets stop the job, and leftovers keep their place', () => {
  /**
   * Belt and braces. The rate limiter makes calls the real constraint, but a
   * wall-clock stop is what guarantees the sweep is not still holding the PSN
   * lane when something else wants it.
   */
  assert.match(code, /Date\.now\(\) - started > BUDGET_MS/, 'it stops on time');
  assert.match(code, /psn\.requestCount >= CALL_BUDGET/, 'and on calls');
  assert.match(
    code,
    /LIMIT \?[\s\S]{0,60}\[CALL_BUDGET\]/,
    'and never queues more than it could possibly do',
  );
});

test('the sweep finishes before the rescore that prices it', () => {
  /**
   * THE WHOLE POINT OF THE TIMING. The rescore is what turns rarity into
   * points. A sweep finishing after it would sit on a night's work for a full
   * day, which is the staleness this job exists to remove.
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
