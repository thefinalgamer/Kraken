import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { autoPopped, blocked } from '../shared/autopop.mjs';
import { versionHours } from '../shared/times.mjs';
import { findAutoPops, REPORT_KEY } from '../jobs/lib/autopops.mjs';
import { PsnPrivateError } from '../jobs/lib/psn.mjs';

const MIN = 60_000;
const DAY = 1440 * MIN;
const list = (n, from, gap, first = 0) =>
  Array.from({ length: n }, (_, i) => ({ id: first + i, at: from + i * gap }));

test('a moved save is an auto pop', () => {
  assert.equal(autoPopped(list(78, 1000 * DAY, MIN / 2), [list(78, 0, DAY)]).size, 78);
});

test('somebody with one version is never caught, however fast they start', () => {
  assert.equal(autoPopped(list(15, 0, 1000), []).size, 0);
});

test('playing both properly is fine, and so is ten in an hour', () => {
  assert.equal(autoPopped(list(50, 1000 * DAY, DAY), [list(50, 0, DAY)]).size, 0);
  assert.equal(autoPopped(list(50, 1000 * DAY, 3 * MIN), [list(50, 0, DAY)]).size, 0);
});

test('carrying on after a moved save keeps the later trophies', () => {
  const ps5 = [...list(40, 100 * DAY, 2000), ...list(20, 130 * DAY, DAY, 40)];
  const popped = autoPopped(ps5, [list(40, 0, DAY)]);
  assert.equal(popped.size, 40);
  assert.ok(!popped.has(40));
});

test('the version played first is not caught by the one that came after', () => {
  assert.equal(autoPopped(list(12, 0, 1000), [list(50, 10 * DAY, DAY)]).size, 0);
});

test('every trophy is paid somewhere', () => {
  const ids = [0, 1, 2];
  const sizes = (v) => Object.fromEntries([...blocked(v)].map(([k, s]) => [k, [...s]]));
  // The usual one: played on PS4, popped on PS5.
  assert.deepEqual(sizes([{ id: '4', pays: true, earned: ids }, { id: '5', pays: true, earned: ids, popped: ids, at: 9 }]),
    { 4: [], 5: [0, 1, 2] });
  // Popped both ways round, different trophies each way, like Hitman 3.
  assert.deepEqual(sizes([{ id: '4', pays: true, earned: ids, popped: [0], at: 5 }, { id: '5', pays: true, earned: ids, popped: [1, 2], at: 9 }]),
    { 4: [0], 5: [1, 2] });
  // Popped on both: the first one pays.
  assert.deepEqual(sizes([{ id: '5', pays: true, earned: ids, popped: ids, at: 9 }, { id: '4', pays: true, earned: ids, popped: ids, at: 5 }]),
    { 5: [0, 1, 2], 4: [] });
  // The other version has no boost to give, or never had that trophy.
  assert.deepEqual(sizes([{ id: '4', pays: false, earned: ids }, { id: '5', pays: true, earned: ids, popped: ids, at: 9 }]), { 4: [], 5: [] });
  assert.deepEqual(sizes([{ id: '4', pays: true, earned: [0] }, { id: '5', pays: true, earned: ids, popped: ids, at: 9 }]), { 4: [], 5: [0] });
});

const game = (id, platform, trophy_count, time_hours, more = {}) =>
  ({ np_comm_id: id, title_search: 'g', platform, trophy_count, time_hours, time_typed: null, time_idle: 0, ...more });

test('a version with no usable time borrows, only on the same number of trophies', () => {
  const h = (...games) => Object.fromEntries([...versionHours(games)].map(([k, v]) => [k, v.hours]));
  assert.deepEqual(h(game('4', 'PS4', 78, 748, { time_typed: 190 }), game('5', 'PS5', 78, 0.2)), { 4: 190, 5: 190 });
  assert.deepEqual(h(game('4', 'PS4', 100, null), game('5', 'PS5', 100, 90)), { 4: 90, 5: 90 });
  assert.deepEqual(h(game('4', 'PS4', 12, 16), game('5', 'PS5', 47, 72)), { 4: 16, 5: 72 });
  // Quicker the second time round is not spoiled.
  assert.deepEqual(h(game('4', 'PS4', 77, 122), game('5', 'PS5', 77, 49)), { 4: 122, 5: 49 });
  // A mod's word is final, idle games stay out, and so does PS3.
  assert.deepEqual(h(game('4', 'PS4', 10, 100), game('5', 'PS5', 10, 1, { time_typed: 3 })), { 4: 100, 5: 3 });
  assert.deepEqual(h(game('4', 'PS4', 10, 100, { time_idle: 1 }), game('5', 'PS5', 10, 1)), { 4: 100, 5: 1 });
  assert.deepEqual(h(game('3', 'PS3', 10, null), game('5', 'PS5', 10, 100)), { 3: null, 5: 100 });
});

function board() {
  const sql = new DatabaseSync(':memory:');
  sql.exec(`
    CREATE TABLE games (np_comm_id TEXT PRIMARY KEY, title TEXT, title_search TEXT, platform TEXT, trophy_count INT,
      max_points INT, points_locked INT DEFAULT 0, boost INT, time_hours REAL, time_typed REAL, time_idle INT DEFAULT 0);
    CREATE TABLE trophies (np_comm_id TEXT, trophy_id INT, type TEXT, group_id TEXT, boost INT);
    CREATE TABLE member_games (psn_account_id TEXT, np_comm_id TEXT, earned_total INT, earned_ids TEXT);
    CREATE TABLE members (psn_account_id TEXT, psn_online_id TEXT, points INT, rank INT);
    INSERT INTO games VALUES ('P4','GTA','gta','PS4',20,5000,0,1900,190,NULL,0),('P5','GTA','gta','PS5',20,5000,0,0,0.2,NULL,0),
      ('X5','Solo','solo','PS5',20,500,0,200,25,NULL,0);
    INSERT INTO members VALUES ('pop','popper',10000,1),('legit','legit',9000,2),('solo','solo',8500,3),('shut','shut',10,4);`);
  const ids = JSON.stringify(Array.from({ length: 20 }, (_, i) => i));
  for (let i = 0; i < 20; i++) {
    sql.exec(`INSERT INTO trophies VALUES ('P4',${i},'bronze','default',95),('P5',${i},'bronze','default',0),('X5',${i},'bronze','default',10)`);
  }
  for (const [who, g] of [['pop', 'P4'], ['pop', 'P5'], ['legit', 'P4'], ['legit', 'P5'], ['solo', 'P5'], ['shut', 'P4'], ['shut', 'P5'], ['solo', 'X5']]) {
    sql.exec(`INSERT INTO member_games VALUES ('${who}','${g}',20,'${ids}')`);
  }
  const kv = new Map();
  return { sql, kv,
    query: async (q, p = []) => sql.prepare(q).all(...p).map((r) => ({ ...r })),
    run: async (q, p = []) => sql.prepare(q).run(...p),
    getState: async (k) => kv.get(k), setState: async (k, v) => kv.set(k, v) };
}

const psnFor = (asked) => ({ earnedForTitle: async (who, id) => {
  asked.push(`${who} ${id}`);
  if (who === 'shut') throw new PsnPrivateError(403);
  const at = (i) => (id === 'P5' ? 900 * DAY + i * (who === 'pop' ? 1000 : DAY) : i * DAY);
  return Array.from({ length: 20 }, (_, i) => ({ trophyId: i, earned: true, earnedDateTime: new Date(at(i)).toISOString() }));
} });

test('the job finds the auto pop, changes no scores, and never asks twice', async () => {
  const db = board();
  const asked = [];
  const quiet = { log() {} };
  assert.equal(await findAutoPops(db, async () => assert.fail('no login before the migration'), quiet), null);

  db.sql.exec(readFileSync(new URL('../migrations/050-auto-pops.sql', import.meta.url), 'utf8'));
  const first = await findAutoPops(db, async () => psnFor(asked), quiet);
  assert.deepEqual(first, { looked: 4, left: 0, failed: 2, found: 1 });
  assert.ok(!asked.some((a) => a.startsWith('solo')), 'one version is never looked at');
  assert.equal(asked.filter((a) => a.startsWith('shut')).length, 2, 'a shut profile costs nobody else anything');

  const report = db.kv.get(REPORT_KEY);
  assert.equal(report.pops.length, 1);
  assert.deepEqual({ who: report.pops[0].who, id: report.pops[0].id, will: report.pops[0].will, missed: report.pops[0].missed },
    { who: 'popper', id: 'P5', will: 0, missed: 1900 });
  const after = Object.fromEntries(report.board.map((p) => [p.who, p.after]));
  assert.deepEqual(after, { popper: 10000, legit: 10900, solo: 10400, shut: 1910 });
  assert.equal(report.board[0].who, 'legit');
  assert.equal(db.sql.prepare('SELECT SUM(points) n FROM members').get().n, 27510, 'no score moved');

  asked.length = 0;
  db.sql.exec("DELETE FROM member_games WHERE psn_account_id = 'shut'");
  const again = await findAutoPops(db, async () => assert.fail('nothing left to ask'), quiet);
  assert.equal(again.looked, 0);
  db.sql.exec("UPDATE member_games SET earned_total = 21 WHERE psn_account_id = 'legit' AND np_comm_id = 'P5'");
  assert.equal((await findAutoPops(db, async () => psnFor(asked), quiet)).looked, 1, 'a new trophy means another look');
});

test('it stops on time and carries on later', async () => {
  const db = board();
  db.sql.exec(readFileSync(new URL('../migrations/050-auto-pops.sql', import.meta.url), 'utf8'));
  const r = await findAutoPops(db, async () => psnFor([]), { deadline: 0, log() {} });
  assert.equal(r.looked, 0);
  assert.equal(r.left, 6);
});
