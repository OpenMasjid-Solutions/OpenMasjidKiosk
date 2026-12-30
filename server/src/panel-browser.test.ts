// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 OpenMasjid-Solutions
//
// Opens the BUILT panel (web/dist) in a real browser and walks through Settings. Everything else about the
// panel is tested without React, so a page that crashed only once drawn went unnoticed: moving from one
// Settings page to another broke the panel, because an effect handed React a value that wasn't a cleanup.
//
// Build web/ first. Without a build or a browser it is skipped, but never in CI.
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { boot, GOOD, shutDown } from './testing/harness';

const dist = fileURLToPath(new URL('../../web/dist', import.meta.url));
const browser = [
  process.env.CHROME_PATH,
  '/usr/bin/google-chrome',
  '/usr/bin/chromium',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
].find((p) => p && fs.existsSync(p));
const missing = !fs.existsSync(path.join(dist, 'index.html')) ? 'web/ is not built' : !browser ? 'no Chrome, Chromium or Edge here (set CHROME_PATH)' : '';

after(shutDown);

/** A page of its own in a headless browser, driven over the DevTools protocol. */
async function openBrowser() {
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'kiosk-browser-'));
  // No sandbox: CI's Linux doesn't allow one, and it only ever opens our own page.
  const child = spawn(browser!, ['--headless=new', '--no-sandbox', '--no-first-run', '--remote-debugging-port=0', `--user-data-dir=${profile}`, 'about:blank'], { stdio: ['ignore', 'ignore', 'pipe'] });
  const gone = new Promise<void>((r) => child.once('close', () => r()));
  const url = await new Promise<string>((resolve, reject) => {
    let said = '';
    const fail = () => reject(new Error(`the browser did not start:\n${said}`));
    setTimeout(fail, 30_000).unref();
    child.once('error', fail);
    child.once('exit', fail);
    child.stderr.on('data', (c) => {
      said += c;
      const m = /ws:\/\/\S+/.exec(said);
      if (m) resolve(m[0]);
    });
  });
  const ws = new WebSocket(url);
  await new Promise((r) => (ws.onopen = r));
  const crashes: string[] = [];
  const waiting = new Map<number, (m: { result?: any; error?: { message: string } }) => void>();
  ws.onmessage = (e) => {
    const m = JSON.parse(String(e.data));
    waiting.get(m.id)?.(m);
    if (m.method === 'Runtime.exceptionThrown') crashes.push(m.params.exceptionDetails.exception?.description ?? m.params.exceptionDetails.text);
  };
  let id = 0;
  let sessionId: string | undefined;
  const send = (method: string, params = {}) =>
    new Promise<any>((resolve, reject) => {
      waiting.set(++id, (m) => (m.error ? reject(new Error(`${method}: ${m.error.message}`)) : resolve(m.result)));
      ws.send(JSON.stringify({ id, method, params, sessionId }));
    });
  const { targetId } = await send('Target.createTarget', { url: 'about:blank' });
  sessionId = (await send('Target.attachToTarget', { targetId, flatten: true })).sessionId;
  await send('Page.enable');
  await send('Runtime.enable');
  const run = async (js: string) => (await send('Runtime.evaluate', { expression: js, awaitPromise: true, returnByValue: true })).result.value;
  const close = async () => {
    sessionId = undefined;
    await send('Browser.close');
    ws.close();
    await gone;
    fs.rmSync(profile, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
  };
  return { send, run, crashes, close };
}

test('every Settings page draws in a real browser, opened by its address or from the page before it', { skip: process.env.CI ? false : missing || false }, async () => {
  assert.equal(missing, '');
  const { port } = await boot({ env: { PUBLIC_DIR: dist } });
  const b = await openBrowser();
  try {
    const base = `http://127.0.0.1:${port}`;
    await b.send('Network.setCookie', { name: 'omos_session', value: GOOD, url: base });
    // What newer browsers do by themselves; said here so an older one finds the same mistakes.
    await b.send('Page.addScriptToEvaluateOnNewDocument', {
      source: 'const scroll = Element.prototype.scrollIntoView; Element.prototype.scrollIntoView = function (o) { scroll.call(this, o); return Promise.resolve(); };',
    });

    /** Wait until `js` is true; if it never is, say what was on the screen instead. */
    const see = async (js: string, what: string) => {
      for (let i = 0; i < 100; i++) {
        if (await b.run(js)) return;
        await new Promise((r) => setTimeout(r, 100));
      }
      assert.fail(`${what} never came up. On screen:\n${await b.run('document.body.innerText')}\n${b.crashes.join('\n')}`);
    };
    const drawn = (label: string) => `document.querySelector('h1')?.textContent === ${JSON.stringify(label)} && !!document.querySelector('.settings-pane')?.innerText.trim() && !document.querySelector('.settings-pane [aria-busy=true]')`;
    const kioskForm = `['Bottom tagline', 'Appeal tab size', 'Force maximum screen brightness', 'Celebrate donations with fireworks'].every((t) => document.querySelector('.settings-pane')?.innerText.includes(t))`;

    await b.send('Page.navigate', { url: `${base}/#settings/kiosks` });
    await see(`${drawn('Kiosk settings')} && ${kioskForm}`, 'Kiosk settings, by its address,');

    const pages: { href: string; label: string }[] = await b.run(`[...document.querySelectorAll('.st-nav a[href^="#"]')].map((a) => ({ href: a.getAttribute('href'), label: a.textContent }))`);
    assert.ok(pages.some((p) => p.href === '#settings/kiosks') && pages.length > 5);
    for (const p of [...pages, ...pages.filter((p) => p.href === '#settings/kiosks')]) {
      await b.run(`document.querySelector('.st-nav a[href="${p.href}"]').click()`);
      await see(drawn(p.label), p.label);
    }
    await see(kioskForm, 'the Kiosk settings form, from another Settings page,');
    assert.deepEqual(b.crashes, []);
  } finally {
    await b.close();
  }
});
