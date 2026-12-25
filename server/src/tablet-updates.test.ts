// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 OpenMasjid-Solutions
//
// Updating a kiosk from the panel: who may ask, which tablets it is refused for, and that the request
// reaches the right tablet, once, and never hangs about.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { hashPassword } from './auth';
import { TabletUpdates, UPDATE_QUIET_MS, versionNewer } from './tablet-updates';
import { boot, call, GOOD, sessionCookie, shutDown } from './testing/harness';
import { versionNewer as webVersionNewer } from '../../web/src/changelog';

test('the server and the panel agree on what is newer', () => {
  const versions = ['', '0.9.9', '0.9.34', '0.14.0-dev.5', '0.14.0-dev.12', '0.14.0', '0.15.0-dev.1', '1', '1.0.0', ' 1.0.1 ', 'nonsense'];
  for (const a of versions) for (const b of versions) assert.equal(versionNewer(a, b), webVersionNewer(a, b), `${a} over ${b}`);
  assert.equal(versionNewer('0.14.0-dev.12', '0.14.0-dev.5'), true);
  assert.equal(versionNewer('0.14.0', '0.14.0-dev.12'), true);
  assert.equal(versionNewer('0.9.9', '0.9.34'), false);
});

test('a request is repeated until picked up, and dropped when nobody does', () => {
  let t = 0;
  const u = new TabletUpdates(() => t);
  u.request('k', '2.0.0');
  assert.deepEqual(u.wanted('k'), { version: '2.0.0' });
  t += UPDATE_QUIET_MS - 1;
  u.report('k', '1.0.0'); // checked in, but its answer got lost
  assert.deepEqual(u.wanted('k'), { version: '2.0.0' });
  t += 1;
  assert.deepEqual([u.wanted('k'), u.state('k'), u.underWay('k')], [undefined, 'expired', false]);

  u.request('k', '2.0.0');
  u.report('k', '1.0.0', 'waiting');
  assert.deepEqual([u.wanted('k'), u.state('k'), u.underWay('k')], [undefined, 'waiting', true]);
  t += UPDATE_QUIET_MS - 1;
  u.report('k', '1.0.0', 'waiting'); // a donor is still there: that is not going quiet
  t += UPDATE_QUIET_MS - 1;
  assert.equal(u.state('k'), 'waiting');
  u.report('k', '1.0.0', 'failed');
  assert.deepEqual([u.state('k'), u.underWay('k')], ['failed', false]);
  t += 60 * 60_000;
  assert.equal(u.state('k'), '', 'old news');

  u.request('k', '2.0.0');
  u.report('k', '2.0.0');
  assert.equal(u.state('k'), '', 'it runs the new version');
  u.report('k', '1.0.0', 'failed');
  assert.equal(u.state('k'), '', 'nothing was asked');
});

const PASSWORD = 'correct horse battery';
const TOKEN = 'ab'.repeat(32);
const PHONE = 'cd'.repeat(32);
const apk = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'kiosk-apk-')), 'kiosk.apk');
let port = 0;
let kiosk = '';
let phone = '';
let asleep = '';
let admin: Record<string, string> = {};

before(async () => {
  fs.writeFileSync(apk, 'not really');
  ({ port } = await boot({
    env: { APK_PATH: apk },
    seed: (store) => {
      store.setAdmin(hashPassword(PASSWORD));
      kiosk = store.createDevice({ name: 'Foyer', platform: 'android', tokenHash: store.hashDeviceToken(TOKEN) }).id;
      phone = store.createDevice({ name: 'Phone', platform: 'android', tokenHash: store.hashDeviceToken(PHONE) }).id;
      asleep = store.createDevice({ name: 'Hall', platform: 'android', tokenHash: 'x' }).id;
      (store as unknown as { db: { prepare(sql: string): { run(id: string): void } } }).db.prepare("UPDATE devices SET app_version = '0.0.1' WHERE id = ?").run(asleep);
    },
  }));
  admin = { cookie: sessionCookie(await call(port, 'POST', '/api/login', {}, { password: PASSWORD })) ?? '' };
});
after(() => {
  shutDown();
  fs.rmSync(path.dirname(apk), { recursive: true, force: true });
});

const beat = async (extra: Record<string, unknown> = {}) =>
  (await call(port, 'POST', '/api/kiosk/heartbeat', { 'x-device-token': TOKEN }, { appVersion: '0.0.1', isDeviceOwner: false, playProtect: 'on', ...extra })).json.data as { update?: unknown };
const ask = (id = kiosk, headers = admin) => call(port, 'POST', `/api/admin/devices/${id}/update`, headers);
const seen = async () => ((await call(port, 'GET', '/api/admin/devices', admin)).json.data as { devices: Record<string, unknown>[] }).devices.find((d) => d.id === kiosk)!;
const audit = async () =>
  ((await call(port, 'GET', '/api/admin/audit', admin)).json.data as { entries: { action: string; target: string; actor: string; detail: string }[] }).entries.filter((e) => e.action === 'kiosk_update_requested');

test('refused for a phone, an offline, too old, up-to-date or removed kiosk, or with nothing to install', { timeout: 60_000 }, async () => {
  const refused = async (why: RegExp, id = kiosk, status = 409) => {
    const r = await ask(id);
    assert.equal(r.status, status);
    assert.match(r.json.error ?? '', why);
  };
  await refused(/not found/i, 'nobody', 404);
  await refused(/phone/i, phone);
  await refused(/offline/i, asleep);
  await beat({ isDeviceOwner: undefined });
  await refused(/too old/i);
  await beat({ appVersion: '999.0.0' });
  await refused(/latest/i);
  await beat();
  fs.renameSync(apk, `${apk}.gone`);
  await refused(/no kiosk app/i);
  fs.renameSync(`${apk}.gone`, apk);
  assert.equal((await audit()).length, 0);
  assert.equal((await beat()).update, undefined);
});

test('the panel sees what the tablet says about Play Protect and the full lock', { timeout: 60_000 }, async () => {
  assert.deepEqual([(await seen()).playProtect, (await seen()).isDeviceOwner], ['on', false]);
  await beat({ playProtect: 'none', isDeviceOwner: true });
  assert.deepEqual([(await seen()).playProtect, (await seen()).isDeviceOwner], ['none', true]);
  await beat({ foreground: false, playProtect: undefined, isDeviceOwner: undefined });
  assert.deepEqual([(await seen()).playProtect, (await seen()).isDeviceOwner], ['none', true], 'the background check-in says nothing about it');
});

test('asked once: delivered to the running kiosk, followed, and cleared by the new version', { timeout: 60_000 }, async () => {
  await beat();
  const asked = await ask();
  assert.equal(asked.status, 200);
  assert.equal(asked.json.data?.update, 'requested');
  assert.equal((await ask()).status, 200, 'pressing again is harmless');
  const log = await audit();
  assert.equal(log.length, 1);
  assert.equal(log[0].target, kiosk);
  assert.ok(log[0].actor);
  assert.match(log[0].detail, /"Foyer" asked to update from 0\.0\.1 to \d/);

  assert.equal((await beat({ foreground: false })).update, undefined, 'not to the background check-in');
  const version = (await beat()).update as { version: string };
  assert.match(version.version, /^\d+\.\d+\.\d+/);
  assert.equal((await beat({ updateStep: 'downloading' })).update, undefined, 'it has it');
  assert.equal((await seen()).update, 'downloading');
  await beat({ updateStep: 'wiping' });
  assert.equal((await seen()).update, 'downloading', 'only what we know');
  await beat({ appVersion: version.version });
  assert.equal((await seen()).update, '');
});

test('nobody else can ask', { timeout: 60_000 }, async () => {
  await beat();
  assert.equal((await ask(kiosk, {})).status, 401);
  assert.equal((await ask(kiosk, { 'x-device-token': TOKEN })).status, 401);
  assert.equal((await ask(kiosk, { ...admin, 'sec-fetch-site': 'same-site' })).status, 403);
  assert.equal((await ask(kiosk, { ...admin, origin: 'https://elsewhere.example' })).status, 403);
  const tunnel = { 'cf-ray': 'x', 'x-forwarded-proto': 'https', 'x-forwarded-host': 'apps.example.org' };
  const outside = (headers: Record<string, string>) => call(port, 'POST', `/kiosk/api/admin/devices/${kiosk}/update`, { ...tunnel, ...headers });
  assert.equal((await outside(admin)).status, 401);
  assert.equal((await outside({ cookie: `omos_session=${GOOD}`, origin: 'https://masjid.example.org' })).status, 403);
  assert.equal((await beat()).update, undefined);
  assert.equal((await outside({ cookie: `omos_session=${GOOD}`, origin: 'https://apps.example.org' })).status, 200);
  assert.match((await audit())[0].actor, /^hasan \(OpenMasjidOS\)$/);
});

test('a removed kiosk is not updated', { timeout: 60_000 }, async () => {
  await call(port, 'DELETE', `/api/admin/devices/${kiosk}`, admin);
  assert.equal((await ask()).status, 404);
  assert.equal((await beat()).update, undefined);
});
