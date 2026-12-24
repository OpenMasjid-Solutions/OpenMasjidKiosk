// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 OpenMasjid-Solutions
//
// NAME AND EMAIL REQUIRED FOR LARGER GIFTS — the server's half, against the real server booted as a
// child process. The tablet asks too, but an older tablet or a crafted request must not get past it.
//
// NO PAYMENT CAN HAPPEN: the server has no Stripe account, so a gift the rule ALLOWS stops at the very
// next step ("Stripe account isn’t available") — which is also what tells the two outcomes apart.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { spawn, type ChildProcess } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const SERVER_DIR = fileURLToPath(new URL('..', import.meta.url));
const REFUSED = 'Please add your name and a valid email for a gift of this size.';
const ALLOWED = 'This appeal’s Stripe account isn’t available.';

let child: ChildProcess;
let dir = '';
let base = '';
let cookie = '';
let token = '';
let on = '';
let off = '';

type Reply = { status: number; json: { data?: Record<string, any>; error?: string }; cookie: string };
async function call(method: string, p: string, body?: unknown, headers: Record<string, string> = {}): Promise<Reply> {
  const r = await fetch(base + p, {
    method,
    headers: { ...(body === undefined ? {} : { 'content-type': 'application/json' }), ...headers },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: r.status, json: (await r.json()) as Reply['json'], cookie: (r.headers.get('set-cookie') ?? '').split(';')[0] };
}
const admin = (method: string, p: string, body?: unknown) => call(method, p, body, { cookie });

const DONOR = { donorName: 'Aisha Khan', donorEmail: 'aisha@example.org' };
async function give(campaignId: string, amountMinor: number, extra: Record<string, unknown> = {}): Promise<string> {
  const r = await call('POST', '/api/kiosk/payment-intents', { campaignId, amountMinor, ...extra }, { 'x-device-token': token });
  assert.equal(r.status, 400, 'nothing here may ever create a payment');
  return r.json.error ?? '';
}

before(async () => {
  const port = await new Promise<number>((resolve) => {
    const s = net.createServer().listen(0, '127.0.0.1', () => {
      const p = (s.address() as net.AddressInfo).port;
      s.close(() => resolve(p));
    });
  });
  base = `http://127.0.0.1:${port}`;
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kiosk-donor-info-'));
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    PORT: String(port),
    HOST: '127.0.0.1',
    DATA_DIR: dir,
    OPENMASJID_BASE_URL: '',
    OPENMASJID_APP_ID: '',
    OPENMASJID_APP_SECRET: '',
    OPENMASJID_PUBLIC_URL: '',
    COOKIE_SECURE: '',
  };
  delete env.NODE_TEST_CONTEXT;
  child = spawn(process.execPath, ['--import', 'tsx', path.join(SERVER_DIR, 'src', 'index.ts')], { cwd: SERVER_DIR, env, stdio: ['ignore', 'pipe', 'pipe'] });
  let out = '';
  child.stdout?.on('data', (c) => (out += c));
  child.stderr?.on('data', (c) => (out += c));
  for (let i = 0; ; i++) {
    if (await fetch(`${base}/healthz`).then((r) => r.ok, () => false)) break;
    if (i > 300 || child.exitCode !== null) throw new Error(`the server did not start:\n${out}`);
    await new Promise((r) => setTimeout(r, 100));
  }

  cookie = (await call('POST', '/api/setup', { password: 'correct horse battery' })).cookie;
  const code = (await admin('POST', '/api/admin/devices/pair-code')).json.data?.code as string;
  token = (await call('POST', '/api/kiosk/pair', { code })).json.data?.deviceToken as string;
  assert.ok(token, 'paired');
  const made = await admin('POST', '/api/admin/campaigns', { title: 'With', donorInfoThresholdMinor: 25_000 });
  assert.equal(made.json.data?.campaign.donorInfoThresholdMinor, 25_000);
  on = made.json.data?.campaign.id;
  off = (await admin('POST', '/api/admin/campaigns', { title: 'Without' })).json.data?.campaign.id;
});

after(() => {
  child?.kill();
  // Retried: on Windows a just-killed server still holds kiosk.db open for a moment (EPERM/EBUSY).
  fs.rmSync(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
});

test('with no donor details: allowed below the amount, refused at it and above it', async () => {
  assert.equal(await give(on, 24_999), ALLOWED);
  assert.equal(await give(on, 25_000), REFUSED);
  assert.equal(await give(on, 25_001), REFUSED);
  assert.equal(await give(on, 25_000, { manual: true }), REFUSED, 'a typed card is no way round it');
  assert.equal(await give(on, 25_000, { coverFees: true }), REFUSED);
});

test('both a name and a valid email are needed, not just one', async () => {
  assert.equal(await give(on, 25_000, DONOR), ALLOWED);
  assert.equal(await give(on, 25_000, { ...DONOR, manual: true }), ALLOWED);
  assert.equal(await give(on, 25_000, { donorName: DONOR.donorName }), REFUSED);
  assert.equal(await give(on, 25_000, { donorEmail: DONOR.donorEmail }), REFUSED);
  assert.equal(await give(on, 25_000, { ...DONOR, donorName: '   ' }), REFUSED);
  for (const donorEmail of ['aisha', 'aisha@', 'a@b.', '@b.co', 'a b@c.co']) {
    assert.equal(await give(on, 25_000, { ...DONOR, donorEmail }), REFUSED, donorEmail);
  }
});

test('monthly follows the same rule', async () => {
  assert.equal(await give(on, 25_000, { monthly: true }), REFUSED);
  assert.equal(await give(on, 25_000, { monthly: true, ...DONOR }), ALLOWED);
});

test('a campaign without it takes any amount anonymously, as before', async () => {
  assert.equal(await give(off, 25_000), ALLOWED);
  assert.equal(await give(off, 1_000_000), ALLOWED);
});

test('the kiosk is told the amount, and a bad one is refused in words', async () => {
  const cfg = await call('GET', '/api/kiosk/config', undefined, { 'x-device-token': token });
  const sent = cfg.json.data?.config.campaigns as { id: string; donorInfoThresholdMinor: number }[];
  assert.equal(sent.find((c) => c.id === on)?.donorInfoThresholdMinor, 25_000);
  assert.equal(sent.find((c) => c.id === off)?.donorInfoThresholdMinor, 0);

  for (const bad of [-1, 1.5, '250']) {
    const r = await admin('PUT', `/api/admin/campaigns/${on}`, { donorInfoThresholdMinor: bad });
    assert.equal(r.status, 400);
    assert.match(r.json.error ?? '', /name and email/);
  }
});

test('switching it off lifts the rule at once', async () => {
  assert.equal((await admin('PUT', `/api/admin/campaigns/${on}`, { donorInfoThresholdMinor: 0 })).status, 200);
  assert.equal(await give(on, 25_000), ALLOWED);
});
