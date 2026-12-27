// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 OpenMasjid-Solutions
//
// What the money routes answer when the other end fails halfway: a refund whose reply was lost, a
// monthly plan Stripe won't set up, a tuition payment Students won't record, keys we can't fetch. Run
// against the real server, with stand-ins for Stripe and OpenMasjidOS (testing/harness.ts).
import { after, before, beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { GOOD, boot, call, eventually, platform, sessionCookie, shutDown, stripe, stripeRefuses } from './testing/harness';
import type { Store } from './store';

const TOKEN = 'ab'.repeat(32);
const KIOSK = { authorization: `Bearer ${TOKEN}` };
const slow = { timeout: 30_000 };

let port = 0;
let admin: { cookie: string };
let deviceId = '';
let appeal = '';
let hidden = '';
const gifts: string[] = []; // donations of $100, one per refund test

/** A tuition payment whose family we know, charged or about to be. */
const tuition = (pi: string) => ({
  paymentIntentId: pi, deviceId, campaignId: '', stripeAccountId: 'acct', familyId: 'fam_1', studentId: 'stu_1',
  familyLabel: 'The Example family', amountMinor: 20_000, currency: 'USD',
});
const intent = (id: string, more: Record<string, unknown> = {}) =>
  stripe.intents.set(id, { id, status: 'requires_capture', amount: 10_000, currency: 'usd', created: 1, metadata: { app: 'kiosk', deviceId }, ...more });

before(async () => {
  ({ port } = await boot({
    env: { TEST_FAST_JOBS: '1' },
    seed: (store) => {
      store.setFabricStripeChoice('acct');
      deviceId = store.createDevice({ name: 'Foyer', platform: 'android', tokenHash: store.hashDeviceToken(TOKEN) }).id;
      appeal = store.createCampaign({ title: 'General fund', monthlyEnabled: true, presetsMinor: [1000, 2000, 5000, 10_000, 20_000, 50_000] } as never).id;
      hidden = store.createCampaign({ title: 'Last year', live: false } as never).id;
      for (let i = 0; i < 6; i++) {
        const pi = `pi_gift${i}`;
        intent(pi, { status: 'succeeded' });
        store.recordDonation({ paymentIntentId: pi, deviceId, amountMinor: 10_000, currency: 'USD', kind: 'one-time', status: 'succeeded' });
        gifts.push(store.listDonations().find((d) => d.paymentIntentId === pi)!.id);
      }
      store.enqueueTuitionPayment(tuition('pi_refused'));
    },
  }));
  admin = { cookie: sessionCookie(await call(port, 'GET', '/api/session', { cookie: `omos_session=${GOOD}` })) ?? '' };
});
after(shutDown);
beforeEach(() => {
  stripe.calls.length = 0;
  stripe.intercept = null;
  platform.alerts.length = 0;
  platform.stripeKeys = true;
});

// ── Refunds ──
const refund = (gift: number, body: Record<string, unknown>) => call(port, 'POST', `/api/admin/donations/${gifts[gift]}/refund`, admin, body);
const givenBack = (gift: number) => stripe.refunds.filter((r) => r.payment_intent === `pi_gift${gift}`).reduce((s, r) => s + r.amount, 0);
const recorded = (r: Awaited<ReturnType<typeof refund>>) => r.json.data?.refundedMinor;

test('pressing Refund again after losing the answer gives the money back once', slow, async () => {
  const body = { amountMinor: 3000, attempt: 'attempt-0001' };
  assert.equal(recorded(await refund(0, body)), 3000);
  await eventually(() => platform.alerts.length === 1, 'the refund alert');
  // The browser never saw that answer, so the admin presses the button again.
  const again = await refund(0, body);
  assert.equal(again.status, 200, again.text);
  assert.equal(recorded(again), 3000);
  assert.equal(again.json.data?.news, false);
  assert.equal(givenBack(0), 3000, 'Stripe gave it back once');
  assert.equal(platform.alerts.length, 1, 'and nobody is told twice');
  const trail = await call(port, 'GET', '/api/admin/audit', admin);
  assert.match(trail.text, /reason not given/, 'no reason was chosen, and the log says so in words');
});

test('a second refund of the same size, on purpose, still works', slow, async () => {
  assert.equal(recorded(await refund(1, { amountMinor: 3000, attempt: 'attempt-0001' })), 3000);
  assert.equal(recorded(await refund(1, { amountMinor: 3000, attempt: 'attempt-0002' })), 6000);
  assert.equal(givenBack(1), 6000);
});

test('Stripe made the refund but the reply never came: it is found, not made again', slow, async () => {
  stripe.intercept = (c) => (c === 'POST /v1/refunds' ? 'lose' : undefined);
  const r = await refund(2, { amountMinor: 4000, attempt: 'attempt-0001' });
  assert.equal(r.status, 200, r.text);
  assert.equal(recorded(r), 4000);
  assert.equal(givenBack(2), 4000);
});

test('Stripe can’t be reached at all: we say we don’t know, and the retry is safe', slow, async () => {
  let up = true;
  stripe.intercept = (c) => (c === 'POST /v1/refunds' ? ((up = false), 'lose') : up ? undefined : 'lose');
  const body = { amountMinor: 4000, attempt: 'attempt-0001' };
  const lost = await refund(3, body);
  assert.equal(lost.status, 502, lost.text);
  assert.match(lost.json.error ?? '', /don’t know yet whether this refund went through/);
  stripe.intercept = null;
  const again = await refund(3, body);
  assert.equal(recorded(again), 4000, again.text);
  assert.equal(givenBack(3), 4000);
});

test('a refusal doesn’t lock the refund out once the reason is gone', slow, async () => {
  // Stripe repeats a refusal for a day to the same idempotency key.
  stripe.intercept = (c) => (c === 'POST /v1/refunds' ? stripeRefuses('Insufficient funds in your Stripe balance to refund this amount.') : undefined);
  const no = await refund(4, { amountMinor: 5000, attempt: 'attempt-0001' });
  assert.equal(no.status, 409, 'definite, so the panel starts a new attempt next time');
  stripe.intercept = null;
  const yes = await refund(4, { amountMinor: 5000, attempt: 'attempt-0002' });
  assert.equal(recorded(yes), 5000, yes.text);
});

test('a refund made in the Stripe dashboard is recorded, not repeated', slow, async () => {
  stripe.refunds.unshift({ id: 're_dashboard', status: 'succeeded', payment_intent: 'pi_gift5', amount: 5000, metadata: {} });
  const r = await refund(5, { amountMinor: 5000, attempt: 'attempt-0001' });
  assert.equal(r.status, 409, r.text);
  assert.match(r.json.error ?? '', /already given back \$50/);
  assert.equal(givenBack(5), 5000);
  // It shows as given back now, so there is $50 left to refund if that is what they want.
  assert.equal(recorded(await refund(5, { attempt: 'attempt-0002' })), 10_000);
});

// ── Which appeal ──
test('a gift for an appeal we don’t know, or a hidden one, is refused before Stripe hears of it', slow, async () => {
  for (const campaignId of ['cmp_gone', 'don_7', hidden]) {
    for (const manual of [false, true]) {
      const r = await call(port, 'POST', '/api/kiosk/payment-intents', KIOSK, { amountMinor: 2000, campaignId, manual });
      assert.equal(r.status, 400, `${campaignId}: ${r.text}`);
      assert.equal(r.json.error, 'That appeal isn’t available.');
    }
  }
  assert.deepEqual(stripe.calls, []);
});

test('a tablet too old to name an appeal still gives to the main one', slow, async () => {
  for (const named of [{}, { campaignId: '' }, { campaignId: ' ' }]) {
    const r = await call(port, 'POST', '/api/kiosk/payment-intents', KIOSK, { amountMinor: 2000, ...named });
    assert.equal(r.status, 200, r.text);
  }
});

// ── Monthly ──
const monthlyGift = () =>
  call(port, 'POST', '/api/kiosk/payment-intents', KIOSK, { amountMinor: 2000, campaignId: appeal, monthly: true, donorName: 'A Donor', donorEmail: 'donor@example.org' });

for (const [what, refused] of [['save the donor', 'POST /v1/customers'], ['save the card', 'POST /v1/payment_intents']]) {
  test(`Stripe won’t ${what}: a monthly gift is refused, never taken once instead`, slow, async () => {
    const before = stripe.intents.size;
    stripe.intercept = (c) => (c === refused ? stripeRefuses('Not on this account.') : undefined);
    const r = await monthlyGift();
    assert.equal(r.status, 409, r.text);
    assert.match(r.json.error ?? '', /nothing was charged/);
    assert.equal(r.json.data, undefined, 'there is no payment for the tablet to collect');
    assert.equal(stripe.intents.size, before);
    const alert = await eventually(() => platform.alerts.find((a) => a.alert === 'monthly-failed'), 'the monthly alert');
    assert.match(alert.text, /NOT charged/);
  });
}

test('a monthly gift Stripe accepts still starts', slow, async () => {
  const r = await monthlyGift();
  assert.equal(r.status, 200, r.text);
  const pi = stripe.intents.get(String(r.json.data?.paymentIntentId));
  assert.equal(pi?.setup_future_usage, 'off_session');
});

// ── Finishing a payment ──
test('without its Stripe keys a payment is "not yet", never "no"', slow, async () => {
  // Its own server: this one has already fetched the keys, and keeps them through an outage.
  const cold = await boot({ seed: (store) => void store.createDevice({ name: 'Foyer', platform: '', tokenHash: store.hashDeviceToken(TOKEN) }) });
  platform.stripeKeys = false;
  for (const route of ['payment-intents', 'tuition/payment-intents']) {
    const r = await call(cold.port, 'POST', `/api/kiosk/${route}/pi_authorized/complete`, KIOSK, {});
    assert.equal(r.status, 503, `${route}: ${r.text}`);
  }
});

// ── Tuition ──
const logs = () => call(port, 'GET', `/api/admin/devices/${deviceId}/logs`, admin).then((r) => r.text);

test('Students refuses a charged tuition payment: an admin is told', slow, async () => {
  platform.billing = { check: { status: 200, body: { recorded: false } }, 'record-payment': { status: 404, body: { error: { code: 'family_not_found' } } } };
  intent('pi_refused', { amount: 20_000, metadata: { app: 'kiosk', deviceId, purpose: 'students-billing' } });
  const r = await call(port, 'POST', '/api/kiosk/tuition/payment-intents/pi_refused/complete', KIOSK, {});
  assert.equal(r.status, 200, r.text);
  const alert = await eventually(() => platform.alerts.find((a) => a.alert === 'tuition-unrecorded' && a.text.includes('$200')), 'the tuition alert');
  assert.match(alert.text, /The Example family/);
  assert.match(await logs(), /pi_refused[^"]*family_not_found/);
});

test('Students is told which vault account took the money, and one bad payment holds nobody up', slow, async () => {
  const ids = ['pi_vault', 'pi_typed'];
  const asked = (method: string) => platform.billingCalls.filter((c) => c.method === method).map((c) => c.body as { idempotencyKey: string; externalRef: Record<string, string> });
  // Students answers, but can't look the first one up: the second must still be asked about.
  platform.billing = { check: { status: 500, body: { error: { code: 'internal' } } } };
  platform.billingCalls.length = 0;
  await boot({
    env: { TEST_FAST_JOBS: '1' },
    seed: (store) => {
      for (const pi of ids) {
        store.enqueueTuitionPayment({ ...tuition(pi), stripeAccountId: pi === 'pi_vault' ? 'acct' : 'local' });
        store.markTuitionPaid(pi, 'succeeded', 'ch_1');
      }
    },
  });
  await eventually(() => ids.every((id) => asked('check').some((b) => b.idempotencyKey === id)), 'both to be asked about');
  assert.equal(asked('record-payment').length, 0, 'an error is not "not recorded"');

  platform.billing = { check: { status: 200, body: { recorded: false } }, 'record-payment': { status: 200, body: { recorded: true, paymentId: 'pay_1' } } };
  await eventually(() => asked('record-payment').length === 2, 'both to be recorded');
  const ref = (id: string) => asked('record-payment').find((b) => b.idempotencyKey === id)!.externalRef;
  assert.deepEqual(ref('pi_vault'), { stripePaymentIntentId: 'pi_vault', stripeChargeId: 'ch_1', stripeAccountId: 'acct' });
  assert.deepEqual(ref('pi_typed'), { stripePaymentIntentId: 'pi_typed', stripeChargeId: 'ch_1' }, 'keys typed in here have no vault id');
});

test('Students has been out of reach for an hour: said once, not every minute', slow, async () => {
  platform.billing = {}; // nothing at the other end
  await boot({
    env: { TEST_FAST_JOBS: '1' },
    seed: (store) => {
      store.enqueueTuitionPayment(tuition('pi_waiting'));
      store.markTuitionPaid('pi_waiting', 'succeeded', 'ch_1', new Date(Date.now() - 2 * 3600_000).toISOString());
      store.enqueueTuitionPayment(tuition('pi_recent'));
      store.markTuitionPaid('pi_recent', 'succeeded', 'ch_2');
    },
  });
  const alert = await eventually(() => platform.alerts.find((a) => a.alert === 'tuition-unrecorded'), 'the alert');
  assert.match(alert.text, /^A tuition payment was charged over an hour ago/, 'the recent one is given its hour');
  await new Promise((r) => setTimeout(r, 1000)); // several more of the once-a-minute jobs
  assert.equal(platform.alerts.length, 1);
});

// ── Tuition on the school's Stripe account, or not at all ──
/** A kiosk with a tuition appeal already live, and a parent who has looked their balance up. */
const parentReady = async (info: { status: number; body: unknown }, seed?: (store: Store) => void) => {
  const family = {
    id: 'fam_1', label: 'The Example family', balanceCents: 20_000, creditCents: 0, currency: 'usd',
    students: [{ studentId: 'stu_1', firstName: 'Yusuf', lastInitial: 'I', balanceCents: 20_000 }],
    openInvoices: [{ id: 'inv_1', studentId: 'stu_1', label: 'Tuition', dueDate: '2026-07-01', balanceCents: 20_000 }],
  };
  platform.billing = {
    info,
    lookup: { status: 200, body: { v: 2, found: true, matchedStudent: { id: 'stu_1' }, family } },
    'record-payment': { status: 200, body: { recorded: true, paymentId: 'pay_1' } },
  };
  let campaignId = '';
  const { port: p } = await boot({
    seed: (store) => {
      store.createDevice({ name: 'Foyer', platform: 'android', tokenHash: store.hashDeviceToken(TOKEN) });
      campaignId = store.createCampaign({ title: 'Fees', type: 'tuition', live: true } as never).id;
      (seed ?? ((s) => s.setFabricStripeChoice('acct')))(store);
    },
  });
  const session = (await call(p, 'POST', '/api/kiosk/tuition/lookup', KIOSK, { campaignId, studentCode: 'YUS1234' })).json.data?.session;
  assert.ok(session, 'the balance was looked up');
  return {
    pay: () => call(p, 'POST', '/api/kiosk/tuition/payment-intents', KIOSK, { session, selection: { kind: 'full' } }),
    shown: async () => (await call(p, 'GET', '/api/kiosk/tuition/info', KIOSK)).json.data?.enabled,
    finish: (id: string) => call(p, 'POST', `/api/kiosk/tuition/payment-intents/${id}/complete`, KIOSK, {}),
  };
};
const students = (more: Record<string, unknown> = {}) => ({ status: 200, body: { v: 2, enabled: true, schoolName: 'An-Noor', currency: 'usd', ...more } });
const typedKeys = (store: Store) => store.setLocalStripe({ publishableKey: 'pk_test_x', secretKey: 'sk_test_x' });

for (const [what, info, seed, stripeKeys, told] of [
  ['Students chose another account', students({ stripeAccountId: 'other' }), undefined, true, true],
  ['Students chose an account and our keys were typed in by hand', students({ stripeAccountId: 'acct' }), typedKeys, false, true],
  ['Students has never said which account it uses', { status: 502, body: {} }, undefined, true, false],
  ['our own keys can’t be had', students({ stripeAccountId: 'acct' }), undefined, false, false],
] as const) {
  test(`tuition is refused before Stripe hears of it: ${what}`, slow, async () => {
    platform.stripeKeys = stripeKeys;
    const parent = await parentReady(info, seed);
    assert.equal(await parent.shown(), false, 'the kiosk doesn’t ask for a Student ID');
    for (let i = 0; i < 2; i++) {
      const r = await parent.pay();
      assert.equal(r.status, 409, r.text);
      assert.equal(r.json.error, 'Tuition payments aren’t available at this kiosk right now. Nothing was charged. Please ask the office.');
      assert.equal(r.json.data, undefined, 'there is no payment for the tablet to collect');
    }
    assert.deepEqual(stripe.calls, []);
    if (told) await eventually(() => platform.alerts.length, 'the alert');
    else await new Promise((r) => setTimeout(r, 300));
    assert.deepEqual(platform.alerts.map((a) => a.title), told ? ['Tuition is paused on the kiosks'] : [], 'once, not per parent');
  });
}

for (const [what, info, seed] of [
  ['the reader is on the account Students chose', students({ stripeAccountId: 'acct' }), undefined],
  ['Students chose no account', students(), undefined],
  ['Students chose no account and our keys were typed in by hand', students(), typedKeys],
] as const) {
  test(`tuition is paid as before: ${what}`, slow, async () => {
    platform.stripeKeys = seed !== typedKeys;
    platform.billingCalls.length = 0;
    const parent = await parentReady(info, seed);
    assert.equal(await parent.shown(), true);
    const r = await parent.pay();
    assert.equal(r.status, 200, r.text);
    const id = String(r.json.data?.paymentIntentId);
    assert.equal(stripe.intents.get(id)?.amount, 20_000);
    stripe.intents.get(id)!.status = 'requires_capture'; // the card was read
    const done = await parent.finish(id);
    assert.equal(done.json.data?.succeeded, true, done.text);
    assert.equal(platform.billingCalls.filter((c) => c.method === 'record-payment').length, 1);
    assert.equal(platform.alerts.length, 0);
  });
}
