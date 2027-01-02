import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

import { scoreGameTrophies } from '../shared/scoring.mjs';

/**
 * SWITCHING OFF A GAME RARITY CANNOT PRICE.
 *
 * Martin, 30 November, with a link to Stroke The Cat: *"found this game stroke
 * the car, its shovleware and needs the points fixing"*, and *"its click 500
 * times for a trophy its really easy"*.
 *
 * He was right. The game pays 1,151 points and 93% of its owners platinum it.
 *
 * THE CAUSE, which is not what it looks like. PSN denominates a DLC trophy's
 * earn rate against everyone who owns the BASE GAME, not against people who
 * own the DLC. So the 0.1% on *25 Kitten Strokes* does not mean "0.1% could do
 * it", it means "99.9% never bought the kitten pack". The figure measures
 * purchases, not difficulty, and no rarity rule can tell those apart.
 *
 * Worse, those same 0.1% trophies satisfy the "contains one trophy under 50%"
 * gate, which switches the floor on for all 71 trivial base trophies. Without
 * the DLC the whole game would score nothing.
 *
 * Measured exposure before building: ten games, ~5,000 points, four members,
 * worst hit 0.46% of one score. A renormalising rule was designed and rejected
 * on that - it would have touched every DLC trophy on the board. See
 * migration 044 and claude/shovelware-dlc-loophole.md.
 */

let DatabaseSync = null;
try {
  ({ DatabaseSync } = await import('node:sqlite'));
} catch {
  DatabaseSync = null;
}

/**
 * Stroke The Cat, exactly as the live database holds it: 74 trophies, a
 * platinum 93% of owners have, 70 bronzes around 95%, and three DLC bronzes at
 * 0.1%. Seven members here own it and four of them did the DLC.
 */
const strokeTheCat = () => {
  const t = [{ id: 0, type: 'platinum', rate: 93 }];
  for (let i = 1; i < 71; i++) t.push({ id: i, type: 'bronze', rate: 95.5 });
  for (let i = 71; i < 74; i++) t.push({ id: i, type: 'bronze', rate: 0.1 });
  return t;
};
const sevenOwners = (t) => ({
  started: 7,
  earned: new Map(t.map((x) => [x.id, x.rate < 1 ? 4 : 7])),
});

const total = (scored) => scored.reduce((n, t) => n + t.points, 0);

test('the fixture reproduces the live game exactly, or it is testing nothing', () => {
  /**
   * The anchor for everything below. If this number stops being 1,151 the
   * fixture has drifted from the game it is named after and the rest of this
   * file is measuring a game that does not exist.
   */
  const t = strokeTheCat();
  const scored = scoreGameTrophies(t, undefined, sevenOwners(t));

  const dlc = scored.filter((x) => x.rate < 1);
  assert.equal(total(scored), 1151, 'the live max_points for NPWR32669_00');
  assert.equal(total(dlc), 1080, 'three DLC bronzes');
  assert.equal(dlc[0].points, 360, 'each: 278 on the curve, times 1.29 for local rarity');
  assert.equal(total(scored) - total(dlc), 71, 'and 71 base trophies at the floor of 1');

  // 94% of a game from three trophies nobody bought. That is the bug in one line.
  assert.ok(total(dlc) / total(scored) > 0.93, 'the DLC carries almost the whole game');
});

test('a locked game pays nothing at all', () => {
  const t = strokeTheCat();
  const scored = scoreGameTrophies(t, undefined, sevenOwners(t), { locked: true });

  assert.equal(total(scored), 0);
  assert.ok(scored.every((x) => x.points === 0), 'every trophy, not just the DLC ones');
  assert.equal(scored.length, 74, 'and the trophies still exist, they are just worth nothing');
});

test('the DLC is the only reason the base game scores at all', () => {
  /**
   * The second half of the bug, and the reason locking recovers 1,151 rather
   * than the 1,080 the DLC holds directly.
   *
   * The base list's rarest trophy is 93%. Nothing in it is under 50%, so on
   * its own it would get NO floor and score zero - which is exactly what the
   * ~108 DLC-free games in the same series already do. The 0.1% DLC trophies
   * satisfy the gate for the whole game and switch the floor on for all 71.
   *
   * (This asserts the mechanism, not where the lock sits in the function. The
   * tests either side of it are what pin the placement down.)
   */
  const withDlc = strokeTheCat();
  const baseOnly = withDlc.filter((x) => x.rate > 50);

  assert.equal(total(scoreGameTrophies(baseOnly, undefined, null)), 0,
    'the base list alone is worth nothing, like its DLC-free siblings');

  const open = scoreGameTrophies(withDlc, undefined, null);
  assert.ok(open.filter((x) => x.rate > 50).every((x) => x.points === 1),
    'but add three 0.1% trophies and all 71 collect the floor');

  assert.equal(total(scoreGameTrophies(withDlc, undefined, null, { locked: true })), 0,
    'and the lock takes both halves away');
});

test('the lock beats the unrated fallback too', () => {
  /**
   * The second side door. A game PSN has published no rarity for at all gets
   * fallbackPoints() rather than zero, on the reasoning that "we do not know"
   * is not "worthless". A locked game is a mod saying we DO know.
   */
  const unrated = [
    { id: 1, type: 'platinum', rate: null },
    { id: 2, type: 'bronze', rate: null },
  ];
  assert.ok(total(scoreGameTrophies(unrated)) > 0, 'an unrated game normally holds value');
  assert.equal(total(scoreGameTrophies(unrated, undefined, null, { locked: true })), 0);
});

test('the lock beats the local multiplier', () => {
  // Ten owners and nobody finished is the 3x cap - the biggest number the
  // local layer can produce. It still has nothing to multiply.
  const t = strokeTheCat();
  const hyped = { started: 10, earned: new Map(t.map((x) => [x.id, 0])) };
  assert.ok(total(scoreGameTrophies(t, undefined, hyped)) > 1151, 'the multiplier does bite');
  assert.equal(total(scoreGameTrophies(t, undefined, hyped, { locked: true })), 0);
});

test('a locked game is priced, not unpriced', () => {
  /**
   * `estimated` sets games.estimated, which makes the scan re-check the game
   * every three days looking for rarity Sony has not published. A locked game
   * has rarity; we are overruling it. Flagging it estimated would spend PSN
   * calls forever on a game that pays nothing either way.
   */
  const scored = scoreGameTrophies(strokeTheCat(), undefined, null, { locked: true });
  assert.ok(!scored.some((x) => x.estimated), 'not estimated');
  assert.ok(scored.every((x) => x.locked), 'and marked so a caller can tell why it is zero');
});

/* ---- both jobs have to honour it, or the game flickers ---- */

test('the rescore and the settle both read the lock', async () => {
  /**
   * THE DRIFT THIS CATCHES. The settle runs at the end of every scan session;
   * the rescore runs nightly. If only one of them honoured the flag, a locked
   * game would come back to life the moment anybody who owns it ran /update
   * and go quiet again by morning - which is indistinguishable from the board
   * being broken, and far harder to diagnose than it is to prevent.
   */
  const rescore = await readFile(new URL('../jobs/rescore.mjs', import.meta.url), 'utf8');
  const settle = await readFile(new URL('../jobs/lib/settle.mjs', import.meta.url), 'utf8');

  for (const [name, src] of [['rescore', rescore], ['settle', settle]]) {
    const code = src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
    assert.match(code, /points_locked = 1/, `${name} reads the flag`);
    assert.match(code, /\{ locked: locked\.has\(row\.np_comm_id\), boost:/, `${name} passes it through`);
  }
});

test('max_points is derived, so nothing has to remember to zero it', async () => {
  // The lock sets trophies.points to 0 and games.max_points is their sum, so
  // the game falls out of completion by migration 003's existing rule rather
  // than by a second piece of code that could disagree with the first.
  const rescore = await readFile(new URL('../jobs/rescore.mjs', import.meta.url), 'utf8');
  assert.match(rescore, /UPDATE games SET max_points =/, 'still a derived column');
});

/* ---- the write path ---- */

test('the flag is written to every edition of a title', { skip: !DatabaseSync }, async () => {
  /**
   * Stroke The Cat ships as a PS4 list and a PS5 list, as does Stroke The
   * Hamster. Zeroing one while the other keeps paying is not a fix, it is a
   * confusing half of one - the same reason the unobtainable flag and the
   * rename both match on title.
   */
  const db = new DatabaseSync(':memory:');
  db.exec(`
    CREATE TABLE games (np_comm_id TEXT PRIMARY KEY, title TEXT, platform TEXT,
      max_points INTEGER, points_locked INTEGER NOT NULL DEFAULT 0,
      points_locked_by TEXT, points_locked_at INTEGER);
    INSERT INTO games (np_comm_id, title, platform, max_points) VALUES
      ('NPWR001', 'Stroke The Cat', 'PS4', 1151),
      ('NPWR002', 'Stroke The Cat', 'PS5', 461),
      ('NPWR003', 'Bloodborne', 'PS4', 90000);
  `);
  const env = {
    DB: {
      prepare: (sql) => ({
        bind: (...p) => ({
          all: async () => ({ results: db.prepare(sql).all(...p) }),
          first: async () => db.prepare(sql).get(...p) ?? null,
          run: async () => db.prepare(sql).run(...p),
        }),
      }),
      batch: async (stmts) => Promise.all(stmts.map((st) => st.run())),
    },
  };

  const mod = await import('../worker/src/db.mjs');
  const touched = await mod.setPointsLocked(env, 'Stroke The Cat', { on: true, by: '42' });

  assert.equal(touched.length, 2, 'both editions');
  const rows = db.prepare('SELECT np_comm_id, points_locked, points_locked_by FROM games').all();
  assert.deepEqual(
    rows.map((r) => [r.np_comm_id, r.points_locked]),
    [['NPWR001', 1], ['NPWR002', 1], ['NPWR003', 0]],
    'and Bloodborne is untouched',
  );
  assert.equal(rows[0].points_locked_by, '42', 'who did it is recorded');
  assert.ok(db.prepare('SELECT points_locked_at AS a FROM games').get().a > 0, 'and when');

  // Reversible, and the audit columns clear with it.
  await mod.setPointsLocked(env, 'Stroke The Cat', { on: false, by: '42' });
  const after = db.prepare("SELECT * FROM games WHERE np_comm_id = 'NPWR001'").get();
  assert.equal(after.points_locked, 0);
  assert.equal(after.points_locked_by, null);
});

test('one edition can be locked on its own', { skip: !DatabaseSync }, async () => {
  const db = new DatabaseSync(':memory:');
  db.exec(`
    CREATE TABLE games (np_comm_id TEXT PRIMARY KEY, title TEXT, platform TEXT,
      max_points INTEGER, points_locked INTEGER NOT NULL DEFAULT 0,
      points_locked_by TEXT, points_locked_at INTEGER);
    INSERT INTO games (np_comm_id, title, platform, max_points) VALUES
      ('NPWR001', 'Stroke The Cat', 'PS4', 1151),
      ('NPWR002', 'Stroke The Cat', 'PS5', 461);
  `);
  const env = {
    DB: {
      prepare: (sql) => ({
        bind: (...p) => ({
          all: async () => ({ results: db.prepare(sql).all(...p) }),
          first: async () => db.prepare(sql).get(...p) ?? null,
          run: async () => db.prepare(sql).run(...p),
        }),
      }),
      batch: async (stmts) => Promise.all(stmts.map((st) => st.run())),
    },
  };

  const mod = await import('../worker/src/db.mjs');
  const touched = await mod.setPointsLocked(env, 'Stroke The Cat', {
    on: true, by: '42', npCommId: 'NPWR002',
  });
  assert.equal(touched.length, 1);
  assert.deepEqual(
    db.prepare('SELECT points_locked AS l FROM games ORDER BY np_comm_id').all().map((r) => r.l),
    [0, 1],
    'only the PS5 list',
  );
});

/* ---- the command ---- */

test('the command exists, is guarded, and says nothing has moved yet', async () => {
  const src = await readFile(new URL('../worker/src/index.mjs', import.meta.url), 'utf8');
  const code = src.replace(/\/\*[\s\S]*?\*\//g, '');

  assert.match(code, /shovelware: opt\('shovelware'\)/, 'the option is wired to the dispatch');
  assert.match(code, /db\.setPointsLocked\(env, match\.title/, 'and reaches the writer');

  /**
   * NOT ALONGSIDE ANOTHER FLAG. A mod who passes two things and silently gets
   * one of them has been lied to - the rule parseClosingDate already enforces
   * for a bad date, and the rename for a note.
   */
  assert.match(code, /One thing at a time\. `shovelware:`/, 'refuses to be combined');

  /**
   * THE FLAG ALONE CHANGES NOTHING VISIBLE. Points are re-priced by the
   * rescore, so a reply that just said "done" would send a mod to look at a
   * page that still shows 1,151 and conclude the command is broken.
   */
  assert.match(code, /Nothing has moved yet/, 'the reply says a rescore is needed');

  // The seatbelt every migration-backed feature since 019 carries.
  assert.match(code, /044-shovelware-lock\.sql/, 'and names the migration if it is missing');
});

test('migration 044 adds the three columns', async () => {
  const sql = await readFile(
    new URL('../migrations/044-shovelware-lock.sql', import.meta.url), 'utf8',
  );
  for (const col of ['points_locked', 'points_locked_by', 'points_locked_at']) {
    assert.match(sql, new RegExp(`ADD COLUMN ${col}\\b`), col);
  }
  const schema = await readFile(new URL('../schema.sql', import.meta.url), 'utf8');
  assert.match(schema, /points_locked\s+INTEGER NOT NULL DEFAULT 0/, 'a fresh database gets it too');
});
