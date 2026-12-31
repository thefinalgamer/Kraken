import test from 'node:test';
import assert from 'node:assert/strict';
import { ME_JS, MINE_JS, page } from '../functions/_lib/page.js';
import { boardTable, whoIs } from '../functions/_lib/board.js';

const api = await import('../functions/api/me/[name].js');

const ask = async (row, name = 'th3finalgamer--') => {
  const seen = [];
  const env = { DB: { prepare: (sql) => { seen.push(sql);
    return { bind: (...a) => { seen.push(a); return { first: async () => row }; } }; } } };
  const res = await api.onRequestGet({ params: { name: encodeURIComponent(name) }, env });
  return { res, body: await res.json(), seen };
};

test('the header asks for one row and gets four things', async () => {
  const { res, body, seen } = await ask({
    psn_online_id: 'th3finalgamer--', avatar_url: 'http://x.test/a.png', rank: 31, total: 89,
  });
  assert.equal(res.status, 200);
  assert.deepEqual(Object.keys(body).sort(), ['a', 'c', 'n', 'r']);
  assert.equal(body.r, '31st');
  assert.ok(body.a.startsWith('https://'), 'never an insecure picture');
  assert.equal(seen.filter((x) => typeof x === 'string').length, 1, 'one query, on every page of the site');
});

test('somebody who has left is forgotten, and a database having a bad day is not that', async () => {
  assert.equal((await ask(null)).res.status, 404);
  assert.match(ME_JS, /r\.status===404\)set\(null\)/, 'only a 404 clears the name');
});

test('every page has the box, empty and hidden until this device says who it is', () => {
  const out = page({ title: 'x', body: '' });
  assert.match(out, /<a class="mebox" id="mebox" hidden><\/a>/);
  assert.ok(out.indexOf('id="mebox"') < out.indexOf("KEY='pi-me'"), 'the box exists before the script looks for it');
});

test('a name is only ever text, and the scripts parse', () => {
  for (const code of [ME_JS, MINE_JS]) {
    assert.ok(!/innerHTML|insertAdjacentHTML|document\.write/.test(code));
    new Function(code);
  }
});

test('the pinned copy is made after the sort has hold of the real rows', () => {
  const out = boardTable([{ psn_online_id: 'A', rank: 1, points: 5 }]);
  assert.ok(out.indexOf('tBodies[0];') < out.indexOf("pin.className='pin'"));
});

test('who a page is about is the same four things', () => {
  assert.deepEqual(whoIs({ psn_online_id: 'A', avatar_url: null, rank: 1 }, 89), { n: 'A', a: '', r: '1st', c: '#5fc0f0' });
});
