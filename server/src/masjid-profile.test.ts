// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 OpenMasjid-Solutions
//
// The masjid's details from OpenMasjidOS fill what was left blank here, and never replace or become
// what was typed here. Money and Stripe settings never follow them.
import { after, afterEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { parseMasjidProfile } from './fabric';
import type { Store } from './store';
import { GOOD, boot, call, platform, sessionCookie, shutDown } from './testing/harness';

const slow = { timeout: 30_000 };
const THEIRS = {
  v: 1, name: 'An-Noor', address: '1 High Street, Leeds', email: 'office@example.org', phone: '0113 496 0000',
  website: 'https://example.org', timezone: 'Europe/London', currency: 'GBP',
};
after(shutDown);
afterEach(() => void (platform.masjid = null));

const start = async (seed?: (store: Store) => void) => {
  const { port } = await boot({ seed });
  const cookie = sessionCookie(await call(port, 'GET', '/api/session', { cookie: `omos_session=${GOOD}` })) ?? '';
  const get = async (p: string) => (await call(port, 'GET', p, { cookie })).json.data as Record<string, any>;
  return { port, get, put: (body: unknown) => call(port, 'PUT', '/api/admin/masjid', { cookie }, body) };
};

test('only a version 1 answer counts, and only the values that make sense', () => {
  assert.equal(parseMasjidProfile({ ...THEIRS, v: 2 }), null);
  for (const bad of [null, 'x', {}, []]) assert.equal(parseMasjidProfile(bad), null);
  const odd = parseMasjidProfile({ v: 1, name: ' A\u0000\nB ', email: 5, timezone: 'Mars/Base', currency: 'zzz', phone: '1'.repeat(500) });
  assert.deepEqual(odd, { name: 'A B', address: '', email: '', phone: '1'.repeat(60), website: '', timeZone: '', currency: '' });
});

test('a new install shows OpenMasjidOS’s details without saving them as its own', slow, async () => {
  platform.masjid = THEIRS;
  const { get, put } = await start();
  const first = await get('/api/admin/masjid');
  assert.equal(first.name, '', 'nothing was typed here');
  assert.equal(first.inherited.name, 'An-Noor');
  assert.equal(first.timeZone, '', 'the panel offers their time zone; the server never takes it');
  assert.equal((await get('/api/admin/payments')).currency, 'GBP', 'a brand-new install starts in their currency');

  // Saving something else leaves the blanks blank, so they go on following OpenMasjidOS.
  const saved = (await put({ phone: '01', clock24h: true })).json.data as Record<string, any>;
  assert.deepEqual([saved.name, saved.email, saved.phone], ['', '', '01']);
  assert.equal(saved.inherited.phone, THEIRS.phone);
});

test('what was set up here wins, and money settings stay as they are', slow, async () => {
  platform.masjid = THEIRS;
  const { get } = await start((store) => {
    store.setCurrency('USD');
    store.setMasjid({ name: 'Our own name', timeZone: 'America/Chicago' });
  });
  const m = await get('/api/admin/masjid');
  assert.deepEqual([m.name, m.timeZone, m.address.line1], ['Our own name', 'America/Chicago', '']);
  const p = await get('/api/admin/payments');
  assert.deepEqual([p.currency, p.location], ['USD', null]);
});

test('a kiosk already paired keeps its currency, even one nobody ever chose', slow, async () => {
  platform.masjid = THEIRS;
  const { get } = await start((store) => void store.createDevice({ name: 'Foyer', platform: '', tokenHash: 'x' }));
  assert.equal((await get('/api/admin/payments')).currency, 'USD');
});

test('an OpenMasjidOS without them, or one that is down, takes nothing away', slow, async () => {
  const kept = parseMasjidProfile(THEIRS)!;
  let name = '';
  const { get } = await start((store) => {
    store.setOsMasjid(kept);
    name = store.getMasjid().name;
    assert.deepEqual([store.getMasjid().address.line1, store.getMasjid().timeZone, store.getOwnMasjid().name], ['', '', '']);
    const v = store.getConfigVersion();
    store.setOsMasjid(kept);
    assert.equal(store.getConfigVersion(), v, 'the same answer again doesn’t disturb the tablets');
    store.setOsMasjid({ ...kept, name: 'New name' });
    assert.ok(store.getConfigVersion() > v, 'a new name reaches the tablets');
    store.setMasjid({ name: 'Ours' });
    store.setMasjid({ name: '' });
    assert.equal(store.getMasjid().name, 'New name', 'emptied here, it follows OpenMasjidOS again');
  });
  assert.equal(name, 'An-Noor');
  assert.equal((await get('/api/admin/masjid')).inherited.name, 'New name');
});
