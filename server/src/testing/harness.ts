// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 OpenMasjid-Solutions
//
// Boots the REAL server as a child process, beside stand-ins for OpenMasjidOS and Stripe. For the
// things a unit test can't show: what a route answers when the other end fails halfway.
import http from 'node:http';
import net from 'node:net';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, type ChildProcess } from 'node:child_process';
import { Store } from '../store';

export const SECRET = 'test-app-secret';
export const GOOD = 'a1.goodhandle.goodmac'; // an access token the stand-in platform vouches for
const SERVER_DIR = path.resolve(__dirname, '..', '..');

type Json = { data?: Record<string, unknown>; error?: string };
export type Res = { status: number; headers: http.IncomingHttpHeaders; text: string; json: Json };

/** A raw request: unlike fetch, node:http sends the path exactly as written — `..` and `%61` included. */
export function call(port: number, method: string, p: string, headers: Record<string, string> = {}, body?: unknown): Promise<Res> {
  const payload = body === undefined ? undefined : JSON.stringify(body);
  return new Promise((resolve, reject) => {
    const r = http.request(
      {
        host: '127.0.0.1',
        port,
        method,
        path: p,
        headers: { ...(payload ? { 'content-type': 'application/json', 'content-length': String(Buffer.byteLength(payload)) } : {}), ...headers },
      },
      (res) => {
        let text = '';
        res.setEncoding('utf8');
        res.on('data', (c) => (text += c));
        res.on('end', () => {
          let json = {};
          try {
            json = JSON.parse(text);
          } catch {
            /* not JSON (the page) */
          }
          resolve({ status: res.statusCode ?? 0, headers: res.headers, text, json });
        });
      },
    );
    r.on('error', reject);
    if (payload) r.write(payload);
    r.end();
  });
}

export const sessionCookie = (r: Res): string | null => {
  const raw = ([] as string[]).concat(r.headers['set-cookie'] ?? []).find((c) => c.startsWith('omkiosk_session='));
  return raw ? raw.split(';')[0] : null;
};

const freePort = () =>
  new Promise<number>((resolve) => {
    const s = net.createServer().listen(0, '127.0.0.1', () => {
      const port = (s.address() as net.AddressInfo).port;
      s.close(() => resolve(port));
    });
  });

const listen = async (s: http.Server): Promise<number> => {
  await new Promise<void>((r) => s.listen(0, '127.0.0.1', r));
  return (s.address() as net.AddressInfo).port;
};

const readBody = async (req: http.IncomingMessage): Promise<string> => {
  let text = '';
  for await (const c of req) text += c;
  return text;
};

// ── OpenMasjidOS ──
type Billing = { status: number; body: unknown };
export const platform = {
  down: false,
  siteStatus: 200,
  /** False = it answers, but can't hand out Stripe keys just now. */
  stripeKeys: true,
  /** What OpenMasjid Students says to each students/billing method. */
  billing: {} as Record<string, Billing>,
  /** What it was asked for each time, oldest first. */
  billingCalls: [] as { method: string; body: Record<string, unknown> }[],
  /** What OpenMasjid Donations says to donations/appeals `list`; null = it never answers. */
  appeals: { status: 404, body: {} } as Billing | null,
  /** Its pictures, by address: the whole answer to `image`. */
  appealImages: {} as Record<string, unknown>,
  appealCalls: [] as { method: string; body: Record<string, unknown> }[],
  /** The vault accounts this app was given; null = it can't say just now. */
  accounts: [] as { id: string; label: string }[] | null,
  /** The masjid's logo, when one is set. */
  logo: null as Buffer | null,
  /** The masjid's own details; null = an OpenMasjidOS too old to have them. */
  masjid: null as Record<string, unknown> | null,
  /** Its top bar; null = an OpenMasjidOS too old to have it. */
  shell: null as Record<string, unknown> | null,
  /** Every email it was asked to send. */
  emails: [] as { to: string; html: string }[],
  /** Every alert it was asked to pass on. */
  alerts: [] as { alert: string; title: string; text: string; level: string }[],
};
const omos = http.createServer((req, res) => {
  const send = (status: number, body: unknown) => {
    res.writeHead(status, { 'content-type': 'application/json' });
    res.end(JSON.stringify(body));
  };
  if (platform.down) return void req.socket.destroy();
  const authed = req.headers['x-openmasjid-app-secret'] === SECRET;
  const url = (req.url ?? '').split('?')[0];
  if (url === '/api/fabric/site') {
    if (platform.siteStatus !== 200) return send(platform.siteStatus, { error: 'Not now.' });
    return send(authed ? 200 : 403, { enabled: true, domain: 'apps.example.org', publicUrl: 'https://apps.example.org/kiosk', basePath: '/kiosk' });
  }
  if (url === '/api/auth/session') {
    const ok = authed && new RegExp(`(?:^|;\\s*)omos_session=${GOOD.replaceAll('.', '\\.')}(?:;|$)`).test(String(req.headers.cookie ?? ''));
    return send(200, ok ? { authenticated: true, username: 'hasan' } : { authenticated: false });
  }
  if (url === '/api/public/appearance') return send(200, {});
  if (url === '/api/fabric/masjid' && platform.masjid) return authed ? send(200, platform.masjid) : send(403, {});
  if (url === '/api/fabric/shell' && platform.shell) return authed ? send(200, platform.shell) : send(403, {});
  if (url === '/api/fabric/stripe/accounts') return platform.accounts ? send(200, { accounts: platform.accounts }) : send(502, {});
  if (url === '/api/public/logo' && platform.logo) {
    res.writeHead(200, { 'content-type': 'image/png' });
    return void res.end(platform.logo);
  }
  if (url === '/api/fabric/email') {
    void readBody(req).then((b) => {
      platform.emails.push(JSON.parse(b));
      send(200, { sent: true });
    });
    return;
  }
  if (url === '/api/fabric/stripe') {
    return platform.stripeKeys ? send(200, { id: 'acct', label: 'Test', publishableKey: 'pk_test_dummy', secretKey: 'sk_test_dummy' }) : send(503, {});
  }
  if (url === '/api/fabric/alert') {
    void readBody(req).then((b) => {
      platform.alerts.push(JSON.parse(b));
      send(200, { delivered: true });
    });
    return;
  }
  const appealMethod = /^\/api\/fabric\/app\/donations\/appeals\/(list|image)$/.exec(url)?.[1];
  if (appealMethod) {
    void readBody(req).then((b) => {
      const body = JSON.parse(b);
      platform.appealCalls.push({ method: appealMethod, body });
      if (!platform.appeals) return void req.socket.destroy();
      if (appealMethod === 'image') return send(200, platform.appealImages[body.path] ?? { ok: false, error: 'not_found' });
      send(platform.appeals.status, platform.appeals.body);
    });
    return;
  }
  const method = /^\/api\/fabric\/app\/students\/billing\/(.+)$/.exec(url)?.[1];
  if (method) {
    void readBody(req).then((b) => {
      platform.billingCalls.push({ method, body: JSON.parse(b || '{}') });
      const answer = platform.billing[method];
      send(answer?.status ?? 404, answer?.body ?? { error: 'Not found.' });
    });
    return;
  }
  return send(404, { error: 'Not found.' });
});

// ── Stripe ──
type Obj = Record<string, unknown> & { id: string };
type StripeAnswer = { status: number; body: unknown };
export const stripe = {
  intents: new Map<string, Obj>(),
  refunds: [] as (Obj & { amount: number; payment_intent: string; metadata: Record<string, string> })[],
  /** "METHOD /path" of every request, oldest first. */
  calls: [] as string[],
  /** Decide a request before the stand-in does: answer it, or 'lose' the reply after doing the work. */
  intercept: null as ((call: string) => StripeAnswer | 'lose' | undefined) | null,
};
export const stripeRefuses = (message: string, status = 400, type = 'invalid_request_error'): StripeAnswer => ({ status, body: { error: { type, message } } });

/** `a[b]=1` → { a: { b: '1' } }, one level deep: all these requests use. */
const parseForm = (text: string): Record<string, unknown> => {
  const out: Record<string, unknown> = {};
  for (const [k, v] of new URLSearchParams(text)) {
    const m = /^([^[]+)\[([^\]]*)\]$/.exec(k);
    if (m) out[m[1]] = { ...((out[m[1]] as object) ?? {}), [m[2]]: v };
    else out[k] = v;
  }
  return out;
};
const replies = new Map<string, StripeAnswer>(); // by idempotency key, as Stripe keeps them
let nextId = 1;

function stripeAnswer(call: string, query: URLSearchParams, form: Record<string, unknown>): StripeAnswer {
  const ok = (body: unknown): StripeAnswer => ({ status: 200, body });
  if (call === 'POST /v1/customers') return ok({ id: `cus_${nextId++}`, object: 'customer' });
  if (call === 'POST /v1/payment_intents') {
    const pi = { id: `pi_${nextId++}`, status: 'requires_payment_method', client_secret: 'pi_secret', created: 1, ...form, amount: Number(form.amount) };
    stripe.intents.set(pi.id, pi);
    return ok(pi);
  }
  if (call === 'POST /v1/refunds') {
    const id = String(form.payment_intent);
    const refunded = stripe.refunds.filter((r) => r.payment_intent === id).reduce((s, r) => s + r.amount, 0);
    const amount = Number(form.amount);
    if (refunded + amount > Number(stripe.intents.get(id)?.amount ?? 0)) return stripeRefuses('Refund amount is greater than unrefunded amount on charge.');
    const refund = { id: `re_${nextId++}`, status: 'succeeded', payment_intent: id, amount, metadata: (form.metadata ?? {}) as Record<string, string> };
    stripe.refunds.unshift(refund);
    return ok(refund);
  }
  if (call === 'GET /v1/refunds') return ok({ object: 'list', has_more: false, data: stripe.refunds.filter((r) => r.payment_intent === query.get('payment_intent')) });
  const pi = stripe.intents.get(/^\w+ \/v1\/payment_intents\/(pi_\w+)/.exec(call)?.[1] ?? '');
  if (!pi) return stripeRefuses(`No such resource: ${call}`, 404);
  if (call.endsWith('/capture')) pi.status = 'succeeded';
  return ok(pi);
}

const fakeStripe = http.createServer((req, res) => {
  void readBody(req).then((text) => {
    const url = new URL(req.url ?? '', 'http://stripe');
    const what = `${req.method} ${url.pathname}`;
    stripe.calls.push(what);
    const key = req.headers['idempotency-key'] ? `${what} ${String(req.headers['idempotency-key'])}` : '';
    const forced = stripe.intercept?.(what);
    // Stripe repeats its first answer to a key, a refusal included, and does nothing new.
    const answer = replies.get(key) ?? (forced && forced !== 'lose' ? forced : stripeAnswer(what, url.searchParams, parseForm(text)));
    if (key) replies.set(key, answer);
    if (forced === 'lose') return void req.socket.destroy();
    res.writeHead(answer.status, { 'content-type': 'application/json', 'request-id': 'req_test', 'stripe-should-retry': 'false' });
    res.end(JSON.stringify(answer.body));
  });
});

// ── The server ──
const children: ChildProcess[] = [];
const tmpDirs: string[] = [];
let ports: { omos: number; stripe: number } | null = null;

/** Where the stand-in for OpenMasjidOS listens, once something has booted. */
export const platformUrl = () => `http://127.0.0.1:${ports?.omos}`;

/** Start a server with its own empty data folder; `seed` writes to its database first. Remote access is
 *  on but Kiosk is PRIVATE (OPENMASJID_PUBLIC_URL empty), so the base path comes only from
 *  /api/fabric/site. */
export async function boot(o: { seed?: (store: Store) => void; env?: Record<string, string> } = {}): Promise<{ port: number; dataDir: string }> {
  ports ??= { omos: await listen(omos), stripe: await listen(fakeStripe) };
  const port = await freePort();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kiosk-test-'));
  tmpDirs.push(dir);
  const dataDir = path.join(dir, 'data');
  if (o.seed) {
    const store = new Store(path.join(dataDir, 'kiosk.db'));
    o.seed(store);
    (store as unknown as { db: { close(): void } }).db.close();
  }
  const pub = path.join(dir, 'public');
  fs.mkdirSync(pub);
  fs.writeFileSync(path.join(pub, 'index.html'), '<!doctype html><html><head><title>Kiosk</title></head><body></body></html>');
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    PORT: String(port),
    HOST: '127.0.0.1',
    DATA_DIR: dataDir,
    PUBLIC_DIR: pub,
    OPENMASJID_BASE_URL: `http://127.0.0.1:${ports.omos}`,
    OPENMASJID_APP_ID: 'kiosk',
    OPENMASJID_APP_SECRET: SECRET,
    OPENMASJID_PUBLIC_URL: '',
    COOKIE_SECURE: '',
    TEST_STRIPE_PORT: String(ports.stripe),
    ...o.env,
  };
  delete env.NODE_TEST_CONTEXT;
  const args = ['--require', path.join(__dirname, 'preload.cjs'), '--import', 'tsx', path.join(SERVER_DIR, 'src', 'index.ts')];
  const child = spawn(process.execPath, args, { cwd: SERVER_DIR, env, stdio: ['ignore', 'pipe', 'pipe'] });
  children.push(child);
  let out = '';
  child.stdout?.on('data', (c) => (out += c));
  child.stderr?.on('data', (c) => (out += c));
  for (let i = 0; i < 300; i++) {
    if (child.exitCode !== null) break;
    if (await call(port, 'GET', '/healthz').then((r) => r.status === 200, () => false)) return { port, dataDir };
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error(`the server did not start:\n${out}`);
}

/** Call from `after()`. */
export function shutDown(): void {
  for (const c of children) c.kill();
  omos.close();
  fakeStripe.close();
  // Retried: on Windows a just-killed server still holds kiosk.db open for a moment (EPERM/EBUSY).
  for (const d of tmpDirs) fs.rmSync(d, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
}

/** Wait for something the server does in its own time (an alert, a minute job). */
export async function eventually<T>(look: () => T | undefined | false, what: string): Promise<T> {
  for (let i = 0; i < 80; i++) {
    const found = look();
    if (found) return found;
    await new Promise((r) => setTimeout(r, 50));
  }
  throw new Error(`still waiting for ${what}`);
}
