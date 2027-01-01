// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 OpenMasjid-Solutions
//
// The BUILT panel on a phone: every page, panel, window and form, in both styles and both directions. Nothing
// may make the page scroll sideways or run off its edge, and a finger must be able to hit every control.
// PHONE_SHOTS=<folder> also saves a picture of each, in dark and light.
/// <reference lib="dom.iterable" />
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { newRecipient } from './alerts';
import { dist, missing, openBrowser, skip } from './testing/browser';
import { boot, call, GOOD, platform, platformUrl, shutDown, stripe } from './testing/harness';

after(shutDown);

const TOKEN = 'ab'.repeat(32);
const LONG = 'Masjid An-Noor Community Centre Building and Expansion';

/** In the page: what is wrong with what is on screen now. */
function wrong(): string[] {
  const out: string[] = [];
  const W = innerWidth;
  const say = (el: Element) => `${el.tagName.toLowerCase()}.${String(el.getAttribute('class') ?? '').split(' ').join('.')} “${(el.getAttribute('aria-label') || (el as HTMLElement).innerText || el.getAttribute('name') || '').replace(/\s+/g, ' ').trim().slice(0, 40)}”`;
  if (document.documentElement.scrollWidth > W) out.push(`the page is ${document.documentElement.scrollWidth} wide`);
  const top = document.querySelector('.c-drop__menu') ?? [...document.querySelectorAll('dialog[open]')].pop() ?? document.querySelector('.c-panel, .c-filters[data-open=true]') ?? document.body;
  const shown = (el: Element) => el.checkVisibility({ checkVisibilityCSS: true }) && el.getClientRects().length > 0 && !el.closest('.sr-only');
  const swiped = (el: Element) => !!el.closest('.c-phone-apps, .st-nav');
  for (const box of top.querySelectorAll('.c-page__content, .c-panel__body, .modal-body, .c-filters__scroll')) {
    if (shown(box) && box.scrollWidth > box.clientWidth + 1) out.push(`${say(box).slice(0, 60)} scrolls sideways by ${box.scrollWidth - box.clientWidth}`);
  }
  for (const el of top.querySelectorAll('*')) {
    if (!shown(el) || swiped(el) || el.closest('svg')) continue;
    const r = el.getBoundingClientRect();
    if (r.width > 1 && (r.left < -1 || r.right > W + 1)) out.push(`${say(el)} runs off the edge: ${Math.round(r.left)}–${Math.round(r.right)}`);
    if (el.matches('button, .c-btn, .badge, .status-pill, h1, h2, label, .c-rail__label') && el.scrollWidth > el.clientWidth + 1 && getComputedStyle(el).overflowX !== 'visible') out.push(`${say(el)} is cut off`);
  }
  for (const el of top.querySelectorAll<HTMLElement>('a, button, input, select, textarea, summary, [role=option]')) {
    if (!shown(el) || el.matches(':disabled, [tabindex="-1"]:not([role=tab]), [type=file]')) continue;
    // A link in the middle of a sentence is as tall as its line.
    if (getComputedStyle(el).display === 'inline' && el.parentElement!.innerText.trim() !== el.innerText.trim()) continue;
    const target = el.closest('label') ?? el;
    target.scrollIntoView({ block: 'center', inline: 'center' });
    const r = (target.contains(el) && target.getBoundingClientRect().height < 100 ? target : el).getBoundingClientRect(); // the words beside a tick box count
    const x = r.left + r.width / 2;
    const y = r.top + r.height / 2;
    const missed = [[0, 0], [0, -19], [0, 19], [-19, 0], [19, 0]].filter(([dx, dy]) => {
      const hit = document.elementFromPoint(x + dx, y + dy);
      return !hit || !(target.contains(hit) || (hit.closest('label') as HTMLLabelElement | null)?.control === el);
    });
    if (missed.some(([dx, dy]) => !dx && !dy)) out.push(`${say(el)} is covered by ${say(document.elementFromPoint(x, y) ?? document.body)}`);
    else if (missed.length) out.push(`${say(el)} is too small to tap: ${Math.round(r.width)}×${Math.round(r.height)} (${missed.join(' ')})`);
  }
  for (const el of document.querySelectorAll('.c-page :is(a, button)')) {
    for (let p: Element | null = el; p && !p.matches('.c-page, .c-panel, .c-filters__body, dialog'); p = p.parentElement) {
      if (shown(el) && /absolute|fixed/.test(getComputedStyle(p).position)) out.push(`${say(el)} floats over the page`);
    }
  }
  // The tab you are on is known by its tint and its color: no line, pill or edge beside them.
  const on = document.querySelectorAll('.c-rail__item[aria-current=page]');
  if (document.querySelector('.c-rail') && on.length !== 1) out.push(`${on.length} tabs are marked as the page`);
  for (const el of document.querySelectorAll('.c-rail__item')) {
    for (const part of [el, ...el.querySelectorAll('span')]) {
      const css = getComputedStyle(part);
      if (parseFloat(css.borderWidth) || css.boxShadow !== 'none' || css.backgroundImage !== 'none' || css.textDecorationLine !== 'none') out.push(`${say(el)} has a line`);
      for (const pseudo of ['::before', '::after']) {
        const p = getComputedStyle(part, pseudo);
        if (p.content !== 'none' && (parseFloat(p.width) < 40 || parseFloat(p.height) < 40 || parseFloat(p.borderWidth))) out.push(`${say(el)} has a mark (${pseudo}, ${p.width} by ${p.height})`);
      }
    }
    if (el.children.length !== 2) out.push(`${say(el)} has something beside its icon and name`);
  }
  for (const el of document.querySelectorAll('.st-nav a')) {
    const css = getComputedStyle(el);
    if (parseFloat(css.borderWidth) || css.boxShadow !== 'none' || css.backgroundImage !== 'none' || ['::before', '::after'].some((p) => getComputedStyle(el, p).content !== 'none')) out.push(`${say(el)} has a mark`);
    if (el.matches('[aria-current]') && css.backgroundColor === 'rgba(0, 0, 0, 0)') out.push(`${say(el)} has no tint`);
  }
  return [...new Set(out)];
}

const press = (what: string) => `(() => { const el = [...document.querySelectorAll('[role=tab]'), ...document.querySelectorAll('.c-main :is(button, a, summary, label, tbody tr), .c-topbar button, .c-menu__item')].filter((e) => e.checkVisibility()).find((e) => (e.getAttribute('aria-label') ?? e.innerText).trim().startsWith(${JSON.stringify(what)})); if (!el) throw new Error('no ' + ${JSON.stringify(what)}); el.click(); })()`;
const type = (sel: string, text: string) => `(() => { const el = document.querySelector(${JSON.stringify(sel)}); Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), 'value').set.call(el, ${JSON.stringify(text)}); el.dispatchEvent(new Event('input', { bubbles: true })); })()`;

/** Where to go, and what to press there. */
const SCREENS: [name: string, hash: string, ...steps: string[]][] = [
  ['dashboard', '#dashboard'],
  ['account-menu', '#dashboard', press('Account menu')],
  ['whats-new', '#dashboard', press('Account menu'), press('What’s new')],
  ['search', '#dashboard', press('Search'), type('.c-find input', 's')],
  ['kiosks', '#kiosks'],
  ['add-kiosk', '#kiosks', press('Add a kiosk')],
  ['add-kiosk-code', '#kiosks', press('Add a kiosk'), `document.querySelector('[data-add-kiosk]').click()`],
  ['pin-tools', '#kiosks', press('PIN and remote screen')],
  ['kiosk', '#kiosks/DEVICE'],
  ['kiosk-activity', '#kiosks/DEVICE', press('Activity')],
  ['kiosk-settings', '#kiosks/DEVICE', press('Settings')],
  ['kiosk-remove', '#kiosks/DEVICE', press('Settings'), press('Remove')],
  ['add-kiosk-remote', '#kiosks', press('Add a kiosk'), press('Remote (another site)')],
  ['remote-screen', '#kiosks/DEVICE', press('View screen')],
  ['appeals', '#appeals'],
  ['shared-appeals', '#appeals', press('Use appeals from OpenMasjid Donations')],
  ['appeal-delete', '#appeals', press('Delete Masjid')],
  ['new-appeal', '#campaign/new'],
  ...['Design', 'Amounts', 'Type & fees', 'Payments', 'Kiosks', 'Message'].map((t): [string, string, string] => [`appeal-${t}`, '#campaign/APPEAL', press(t)]),
  ['appeal-changed', '#campaign/APPEAL', type('.ce-form input', 'Changed')],
  ['donations', '#donations'],
  ['donation-filters', '#donations', press('Filters')],
  ['donation', '#donations/pi_1', press('Technical details')],
  ['refund', '#donations/pi_1', press('Refund this donation')],
  ['monthly', '#donations/monthly'],
  ['plan', '#donations/monthly', press('Fatima')],
  ['plan-schedule', '#donations/monthly', press('Fatima'), `[...document.querySelectorAll('.plan-act button')].find((b) => /date|end/i.test(b.innerText) && !/End this/.test(b.innerText)).click()`],
  ['plan-end', '#donations/monthly', press('Fatima'), press('End this plan')],
  ...['payments', 'masjid', 'kiosks', 'whatsapp', 'email', 'appearance', 'advanced'].map((s): [string, string] => [`settings-${s}`, `#settings/${s}`]),
  ['payments-keys', '#settings/payments', press('Enter keys manually')],
  ['kiosk-settings-changed', '#settings/kiosks', type('.settings-pane input[type=text], .settings-pane input:not([type])', 'Changed')],
  ['masjid-changed', '#settings/masjid', type('.settings-pane input', 'Changed')],
];

test('on a phone every screen fits, and every control can be tapped', { skip, timeout: 180_000 }, async () => {
  assert.equal(missing, '');
  const shots = process.env.PHONE_SHOTS;
  let device = '';
  let appeal = '';
  platform.shell = { v: 1, masjidName: LONG, style: 'colorful', clock: { show: true }, apps: ['display', 'donations', 'kiosk', 'students', 'companion', 'whatsapp', 'nextcloud', 'jellyfin', 'immich', 'paperless'].map((id) => ({ id, name: id, running: id !== 'students' })) };
  platform.accounts = [{ id: 'acct', label: LONG }, { id: 'zakat', label: 'Zakat' }];
  const shared = (id: string) => ({ id, slug: id, title: `${LONG} ${id}`, type: 'donation', active: true, description: 'Words', image: '', url: '', goalAmount: 0, raised: 0, allowMonthly: true, ready: true, readyReason: '', testMode: true, giving: { presetAmountsMinor: [1000], allowCustom: true, minAmountMinor: 100, maxAmountMinor: 0, coverFees: true, forceCoverFees: false }, thankYou: { heading: '', message: '' }, images: { cover: '', background: '', logo: '' }, account: { source: 'default', vaultId: '' } });
  platform.appeals = { status: 200, body: { v: 1, online: false, publicBaseUrl: '', currency: 'usd', truncated: false, appeals: [shared('a'), shared('b')] } };
  const now = Math.floor(Date.now() / 1000);
  const sub = { id: 'sub_1', object: 'subscription', status: 'active', currency: 'usd', start_date: now - 9e6, current_period_end: now + 9e5, cancel_at: null, cancel_at_period_end: false, pause_collection: null, metadata: { app: 'kiosk', campaign: LONG }, customer: { id: 'cus_1', name: 'Fatima Abdurrahman Al-Hashimi', email: 'fatima.abdurrahman.alhashimi@example.org' }, default_payment_method: { id: 'pm_1', card: { brand: 'visa', last4: '4242' } }, items: { data: [{ quantity: 1, price: { unit_amount: 125000, recurring: { interval: 'month', interval_count: 1 } } }] } };
  const invoice = (n: number) => ({ id: `in_${n}`, object: 'invoice', subscription: 'sub_1', status: n ? 'paid' : 'open', amount_paid: n ? 125000 : 0, amount_due: 125000, total: 125000, currency: 'usd', created: now - n * 2.6e6, attempt_count: 1, status_transitions: { paid_at: now - n * 2.6e6 }, period_end: now, lines: { data: [] } });
  const list = (data: unknown[]) => ({ status: 200, body: { object: 'list', has_more: false, data } });
  stripe.intercept = (c) =>
    c === 'GET /v1/subscriptions' ? list([sub])
    : c === 'GET /v1/subscriptions/sub_1' ? { status: 200, body: sub }
    : c === 'GET /v1/invoices' ? list([invoice(0), invoice(1), invoice(2)])
    : c === 'GET /v1/terminal/locations' ? list([{ id: 'tml_1', object: 'terminal.location', display_name: LONG, address: { line1: '1 High Street', city: 'Leeds', country: 'US', postal_code: '10001', state: 'NY' } }])
    : undefined;
  const { port } = await boot({
    env: { PUBLIC_DIR: dist },
    seed: (s) => {
      s.setFabricStripeChoice('acct');
      s.setCurrency('USD');
      device = s.createDevice({ name: 'Main prayer hall, sisters’ entrance', platform: 'android', tokenHash: s.hashDeviceToken(TOKEN) }).id;
      s.createDevice({ name: 'Foyer', platform: 'android', tokenHash: s.hashDeviceToken('cd'.repeat(32)) });
      appeal = s.createCampaign({ title: LONG.slice(0, 48), description: 'For the new roof and the sisters’ hall', live: true, presetsMinor: [1000, 2500, 5000, 10000, 25000, 100000] }).id;
      for (let i = 1; i <= 8; i++) s.recordDonation({ paymentIntentId: `pi_${i}`, deviceId: device, campaignId: appeal, campaignTitle: LONG, amountMinor: 12345 * i, currency: 'USD', kind: i % 2 ? 'one-time' : 'monthly', status: 'succeeded', donorName: 'Abdurrahman ibn Muhammad Al-Hashimi', donorEmail: 'abdurrahman.alhashimi@example.org', cardBrand: 'visa', cardLast4: '4242' });
      s.addAlertRecipient(newRecipient('phone', '15550101234', 'Caretaker'));
      s.addAlertRecipient(newRecipient('email', 'treasurer.of.the.masjid@example.org', ''));
    },
  });
  const kiosk = { authorization: `Bearer ${TOKEN}` };
  const beat = () => call(port, 'POST', '/api/kiosk/heartbeat', kiosk, { appVersion: '0.1.0', readerStatus: 'connected', readerSerial: 'STRM26138003393', readerBattery: 80, foreground: true, remoteScreen: 'ready', fullControl: 'ready', remoteTyping: true, playProtect: 'on', isDeviceOwner: true });
  await beat();
  await call(port, 'POST', '/api/kiosk/logs', kiosk, { entries: ['info', 'warn', 'error'].map((level) => ({ level, event: 'reader_disconnected', detail: 'com.stripe.stripeterminal.external.models.TerminalException: the reader stopped answering' })) });
  const beating = setInterval(() => void beat(), 10_000);

  const found: string[] = [];
  const screens = SCREENS.filter(([name]) => name.match(process.env.PHONE_ONLY ?? ''));
  const walk = async (mine: typeof SCREENS) => {
    const b = await openBrowser();
    try {
      const base = `http://127.0.0.1:${port}`;
      await b.send('Network.setCookie', { name: 'omos_session', value: GOOD, url: base });
      // Nothing here is worth saving, so it may leave a half-filled form without being asked.
      await b.send('Page.addScriptToEvaluateOnNewDocument', { source: `addEventListener('beforeunload', (e) => e.stopImmediatePropagation())` });
      await b.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 1 });
      let loads = 0; // another address each time, or only the # would change and the page would stay
      const open = async (hash: string, steps: string[]) => {
        await b.send('Page.navigate', { url: `${base}/?${++loads}${hash.replace('DEVICE', device).replace('APPEAL', appeal)}` });
        await b.see(`!!document.querySelector('.c-page h1') && !document.querySelector('.c-main [aria-busy=true], .c-main .skeleton') && !!document.querySelector('.c-phone-apps [aria-label=whatsapp]')`, hash);
        await b.run(`document.head.insertAdjacentHTML('beforeend', '<style>*, *::before, *::after { animation: none !important; transition: none !important; }</style>')`);
        for (const js of steps) {
          const r = await b.send('Runtime.evaluate', { expression: js, returnByValue: true });
          if (r.exceptionDetails) throw new Error(`${hash}: ${r.exceptionDetails.exception?.description}\n${await b.run('document.body.innerText')}`);
          await new Promise((f) => setTimeout(f, 250));
          await b.see(`!document.querySelector('[aria-busy=true], .skeleton')`, `${hash} after ${js.slice(0, 60)}`);
        }
      };
      for (const [name, hash, ...steps] of mine) {
        await b.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 1, mobile: true });
        await open(hash, steps);
        assert.ok(await b.run(`matchMedia('(pointer: coarse)').matches`), 'a finger');
        for (const [width, height] of [[390, 844], [360, 780]]) {
          await b.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: true });
          for (const style of ['colorful', 'plain']) {
            for (const dir of ['ltr', 'rtl']) {
              const theme = dir === 'rtl' ? 'light' : 'dark';
              await b.run(`(() => { const r = document.documentElement; Object.assign(r.dataset, ${JSON.stringify({ style, theme })}); r.dir = '${dir}'; })()`);
              if (shots) {
                const { data } = await b.send('Page.captureScreenshot', { format: 'png' });
                fs.writeFileSync(path.join(shots, `${name.replace(/\W+/g, '-')}.${width}.${style}.${dir}.png`), Buffer.from(data, 'base64'));
              }
              // tsx names the functions inside it with a helper of its own, which the page doesn't have.
              for (const w of (await b.run(`{ const __name = (f) => f; (${wrong})() }`)) as string[]) found.push(`${name} ${width} ${style} ${dir}: ${w}`);
            }
          }
        }
      }
      if (mine[0] === screens[0]) {
        // The strip itself, and not a trace of it on a computer.
        const strip = `(() => { const s = document.querySelector('.c-phone-apps'); const on = s.querySelector('[aria-current]').getBoundingClientRect(); return { names: [...s.children].map((a) => a.getAttribute('aria-label')), home: s.children[0].href, high: s.clientHeight, blank: s.querySelectorAll('[target]').length, seen: on.left >= 0 && on.right <= innerWidth }; })()`;
        platform.shell!.apps = ['display', 'donations', 'companion', 'whatsapp', 'nextcloud', 'jellyfin', 'immich', 'paperless', 'students', 'kiosk'].map((id) => ({ id, name: id, running: true }));
        await new Promise((f) => setTimeout(f, 15_500)); // the server keeps the last list for 15 s
        await b.send('Emulation.setDeviceMetricsOverride', { width: 360, height: 780, deviceScaleFactor: 1, mobile: true });
        await open('#settings/masjid', []);
        const now = await b.run(strip);
        assert.deepEqual([now.names[0], now.names.length, now.home, now.high, now.blank, now.seen], ['Home', 11, `${platformUrl()}/`, 44, 0, true]);
        const named = `[...document.querySelectorAll('.c-topbar .c-brand')].filter((e) => e.checkVisibility()).map((e) => e.innerText.trim())`;
        assert.deepEqual(await b.run(named), ['Kiosk']);
        // Only the bottom bar and the Settings tabs lost their mark: the strip keeps its line, and a computer both edges.
        await b.run(`document.documentElement.dataset.style = 'colorful'`);
        const edges = (what: string) => `['.c-rail__item[aria-current=page]', '.st-nav a[aria-current]'].map((s) => getComputedStyle(document.querySelector(s), '::after').${what})`;
        assert.match((await b.run(`getComputedStyle(document.querySelector('.c-phone-apps [aria-current]')).boxShadow`)) as string, /inset/);
        assert.deepEqual(await b.run(edges('content')), ['none', 'none']);
        await b.send('Emulation.setDeviceMetricsOverride', { width: 900, height: 900, deviceScaleFactor: 1, mobile: false });
        assert.deepEqual(await b.run(named), ['OpenMasjidOS']);
        assert.deepEqual(await b.run(edges('content')), ['""', '""']);
        assert.deepEqual(await b.run(edges('width')), ['3px', '3px']);
        assert.equal(await b.run(`document.querySelector('.c-phone-apps').checkVisibility()`), false);
      }
      assert.deepEqual(b.crashes, []);
    } finally {
      await b.close();
    }
  };
  try {
    await Promise.all([0, 1, 2].map((n) => walk(screens.filter((_, i) => i % 3 === n))));
  } finally {
    clearInterval(beating);
    stripe.intercept = null;
  }
  assert.deepEqual(found, []);
});

test('standalone, before signing in and on the setup page, a phone has room too, and no row of apps', { skip, timeout: 60_000 }, async () => {
  const { port } = await boot({ env: { PUBLIC_DIR: dist, OPENMASJID_BASE_URL: '', OPENMASJID_APP_SECRET: '' } });
  const b = await openBrowser();
  try {
    const base = `http://127.0.0.1:${port}`;
    await b.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 1 });
    await b.send('Emulation.setDeviceMetricsOverride', { width: 360, height: 780, deviceScaleFactor: 1, mobile: true });
    const look = async (url: string, ready: string) => {
      await b.send('Page.navigate', { url: base + url });
      await b.see(ready, url);
      assert.deepEqual(await b.run(`{ const __name = (f) => f; (${wrong})() }`), [], url);
    };
    await look('/new', `document.querySelector('h1')?.innerText === 'Set up your kiosk tablet'`);
    await look('/', `!!document.querySelector('.auth-card input')`);
    await call(port, 'POST', '/api/setup', {}, { password: 'a long password' });
    await look('/?1', `!!document.querySelector('.auth-card input')`);
    await b.run(`fetch('/api/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ password: 'a long password' }) }).then((r) => r.status)`);
    for (const tab of ['kiosks', 'appeals', 'donations', 'settings', 'dashboard']) {
      await look(`/?${tab}#${tab}`, `document.querySelector('.c-rail [aria-current]')?.getAttribute('href') === '#${tab}' && !!document.querySelector('.c-page h1') && !document.querySelector('.skeleton')`);
    }
    assert.deepEqual(await b.run(`[document.querySelectorAll('.c-phone-apps').length, document.querySelector('.c-brand--phone').innerText.trim()]`), [0, 'Kiosk']);
    assert.deepEqual(b.crashes, []);
  } finally {
    await b.close();
  }
});
