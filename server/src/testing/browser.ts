// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 OpenMasjid-Solutions
//
// The BUILT panel (web/dist) in a real browser. Build web/ first: without a build or a browser these tests
// are skipped, but never in CI.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const dist = fileURLToPath(new URL('../../../web/dist', import.meta.url));
const browser = [
  process.env.CHROME_PATH,
  '/usr/bin/google-chrome',
  '/usr/bin/chromium',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
].find((p) => p && fs.existsSync(p));
export const missing = !fs.existsSync(path.join(dist, 'index.html')) ? 'web/ is not built' : !browser ? 'no Chrome, Chromium or Edge here (set CHROME_PATH)' : '';
export const skip = process.env.CI ? false : missing || false;

/** A page of its own in a headless browser, driven over the DevTools protocol. */
export async function openBrowser(flags: string[] = []) {
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'kiosk-browser-'));
  // No sandbox: CI's Linux doesn't allow one, and it only ever opens our own page.
  const child = spawn(browser!, ['--headless=new', '--no-sandbox', '--no-first-run', '--remote-debugging-port=0', ...flags, `--user-data-dir=${profile}`, 'about:blank'], { stdio: ['ignore', 'ignore', 'pipe'] });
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
  const dialogs: string[] = [];
  /** What the next "Leave without saving?" is answered with. */
  const answer = { leave: true };
  const events: string[] = [];
  const contexts: { id: number; origin: string; sessionId: string }[] = [];
  const waiting = new Map<number, (m: { result?: any; error?: { message: string } }) => void>();
  ws.onmessage = (e) => {
    const m = JSON.parse(String(e.data));
    waiting.get(m.id)?.(m);
    events.push(m.method);
    if (m.method === 'Runtime.executionContextCreated') contexts.unshift({ id: m.params.context.id, origin: m.params.context.origin, sessionId: m.sessionId });
    if (m.method === 'Runtime.executionContextDestroyed') contexts.splice(contexts.findIndex((c) => c.id === m.params.executionContextId && c.sessionId === m.sessionId), 1);
    if (m.method === 'Target.attachedToTarget' && m.sessionId) void send('Runtime.enable', {}, m.params.sessionId);
    if (m.method === 'Page.javascriptDialogOpening') {
      dialogs.push(m.params.message);
      void send('Page.handleJavaScriptDialog', { accept: answer.leave }, m.sessionId);
    }
    if (m.method === 'Runtime.exceptionThrown') crashes.push(m.params.exceptionDetails.exception?.description ?? m.params.exceptionDetails.text);
  };
  let id = 0;
  let sessionId: string | undefined;
  const send = (method: string, params = {}, to = sessionId) =>
    new Promise<any>((resolve, reject) => {
      waiting.set(++id, (m) => (m.error ? reject(new Error(`${method}: ${m.error.message}`)) : resolve(m.result)));
      ws.send(JSON.stringify({ id, method, params, sessionId: to }));
    });
  const { targetId } = await send('Target.createTarget', { url: 'about:blank' });
  sessionId = (await send('Target.attachToTarget', { targetId, flatten: true })).sessionId;
  await send('Page.enable');
  await send('Runtime.enable');
  await send('Target.setAutoAttach', { autoAttach: true, waitForDebuggerOnStart: false, flatten: true });
  const run = async (js: string) => (await send('Runtime.evaluate', { expression: js, awaitPromise: true, returnByValue: true })).result.value;
  /** The same, in the frame that is on `origin`. */
  const runIn = async (origin: string, js: string) => {
    const c = contexts.find((x) => x.origin === origin);
    return c && (await send('Runtime.evaluate', { expression: js, awaitPromise: true, returnByValue: true, contextId: c.id }, c.sessionId)).result.value;
  };
  /** Wait until `js` is true; if it never is, say what was on the screen instead. */
  const see = async (js: string, what: string, origin = '') => {
    // It may be between two pages: then the answer is an error, or never comes.
    const look = (x: string) => Promise.race([(origin ? runIn(origin, x) : run(x)).catch(() => undefined), new Promise((r) => setTimeout(r, 2000).unref())]);
    for (let i = 0; i < 100; i++) {
      if (await look(js)) return;
      await new Promise((r) => setTimeout(r, 100));
    }
    assert.fail(`${what} never came up. On screen:\n${await look('document.body.innerText')}\n${crashes.join('\n')}`);
  };
  const close = async () => {
    sessionId = undefined;
    await send('Browser.close');
    ws.close();
    await gone;
    fs.rmSync(profile, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
  };
  return { send, run, runIn, see, crashes, dialogs, answer, events, close };
}

