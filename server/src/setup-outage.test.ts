// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 OpenMasjid-Solutions
//
// WHO MAY CREATE THE FIRST ADMIN PASSWORD. Nobody is signed in when it happens, so on an install that
// belongs to OpenMasjidOS it must never happen: it used to open up whenever the platform stopped
// answering, and whoever on the masjid's network asked first then owned the panel.
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { boot, call, platform, shutDown } from './testing/harness';

const PASSWORD = { password: 'a passer-by’s choice' };

after(shutDown);

test('while OpenMasjidOS is down, nobody can create a password', { timeout: 60_000 }, async () => {
  const { port } = await boot();
  platform.down = true;
  try {
    const r = await call(port, 'POST', '/api/setup', {}, PASSWORD);
    assert.equal(r.status, 503, r.text);
    assert.match(r.json.error ?? '', /OpenMasjidOS isn’t answering/);
    assert.equal(r.headers['set-cookie'], undefined, 'and no session is handed out');
    const s = await call(port, 'GET', '/api/session');
    assert.deepEqual([s.json.data?.needsSetup, s.json.data?.hasPassword, s.json.data?.authed], [false, false, false]);
    assert.equal((await call(port, 'POST', '/api/login', {}, PASSWORD)).status >= 400, true);
  } finally {
    platform.down = false;
  }
  assert.equal((await call(port, 'POST', '/api/setup', {}, PASSWORD)).status, 403, 'when it answers, the way in is its dashboard');
});

test('an install that isn’t under OpenMasjidOS still sets its own password', { timeout: 60_000 }, async () => {
  const { port } = await boot({ env: { OPENMASJID_BASE_URL: '', OPENMASJID_APP_ID: '', OPENMASJID_APP_SECRET: '' } });
  assert.equal((await call(port, 'GET', '/api/session')).json.data?.needsSetup, true);
  assert.equal((await call(port, 'POST', '/api/setup', {}, PASSWORD)).status, 200);
});
