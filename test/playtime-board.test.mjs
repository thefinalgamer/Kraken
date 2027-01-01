import test from 'node:test';
import assert from 'node:assert/strict';
import { finish, hours, median, summarise, STOPPED_WITHIN } from '../jobs/playtime-board.mjs';

const DAY = 86_400_000;
const T = 1_790_000_000_000;
/** played: { titleId: hours }, stopped the minute they finished unless told otherwise. */
const who = (played, f = {}, after = 60_000) => ({
  played: new Map(Object.entries(played).map(([t, h]) => [t, { h, last: T + after }])),
  finished: new Map([['NP1', { main: true, full: true, last: T, ...f }]]) });
const A = new Map([['A', 'NP1']]);

test('playtime durations read as hours', () => {
  assert.equal(hours('PT97H30M'), 97.5);
  assert.equal(hours('P1DT2H'), 26);
  assert.equal(hours('PT0S'), 0);
  assert.equal(hours(undefined), 0);
});

test('one console left on does not move the middle', () => {
  assert.equal(median([97.5, 19.2, 22.8]), 22.8);
  assert.equal(median([1, 3]), 2);
});

test('copies sharing a trophy list are added, and only finishers count', () => {
  const links = new Map([['A', 'NP1'], ['B', 'NP1']]);
  const rows = summarise([who({ A: 10, B: 5 }), who({ A: 20 }), who({ A: 30 }),
    who({ A: 999 }, { main: false, full: false })], links);
  assert.deepEqual(rows, [['NP1', 3, 20, 15, 30, 3, 20, 15, 30, 0, 0, null, null]]);
});

test('two finishers start a game off on the lower time', () => {
  assert.deepEqual(summarise([who({ A: 90 }), who({ A: 100 })], A),
    [['NP1', 2, 90, 90, 100, 2, 90, 90, 100, 0, 0, null, null]]);
});

test('one finisher saves a count and no hours', () => {
  assert.deepEqual(summarise([who({ A: 96 })], A),
    [['NP1', 1, null, null, null, 1, null, null, null, 0, 0, null, null]]);
});

test('whoever kept playing after the last trophy is left out', () => {
  const rows = summarise([who({ A: 10 }), who({ A: 20 }), who({ A: 30 }),
    who({ A: 500 }, {}, 90 * DAY), who({ A: 2 }, {}, -90 * DAY), who({ A: 400 }, { last: null }),
    who({ A: 600 }, {}, STOPPED_WITHIN + 1)], A);
  assert.deepEqual(rows, [['NP1', 3, 20, 10, 30, 3, 20, 10, 30, 3, 1, 400, 400]]);
});

test('nobody stopped: the shortest is kept as a rough time', () => {
  const rows = summarise([who({ A: 1400 }, {}, 90 * DAY), who({ A: 996 }, {}, 90 * DAY),
    who({ A: 2 }, {}, -90 * DAY)], A);
  assert.deepEqual(rows, [['NP1', 0, null, null, null, 0, null, null, null, 3, 0, 996, 996]],
    'the 2 hours are on a copy we could not match, so they do not count');
});

test('main game and 100% are timed on different people', () => {
  const main = { full: false };
  const all = { main: false };
  const rows = summarise([who({ A: 60 }, main), who({ A: 62 }, main), who({ A: 64 }, main),
    who({ A: 80 }, all), who({ A: 83 }, all), who({ A: 90 }, all)], A);
  assert.deepEqual(rows, [['NP1', 3, 62, 60, 64, 3, 83, 80, 90, 0, 0, null, null]]);
});

test('finish: platinum, no platinum, and DLC', () => {
  const dlc = { total: 5, ids: new Set([3, 4]) }; // 0, 1, 2 are the main game
  const row = (progress, plat, ids) => finish({ progress, plat, ids: JSON.stringify(ids), last: T }, dlc);
  assert.deepEqual(row(60, 1, [0, 1, 2]), { main: true, full: false, last: T });
  assert.deepEqual(row(60, 0, [0, 1, 2]), { main: true, full: false, last: T }, 'no platinum');
  assert.deepEqual(row(40, 0, [0, 1]), { main: false, full: false, last: T });
  assert.deepEqual(row(80, 1, [0, 1, 2, 3]), { main: false, full: false, last: T }, 'started the DLC');
  assert.deepEqual(row(100, 1, [0, 1, 2, 3, 4]), { main: false, full: true, last: T });
  assert.deepEqual(finish({ progress: 100, plat: 0, ids: null, last: T }), { main: true, full: true, last: T });
  assert.deepEqual(finish({ progress: 60, plat: 0, ids: null }), { main: false, full: false, last: null });
});
