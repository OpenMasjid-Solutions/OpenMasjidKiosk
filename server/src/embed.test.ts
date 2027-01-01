// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 OpenMasjid-Solutions
//
// THE PANEL INSIDE THE DASHBOARD'S OWN PAGE (web/src/embed.ts). First its rules, then the built panel in a
// real frame on another https address, with the page around it standing in for OpenMasjidOS.
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { every, keepClaim, paused, placeOf, readMessage, settle, showing, startBridge, trustedParent } from '../../web/src/embed';
import { jumpLink, pageLink, panelRoute } from '../../web/src/routes';
import { holdUnsaved, okToLeave, onUnsaved, setUnsaved } from '../../web/src/unsaved';
import { dist, missing, openBrowser, skip } from './testing/browser';
import { boot, call, GOOD, platformUrl, shutDown } from './testing/harness';

after(shutDown);

const HTTPS = { protocol: 'https:', hostname: '192.168.1.50' };

test('only the dashboard our own server names is believed, and only on the masjid’s network', () => {
  const ok = 'https://192.168.1.50';
  assert.equal(trustedParent(ok, 'http://192.168.1.50', HTTPS, ''), ok);
  assert.equal(trustedParent('https://omos.local', 'http://192.168.1.50', { protocol: 'https:', hostname: 'omos.local' }, ''), 'https://omos.local', 'opened by another of its names');
  assert.equal(trustedParent('https://os.masjid.test:9443', 'https://os.masjid.test:9443', HTTPS, ''), 'https://os.masjid.test:9443');
  for (const claim of ['', '*', 'null', 'https://evil.test', 'http://192.168.1.50', 'https://192.168.1.50:8443', 'https://192.168.1.50.evil.test', 'https://192.168.1.50/', 'https://evil.test#https://192.168.1.50']) {
    assert.equal(trustedParent(claim, 'http://192.168.1.50', HTTPS, ''), '', claim);
  }
  assert.equal(trustedParent(ok, '', HTTPS, ''), '', 'standalone');
  assert.equal(trustedParent(ok, 'http://192.168.1.50', HTTPS, '/kiosk'), '', 'from outside');
  assert.equal(trustedParent(ok, 'http://192.168.1.50', { ...HTTPS, protocol: 'http:' }, ''), '');
});

test('a message counts only from that window at that address, and can only name a page of ours', () => {
  const win = {};
  const from = 'https://192.168.1.50';
  const say = (data: unknown, o: { origin?: string; source?: unknown } = {}) => readMessage({ origin: from, source: win, data, ...o }, from, win);
  const nav = (p: unknown) => ({ ns: 'omos-embed', v: 1, type: 'navigate', path: p });
  assert.deepEqual(say(nav('/?go=kiosks')), { type: 'navigate', path: '/?go=kiosks' });
  assert.deepEqual(say({ ns: 'omos-embed', v: 1, type: 'appearance', theme: 'dark' })?.type, 'appearance');
  const hide = { ns: 'omos-embed', v: 1, type: 'visibility', visible: false };
  assert.deepEqual(say(hide), { type: 'visibility', visible: false });
  assert.equal(say(hide, { origin: 'https://evil.test' }), null);
  assert.equal(say(hide, { source: {} }), null);
  assert.equal(say({ ...hide, visible: 'no' }), null);
  assert.equal(say(nav('/'), { origin: 'https://evil.test' }), null);
  assert.equal(say(nav('/'), { source: {} }), null);
  assert.equal(readMessage({ origin: '', source: win, data: nav('/') }, '', win), null, 'not framed: nobody is believed');
  for (const p of ['//evil.test', 'https://evil.test', 'javascript:alert(1)', '/\\evil.test', '/api/logout', '/?go=x#y', 7, null]) assert.equal(say(nav(p)), null, String(p));
  for (const d of [null, 'navigate', { ...nav('/'), ns: 'other' }, { ...nav('/'), v: 2 }, { ...nav('/'), type: 'open-os' }]) assert.equal(say(d), null);
});

test('every page has an address the dashboard accepts, and it leads back to that page', () => {
  // isAppTarget in OpenMasjidOS (packages/core/src/apps/paths.ts).
  const accepted = (to: string) => to.length <= 2048 && /^\/(?:[\w~-][\w.~-]*(?:\/[\w~-][\w.~-]*)*\/?)?(?:\?[\x21-\x7e]*)?$/.test(to) && !/[\\#]|\/\//.test(to);
  for (const hash of ['', '#dashboard', '#kiosks', '#kiosks/a b', '#appeals', '#campaign/new', '#campaign/don_%2F%2Fx', '#donations', '#donations/monthly', '#donations/pi_1', '#donations/ü', '#settings', '#settings/kiosks', '#settings/remote', '#settings/<b>', '#settings//x', '#devices', '#nonsense', '#kiosks/%']) {
    const link = placeOf({ pathname: '/', search: '', hash });
    assert.ok(accepted(link), `${hash} → ${link}`);
    const back = jumpLink(link.slice(1))?.route ?? panelRoute('');
    assert.equal(pageLink(back), link, hash);
    if (!hash.includes('<') && !hash.includes('//')) assert.deepEqual(back, panelRoute(hash), hash);
  }
  assert.equal(placeOf({ pathname: '/', search: '', hash: '#settings/kiosks' }), '/?go=settings/kiosks');
  assert.equal(placeOf({ pathname: '/new', search: '', hash: '' }), '/new');
});

test('the dashboard hears when there starts and stops being something to lose', () => {
  (globalThis as { window?: unknown }).window = { addEventListener() {}, removeEventListener() {}, confirm: () => true };
  const heard: boolean[] = [];
  const stop = onUnsaved((d) => heard.push(d));
  setUnsaved(true);
  const release = holdUnsaved(true)!;
  setUnsaved(false);
  assert.deepEqual(heard, [true], 'a box is still half typed');
  assert.equal(okToLeave(), true, 'which this panel itself never asked about');
  release();
  setUnsaved(true);
  okToLeave();
  assert.deepEqual(heard, [true, false, true, false]);
  stop();
  delete (globalThis as { window?: unknown }).window;
});

test('out of sight nothing ticks, and back in sight it catches up once', (t) => {
  t.mock.timers.enable({ apis: ['setInterval'] });
  const from = 'https://box.test';
  const parent = { postMessage() {} };
  const location = { protocol: 'https:', hostname: 'box.test', origin: 'https://box.test:8452', pathname: '/', search: '', hash: '' };
  const win = Object.assign(new EventTarget(), { top: {}, parent, location });
  const doc = Object.assign(new EventTarget(), { visibilityState: 'visible' });
  const g = globalThis as Record<string, unknown>;
  Object.assign(g, { window: win, document: doc });
  const tell = (visible: boolean, o: { origin?: string; source?: unknown } = {}) =>
    win.dispatchEvent(Object.assign(new Event('message'), { origin: from, source: parent, data: { ns: 'omos-embed', v: 1, type: 'visibility', visible }, ...o }));
  let ticks = 0;

  // On its own, a browser tab behind another goes on as before.
  const alone = every(1000, () => ticks++);
  doc.visibilityState = 'hidden';
  doc.dispatchEvent(new Event('visibilitychange'));
  t.mock.timers.tick(2000);
  assert.deepEqual([ticks, showing(), paused()], [2, false, false]);
  alone();
  doc.visibilityState = 'visible';

  keepClaim({ embed: 1, parentOrigin: from });
  settle('http://box.test', '');
  const stopBridge = startBridge('http://box.test', () => {});
  ticks = 0;
  const stop = every(1000, () => ticks++);
  tell(false, { origin: 'https://evil.test' });
  tell(false, { source: {} });
  t.mock.timers.tick(1000);
  assert.deepEqual([ticks, paused()], [1, false], 'a stranger can’t hide it');
  tell(false);
  t.mock.timers.tick(60_000);
  assert.deepEqual([ticks, paused()], [1, true]);
  tell(true, { origin: 'https://evil.test' });
  assert.equal(paused(), true);
  doc.visibilityState = 'hidden';
  tell(true);
  assert.equal(ticks, 1, 'the browser tab itself is behind another');
  doc.visibilityState = 'visible';
  doc.dispatchEvent(new Event('visibilitychange'));
  assert.equal(ticks, 2);
  tell(true);
  assert.equal(ticks, 2, 'once');
  t.mock.timers.tick(1000);
  assert.equal(ticks, 3);
  stop();
  tell(false);
  tell(true);
  assert.equal(ticks, 3);
  stopBridge();
  delete g.window;
  delete g.document;
});

test('a frame on the dashboard’s port is ordinary network traffic, and its port is never given to tablets', { timeout: 60_000 }, async () => {
  const token = 'ab'.repeat(32);
  const { port } = await boot({ seed: (s) => void s.createDevice({ name: 'Foyer', platform: 'android', tokenHash: s.hashDeviceToken(token) }) });
  const via = (host: string) => ({ 'x-forwarded-proto': 'https', 'x-forwarded-host': host, cookie: `omos_session=${GOOD}` });
  const address = async () => (await call(port, 'GET', '/api/app', via('box:8452'))).json.data;
  const session = await call(port, 'GET', '/api/session', { ...via('box:8452'), 'x-kiosk-framed': '1' });
  assert.deepEqual([session.json.data?.authed, session.json.data?.remote], [true, false], 'not taken for the tunnel');
  const cookie = `${String(session.headers['set-cookie']).split(';')[0]}`;
  await call(port, 'GET', '/api/admin/devices', { ...via('box:8452'), cookie, 'x-kiosk-framed': '1' });
  await call(port, 'GET', '/api/public/logo', { ...via('box:8452'), cookie });
  assert.equal((await address())?.httpsAddress, '');
  assert.equal((await address())?.dashboardUrl, platformUrl());
  await call(port, 'GET', '/api/admin/devices', { ...via('box:8443'), cookie });
  assert.equal((await address())?.httpsAddress, 'https://box:8443', 'the panel on its own address');
  await call(port, 'POST', '/api/kiosk/heartbeat', { ...via('box:8444'), 'x-device-token': token }, { appVersion: '1' });
  assert.equal((await address())?.httpsAddress, 'https://box:8444', 'a tablet');
  assert.equal((await call(port, 'GET', '/api/app', { ...via('apps.example.org'), 'cf-ray': 'x' })).json.data?.httpsAddress, '', 'not told outside');
});

// ── In a real frame ──
const openssl = ['openssl', 'C:/Program Files/Git/mingw64/bin/openssl.exe'].find((p) => {
  try {
    return !!execFileSync(p, ['version']);
  } catch {
    return false;
  }
});

test('in the dashboard’s page: one top bar, one history, and nothing for a page that isn’t the dashboard', { skip: skip || (!openssl && !process.env.CI && 'no openssl'), timeout: 120_000 }, async () => {
  assert.equal(missing, '');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kiosk-tls-'));
  const pem = (f: string) => path.join(dir, f);
  execFileSync(openssl!, ['req', '-x509', '-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:prime256v1', '-nodes', '-days', '2', '-subj', '/CN=box.test', '-keyout', pem('key'), '-out', pem('cert')], { stdio: 'ignore', env: { ...process.env, MSYS_NO_PATHCONV: '1' } });
  const tls = { key: fs.readFileSync(pem('key')), cert: fs.readFileSync(pem('cert')) };
  const token = 'cd'.repeat(32);
  let kiosk = '';
  const { port } = await boot({
    env: { PUBLIC_DIR: dist },
    seed: (s) => {
      kiosk = s.createDevice({ name: 'Foyer', platform: 'android', tokenHash: s.hashDeviceToken(token) }).id;
      s.recordDonation({ paymentIntentId: 'pi_1', deviceId: kiosk, amountMinor: 500, currency: 'USD', kind: 'one-time', status: 'succeeded' });
    },
  });
  const served: https.Server[] = [];
  const serve = async (on: http.RequestListener) => {
    const s = https.createServer(tls, on);
    served.push(s);
    await new Promise<void>((r) => s.listen(0, '127.0.0.1', r));
    return (s.address() as AddressInfo).port;
  };
  // What OpenMasjidOS's port for the frame does to our answers (its system/embed.ts).
  const asked: string[] = [];
  const framePort = await serve((req, res) => {
    asked.push(req.url!);
    const up = http.request({ host: '127.0.0.1', port, method: req.method, path: req.url, headers: { ...req.headers, 'x-forwarded-proto': 'https', 'x-forwarded-host': req.headers.host } }, (r) => {
      const h: http.IncomingHttpHeaders = { ...r.headers, 'content-security-policy': String(r.headers['content-security-policy']).replace(/frame-ancestors [^;]*/, 'frame-ancestors https:') };
      delete h['x-frame-options'];
      res.writeHead(r.statusCode!, h);
      r.pipe(res);
    });
    up.on('error', () => res.destroy());
    req.pipe(up);
  });
  const app = `https://box.test:${framePort}`;
  // The dashboard's page (its FramedApp.tsx): it keeps the address, and the app keeps the steps.
  const dashPort = await serve((req, res) => {
    const claim = new URL(req.url!, 'https://x').searchParams.get('claim');
    res.writeHead(200, { 'content-type': 'text/html' });
    res.end(`<!doctype html><meta name="viewport" content="width=device-width"><body style="margin:0;overflow:hidden"><div style="height:48px">OpenMasjidOS</div><script>
      window.said = [];
      const f = document.createElement('iframe');
      f.sandbox = 'allow-scripts allow-same-origin allow-forms allow-popups allow-popups-to-escape-sandbox allow-downloads allow-modals';
      f.allow = 'fullscreen; clipboard-write';
      f.style = 'display:block;border:0;width:100vw;height:calc(100vh - 48px)';
      const place = () => location.pathname.slice('/apps/kiosk'.length) + location.search || '/';
      const omos = btoa(JSON.stringify({ theme: 'light', s: 'plain', embed: 1, parentOrigin: ${claim ? `'${claim}'` : 'location.origin'} }));
      f.src = '${app}' + (${claim ? "'/'" : 'place()'}) + '#omos=' + omos.replace(/=+$/, '');
      window.tell = (m) => f.contentWindow.postMessage({ ns: 'omos-embed', v: 1, ...m }, '${app}');
      addEventListener('message', (e) => {
        if (e.origin !== '${app}') return;
        said.push(e.data);
        if (/ready|route/.test(e.data.type)) history.replaceState(null, '', '/apps/kiosk' + (e.data.path === '/' ? '' : e.data.path));
      });
      addEventListener('popstate', () => tell({ type: 'navigate', path: place() }));
      document.body.append(f);
    </script>`);
  });

  const b = await openBrowser(['--ignore-certificate-errors', '--window-size=1280,800', `--host-resolver-rules=MAP box.test:443 127.0.0.1:${dashPort}, MAP evil.test:443 127.0.0.1:${dashPort}, MAP box.test 127.0.0.1`]);
  try {
    const inApp = (js: string) => b.runIn(app, js);
    const shows = (js: string, what: string) => b.see(js, what, app);
    const title = (t: string) => shows(`document.querySelector('h1')?.textContent === ${JSON.stringify(t)}`, t);
    const heard = async (type: string) => ((await b.run(`said.filter((m) => m.type === '${type}')`)) as { path: string; dirty: boolean }[]).map((m) => m.path ?? m.dirty ?? true);
    const barSays = (p: string) => b.see(`location.pathname + location.search === '/apps/kiosk${p}'`, `the address /apps/kiosk${p}`);
    const beat = () => call(port, 'POST', '/api/kiosk/heartbeat', { 'x-device-token': token, 'x-forwarded-proto': 'https', 'x-forwarded-host': 'box.test:8443' }, { appVersion: '1', remoteScreen: 'ready' });
    await beat();
    await b.send('Network.setCookie', { name: 'omos_session', value: GOOD, url: 'https://box.test/' });

    // Somebody else's page: signed out there, and not a word to it.
    await b.send('Page.navigate', { url: 'https://evil.test/apps/kiosk' });
    await shows(`!!document.querySelector('.auth-card .c-btn')`, 'the sign-in card');
    assert.deepEqual(await b.run('said'), []);
    // On our own host, naming somebody else: the ordinary panel.
    await b.send('Page.navigate', { url: 'https://box.test/apps/kiosk?claim=https://evil.test' });
    await shows(`!!document.querySelector('.c-topbar')`, 'our own top bar');
    await inApp(`document.querySelector('.c-rail a[href="#kiosks"]').click()`);
    await title('Kiosks');
    await b.run(`tell({ type: 'navigate', path: '/?go=donations' })`);
    await new Promise((r) => setTimeout(r, 300));
    await title('Kiosks');
    assert.deepEqual(await b.run('said'), []);

    // The dashboard, at a page of ours.
    await b.send('Page.navigate', { url: 'https://box.test/apps/kiosk?go=settings/kiosks' });
    await title('Kiosk settings');
    assert.deepEqual(await heard('ready'), ['/?go=settings/kiosks']);
    await b.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 1, mobile: true });
    assert.deepEqual(await inApp(`[document.querySelectorAll('.c-topbar, .c-phone-apps').length, document.documentElement.scrollWidth, document.querySelector('.c-rail').getBoundingClientRect().bottom === innerHeight]`), [0, 390, true], 'on a phone the dashboard draws both');
    for (const style of ['colorful', 'plain']) {
      for (const tab of ['dashboard', 'kiosks', 'appeals', 'donations', 'settings']) {
        const mark = `(async () => { document.documentElement.dataset.style = '${style}'; const el = document.querySelector('.c-rail a[href="#${tab}"]'); const was = document.querySelector('.c-rail [aria-current]'); was.removeAttribute('aria-current'); el.setAttribute('aria-current', 'page'); const s = getComputedStyle(el, '::after').content; el.removeAttribute('aria-current'); was.setAttribute('aria-current', 'page'); return s; })()`;
        assert.equal(await inApp(mark), 'none', `${tab}, ${style}: no mark on the bottom bar`);
      }
    }
    await inApp(`document.documentElement.dataset.style = 'plain'`);
    await b.send('Emulation.clearDeviceMetricsOverride');
    assert.equal(await inApp(`document.querySelectorAll('.c-topbar').length`), 0);
    assert.deepEqual(await inApp(`(({ top, bottom }) => [top, bottom === innerHeight])(document.querySelector('.c-main').getBoundingClientRect())`), [0, true], 'it fills the frame');
    assert.equal(await inApp('location.hash'), '#settings/kiosks');

    // Its look, without a reload.
    assert.deepEqual(await inApp('[document.documentElement.dataset.theme, document.documentElement.dataset.style]'), ['light', 'plain']);
    await inApp('window.same = 1');
    await b.run(`tell({ type: 'appearance', theme: 'dark', accent: 'rose', style: 'colorful', lang: 'ar' })`);
    await shows(`document.documentElement.dataset.theme === 'dark' && document.documentElement.dataset.style === 'colorful' && document.documentElement.dir === 'rtl'`, 'the new look');
    await b.run(`tell({ type: 'appearance', theme: 'dark', accent: 'rose', style: 'colorful', lang: 'en' })`);

    // Our own steps are the tab's steps: one Back each.
    await inApp(`document.querySelector('.c-rail a[href="#kiosks"]').click()`);
    await barSays('/?go=kiosks');
    await inApp(`document.querySelector('.c-rail a[href="#donations"]').click()`);
    await title('Donations');
    const steps = await b.run('history.length');
    await b.run('history.back()');
    await title('Kiosks');
    await b.run('history.back()');
    await title('Kiosk settings');
    await b.run('history.forward()');
    await title('Kiosks');
    await b.run(`tell({ type: 'navigate', path: '/?go=donations/monthly' })`);
    await shows(`location.hash === '#donations/monthly'`, 'Monthly');
    await b.run(`tell({ type: 'navigate', path: '/new' })`);
    await title('Set up your kiosk tablet');
    assert.equal(await inApp(`document.querySelector('.server-addr__url')?.textContent`), 'https://box.test:8443', 'the address tablets can use');
    const copy = await inApp(`(({ left, top, width, height }) => ({ x: left + width / 2, y: top + height / 2 }))((() => { const x = document.querySelector('.server-addr button'); x.scrollIntoView({ block: 'center' }); return x.getBoundingClientRect(); })())`);
    for (const type of ['mousePressed', 'mouseReleased']) await b.send('Input.dispatchMouseEvent', { type, x: copy.x, y: copy.y + 48, button: 'left', clickCount: 1 });
    await shows(`document.querySelector('.server-addr [role=status]').textContent === 'Address copied.'`, 'copied');
    await b.run(`tell({ type: 'navigate', path: '/?go=kiosks' })`);
    await title('Kiosks');
    assert.equal(await b.run('history.length'), steps, 'being told where to go adds no step');
    assert.equal(await inApp('window.same'), 1, 'never reloaded');

    // Keys and links that are the dashboard's.
    await inApp(`document.body.dispatchEvent(new KeyboardEvent('keydown', { key: '/', code: 'Slash', bubbles: true, cancelable: true }))`);
    await inApp(`document.querySelector('.c-page input')?.dispatchEvent(new KeyboardEvent('keydown', { key: '/', code: 'Slash', bubbles: true, cancelable: true }))`);
    await b.see(`said.some((m) => m.type === 'search')`, 'the search key');
    assert.equal((await heard('search')).length, 1, 'not while typing');
    await b.run(`tell({ type: 'navigate', path: '/?go=settings/payments' })`);
    await shows(`!!document.querySelector('.os-link')`, 'a link to OpenMasjidOS');
    await inApp(`document.querySelector('.os-link').click()`);
    await b.see(`said.some((m) => m.type === 'open-os' && m.path === '/settings/payments')`, 'the link, handed over');

    // Something typed.
    await b.run(`tell({ type: 'navigate', path: '/?go=settings/masjid' })`);
    await shows(`!!document.querySelector('#mj-city')`, 'the form');
    const write = (sel: string, v: string) => inApp(`(() => { const i = document.querySelector('${sel}'); Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(i, '${v}'); i.dispatchEvent(new Event('input', { bubbles: true })); })()`);
    await write('#mj-city', 'Leeds');
    await b.see(`said.at(-1).type === 'unsaved' && said.at(-1).dirty`, 'unsaved');
    b.answer.leave = false;
    await b.run(`history.replaceState(null, '', '/apps/kiosk?go=kiosks'); tell({ type: 'navigate', path: '/?go=kiosks' })`);
    await b.see(`location.search === '?go=settings/masjid'`, 'the address put right after staying');
    assert.equal(await inApp(`document.querySelector('#mj-city').value`), 'Leeds');
    b.answer.leave = true;
    await b.run(`tell({ type: 'navigate', path: '/?go=kiosks' })`);
    await title('Kiosks');
    assert.deepEqual(b.dialogs, Array(2).fill('Leave without saving? Your changes will be lost.'));
    await inApp(`[...document.querySelectorAll('button')].find((x) => /PIN and remote/.test(x.textContent)).click()`);
    await shows(`!!document.querySelector('#kiosk-pin')`, 'the PIN box');
    await write('#kiosk-pin', '12');
    await b.see(`said.at(-1).dirty === true`, 'a half-typed PIN');
    await write('#kiosk-pin', '');
    await b.see(`said.at(-1).dirty === false`, 'nothing to lose');
    assert.deepEqual(await heard('unsaved'), [true, false, true, false]);

    // What a frame can get in the way of: a download, an upload, and where a click lands on a tablet.
    await b.run(`tell({ type: 'navigate', path: '/?go=donations' })`);
    await title('Donations');
    await b.send('Page.setDownloadBehavior', { behavior: 'allow', downloadPath: dir });
    await shows(`[...document.querySelectorAll('button')].some((x) => /CSV/.test(x.textContent))`, 'the CSV button');
    await inApp(`[...document.querySelectorAll('button')].find((x) => /CSV/.test(x.textContent)).click()`);
    for (let i = 0; i < 50 && !fs.readdirSync(dir).some((f) => f.endsWith('.csv')); i++) await new Promise((r) => setTimeout(r, 100));
    assert.ok(fs.readdirSync(dir).some((f) => f.endsWith('.csv')), 'the CSV was saved');
    await b.run(`tell({ type: 'navigate', path: '/?go=appeals&item=new' })`);
    await shows(`!!document.querySelector('input[type=file]')`, 'an upload');
    await inApp(`(async () => { const c = document.createElement('canvas'); c.width = c.height = 8; const blob = await new Promise((r) => c.toBlob(r)); const d = new DataTransfer(); d.items.add(new File([blob], 'a.png', { type: 'image/png' })); const i = document.querySelector('input[type=file]'); i.files = d.files; i.dispatchEvent(new Event('change', { bubbles: true })); })()`);
    await shows(`[...document.querySelectorAll('*')].some((x) => /\\/uploads\\//.test(x.getAttribute('src') ?? '' ) || /\\/uploads\\//.test(x.getAttribute('style') ?? ''))`, 'the picture uploaded');

    await b.run(`tell({ type: 'navigate', path: '/?go=kiosks&item=${kiosk}' })`);
    await beat();
    await shows(`[...document.querySelectorAll('button')].some((x) => /View screen/.test(x.textContent))`, 'View screen');
    await inApp(`[...document.querySelectorAll('button')].find((x) => /View screen/.test(x.textContent)).click()`);
    let session = '';
    for (let i = 0; i < 50 && !session; i++) {
      session = String((await beat()).json.data?.remote ?? '');
      await new Promise((r) => setTimeout(r, 100));
    }
    const picture = Buffer.from(await inApp(`(() => { const c = document.createElement('canvas'); c.width = 400; c.height = 200; c.getContext('2d').fillRect(0, 0, 9, 9); return c.toDataURL('image/jpeg').split(',')[1]; })()`), 'base64');
    const tablet = async (body?: Buffer) => (await (await fetch(`http://127.0.0.1:${port}/api/kiosk/remote/${session}?wait=1000&state=live&picture=1&rotation=0`, { method: 'POST', headers: { 'x-device-token': token, ...(body ? { 'content-type': 'image/jpeg' } : {}) }, body: body && new Uint8Array(body) })).json()).data.commands as { kind: string; x: number; y: number }[];
    await tablet(picture);
    await shows(`(document.querySelector('canvas.remote-screen')?.getBoundingClientRect().width ?? 0) > 50`, 'the tablet’s screen');
    const at = await inApp(`(({ left, top, width, height }) => ({ x: left + width * 0.25, y: top + height * 0.75 }))(document.querySelector('canvas.remote-screen').getBoundingClientRect())`);
    for (const type of ['mousePressed', 'mouseReleased']) await b.send('Input.dispatchMouseEvent', { type, x: at.x, y: at.y + 48, button: 'left', clickCount: 1 });
    let taps: { kind: string; x: number; y: number }[] = [];
    for (let i = 0; i < 5 && !taps.length; i++) taps = await tablet();
    assert.equal(taps[0]?.kind, 'tap');
    assert.ok(Math.abs(taps[0].x - 0.25) < 0.02 && Math.abs(taps[0].y - 0.75) < 0.02, `it landed at ${taps[0].x}, ${taps[0].y}`);

    // Kept behind another page of the dashboard: silent, and as it was when it comes back.
    const first = session;
    await inApp(`window.still = document.querySelector('canvas.remote-screen'); 0`);
    await b.run(`document.querySelector('iframe').style.visibility = 'hidden'; tell({ type: 'visibility', visible: false })`);
    await new Promise((r) => setTimeout(r, 500));
    asked.length = 0;
    for (let i = 0; i < 17; i++) {
      await tablet(); // the tablet is still there; it is the viewer that went
      await new Promise((r) => setTimeout(r, 1000));
    }
    assert.deepEqual(asked, [], 'asked for while hidden');
    await beat();
    await b.run(`document.querySelector('iframe').style.visibility = ''; tell({ type: 'visibility', visible: true })`);
    session = '';
    for (let i = 0; i < 50 && !session; i++) {
      session = String((await beat()).json.data?.remote ?? '');
      await new Promise((r) => setTimeout(r, 100));
    }
    assert.ok(session && session !== first, 'the server had ended the session nobody watched, and it was opened again');
    await tablet(picture);
    await shows(`window.still.isConnected && !window.still.hidden && window.still.getBoundingClientRect().width > 50`, 'the tablet’s screen again, in the same window');
    assert.ok(asked.some((u) => u === '/api/admin/devices'), 'and the list caught up');
    assert.deepEqual(b.crashes, []);
  } finally {
    await b.close();
    for (const s of served) {
      s.close();
      s.closeAllConnections();
    }
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
