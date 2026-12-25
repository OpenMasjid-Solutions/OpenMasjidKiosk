// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 OpenMasjid-Solutions
//
// A moment's trouble at the platform must not stop donations. Any refusal used to be remembered as
// "this masjid has no Stripe account" for a minute, over the good keys already in memory.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { config } from './config';
import { clearFabricStripeCache, fetchFabricStripe } from './fabric';

const KEYS = { id: 'main', label: 'Main', publishableKey: 'pk_test_x', secretKey: 'sk_test_x' };
const answer = (status: number, body: unknown = { error: 'no' }) => new Response(JSON.stringify(body), { status });

/** Ask with each of `answers` in turn, past the one-minute cache; returns the account ids. */
async function ask(...answers: Response[]): Promise<(string | undefined)[]> {
  const real = { fetch: globalThis.fetch, base: config.omosBaseUrl, secret: config.omosAppSecret };
  Object.assign(config, { omosBaseUrl: 'https://omos.test', omosAppSecret: 's' });
  globalThis.fetch = (async () => answers.shift()!) as typeof fetch;
  clearFabricStripeCache();
  try {
    const got: (string | undefined)[] = [];
    while (answers.length) got.push((await fetchFabricStripe('main', true))?.id);
    return got;
  } finally {
    globalThis.fetch = real.fetch;
    Object.assign(config, { omosBaseUrl: real.base, omosAppSecret: real.secret });
    clearFabricStripeCache();
  }
}

test('a busy or restarting platform keeps the last good keys', async () => {
  for (const status of [429, 500, 502, 503]) {
    assert.deepEqual(await ask(answer(200, KEYS), answer(status)), ['main', 'main'], String(status));
  }
  assert.deepEqual(await ask(answer(200, KEYS), new Response('<html>starting…')), ['main', 'main']);
});

test('"no such account" is an answer, and forgets the old keys', async () => {
  for (const status of [404, 403]) {
    assert.deepEqual(await ask(answer(200, KEYS), answer(status), answer(503)), ['main', undefined, undefined], String(status));
  }
});

test('with no good copy, a refusal is asked again at once rather than remembered', async () => {
  const real = { fetch: globalThis.fetch, base: config.omosBaseUrl, secret: config.omosAppSecret };
  Object.assign(config, { omosBaseUrl: 'https://omos.test', omosAppSecret: 's' });
  const answers = [answer(503), answer(200, KEYS)];
  globalThis.fetch = (async () => answers.shift()!) as typeof fetch;
  clearFabricStripeCache();
  try {
    assert.equal(await fetchFabricStripe('main'), null);
    assert.equal((await fetchFabricStripe('main'))?.id, 'main');
  } finally {
    globalThis.fetch = real.fetch;
    Object.assign(config, { omosBaseUrl: real.base, omosAppSecret: real.secret });
    clearFabricStripeCache();
  }
});
