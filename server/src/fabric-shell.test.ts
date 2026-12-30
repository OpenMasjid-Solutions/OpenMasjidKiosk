// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 OpenMasjid-Solutions
//
// The dashboard's app list, for the bar across the top of the panel (GET /api/fabric/shell).
import { test, mock } from 'node:test';
import assert from 'node:assert/strict';
import { config } from './config';
import { fetchFabricShell, parseShell } from './fabric';

const APPS = [{ id: 'display', name: 'Display', running: true }, { id: 'kiosk', name: 'Kiosk', running: true }];
const BODY = { v: 1, masjidName: 'Test Masjid', timezone: 'Europe/London', apps: APPS };

test('the list is checked before it becomes links', () => {
  assert.deepEqual(parseShell(BODY), { masjidName: 'Test Masjid', apps: APPS });
  for (const bad of [null, 'x', [], {}, { ...BODY, v: 2 }]) assert.equal(parseShell(bad), null);
  const odd = parseShell({
    v: 1,
    masjidName: ' A\u0000\nB ',
    apps: [null, 'x', { id: '../settings', name: 'No' }, { id: 'a//evil.example' }, { id: 'ok', running: 'yes' }, { id: 'ok', name: 'Twice' }, { id: 'long', name: 'n'.repeat(500), running: true }],
  });
  assert.deepEqual(odd, { masjidName: 'A B', apps: [{ id: 'ok', name: 'ok', running: false }, { id: 'long', name: 'n'.repeat(60), running: true }] });
  assert.equal(parseShell({ v: 1, apps: 'none' })?.apps.length, 0);
});

test('an older dashboard has no list; one that is down keeps the last', async () => {
  config.omosBaseUrl = 'http://dashboard.invalid';
  config.omosAppSecret = 'secret';
  let answer: () => Response = () => Response.json(BODY);
  const asked = mock.method(globalThis, 'fetch', async () => answer());
  mock.timers.enable({ apis: ['Date'], now: 1_000_000 });
  try {
    assert.equal((await fetchFabricShell())?.apps.length, 2);
    await fetchFabricShell();
    assert.equal(asked.mock.callCount(), 1, 'asked again within 15 seconds');
    for (const down of [() => { throw new Error('refused'); }, () => new Response('', { status: 502 }), () => new Response('', { status: 429 }), () => new Response('not json')]) {
      answer = down;
      mock.timers.tick(16_000);
      assert.equal((await fetchFabricShell())?.apps.length, 2);
    }
    answer = () => new Response('', { status: 404 });
    mock.timers.tick(16_000);
    assert.equal(await fetchFabricShell(), null);
  } finally {
    mock.timers.reset();
    mock.restoreAll();
  }
});
