// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 OpenMasjid-Solutions
//
// The totals behind "Money coming in" on the OpenMasjidOS dashboard: the sums, then the real route.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type Database from 'better-sqlite3';
import { hashPin } from './auth';
import { Store, type GivingRange } from './store';
import { SECRET, boot, call, platform, shutDown } from './testing/harness';

const dirs: string[] = [];
const open: Store[] = [];
const dbOf = (s: Store) => (s as unknown as { db: Database.Database }).db;
after(() => {
  for (const s of open) dbOf(s).close();
  for (const d of dirs) rmSync(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  shutDown();
});

const masjid = (timeZone: string): Store => {
  const dir = mkdtempSync(path.join(tmpdir(), 'kiosk-giving-'));
  const s = new Store(path.join(dir, 'kiosk.db'));
  dirs.push(dir);
  open.push(s);
  s.setMasjid({ timeZone });
  return s;
};
let n = 0;
/** A gift at an exact instant; recordDonation always stamps "now". */
const gift = (s: Store, at: string, amount: number, over: { currency?: string; status?: string; refunded?: number } = {}) => {
  const id = `pi_${n++}`;
  dbOf(s)
    .prepare('INSERT INTO donations (id, payment_intent_id, amount_minor, currency, status, refunded_minor, created_at) VALUES (?,?,?,?,?,?,?)')
    .run(id, id, amount, over.currency ?? 'USD', over.status ?? 'succeeded', over.refunded ?? 0, at);
};
const tuition = (s: Store, pi: string, amountMinor: number) => {
  s.enqueueTuitionPayment({ paymentIntentId: pi, deviceId: 'd', campaignId: 'c', stripeAccountId: '', familyId: 'fam_1', studentId: 'stu_1', amountMinor, currency: 'USD' });
  s.markTuitionPaid(pi, 'succeeded', 'ch_1', new Date().toISOString());
};
/** The buckets that hold something, by index. */
const filled = (s: Store, range: GivingRange, now: string) =>
  s.givingStats(range, new Date(now)).series.flatMap((b, i) => (b.count ? [[i, b.totalMinor, b.count]] : []));
const starts = (s: Store, range: GivingRange, now: string) => s.givingStats(range, new Date(now)).series.map((b) => b.at);

test('24h: 24 hours, oldest first, ending with the one we are in', () => {
  const s = masjid('UTC');
  const now = '2026-12-26T15:20:00.000Z';
  gift(s, '2026-12-25T15:59:59.999Z', 1); // just too old
  gift(s, '2026-12-25T16:00:00.000Z', 100);
  gift(s, '2026-12-26T14:59:59.999Z', 200);
  gift(s, '2026-12-26T15:00:00.000Z', 300);
  gift(s, '2026-12-26T15:19:00.000Z', 400);
  const at = starts(s, '24h', now);
  assert.deepEqual([at.length, at[0], at[23]], [24, '2026-12-25T16:00:00.000Z', '2026-12-26T15:00:00.000Z']);
  assert.deepEqual(filled(s, '24h', now), [[0, 100, 1], [22, 200, 1], [23, 700, 2]]);
  assert.deepEqual(s.givingStats('24h', new Date(now)).series[1], { at: '2026-12-25T17:00:00.000Z', totalMinor: 0, count: 0 });
});

test('24h: in a half-hour time zone the hours are the masjid’s own', () => {
  const at = starts(masjid('Asia/Kolkata'), '24h', '2026-12-26T15:20:00.000Z'); // 20:50 there
  assert.equal(at[23], '2026-12-26T14:30:00.000Z'); // 20:00
});

test('7d and 30d: the masjid’s days, ending with today, which is also todayMinor', () => {
  const s = masjid('America/Chicago'); // UTC-6
  const now = '2026-12-27T03:00:00.000Z'; // Saturday the 26th, 9 pm there
  gift(s, '2026-12-26T05:59:59.000Z', 10); // Friday 23:59
  gift(s, '2026-12-26T06:00:00.000Z', 2_000); // Saturday 00:00
  gift(s, '2026-12-27T02:00:00.000Z', 500); // Saturday 20:00, already Sunday in UTC
  gift(s, '2026-11-28T12:00:00.000Z', 7); // last month, inside 30 days
  gift(s, '2026-11-27T05:00:00.000Z', 9); // the day before the 30 begin
  const week = starts(s, '7d', now);
  assert.deepEqual([week.length, week[0], week[6]], [7, '2026-12-20T06:00:00.000Z', '2026-12-26T06:00:00.000Z']);
  assert.deepEqual(filled(s, '7d', now), [[5, 10, 1], [6, 2_500, 2]]);
  const month = starts(s, '30d', now);
  assert.deepEqual([month.length, month[0], month[29]], [30, '2026-11-27T06:00:00.000Z', '2026-12-26T06:00:00.000Z']);
  assert.deepEqual(filled(s, '30d', now), [[1, 7, 1], [28, 10, 1], [29, 2_500, 2]]);
  const { todayMinor, monthMinor } = s.givingStats('7d', new Date(now));
  assert.deepEqual([todayMinor, monthMinor], [2_500, 2_510]);
});

test('days stay days when the clocks change', () => {
  const s = masjid('America/Chicago'); // back an hour on 1 Nov 2026, forward on 14 March 2027
  assert.deepEqual(starts(s, '7d', '2026-11-03T18:00:00.000Z').slice(3), [
    '2026-10-31T05:00:00.000Z', '2026-11-01T05:00:00.000Z', '2026-11-02T06:00:00.000Z', '2026-11-03T06:00:00.000Z',
  ]);
  for (const [zone, now] of [['America/Chicago', '2027-03-20T18:00:00.000Z'], ['America/Santiago', '2026-09-10T18:00:00.000Z']]) {
    const at = starts(masjid(zone), '30d', now);
    const days = at.map((x) => new Intl.DateTimeFormat('en-CA', { timeZone: zone }).format(new Date(x)));
    assert.equal(new Set(days).size, 30, zone);
  }
});

test('refunds are taken off; tuition, failed payments and another currency are not counted', () => {
  const s = masjid('UTC');
  const now = new Date();
  const at = now.toISOString();
  gift(s, at, 5_000, { refunded: 1_500 });
  gift(s, at, 1_000, { refunded: 1_000 });
  gift(s, at, 40_000, { status: 'failed' });
  gift(s, at, 80_000, { currency: 'GBP' });
  tuition(s, 'pi_tuition', 25_000);
  assert.equal(s.getTuitionOutbox('pi_tuition')?.payStatus, 'succeeded');
  for (const range of ['24h', '7d', '30d'] as const) {
    const r = s.givingStats(range, now);
    assert.deepEqual([r.todayMinor, r.monthMinor], [3_500, 3_500]);
    // A gift given back still happened, as on the Donations page.
    assert.deepEqual([r.series.at(-1)?.totalMinor, r.series.at(-1)?.count], [3_500, 2]);
    assert.equal(r.series.reduce((sum, b) => sum + b.totalMinor, 0), 3_500);
  }
});

// ── The real route ───────────────────────────────────────────────────────────
const PATH = '/fabric/giving/stats';
const CALLER = { 'x-openmasjid-caller-app': 'omos:platform' };
const GOOD_HEADERS = { 'x-openmasjid-app-secret': SECRET, ...CALLER };

test('the route: ranges, test mode, and totals with nobody in them', { timeout: 60_000 }, async () => {
  const PIN = '739154';
  const TOKEN = 'ab12'.repeat(16);
  const { port } = await boot({
    seed: (s) => {
      s.setFabricStripeChoice('acct');
      s.setPinHash(hashPin(PIN));
      s.createPairingCode('482915');
      const deviceId = s.createDevice({ name: 'Foyer kiosk', platform: 'android', tokenHash: s.hashDeviceToken(TOKEN) }).id;
      s.recordDonation({
        paymentIntentId: 'pi_private', deviceId, amountMinor: 5_000, currency: 'USD', kind: 'one-time', status: 'succeeded',
        donorName: 'Example Donor', donorEmail: 'donor@example.org', cardBrand: 'visa', cardLast4: '4242',
      });
      s.recordRefund(s.listDonations()[0].id, { amountMinor: 500, refundId: 're_1' });
      tuition(s, 'pi_tuition', 25_000);
    },
  });
  const stats = (body?: unknown) => call(port, 'POST', PATH, GOOD_HEADERS, body);

  for (const [range, buckets] of [['24h', 24], ['7d', 7], ['30d', 30]] as const) {
    const r = await stats({ v: 1, range });
    assert.equal(r.status, 200, range);
    const body = JSON.parse(r.text);
    assert.deepEqual(Object.keys(body).sort(), ['currency', 'monthMinor', 'series', 'testMode', 'todayMinor', 'v']);
    assert.deepEqual([body.v, body.currency, body.testMode, body.todayMinor, body.monthMinor], [1, 'usd', true, 4_500, 4_500]);
    assert.equal(body.series.length, buckets);
    for (const b of body.series) assert.deepEqual(Object.keys(b), ['at', 'totalMinor', 'count']);
    assert.deepEqual([body.series.at(-1).totalMinor, body.series.at(-1).count], [4_500, 1]);
    for (const priv of ['Example', 'donor', 'example.org', '4242', 'visa', 'pi_', 're_1', 'fam_1', 'stu_1', 'dev_', 'Foyer', PIN, '482915', TOKEN, 'scrypt', SECRET, 'sk_test', 'pk_test']) {
      assert.ok(!r.text.includes(priv), priv);
    }
  }
  assert.equal(JSON.parse((await stats({})).text).series.length, 7, '7d unless asked otherwise');
  assert.equal(JSON.parse((await stats()).text).series.length, 7, 'and with no body at all');
  for (const bad of [{ range: '1y' }, { range: '' }, { range: 7 }, { v: 2 }]) assert.equal((await stats(bad)).status, 400, JSON.stringify(bad));
});

test('the route: only OpenMasjidOS, only on the masjid’s network', { timeout: 60_000 }, async () => {
  const { port } = await boot();
  const ask = (h: Record<string, string>, p = PATH) => call(port, 'POST', p, h, { v: 1, range: '7d' });
  const refused = [
    {},
    CALLER,
    { ...CALLER, 'x-openmasjid-app-secret': '' },
    { ...CALLER, 'x-openmasjid-app-secret': `${SECRET}x` },
    { 'x-openmasjid-app-secret': SECRET },
    ...['', 'donations', 'kiosk', 'openmasjidos', 'OMOS:PLATFORM'].map((app) => ({ 'x-openmasjid-app-secret': SECRET, 'x-openmasjid-caller-app': app })),
  ];
  for (const h of refused) {
    const r = await ask(h as Record<string, string>);
    assert.equal(r.status, 401, JSON.stringify(h));
    assert.ok(!r.text.includes('Minor'));
  }
  // An unknown range tells a stranger nothing.
  assert.equal((await call(port, 'POST', PATH, {}, { range: '1y' })).status, 401);
  const tunnel = { ...GOOD_HEADERS, 'cf-ray': '8f00test-LHR', 'x-forwarded-proto': 'https' };
  for (const p of [PATH, `/kiosk${PATH}`, '/kiosk/%66abric/giving/stats', '/kiosk/api/admin/../../fabric/giving/stats']) {
    assert.equal((await ask(tunnel, p)).status, 404, p);
  }
  assert.equal((await ask(GOOD_HEADERS)).status, 200);
});

test('the route: standalone, it answers nobody', { timeout: 60_000 }, async () => {
  const { port } = await boot({ env: { OPENMASJID_APP_SECRET: '' } });
  assert.equal((await call(port, 'POST', PATH, CALLER, {})).status, 401);
  assert.equal((await call(port, 'POST', PATH, { ...CALLER, 'x-openmasjid-app-secret': '' }, {})).status, 401);
});

test('the route: with no Stripe account to ask, the totals still come', { timeout: 60_000 }, async () => {
  platform.stripeKeys = false;
  try {
    const { port } = await boot();
    const r = await call(port, 'POST', PATH, GOOD_HEADERS, {});
    assert.deepEqual([r.status, JSON.parse(r.text).testMode, JSON.parse(r.text).todayMinor], [200, false, 0]);
  } finally {
    platform.stripeKeys = true;
  }
});
