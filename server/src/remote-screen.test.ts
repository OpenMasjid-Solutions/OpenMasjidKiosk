// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 OpenMasjid-Solutions
//
// REMOTE SCREEN, the server's half: who may open a kiosk's screen, how a session ends, and that
// nothing private is kept or passed on once the tablet says a donor has started. (That the tablet
// says so in time is the tablet's half: RemoteScreenTest.kt.)
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { COMMAND_TTL_MS, CONNECT_MS, IDLE_MS, LOST_MS, MAX_COMMANDS, RemoteScreens, type RemoteCommand } from './remote-screen';
import { hashPassword } from './auth';
import { GOOD, boot, call, sessionCookie, shutDown } from './testing/harness';
import { onPicture, wheelSwipe } from '../../web/src/remoteMap';

const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3]);
const tap: RemoteCommand = { kind: 'tap', picture: 1, x: 0.5, y: 0.5 };
const live = (picture = 1, frame: Buffer | null = JPEG) => ({ state: 'live' as const, frame, picture, rotation: 0 });
const paused = { state: 'paused_for_payment' as const, frame: null, picture: 0, rotation: 0 };

function setUp() {
  const clock = { t: 1_000_000 };
  const ended: string[] = [];
  const r = new RemoteScreens((s, reason, ms) => ended.push(`${s.actor} ${reason} ${ms}`), () => clock.t);
  const start = (who = 'amina', takeOver = false) => {
    const s = r.start('k1', who, '', takeOver);
    return 'session' in s ? s.session.id : assert.fail(`busy: ${s.busy}`);
  };
  return { clock, ended, r, start };
}

test('a picture reaches the viewer once, and what they press reaches the tablet', async () => {
  const { r, start } = setUp();
  const id = start();
  assert.equal(r.wanted('k1'), id);
  assert.equal(r.wanted('k2'), '');
  assert.deepEqual(await r.report('k1', id, live(7), 0), []);
  const v = await r.view('k1', id, 0, 0);
  assert.deepEqual([v.state, v.picture, v.frame], ['live', 7, JPEG]);
  assert.equal((await r.view('k1', id, v.seq, 0)).frame, null, 'the same picture is not sent twice');
  assert.equal(r.input('k1', id, tap), 'ok');
  assert.deepEqual(await r.report('k1', id, live(7, null), 0), [tap]);
  assert.deepEqual(await r.report('k1', id, live(7, null), 0), [], 'and only once');
});

test('a waiting tablet and a waiting viewer are answered at once', async () => {
  const { r, start } = setUp();
  const id = start();
  await r.report('k1', id, live(), 0);
  const seen = (await r.view('k1', id, 0, 0)).seq;
  const began = Date.now();
  const tablet = r.report('k1', id, live(1, null), 5_000);
  r.input('k1', id, tap);
  assert.deepEqual(await tablet, [tap]);
  const viewer = r.view('k1', id, seen, 5_000);
  await r.report('k1', id, paused, 0);
  assert.equal((await viewer).state, 'paused_for_payment');
  assert.ok(Date.now() - began < 2_000);
});

test('while a donor is on the kiosk the picture is gone, waiting taps are dropped and new ones refused', async () => {
  const { r, start } = setUp();
  const id = start();
  await r.report('k1', id, live(), 0);
  r.input('k1', id, tap);
  assert.deepEqual(await r.report('k1', id, paused, 0), []);
  const v = await r.view('k1', id, 0, 0);
  assert.deepEqual([v.state, v.frame], ['paused_for_payment', null]);
  assert.equal(r.input('k1', id, tap), 'paused');
  assert.equal(r.input('k1', id, { kind: 'action', picture: 1, action: 'return' }), 'paused', 'not even the way back during a payment');
  assert.equal(r.input('k1', id, { kind: 'stay' }), 'ok');
  await r.report('k1', id, { ...paused, state: 'paused_private' }, 0);
  assert.equal(r.input('k1', id, { kind: 'action', picture: 1, action: 'home' }), 'paused');
  assert.equal(r.input('k1', id, { kind: 'action', picture: 1, action: 'return' }), 'ok', 'the way back from another app');
});

test('a late tap never lands, and they do not pile up', async () => {
  const { r, start, clock } = setUp();
  const id = start();
  await r.report('k1', id, live(), 0);
  for (let i = 0; i < MAX_COMMANDS; i++) assert.equal(r.input('k1', id, tap), 'ok');
  assert.equal(r.input('k1', id, tap), 'busy');
  clock.t += COMMAND_TTL_MS;
  assert.deepEqual(await r.report('k1', id, live(1, null), 0), []);
});

test('one admin at a time; a second one can take over', async () => {
  const { r, start, ended } = setUp();
  const first = start('amina');
  assert.deepEqual(r.start('k1', 'yusuf', '', false), { busy: 'amina' });
  const second = start('yusuf', true);
  assert.notEqual(first, second);
  assert.deepEqual(ended, ['amina taken_over 0']);
  const v = await r.view('k1', first, 0, 0);
  assert.deepEqual([v.state, v.reason], ['ended', 'taken_over']);
  assert.equal(r.input('k1', first, tap), 'ended');
  assert.equal(await r.report('k1', first, live(), 0), null, 'the tablet leaves the old session');
});

test('it ends by itself: idle, browser gone, tablet gone, never connected', async () => {
  const run = async (step: (h: ReturnType<typeof setUp>, id: string) => Promise<void>, ticks: number, tick = 1_000) => {
    const h = setUp();
    const id = h.start();
    for (let i = 0; i < ticks && !h.ended.length; i++) {
      await step(h, id);
      h.clock.t += tick;
      h.r.sweep();
    }
    return h.ended;
  };
  const both = async (h: ReturnType<typeof setUp>, id: string) => {
    await h.r.report('k1', id, live(1, null), 0);
    await h.r.view('k1', id, 99, 0);
  };
  assert.deepEqual(await run(both, 100, 10_000), [`amina idle ${IDLE_MS}`], 'watching does not count as using');
  assert.deepEqual(await run(async (h, id) => { await both(h, id); h.r.input('k1', id, { kind: 'stay' }); }, 60, 10_000), [], 'Stay connected does');
  let first = true;
  assert.deepEqual(await run(async (h, id) => { if (first) await both(h, id); first = false; await h.r.report('k1', id, live(1, null), 0); }, 60), [`amina viewer_lost ${LOST_MS}`]);
  first = true;
  assert.deepEqual(await run(async (h, id) => { if (first) await both(h, id); first = false; await h.r.view('k1', id, 99, 0); }, 60), [`amina tablet_lost ${LOST_MS}`]);
  assert.deepEqual(await run(async (h, id) => { await h.r.view('k1', id, 99, 0); }, 60), [`amina tablet_lost ${CONNECT_MS}`], 'its first word may take a check-in');
});

test('a click lands on the same spot of the tablet however the kiosk is turned', () => {
  // The picture is the tablet's real screen; for a turned kiosk the panel shows it upright. The
  // top-left corner as the admin sees it is a different corner of the real screen each time.
  assert.deepEqual(onPicture(0, 0, 0), { x: 0, y: 0 });
  assert.deepEqual(onPicture(0, 0, 90), { x: 1, y: 0 });
  assert.deepEqual(onPicture(0, 0, 180), { x: 1, y: 1 });
  assert.deepEqual(onPicture(0, 0, 270), { x: 0, y: 1 });
  assert.deepEqual(onPicture(0.25, 0.1, 90), { x: 0.9, y: 0.25 });
  assert.deepEqual(onPicture(0.25, 0.1, 270), { x: 0.1, y: 0.75 });
  assert.deepEqual(onPicture(-0.2, 1.4, 0), { x: 0, y: 1 }, 'a drag that leaves the picture stops at its edge');
});

test('the wheel swipes the way the page should move, and stays on the screen', () => {
  assert.deepEqual(wheelSwipe(0.5, 0.25), { from: 0.5, to: 0.25 }, 'wheel down = finger up');
  assert.deepEqual(wheelSwipe(0.5, -0.25), { from: 0.5, to: 0.75 });
  for (const y of [0, 0.03, 0.5, 1]) for (const by of [-9, -0.3, 0.3, 9]) {
    const { from, to } = wheelSwipe(y, by);
    assert.ok(Math.min(from, to) >= 0.0499 && Math.max(from, to) <= 0.9501, 'clear of the edges, where Android has gestures of its own');
    assert.ok((from - to) * by > 0 && Math.abs(from - to) >= 0.1999, `${y} ${by} hardly moves`);
  }
});

test('full tablet control: its buttons and typing need it, and typing needs an app in front', async () => {
  const { r, start } = setUp();
  const opened: string[] = [];
  const full = new RemoteScreens(() => {}, () => 1, (s, app) => opened.push(`${s.actor} ${app}`));
  const text: RemoteCommand = { kind: 'text', picture: 1, text: 'salaam' };
  const enter: RemoteCommand = { kind: 'key', picture: 1, key: 'enter' };
  const android: RemoteCommand = { kind: 'action', picture: 1, action: 'android' };
  const plain = start();
  await r.report('k1', plain, { ...live(), app: 'Settings' }, 0);
  for (const c of [text, enter, android]) assert.equal(r.input('k1', plain, c), 'not_full');
  assert.equal((await r.view('k1', plain, 0, 0)).app, '', 'nor is an app named');

  const got = full.start('k1', 'amina', '', false, true);
  const id = 'session' in got ? got.session.id : '';
  await full.report('k1', id, live(), 0);
  assert.equal(full.input('k1', id, android), 'ok');
  assert.equal(full.input('k1', id, text), 'no_app', 'the kiosk itself is in front');
  for (const app of ['Settings', 'Play Store', 'Settings', '']) await full.report('k1', id, { ...live(), app }, 0);
  await full.report('k1', id, { ...live(), app: 'Settings' }, 0);
  assert.deepEqual(opened, ['amina Settings', 'amina Play Store'], 'each once');
  assert.equal((await full.view('k1', id, 0, 0)).app, 'Settings');
  assert.equal(full.input('k1', id, text), 'ok');
  assert.deepEqual(await full.report('k1', id, { ...paused, app: 'Settings' }, 0), [], 'a donor: what was typed is dropped');
  assert.equal(full.input('k1', id, text), 'paused');
  assert.equal(full.input('k1', id, android), 'paused');
});

test('a shade that didn’t open is told to the viewer at once, and forgotten at the next press', async () => {
  const full = new RemoteScreens(() => {}, () => 1);
  const got = full.start('k1', 'amina', '', false, true);
  const id = 'session' in got ? got.session.id : '';
  await full.report('k1', id, live(), 0);
  const seen = await full.view('k1', id, 0, 0);
  assert.equal(seen.noShade, false);
  const waiting = full.view('k1', id, seen.seq, 5_000);
  await full.report('k1', id, { ...live(1, null), noShade: true }, 0);
  const told = await waiting;
  assert.equal(told.noShade, true);
  await full.report('k1', id, { ...live(1, null), noShade: true }, 0);
  assert.equal((await full.view('k1', id, told.seq, 0)).seq, told.seq, 'said once');
  await full.report('k1', id, live(1, null), 0);
  assert.equal((await full.view('k1', id, told.seq, 0)).noShade, false);
});

// ── Against the real server ──
const PASSWORD = 'correct horse battery';
const TOKEN = 'ab'.repeat(32);
const OTHER = 'cd'.repeat(32);
let port = 0;
let kiosk = '';
let admin: Record<string, string> = {};

before(async () => {
  ({ port } = await boot({
    seed: (store) => {
      store.setAdmin(hashPassword(PASSWORD));
      kiosk = store.createDevice({ name: 'Foyer', platform: 'android', tokenHash: store.hashDeviceToken(TOKEN) }).id;
      store.createDevice({ name: 'Hall', platform: 'android', tokenHash: store.hashDeviceToken(OTHER) });
    },
  }));
  admin = { cookie: sessionCookie(await call(port, 'POST', '/api/login', {}, { password: PASSWORD })) ?? '' };
});
after(shutDown);

const beat = (extra: Record<string, unknown> = { remoteScreen: 'ready' }, token = TOKEN) =>
  call(port, 'POST', '/api/kiosk/heartbeat', { 'x-device-token': token }, { appVersion: '1', ...extra });
const open = (body: unknown = {}, headers = admin) => call(port, 'POST', `/api/admin/devices/${kiosk}/remote`, headers, body);
const report = (session: string, query: string, body?: Buffer, type = 'image/jpeg', token = TOKEN) =>
  fetch(`http://127.0.0.1:${port}/api/kiosk/remote/${session}?wait=0&${query}`, {
    method: 'POST',
    headers: { 'x-device-token': token, ...(body ? { 'content-type': type } : {}) },
    body: body ? new Uint8Array(body) : undefined,
  });
const audit = async () =>
  (((await call(port, 'GET', '/api/admin/audit', admin)).json.data as { entries: { action: string; actor: string; detail: string }[] }).entries ?? []).filter((e) => e.action.startsWith('remote_screen'));

test('it opens only for a kiosk that is online, ready and allowed', { timeout: 60_000 }, async () => {
  assert.match((await open()).json.error ?? '', /offline/);
  assert.equal((await beat({})).json.data?.remote, '', 'an older kiosk app checks in as before');
  assert.match((await open()).json.error ?? '', /turned on at this tablet/);
  await beat({ remoteScreen: 'off' });
  assert.equal((await open()).status, 409);
  await beat();
  const list = (await call(port, 'GET', '/api/admin/devices', admin)).json.data as { devices: { id: string; remoteScreen: string }[]; remoteScreenAllowed: boolean };
  assert.equal(list.remoteScreenAllowed, true, 'on unless switched off');
  assert.equal(list.devices.find((d) => d.id === kiosk)?.remoteScreen, 'ready');
  assert.equal((await call(port, 'PUT', '/api/admin/remote-screen', admin, { allow: false })).status, 200);
  assert.equal((await open()).status, 403);
  await call(port, 'PUT', '/api/admin/remote-screen', admin, { allow: true });
});

test('a whole session: picture, tap, pause, disconnect — and the audit trail says who and how long', { timeout: 60_000 }, async () => {
  await beat();
  const session = (await open()).json.data?.session as string;
  assert.match(session, /^[a-f0-9]{32}$/);
  assert.equal((await beat({ remoteScreen: 'ready', foreground: false })).json.data?.remote, '', 'not the background check-in');
  assert.equal((await beat()).json.data?.remote, session);
  assert.equal((await beat({ remoteScreen: 'ready' }, OTHER)).json.data?.remote, '', 'nor another kiosk');

  const at = `/api/admin/devices/${kiosk}/remote/${session}`;
  assert.deepEqual(await (await report(session, 'state=live&picture=3&rotation=90', JPEG)).json(), { data: { ended: false, commands: [], full: false } });
  const seen = await fetch(`http://127.0.0.1:${port}${at}/frame?after=0`, { headers: admin });
  assert.equal(seen.headers.get('content-type'), 'image/jpeg');
  assert.equal(seen.headers.get('cache-control'), 'no-store');
  assert.deepEqual(Buffer.from(await seen.arrayBuffer()), JPEG);
  const about = JSON.parse(seen.headers.get('x-remote-about') ?? '{}');
  assert.deepEqual([about.state, about.picture, about.rotation], ['live', 3, 90]);

  assert.equal((await call(port, 'POST', `${at}/input`, admin, { kind: 'tap', picture: 3, x: 1.2, y: 0 })).status, 400);
  assert.equal((await call(port, 'POST', `${at}/input`, admin, { kind: 'action', picture: 3, action: 'wipe' })).status, 400);
  assert.equal((await call(port, 'POST', `${at}/input`, admin, { kind: 'tap', picture: 3, x: 0.2, y: 0.4 })).status, 200);
  assert.deepEqual(await (await report(session, 'state=live')).json(), { data: { ended: false, commands: [{ kind: 'tap', picture: 3, x: 0.2, y: 0.4 }], full: false } });

  // A picture sent along with a paused state is thrown away, not kept.
  await report(session, 'state=paused_for_payment', JPEG);
  const hidden = await call(port, 'GET', `${at}/frame?after=0`, admin);
  assert.deepEqual([hidden.json.data?.state, hidden.headers['content-type']?.includes('json')], ['paused_for_payment', true]);
  assert.equal((await call(port, 'POST', `${at}/input`, admin, { kind: 'tap', picture: 3, x: 0.2, y: 0.4 })).status, 409);

  await call(port, 'DELETE', at, admin);
  assert.deepEqual(await (await report(session, 'state=live', JPEG)).json(), { data: { ended: true, commands: [], full: false } });
  assert.equal((await call(port, 'GET', `${at}/frame?after=0`, admin)).json.data?.reason, 'disconnected');
  const [ended, started] = await audit();
  assert.deepEqual([started.action, ended.action], ['remote_screen_started', 'remote_screen_ended']);
  assert.match(ended.detail, /"Foyer" closed after 0 min \d+ s — disconnected by the admin/);
  assert.equal(ended.actor, started.actor);
});

test('nobody else gets in: signed out, another page, another kiosk, a body that is not a picture', { timeout: 60_000 }, async () => {
  await beat();
  const session = (await open()).json.data?.session as string;
  const at = `/api/admin/devices/${kiosk}/remote/${session}`;
  for (const [method, p, body] of [
    ['POST', `/api/admin/devices/${kiosk}/remote`, {}],
    ['GET', `${at}/frame`, undefined],
    ['POST', `${at}/input`, { kind: 'stay' }],
    ['DELETE', at, undefined],
    ['PUT', '/api/admin/remote-screen', { allow: true }],
  ] as const) {
    assert.equal((await call(port, method, p, {}, body)).status, 401, `${method} ${p} signed out`);
    if (method !== 'GET') assert.equal((await call(port, method, p, { ...admin, 'sec-fetch-site': 'same-site' }, body)).status, 403, `${method} ${p} from another page`);
  }
  assert.equal((await report(session, 'state=live', JPEG, 'image/jpeg', 'ef'.repeat(32))).status, 401);
  assert.equal(((await (await report(session, 'state=live', JPEG, 'image/jpeg', OTHER)).json()) as { data: { ended: boolean } }).data.ended, true, 'a session belongs to one kiosk');
  assert.equal((await report(session, 'state=live', Buffer.from('<html>'))).status, 400);
  assert.equal((await report(session, 'state=everything', JPEG)).status, 400);
  assert.equal((await report(session, 'state=live', Buffer.concat([JPEG, Buffer.alloc(600 * 1024)]))).status, 413);

  // From outside the masjid, OpenMasjidOS's word opens it and our own cookie does not.
  const tunnel = { 'cf-ray': 'x', 'x-forwarded-proto': 'https', 'x-forwarded-host': 'apps.example.org' };
  const from = (cookie: string) => call(port, 'POST', `/kiosk/api/admin/devices/${kiosk}/remote`, { ...tunnel, cookie }, { takeOver: true });
  assert.equal((await from(admin.cookie)).status, 401);
  assert.equal((await from(`omos_session=${GOOD}`)).status, 200);
  assert.match((await audit())[0].actor, /^hasan \(OpenMasjidOS\)$/);
});

test('full tablet control is off until switched on, and needs a tablet that can always come back', { timeout: 60_000 }, async () => {
  const put = (body: unknown, headers = admin) => call(port, 'PUT', '/api/admin/remote-screen', headers, body);
  const start = async (headers = admin) => (await open({ takeOver: true }, headers)).json.data as { session: string; full: boolean; typing: boolean; fullWhyNot: string };
  const able = { remoteScreen: 'ready', fullControl: 'ready', remoteTyping: true };
  await put({ allow: true });
  await beat(able);
  const list = (await call(port, 'GET', '/api/admin/devices', admin)).json.data as { remoteFullAllowed: boolean };
  assert.equal(list.remoteFullAllowed, false);
  assert.deepEqual({ ...(await start()), session: '' }, { session: '', full: false, typing: false, fullWhyNot: '' });

  assert.equal((await put({ full: true }, {})).status, 401);
  assert.equal((await put({ full: true })).json.data?.remoteFullAllowed, true);
  assert.equal((await put({})).json.data?.remoteScreenAllowed, true, 'and the other switch is untouched');
  await beat();
  assert.equal((await start()).fullWhyNot, 'old_app');
  await beat({ remoteScreen: 'ready', fullControl: 'needs_home' });
  assert.deepEqual({ ...(await start()), session: '' }, { session: '', full: false, typing: false, fullWhyNot: 'needs_home' });
  await beat({ remoteScreen: 'ready', fullControl: 'a word from a newer app' });
  assert.equal((await start()).full, false);

  await beat(able);
  const { session, full, typing } = await start();
  assert.deepEqual([full, typing], [true, true]);
  const at = `/api/admin/devices/${kiosk}/remote/${session}`;
  const input = (body: unknown) => call(port, 'POST', `${at}/input`, admin, body);
  await report(session, `state=live&picture=1&app=${encodeURIComponent('Android\n Settings')}`, JPEG);
  const secret = 'wifi-pass-9431';
  assert.equal((await input({ kind: 'text', picture: 1, text: 'x'.repeat(201) })).status, 400);
  assert.equal((await input({ kind: 'key', picture: 1, key: 'power' })).status, 400);
  assert.equal((await input({ kind: 'text', picture: 1, text: secret })).status, 200);
  assert.deepEqual(await (await report(session, 'state=live&app=Settings')).json(), { data: { ended: false, commands: [{ kind: 'text', picture: 1, text: secret }], full: true } });

  await report(session, 'state=live&app=Settings&noShade=1');
  assert.equal((await call(port, 'GET', `${at}/frame`, admin)).headers['x-remote-about']?.includes('"noShade":true'), true);

  assert.equal((await put({ full: false })).status, 200);
  assert.equal((await call(port, 'GET', `${at}/frame`, admin)).json.data?.reason, 'full_off');
  const trail = JSON.stringify([(await call(port, 'GET', '/api/admin/audit', admin)).json, (await call(port, 'GET', `/api/admin/devices/${kiosk}/logs`, admin)).json]);
  assert.ok(!trail.includes(secret), 'what was typed is written nowhere');
  for (const words of ['full tablet control switched on', 'full tablet control switched off', 'full control of kiosk', 'Android Settings', 'full tablet control was switched off']) assert.ok(trail.includes(words), words);
});

test('from outside the masjid too, on OpenMasjidOS’s word; and it ends when the permission goes', { timeout: 60_000 }, async () => {
  const able = { remoteScreen: 'ready', fullControl: 'ready' };
  await beat(able);
  await call(port, 'PUT', '/api/admin/remote-screen', admin, { full: true });
  const tunnel = { 'cf-ray': 'x', 'x-forwarded-proto': 'https', 'x-forwarded-host': 'apps.example.org' };
  const from = (cookie: string) => call(port, 'POST', `/kiosk/api/admin/devices/${kiosk}/remote`, { ...tunnel, cookie }, { takeOver: true });
  assert.equal((await from(admin.cookie)).status, 401);
  const session = (await from(`omos_session=${GOOD}`)).json.data as { session: string; full: boolean };
  assert.equal(session.full, true);
  await beat({ remoteScreen: 'off' });
  assert.equal((await call(port, 'GET', `/api/admin/devices/${kiosk}/remote/${session.session}/frame`, admin)).json.data?.reason, 'service_off');
});

test('removing the kiosk, or switching the feature off, ends it', { timeout: 60_000 }, async () => {
  await beat();
  const session = (await open({ takeOver: true })).json.data?.session as string;
  await call(port, 'PUT', '/api/admin/remote-screen', admin, { allow: false });
  assert.equal((await call(port, 'GET', `/api/admin/devices/${kiosk}/remote/${session}/frame`, admin)).json.data?.reason, 'switched_off');
  await call(port, 'PUT', '/api/admin/remote-screen', admin, { allow: true });
  const next = (await open()).json.data?.session as string;
  assert.equal((await open()).json.data?.busy !== undefined, true, 'a second viewer is told');
  await call(port, 'DELETE', `/api/admin/devices/${kiosk}`, admin);
  assert.equal((await call(port, 'GET', `/api/admin/devices/${kiosk}/remote/${next}/frame`, admin)).json.data?.reason, 'kiosk_removed');
  assert.equal((await report(next, 'state=live', JPEG)).status, 401);
});
