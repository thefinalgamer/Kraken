import test from 'node:test';
import assert from 'node:assert/strict';
import { autoPopped } from '../shared/autopop.mjs';
import { autoPopTest, TEST_KEY } from '../jobs/lib/autopop-test.mjs';

const MIN = 60_000;
const DAY = 1440 * MIN;
const list = (n, from, gap, first = 0) =>
  Array.from({ length: n }, (_, i) => ({ id: first + i, at: from + i * gap }));

test('a moved save is an auto pop', () => {
  assert.equal(autoPopped(list(78, 1000 * DAY, MIN / 2), list(78, 0, DAY)).size, 78);
});

test('a PS5 only player is never caught, however fast they start', () => {
  assert.equal(autoPopped(list(15, 0, MIN), []).size, 0);
});

test('playing both properly is fine', () => {
  assert.equal(autoPopped(list(50, 1000 * DAY, DAY), list(50, 0, DAY)).size, 0);
});

test('carrying on after a moved save keeps the later trophies', () => {
  const ps5 = [...list(40, 100 * DAY, MIN), ...list(20, 130 * DAY, DAY, 40)];
  const popped = autoPopped(ps5, list(40, 0, DAY));
  assert.equal(popped.size, 40);
  assert.ok(!popped.has(40));
});

test('the version played first is not caught by the one that came after', () => {
  assert.equal(autoPopped(list(12, 0, MIN), list(50, 10 * DAY, DAY)).size, 0);
});

test('the test reads one member, once, and only games with a boost on two versions', async () => {
  const kv = new Map();
  const db = {
    getState: async (k) => kv.get(k) ?? null,
    setState: async (k, v) => kv.set(k, v),
    query: async () => [
      { id: 'A4', title: 'A', search: 'a', platform: 'PS4', boost: 1900 },
      { id: 'A5', title: 'A', search: 'a', platform: 'PS5', boost: 0 },
      { id: 'B4', title: 'B', search: 'b', platform: 'PS4', boost: 0 },
      { id: 'B5', title: 'B', search: 'b', platform: 'PS5', boost: 0 },
      { id: 'C5', title: 'C', search: 'c', platform: 'PS5', boost: 500 },
    ],
  };
  const asked = [];
  const psn = { earnedForTitle: async (_, id) => {
    asked.push(id);
    const at = id === 'A4' ? (i) => i * DAY : (i) => 900 * DAY + i * MIN;
    return Array.from({ length: 20 }, (_, i) => ({ trophyId: i, earned: true, earnedDateTime: new Date(at(i)).toISOString() }));
  } };
  assert.equal(await autoPopTest(db, psn, { psn_online_id: 'somebody', psn_account_id: '2' }), null);
  assert.deepEqual(await autoPopTest(db, psn, { psn_online_id: 'th3finalgamer--', psn_account_id: '1' }), { lists: 2, missed: 0 });
  assert.deepEqual(asked, ['A4', 'A5']);
  const saved = kv.get(TEST_KEY).lists;
  assert.equal(saved[0].popped.length, 0);
  assert.equal(saved[1].popped.length, 20);
  assert.equal(await autoPopTest(db, psn, { psn_online_id: 'th3finalgamer--', psn_account_id: '1' }), null);
});
