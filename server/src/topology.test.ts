// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 OpenMasjid-Solutions
//
// The kiosks and card readers OpenMasjidOS draws on its topology page: the rules, then the real route.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';
import { hashPassword, hashPin } from './auth';
import { Store, type Device } from './store';
import { READER_OFFLINE_DEBOUNCE_MS, buildTopology, readerStatusNow, type ReaderWatch } from './topology';
import { SECRET, boot, call, sessionCookie, shutDown } from './testing/harness';

after(shutDown);

const NOW = Date.parse('2026-12-25T12:00:00Z');
const ago = (ms: number) => new Date(NOW - ms).toISOString();
const kiosk = (over: Partial<Device> = {}): Device => ({
  id: 'dev_1',
  name: 'Foyer kiosk',
  room: 'Foyer',
  platform: 'android',
  createdAt: ago(9e8),
  lastSeen: ago(5_000),
  battery: 92,
  charging: false,
  readerStatus: 'connected',
  readerSerial: 'EX-READER-01',
  readerBattery: 81,
  appVersion: '0.15.0',
  configVersion: 4,
  identify: false,
  revoked: false,
  orientation: '90',
  nfcSide: 'left',
  ...over,
});
const devices = (d: Partial<Device>, watch?: ReaderWatch) =>
  buildTopology([kiosk(d)], new Map(watch ? [['dev_1', watch]] : []), NOW, 35_000).devices;
/** [state, reason, battery] of the card reader. */
const reader = (d: Partial<Device>, watch?: ReaderWatch) => {
  const r = devices(d, watch)[1];
  return r && [r.state, r.reason, r.battery];
};

test('a kiosk and its reader, and nothing else about the tablet', () => {
  assert.deepEqual(devices({}), [
    { id: 'dev_1', kind: 'kiosk', name: 'Foyer kiosk', room: 'Foyer', state: 'ok', lastSeen: ago(5_000), version: '0.15.0', rotation: '90' },
    { id: 'dev_1-reader', kind: 'reader', name: 'Card reader', parentId: 'dev_1', room: 'Foyer', serial: 'EX-READER-01', battery: 81, state: 'ok' },
  ]);
});

test('what a kiosk has not told us is left out, not made up', () => {
  assert.deepEqual(devices({ name: '', room: '', lastSeen: '', appVersion: '', readerSerial: '', readerStatus: '', readerBattery: -1 }), [
    { id: 'dev_1', kind: 'kiosk', name: 'Kiosk', state: 'offline', reason: 'not-seen', rotation: '90' },
  ]);
});

test('a kiosk is offline after 35 seconds, and its reader with it', () => {
  assert.equal(devices({ lastSeen: ago(34_000) })[0].state, 'ok');
  const [k] = devices({ lastSeen: ago(35_000) });
  assert.deepEqual([k.state, k.reason], ['offline', 'not-seen']);
  assert.deepEqual(reader({ lastSeen: ago(35_000) }, { offlineSince: null, sawConnected: true }), ['offline', 'not-connected', null]);
});

test('a removed kiosk is left out', () => {
  assert.deepEqual(devices({ revoked: true }), []);
});

test('the reader battery: -1 is null, and 1 to 19 needs attention', () => {
  assert.deepEqual(reader({ readerBattery: -1 }), ['ok', undefined, null]);
  assert.deepEqual(reader({ readerBattery: 1 }), ['attention', 'battery-low', 1]);
  assert.deepEqual(reader({ readerBattery: 19 }), ['attention', 'battery-low', 19]);
  assert.deepEqual(reader({ readerBattery: 20 }), ['ok', undefined, 20]);
  assert.deepEqual(reader({ readerStatus: 'updating', readerBattery: 60 }), ['ok', undefined, 60]);
});

test('a short drop does not show as offline; two minutes does', () => {
  const gone = (ms: number, sawConnected = true) => ({ offlineSince: NOW - ms, sawConnected });
  for (const readerStatus of ['not_connected', 'error', 'connecting', 'discovering']) {
    assert.equal(reader({ readerStatus }, gone(READER_OFFLINE_DEBOUNCE_MS - 1))![0], 'ok', readerStatus);
    assert.deepEqual(reader({ readerStatus }, gone(READER_OFFLINE_DEBOUNCE_MS)), ['offline', 'not-connected', null], readerStatus);
  }
  // Reconnecting straight from fine keeps fine.
  assert.equal(reader({ readerStatus: 'connecting' }, { offlineSince: null, sawConnected: true })![0], 'ok');
  // After a server restart nobody has seen it work, so nothing is held.
  assert.equal(reader({ readerStatus: 'not_connected' }, gone(1_000, false))![0], 'offline');
  assert.deepEqual(reader({ readerStatus: 'connecting' }), ['unknown', 'cannot-tell', null]);
});

test('an offline kiosk never says its reader is connected, on Kiosks as on the topology page', { timeout: 60_000 }, async () => {
  for (const s of ['connected', 'ready', 'connecting', 'discovering', 'updating', 'error', 'not_connected', 'a newer word']) {
    assert.equal(readerStatusNow(s, false), 'not_connected', s);
    assert.equal(readerStatusNow(s, true), s);
  }
  for (const s of ['', 'none']) assert.equal(readerStatusNow(s, false), s, 'it never had one');

  // The real list: two kiosks that last said "connected", one of them three hours ago.
  const { port, dataDir } = await boot({
    seed: (s) => {
      s.setAdmin(hashPassword(PASSWORD));
      for (const name of ['Quiet', 'Running']) {
        s.updateHeartbeat(s.createDevice({ name, platform: 'android', tokenHash: name }).id, { readerStatus: 'connected', readerSerial: 'EX-1' });
      }
    },
  });
  const db = new Database(path.join(dataDir, 'kiosk.db'));
  db.prepare("UPDATE devices SET last_seen = ? WHERE name = 'Quiet'").run(new Date(Date.now() - 3 * 3600_000).toISOString());
  db.close();
  const cookie = sessionCookie(await call(port, 'POST', '/api/login', {}, { password: PASSWORD })) ?? '';
  const { devices: list } = (await call(port, 'GET', '/api/admin/devices', { cookie })).json.data as { devices: (Device & { online: boolean })[] };
  const said = Object.fromEntries(list.map((d) => [d.name, [d.online, d.readerStatus]]));
  assert.deepEqual(said, { Quiet: [false, 'not_connected'], Running: [true, 'connected'] });
});

test('manifest.yaml provides topology and giving-stats, and consumes students/billing and donations/appeals', () => {
  const yaml = readFileSync(path.resolve(__dirname, '../../manifest.yaml'), 'utf8').replaceAll('\r\n', '\n');
  assert.match(yaml, /\nfabric:\n {2}provides:\n {4}- capability: topology\n {4}- capability: giving-stats\n {2}consumes:\n {4}- students\/billing\n {4}- donations\/appeals\n/);
});

// ── The real route ───────────────────────────────────────────────────────────
const PATH = '/fabric/topology/snapshot';
const PASSWORD = 'correct horse battery';
const PIN = '739154';
const TOKEN = 'ab12'.repeat(16);

test('the route: the secret, the tunnel, a room set in the panel, and nothing private', { timeout: 60_000 }, async () => {
  let id = '';
  const { port } = await boot({
    seed: (s) => {
      s.setAdmin(hashPassword(PASSWORD));
      s.setPinHash(hashPin(PIN));
      id = s.createDevice({ name: 'Foyer kiosk', platform: 'android', tokenHash: s.hashDeviceToken(TOKEN) }).id;
      s.revokeDevice(s.createDevice({ name: 'Old kiosk', platform: 'android', tokenHash: 'gone' }).id);
      s.createPairingCode('482915');
    },
  });
  const snapshot = (h: Record<string, string>, p = PATH) => call(port, 'POST', p, h, {});
  const caller = { 'x-openmasjid-caller-app': 'omos:platform' };
  const good = { 'x-openmasjid-app-secret': SECRET, ...caller };

  assert.equal((await snapshot({})).status, 401);
  assert.equal((await snapshot(caller)).status, 401);
  assert.equal((await snapshot({ ...caller, 'x-openmasjid-app-secret': '' })).status, 401);
  assert.equal((await snapshot({ ...caller, 'x-openmasjid-app-secret': `${SECRET}x` })).status, 401);
  // Through the tunnel, with the right secret, in every spelling.
  for (const p of [`/kiosk${PATH}`, PATH, '/kiosk/%66abric/topology/snapshot', '/kiosk/api/admin/../../fabric/topology/snapshot']) {
    assert.equal((await snapshot({ ...good, 'cf-ray': '8f00test-LHR', 'x-forwarded-proto': 'https' }, p)).status, 404, p);
  }

  const beat = await call(port, 'POST', '/api/kiosk/heartbeat', { authorization: `Bearer ${TOKEN}` }, {
    battery: 37, charging: false, readerStatus: 'connected', readerSerial: 'EX-READER-01', readerBattery: 18, appVersion: '0.15.0',
  });
  assert.equal(beat.status, 200);
  const cookie = sessionCookie(await call(port, 'POST', '/api/login', {}, { password: PASSWORD })) ?? '';
  const put = (body: unknown) => call(port, 'PUT', `/api/admin/devices/${id}`, { cookie }, body);
  assert.equal((await put({ room: '  Main hall ' })).json.data?.room, 'Main hall');
  assert.equal((await put({ room: 'x'.repeat(81) })).status, 400);

  const r = await snapshot(good);
  assert.equal(r.status, 200);
  const body = JSON.parse(r.text);
  const { lastSeen, ...first } = body.devices[0];
  assert.ok(Date.now() - Date.parse(lastSeen) < 30_000);
  assert.deepEqual({ ...body, devices: [first, body.devices[1]] }, {
    v: 1,
    devices: [
      { id, kind: 'kiosk', name: 'Foyer kiosk', room: 'Main hall', state: 'ok', version: '0.15.0', rotation: '0' },
      { id: `${id}-reader`, kind: 'reader', name: 'Card reader', parentId: id, room: 'Main hall', serial: 'EX-READER-01', battery: 18, state: 'attention', reason: 'battery-low' },
    ],
    links: [],
  });
  assert.equal(body.devices.length, 2, 'the removed kiosk is not there');
  for (const secret of [PIN, TOKEN, '482915', 'scrypt', SECRET]) assert.ok(!r.text.includes(secret), secret);

  // A room can be cleared again, and changing it leaves the name alone.
  const cleared = await put({ room: '' });
  assert.deepEqual([cleared.json.data?.room, cleared.json.data?.name], ['', 'Foyer kiosk']);
  assert.ok(!('room' in JSON.parse((await snapshot(good)).text).devices[0]));
});

test('standalone, with no secret of our own, an empty one does not match', { timeout: 60_000 }, async () => {
  const { port } = await boot({ env: { OPENMASJID_APP_SECRET: '' } });
  const caller = { 'x-openmasjid-caller-app': 'omos:platform' };
  assert.equal((await call(port, 'POST', PATH, caller, {})).status, 401);
  assert.equal((await call(port, 'POST', PATH, { ...caller, 'x-openmasjid-app-secret': '' }, {})).status, 401);
});

test('the right secret is not enough: only OpenMasjidOS itself may ask, never another app', { timeout: 60_000 }, async () => {
  const { port } = await boot();
  const as = (h: Record<string, string>) => call(port, 'POST', PATH, { 'x-openmasjid-app-secret': SECRET, ...h }, {});
  assert.equal((await as({})).status, 401);
  for (const app of ['', 'students', 'kiosk', 'openmasjidos', 'omos:platform2', 'OMOS:PLATFORM']) {
    const r = await as({ 'x-openmasjid-caller-app': app });
    assert.equal(r.status, 401, app);
    assert.ok(!r.text.includes('devices'), app);
  }
  const ok = await as({ 'x-openmasjid-caller-app': 'omos:platform' });
  assert.equal(ok.status, 200);
  assert.deepEqual(JSON.parse(ok.text), { v: 1, devices: [], links: [] });
});

test('a database from before rooms opens, and its kiosks have none', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'kiosk-rooms-'));
  const file = path.join(dir, 'kiosk.db');
  const close = (s: Store) => (s as unknown as { db: Database.Database }).db.close();
  try {
    const before = new Store(file);
    before.createDevice({ name: 'Hall', platform: 'android', tokenHash: 'h' });
    close(before);
    const db = new Database(file);
    db.exec('ALTER TABLE devices DROP COLUMN room');
    db.close();
    const after = new Store(file);
    const [d] = after.listDevices();
    assert.deepEqual([d.name, d.room], ['Hall', '']);
    assert.equal(after.setDeviceRoom(d.id, 'Hall 2')?.room, 'Hall 2');
    close(after);
  } finally {
    rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});
