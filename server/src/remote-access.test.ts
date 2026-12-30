// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 OpenMasjid-Solutions
//
// MANAGING KIOSK FROM OUTSIDE THE MASJID — against the real server, booted as a child process, with
// a stand-in for OpenMasjidOS that answers the three Fabric calls this needs.
//
// OpenMasjidOS serves an app over its Cloudflare tunnel at https://<apps' hostname>/<basePath>/…,
// prefix NOT stripped, with `cf-ray` and `x-forwarded-proto: https`. Its "Open" button gives the
// browser an `omos_session` access token for this app alone, which the platform vouches for at
// /api/auth/session only while the admin's two-step-verified remote session lives. The bug this
// pins: every /api route but the kiosk surface was refused over the tunnel — /api/session included —
// so pressing Open from the remote dashboard landed on a password form that could never work.
//
// What must hold now: OpenMasjidOS's word signs the admin in from outside; the local password, setup
// and the Fabric stay LAN-only in every spelling; a local session (above all a password one) counts
// for nothing over the tunnel; and nothing about the LAN changes.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { hashPassword } from './auth';
import { config } from './config';
import { cachedFabricSite, fetchFabricSite } from './fabric';
import { GOOD, SECRET, boot as bootServer, call, platform, platformUrl, sessionCookie, shutDown } from './testing/harness';

const PASSWORD = 'correct horse battery';
const TUNNEL = { 'cf-ray': '8f00test-LHR', 'x-forwarded-proto': 'https', 'x-forwarded-host': 'apps.example.org' };

const boot = async () => (await bootServer()).port;

let port = 0;
let lanCookie = '';

before(async () => {
  // A local admin password from before this install was linked to OpenMasjidOS. It can't be made any
  // more once it is (see setup-outage.test.ts), but one that exists goes on working.
  ({ port } = await bootServer({ seed: (store) => store.setAdmin(hashPassword(PASSWORD)) }));
});

after(shutDown);

test('a jump link keeps its query, on the LAN and behind the base path', { timeout: 30_000 }, async () => {
  for (const [p, headers] of [['/?go=kiosks&item=k1&open=flash', {}], ['/kiosk/?go=kiosks&item=k1&open=flash', TUNNEL]] as const) {
    const r = await call(port, 'GET', p, headers);
    assert.equal(r.status, 200, `${p}: ${r.status} ${r.headers.location ?? ''}`);
    assert.match(r.text, /<title>Kiosk/);
  }
  // Without the slash it may be sent on, but never without what was asked for.
  const bare = await call(port, 'GET', '/kiosk?go=kiosks', TUNNEL);
  if (bare.status !== 200) assert.match(String(bare.headers.location), /\?go=kiosks$/);
});

test('on the LAN nothing changes: password login, the admin API, and the SSO upgrade', { timeout: 30_000 }, async () => {
  const login = await call(port, 'POST', '/api/login', {}, { password: PASSWORD });
  assert.equal(login.status, 200);
  lanCookie = sessionCookie(login) ?? '';
  assert.ok(lanCookie, 'a password login sets our session cookie');

  assert.equal((await call(port, 'GET', '/api/admin/devices', { cookie: lanCookie })).status, 200);
  assert.equal((await call(port, 'GET', '/api/admin/devices')).status, 401);

  const s = await call(port, 'GET', '/api/session', { cookie: lanCookie });
  assert.equal(s.json.data?.authed, true);
  assert.equal(s.json.data?.remote, false);

  // Pressing Open in the dashboard on the LAN still mints our short SSO session, as before.
  const sso = await call(port, 'GET', '/api/session', { cookie: `omos_session=${GOOD}` });
  assert.equal(sso.json.data?.authed, true);
  assert.ok(sessionCookie(sso), 'the LAN SSO upgrade still mints a session');

  // Signing out on the LAN clears the one cookie at the root, as it always has.
  const out = await call(port, 'POST', '/api/logout', { cookie: lanCookie });
  const cleared = ([] as string[]).concat(out.headers['set-cookie'] ?? []);
  assert.equal(cleared.length, 1);
  assert.match(cleared[0], /^omkiosk_session=;.*Path=\/(;|$)/);

  // The LAN gets the page as built, with no base path.
  const page = await call(port, 'GET', '/');
  assert.equal(page.status, 200);
  assert.ok(!page.text.includes('<base'), 'no base path on the LAN');
});

test('on the LAN a change must come from this page — not another port on the same host', { timeout: 30_000 }, async () => {
  const cookie = sessionCookie(await call(port, 'POST', '/api/login', {}, { password: PASSWORD })) ?? '';
  const self = `http://127.0.0.1:${port}`;
  const post = (h: Record<string, string>) => call(port, 'POST', '/api/admin/test-alert', { cookie, ...h });
  // What another app's page on this host sends: same SITE (the cookie goes with it), no preflight.
  assert.equal((await post({ 'sec-fetch-site': 'same-site', origin: 'http://127.0.0.1:9443' })).status, 403);
  // A browser too old for Sec-Fetch-Site is judged by Origin.
  assert.equal((await post({ origin: 'http://127.0.0.1:9443' })).status, 403);
  // The panel itself, new browser and old.
  assert.equal((await post({ 'sec-fetch-site': 'same-origin', origin: self })).status, 200);
  assert.equal((await post({ origin: self })).status, 200);
  // Behind the OpenMasjidOS HTTPS proxy, which forwards the real host and scheme.
  const proxied = { 'x-forwarded-proto': 'https', 'x-forwarded-host': '192.168.1.50:17878' };
  assert.equal((await post({ ...proxied, origin: 'https://192.168.1.50:17878' })).status, 200);
  assert.equal((await post({ ...proxied, origin: 'https://192.168.1.50:9443' })).status, 403);
  // Reads are not changes.
  assert.equal((await call(port, 'GET', '/api/admin/devices', { cookie, 'sec-fetch-site': 'same-site' })).status, 200);
});

test('opened from the remote dashboard, OpenMasjidOS signs the admin in — no password', { timeout: 30_000 }, async () => {
  const s = await call(port, 'GET', '/kiosk/api/session', { ...TUNNEL, cookie: `omos_session=${GOOD}` });
  assert.equal(s.status, 200, 'the session route answers over the tunnel');
  assert.equal(s.json.data?.authed, true);
  assert.equal(s.json.data?.remote, true);
  assert.equal((s.json.data?.sso as { username?: string }).username, 'hasan');
  assert.equal(sessionCookie(s), null, 'nothing is minted over the tunnel — the platform is asked every time');

  // Every admin feature, under the prefix: a read, a write, the CSV download.
  const auth = { ...TUNNEL, cookie: `omos_session=${GOOD}` };
  assert.equal((await call(port, 'GET', '/kiosk/api/admin/devices', auth)).status, 200);
  assert.equal((await call(port, 'GET', '/kiosk/api/admin/payments', auth)).status, 200);
  assert.equal((await call(port, 'PUT', '/kiosk/api/admin/remote', auth, { allowAdoption: false })).status, 200);
  platform.shell = { v: 1, masjidName: 'Masjid An-Noor', apps: [{ id: 'display', name: 'Display', running: false }] };
  const shell = await call(port, 'GET', '/kiosk/api/admin/shell', auth);
  assert.deepEqual(shell.json.data, { appId: 'kiosk', masjidName: 'Masjid An-Noor', apps: [{ id: 'display', name: 'Display', running: false }] });
  assert.ok(!shell.text.includes('127.0.0.1'), 'the network address stays on the network');
  // Not without the dashboard's word, from outside or in.
  assert.equal((await call(port, 'GET', '/kiosk/api/admin/shell', TUNNEL)).status, 401);
  assert.equal((await call(port, 'GET', '/api/admin/shell')).status, 401);
  const csv = await call(port, 'GET', '/kiosk/api/admin/donations.csv', auth);
  assert.equal(csv.status, 200);
  assert.match(String(csv.headers['content-type']), /text\/csv/);

  // The page itself comes with the prefix, so its assets and API calls stay under it.
  const page = await call(port, 'GET', '/kiosk/', TUNNEL);
  assert.equal(page.status, 200);
  assert.ok(page.text.includes('<base href="/kiosk/">'));
  assert.ok(page.text.includes('window.__OMOS_BASE__="/kiosk"'));

  // Signing out from there clears our cookie at the root AND under the base path.
  const out = await call(port, 'POST', '/kiosk/api/logout', TUNNEL);
  assert.equal(out.status, 200);
  const cleared = ([] as string[]).concat(out.headers['set-cookie'] ?? []).filter((c) => c.startsWith('omkiosk_session=;'));
  assert.ok(cleared.some((c) => /Path=\/(;|$)/.test(c)), 'cleared at /');
  assert.ok(cleared.some((c) => /Path=\/kiosk(;|$)/.test(c)), 'cleared at /kiosk');
});

// Through the tunnel every app and the dashboard share ONE hostname, and the platform strips only its
// own cookies — so a session of ours set there with Path=/ would be sent to every other app's server,
// which could replay it. So: none is ever set there, and one replayed there opens nothing.
test('over the tunnel no session of ours is ever set, and a replayed one opens nothing', { timeout: 30_000 }, async () => {
  for (const [method, p] of [
    ['GET', '/kiosk/api/session'],
    ['GET', '/kiosk/api/admin/devices'],
    ['GET', '/kiosk/'],
  ] as const) {
    const r = await call(port, method, p, { ...TUNNEL, cookie: `omos_session=${GOOD}` });
    assert.equal(r.status, 200);
    assert.equal(sessionCookie(r), null, `${method} ${p} must not set a session cookie`);
  }
  // A session another app's server lifted from a request and replays against us from outside — even
  // a freshly minted SSO one — counts for nothing without the platform vouching.
  const sso = await call(port, 'GET', '/api/session', { cookie: `omos_session=${GOOD}` });
  const minted = sessionCookie(sso);
  assert.ok(minted);
  assert.equal((await call(port, 'GET', '/kiosk/api/admin/devices', { ...TUNNEL, cookie: minted })).status, 401);
  assert.equal((await call(port, 'GET', '/kiosk/api/session', { ...TUNNEL, cookie: minted })).json.data?.authed, false);
});

test('over the tunnel a local session counts for nothing — only the platform vouching does', { timeout: 30_000 }, async () => {
  assert.ok(lanCookie);
  // The password session that works on the LAN, presented from outside.
  assert.equal((await call(port, 'GET', '/kiosk/api/admin/devices', { ...TUNNEL, cookie: lanCookie })).status, 401);
  // …with a platform token the platform does not vouch for.
  assert.equal((await call(port, 'GET', '/kiosk/api/admin/devices', { ...TUNNEL, cookie: `${lanCookie}; omos_session=a1.forged.mac` })).status, 401);
  // …with nothing at all.
  assert.equal((await call(port, 'GET', '/kiosk/api/admin/devices', TUNNEL)).status, 401);
  assert.equal((await call(port, 'POST', '/kiosk/api/admin/devices/pair-code', TUNNEL)).status, 401);

  const s = await call(port, 'GET', '/kiosk/api/session', { ...TUNNEL, cookie: lanCookie });
  assert.equal(s.json.data?.authed, false, 'a password session does not sign anyone in from outside');
  assert.equal(s.json.data?.remote, true);

  // A change posted from another origin — a sibling subdomain is same-SITE, so the platform's Lax
  // token rides along — is refused; from the panel's own origin it goes through.
  const good = { ...TUNNEL, cookie: `omos_session=${GOOD}` };
  assert.equal((await call(port, 'PUT', '/kiosk/api/admin/remote', { ...good, origin: 'https://www.example.org' }, { allowAdoption: false })).status, 403);
  assert.equal((await call(port, 'PUT', '/kiosk/api/admin/remote', { ...good, origin: 'https://apps.example.org' }, { allowAdoption: false })).status, 200);

  // `cf-ray` alone marks a request as the tunnel's, prefix or not — a stricter rule, never a looser one.
  assert.equal((await call(port, 'GET', '/api/admin/devices', { 'cf-ray': 'x', cookie: lanCookie })).status, 401);
});

test('the password, setup and the Fabric stay LAN-only over the tunnel, in every spelling', { timeout: 30_000 }, async () => {
  const pw = { password: PASSWORD };
  for (const [method, p] of [
    ['POST', '/kiosk/api/login'],
    ['POST', '/kiosk/api/setup'],
    ['POST', '/kiosk/%61pi/login'],
    ['POST', '/kiosk/ap%69/login'],
    ['POST', '/kiosk/%2561pi/login'],
    ['POST', '/kiosk/api/%6cogin'],
    ['POST', '/kiosk/api/admin/../login'],
    ['POST', '/kiosk/api/admin/%2e%2e/login'],
    ['POST', '/kiosk/api/kiosk/../setup'],
    ['POST', '/kiosk//api/login'],
    ['POST', '/kiosk/fabric/commands/run'],
    ['GET', '/kiosk/api/fabric/site'],
  ] as const) {
    const r = await call(port, method, p, { ...TUNNEL, cookie: `omos_session=${GOOD}` }, pw);
    assert.equal(r.status, 404, `${method} ${p} must be refused over the tunnel (got ${r.status})`);
    assert.equal(sessionCookie(r), null);
  }
  // A LAN client that sends `cf-ray` gets the tunnel's rules too.
  assert.equal((await call(port, 'POST', '/api/login', { 'cf-ray': 'x' }, pw)).status, 404);
});

test('a forged header cannot decide where plain HTTP visitors are sent', { timeout: 60_000 }, async () => {
  const fresh = await boot(); // its own server: the address it learns is process-wide
  const HOST = '192.168.1.50';
  const visit = async () => {
    const r = await call(fresh, 'GET', '/new?x=1', { host: `${HOST}:7878` });
    return [r.status, r.headers.location];
  };
  const https = (p: string, h: Record<string, string> = {}) =>
    call(fresh, 'GET', '/api/session', { 'x-forwarded-proto': 'https', 'x-forwarded-host': `${HOST}:${p}`, ...h });

  // Typed by anyone who can reach this port: learned nothing, so nobody is redirected.
  await https('6666');
  await https('6666', { cookie: 'omkiosk_session=forged', 'x-device-token': 'a'.repeat(64) });
  assert.equal((await visit())[0], 200);

  // A signed-in admin through the platform's proxy is believed, and a stranger cannot undo it.
  const cookie = sessionCookie(await call(fresh, 'GET', '/api/session', { cookie: `omos_session=${GOOD}` }));
  assert.ok(cookie);
  await https('8443', { cookie });
  await https('6666');
  // Temporary, or a browser would keep the old port after the platform moves us.
  assert.deepEqual(await visit(), [307, `https://${HOST}:8443/new?x=1`]);

  // So is a paired tablet, which is what checks in every ten seconds.
  const code = (await call(fresh, 'POST', '/api/admin/devices/pair-code', { cookie })).json.data?.code;
  const paired = await call(fresh, 'POST', '/api/kiosk/pair', {}, { code });
  await https('8444', { 'x-device-token': String(paired.json.data?.deviceToken) });
  assert.deepEqual(await visit(), [307, `https://${HOST}:8444/new?x=1`]);
});

test('a refusal from the platform is "could not ask", never "remote access is off"', { timeout: 60_000 }, async () => {
  // A second server that starts while the platform will not say where it is served.
  platform.siteStatus = 503;
  const cold = await boot();

  // Its first tunnel request cannot be routed; it is told to retry rather than handed a page whose
  // every path would reach the OpenMasjidOS dashboard instead of us.
  const first = await call(cold, 'GET', '/kiosk/', TUNNEL);
  assert.equal(first.status, 503);
  assert.ok(!first.text.includes('<html'), 'never the panel without its base path');

  // The platform answers again: the next request learns the base path and is sent back to the same
  // address, which now routes — no minute-long wait for the refresh timer.
  platform.siteStatus = 200;
  await new Promise((r) => setTimeout(r, 2_100)); // past the refresh throttle
  const healed = await call(cold, 'GET', '/kiosk/api/session?x=1', { ...TUNNEL, cookie: `omos_session=${GOOD}` });
  assert.equal(healed.status, 307);
  assert.equal(healed.headers.location, '/kiosk/api/session?x=1');
  const again = await call(cold, 'GET', '/kiosk/api/session?x=1', { ...TUNNEL, cookie: `omos_session=${GOOD}` });
  assert.equal(again.json.data?.authed, true);

  // And once it is known, a platform hiccup does not forget it (it used to be cached as "off").
  Object.assign(config, { omosBaseUrl: platformUrl(), omosAppSecret: SECRET }); // point this process at the stand-in too
  assert.equal((await fetchFabricSite(true)).basePath, '/kiosk');
  platform.siteStatus = 429;
  await fetchFabricSite(true);
  assert.equal(cachedFabricSite().basePath, '/kiosk');
  platform.siteStatus = 200;
});
