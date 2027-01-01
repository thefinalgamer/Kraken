import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

/**
 * PSN's trophy-set suffix, and why the game index was full of it.
 *
 * LEON, 1 JANUARY: *"WipEout HD Trophies > WipEout HD"* and *"GTA IV > Grand
 * Theft Auto IV"*. He reported two. There were 1,094.
 *
 * PSN returns the name of the TROPHY LIST rather than the name of the game:
 * "Battlefield 4 Trophies", "Fallout Shelter Trophy Set", "Foreclosed base
 * game trophy set", "CATHERINE Trophy". We printed it verbatim on every game
 * page and fed it to search, so searching "battlefield 4" had to compete with
 * a title that did not match what anyone would type.
 *
 * Fixed at ingestion rather than in the database. A database fix needs
 * `title_locked` to survive the next scan, and the lock also pins the artwork
 * (see test/rename.test.mjs) -- locking 1,094 games would have traded a naming
 * bug for a worse art bug.
 *
 * jobs/scan.mjs runs on import, so the function is lifted out of the source
 * the same way the SQL assertions in test/rename.test.mjs read the statements:
 * a test against a retyped copy passes forever while the real one drifts.
 */
const src = readFileSync(
  fileURLToPath(new URL('../jobs/scan.mjs', import.meta.url)),
  'utf8',
);
const block = src
  .slice(src.indexOf('const KEEPS_ITS_TROPHY'), src.indexOf('const cleanTitle ='))
  .replace('export function', 'function');
const stripTrophySuffix = new Function(`${block}; return stripTrophySuffix;`)();

test('it strips the suffix PSN actually sends', () => {
  const cases = [
    ['WipEout\u00ae HD Trophies', 'WipEout\u00ae HD'],
    ['Battlefield 4\u2122 Trophies', 'Battlefield 4\u2122'],
    ['Fallout Shelter Trophy Set', 'Fallout Shelter'],
    ['CATHERINE Trophy', 'CATHERINE'],
    ['SSX TROPHY SET', 'SSX'],          // upper case
    ['flOw trophy set', 'flOw'],        // lower case
    ['Gun Bro trophies', 'Gun Bro'],
    ['Foreclosed base game trophy set', 'Foreclosed'],
    ['Rusty Spout All Trophies.', 'Rusty Spout'],
  ];
  for (const [from, want] of cases) assert.equal(stripTrophySuffix(from), want, from);
});

test('a real word ending in "all" is not eaten', () => {
  /**
   * THE BUG THAT GOT THROUGH THE FIRST DRAFT. The optional "all " was allowed
   * to start anywhere, so it matched the tail of the preceding word:
   * "Firewall Trophy Set" became "Firew" and "Horror Pinball Trophy Set"
   * became "Horror Pinb". Caught by running the function over all 1,105 real
   * rows rather than over the handful of examples it was written from.
   */
  assert.equal(stripTrophySuffix('Firewall Trophy Set'), 'Firewall');
  assert.equal(stripTrophySuffix('Horror Pinball Trophy Set'), 'Horror Pinball');
  assert.equal(stripTrophySuffix('Backyard Baseball \u201997 Trophies'), 'Backyard Baseball \u201997');
  assert.equal(stripTrophySuffix('Pure Football Trophies'), 'Pure Football');
});

test('a dangling separator goes with it', () => {
  assert.equal(stripTrophySuffix('Duskfade - Trophy Set'), 'Duskfade');
  assert.equal(stripTrophySuffix('Interaction Isn\u2019t Explicit\u3002- Trophy Set'), 'Interaction Isn\u2019t Explicit\u3002');
  assert.equal(stripTrophySuffix('Co-omets Trophy Set'), 'Co-omets', 'but not a hyphen inside the name');
});

test('a game genuinely called "... Trophy" keeps its name', () => {
  /**
   * "Big Buck Hunter: Ultimate Trophy" is the real title. PSN helpfully lists
   * it as "...Ultimate Trophy Trophies", so stripping the PLURAL gets it right
   * and stripping the SINGULAR would not. That asymmetry is why the two are
   * separate rules and the singular carries an exclusion list.
   */
  assert.equal(
    stripTrophySuffix('Big Buck Hunter: Ultimate Trophy'),
    'Big Buck Hunter: Ultimate Trophy',
  );
  assert.equal(
    stripTrophySuffix('Big Buck Hunter: Ultimate Trophy Trophies'),
    'Big Buck Hunter: Ultimate Trophy',
  );
});

test('the word on its own, or at the front, is left alone', () => {
  for (const t of [
    'Trophies',
    'Trophy',
    'Trophies of Nexoria',
    'Trophies for Vegas Party',
    'Trophy Hunter 2003',
    'Bubsy: Paws on Fire, Trophies on Display',
  ]) assert.equal(stripTrophySuffix(t), t, t);
});

test('it only ever truncates', () => {
  /**
   * The invariant that makes this safe to run across the whole table: the
   * result is always a prefix of the input. It can shorten a title, never
   * rewrite one. Verified against all 1,105 affected rows before the one-off
   * cleanup ran; 0 exceptions.
   */
  for (const t of [
    'Battlefield 4\u2122 Trophies',
    'Firewall Trophy Set',
    'Duskfade - Trophy Set',
    'SSX TROPHY SET',
    'Trophies of Nexoria',
  ]) {
    const out = stripTrophySuffix(t);
    assert.ok(t.toLowerCase().startsWith(out.toLowerCase()), `${t} -> ${out} is a prefix`);
  }
});

test('rubbish in does not throw', () => {
  assert.equal(stripTrophySuffix(''), '');
  assert.equal(stripTrophySuffix(null), '');
  assert.equal(stripTrophySuffix(undefined), '');
  assert.equal(stripTrophySuffix('   '), '');
});

test('cleanTitle runs titles through it', () => {
  /**
   * The strip is useless if it is not wired into the one function every title
   * written by a scan passes through.
   */
  assert.match(src, /const cleanTitle =\s*\n?\s*\(s\) =>\s*\n?\s*stripTrophySuffix\(/,
    'cleanTitle applies the strip');
  assert.match(src, /titleOrId = \(title\) =>\s*\n?\s*cleanTitle\(title\?\.trophyTitleName\)/,
    'and titleOrId still goes through cleanTitle');
});
