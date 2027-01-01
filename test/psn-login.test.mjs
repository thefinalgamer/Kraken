/**
 * Signing in to PSN. Sony is faked, by standing in for fetch.
 *
 * The one that matters is "a refused login": on 1 January 2027 a blank was saved
 * over the real login and nobody could update for eight hours.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { PsnClient } from '../jobs/lib/psn.mjs';

const good = (n) => ({ access_token: `access-${n}`, expires_in: 3600,
  refresh_token: `refresh-${n}`, refresh_token_expires_in: 864000 });
const NO = { error: 'invalid_grant' };

/** saved: Sony's reply to the saved login. npsso: false means the code is dead. */
async function signIn(opts, { saved = NO, npsso = true, code = good('npsso') } = {}, before) {
  const real = globalThis.fetch;
  const calls = [];
  const kept = [];
  globalThis.fetch = async (url, init) => {
    if (String(url).includes('/authorize')) {
      calls.push('npsso');
      return { headers: new Headers(npsso
        ? { location: 'com.scee.psxandroid.scecompcall://redirect/?code=v3.abc' } : {}) };
    }
    const grant = new URLSearchParams(init.body).get('grant_type');
    calls.push(grant);
    return { json: async () => (grant === 'refresh_token' ? saved : code) };
  };
  const psn = new PsnClient({ ...opts, onTokens: async (t) => kept.push(t) });
  if (before) psn.auth = before;
  let error = null;
  try { await psn.authenticate(); } catch (err) { error = err; } finally { globalThis.fetch = real; }
  return { psn, calls, kept, error };
}

test('a working saved login is renewed and kept, and the NPSSO is left alone', async () => {
  const r = await signIn({ refreshToken: 'old', npsso: 'x' }, { saved: good('new') });
  assert.equal(r.error, null);
  assert.deepEqual(r.calls, ['refresh_token']);
  assert.equal(r.kept[0].refreshToken, 'refresh-new');
  assert.equal(r.psn.refreshToken, 'refresh-new', 'the next renewal uses the new one');
});

test('a refused login falls back to the NPSSO', async () => {
  const r = await signIn({ refreshToken: 'old', npsso: 'x' });
  assert.equal(r.error, null);
  assert.deepEqual(r.calls, ['refresh_token', 'npsso', 'authorization_code']);
  assert.equal(r.psn.auth.accessToken, 'access-npsso');
  assert.deepEqual(r.kept.map((t) => t.refreshToken), ['refresh-npsso']);
});

test('if everything is refused it says so and saves nothing', async () => {
  for (const sony of [{ npsso: false }, { code: NO }]) {
    const r = await signIn({ refreshToken: 'old', npsso: 'x' }, sony);
    assert.equal(r.error?.name, 'PsnAuthError');
    assert.match(r.error.message, /fresh NPSSO/);
    assert.deepEqual(r.kept, [], 'a blank must never replace the saved login');
  }
  assert.deepEqual((await signIn({ refreshToken: 'old' })).kept, []);
  assert.equal((await signIn({})).error?.name, 'PsnAuthError');
});

test('a refusal halfway through a long scan does not carry on with the dead login', async () => {
  const r = await signIn({ refreshToken: 'old', npsso: 'x' }, {}, { accessToken: 'dead' });
  assert.equal(r.psn.auth.accessToken, 'access-npsso');
});

test('no new refresh token leaves the saved one in place', async () => {
  const r = await signIn({ refreshToken: 'old', npsso: 'x' }, { saved: { access_token: 'a', expires_in: 3600 } });
  assert.equal(r.error, null);
  assert.deepEqual(r.kept, []);
  assert.equal(r.psn.refreshToken, 'old');
});
