import test from 'node:test';
import assert from 'node:assert/strict';
import { hours, median, summarise } from '../jobs/playtime-board.mjs';

const who = (played, done, plat = done) => ({
  played: new Map(Object.entries(played)), done: new Set(done), plat: new Set(plat) });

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
  const rows = summarise([who({ A: 10, B: 5 }, ['NP1']), who({ A: 20 }, ['NP1']),
    who({ A: 30 }, ['NP1']), who({ A: 999 }, [])], links);
  assert.deepEqual(rows, [['NP1', 3, 20, 15, 30, 3, 20]]);
});

test('under three finishers saves a count and no hours', () => {
  const rows = summarise([who({ A: 96 }, ['NP1'])], new Map([['A', 'NP1']]));
  assert.deepEqual(rows, [['NP1', 1, null, null, null, 1, null]]);
});
