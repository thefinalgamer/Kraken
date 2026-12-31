import test from 'node:test';
import assert from 'node:assert/strict';
import { matchNames, MATCH_NAMES_JS } from '../functions/_lib/names.js';

/** The real board, in order, because made up names do not have these problems. */
const BOARD = [
  'rayjenjoeryry_jr', 'coregamer1998', 'RobThanatos', 'Brucemaan', 'Nurse_Feel_Good', 'klyptik_17',
  'N7_Maxxi', 'SC0TSMENN', 'xX_AcE_Xx5500', 'Mophie13', 'Schmitt_Wylde', 'PrimalxFear', 'JFL__Leon',
  'MRTheChez', 'Krazyfool_', 'th3finalgamer--', 'SnoIib', 'PnAs', 'YT-WilkoX', 'Pingu-Dan', 'I-ICYY-I',
  'll-Paxxsive-ll', 'Askeladd_PS', 'RabbitSquared',
];
const first = (typed, near = true) => matchNames(typed, BOARD, near)[0];

test('underscores, dashes and capitals do not have to be right', () => {
  for (const typed of ['jfl_leon', 'JFL Leon', 'jflleon', 'leon', 'JFL__Leon']) {
    assert.equal(first(typed), 'JFL__Leon', typed);
  }
  assert.equal(first('th3finalgamer'), 'th3finalgamer--');
  assert.equal(first('ytwilko'), 'YT-WilkoX');
});

test('letters and digits that look the same are the same', () => {
  assert.equal(first('scotsmenn'), 'SC0TSMENN');
  assert.equal(first('snolib'), 'SnoIib');
  assert.equal(first('iicyyi'), 'I-ICYY-I');
});

test('a slip is forgiven, but only in something long enough to be sure of', () => {
  assert.equal(first('brucemann'), 'Brucemaan');
  assert.equal(first('primalfear'), 'PrimalxFear');
  assert.equal(first('zzz'), undefined);
  assert.equal(first('pnaz'), undefined, 'four letters is a guess, not a slip');
  assert.equal(first('brucemann', false), undefined, 'and not at all where it is switched off');
});

test('a real match always beats a near one, and the start beats the middle', () => {
  assert.equal(matchNames('leon', ['Leom', 'xLeon', 'Leonard'], true)[0], 'Leonard');
  assert.deepEqual(matchNames('robth', ['Robth', 'Rabth'], true), ['Robth'], 'no near misses beside a hit');
});

test('nothing typed finds nobody rather than everybody', () => {
  for (const typed of ['', '  ', '--', '___']) assert.deepEqual(matchNames(typed, BOARD, true), []);
});

test('the browser copy gives the same answers', () => {
  const page = new Function(`${MATCH_NAMES_JS};return matchNames;`)();
  const tries = [...BOARD, ...BOARD.map((x) => x.slice(1, 6)), 'jfl_leon', 'scotsmenn', 'brucemann', 'zzz', '', 'a'];
  for (const typed of tries) {
    for (const near of [true, false]) {
      assert.deepEqual(page(typed, BOARD, near), matchNames(typed, BOARD, near), typed);
    }
  }
});
