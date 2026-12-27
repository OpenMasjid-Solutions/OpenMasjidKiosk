// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 OpenMasjid-Solutions
//
// Where this app meets the rest of OpenMasjidOS: tuition and OpenMasjid Students (above all, a school's
// money never quietly splitting across two Stripe accounts), being given no Stripe account, the
// masjid's logo on receipts, and the way back to the dashboard. Run against the real server.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { osAddress, pairLink } from '../../web/src/osAddress';
import { studentsState } from './students';
import { GOOD, boot, call, eventually, platform, platformUrl, sessionCookie, shutDown } from './testing/harness';

const slow = { timeout: 60_000 };
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52]);
const info = (more: Record<string, unknown> = {}) => ({ status: 200, body: { v: 2, enabled: true, schoolName: 'An-Noor', currency: 'usd', ...more } });

const signIn = async (port: number) => ({ cookie: sessionCookie(await call(port, 'GET', '/api/session', { cookie: `omos_session=${GOOD}` })) ?? '' });
/** A server of its own per test: what Students last said is remembered for ten seconds. */
const start = async (seed?: Parameters<typeof boot>[0]) => {
  platform.billingCalls.length = 0;
  const { port } = await boot(seed);
  return { port, admin: await signIn(port) };
};
const appeal = (title: string, type: string) => ({ title, type });

before(() => {
  platform.accounts = [{ id: 'acct', label: 'Main' }];
});
after(shutDown);

test('each way Students can be missing is told apart', () => {
  const missing = (code: string) => studentsState({ available: false, code });
  assert.equal(missing('target_not_installed'), 'not-installed');
  assert.equal(missing('not_granted'), 'not-installed');
  assert.equal(missing('timeout'), 'unreachable');
  assert.equal(missing('no-fabric'), 'standalone');
});

test('a different Stripe account in Students: no new tuition appeal, and nothing else is touched', slow, async () => {
  platform.billing.info = info({ stripeAccountId: 'other' });
  let old = '';
  const { port, admin } = await start({ seed: (s) => void (old = s.createCampaign({ title: 'Fees', type: 'tuition' } as never).id) });

  const made = await call(port, 'POST', '/api/admin/campaigns', admin, appeal('More fees', 'tuition'));
  assert.equal(made.status, 409, made.text);
  const gift = await call(port, 'POST', '/api/admin/campaigns', admin, appeal('Roof', 'donation'));
  assert.equal(gift.status, 200, gift.text);
  const giftId = (gift.json.data?.campaign as { id: string }).id;
  assert.equal((await call(port, 'PUT', `/api/admin/campaigns/${giftId}`, admin, { type: 'tuition' })).status, 409, 'nor by the back door');

  // One made earlier can still be edited, and the panel is told to warn (money-routes.test.ts: it takes no payment).
  assert.equal((await call(port, 'PUT', `/api/admin/campaigns/${old}`, admin, { type: 'tuition', live: true })).status, 200);
  const link = (await call(port, 'GET', '/api/admin/tuition', admin)).json.data;
  assert.equal(link?.account, 'different');
  assert.equal(link?.hasAppeal, true);
  assert.equal((await call(port, 'GET', '/api/admin/tuition')).status, 401, 'signed-in admins only');
});

test('the same account, or no way to tell, lets a tuition appeal through', slow, async () => {
  for (const [answer, account] of [
    [info({ stripeAccountId: 'acct' }), 'same'],
    [info(), 'unnamed'], // none chosen, or an older Students that doesn't say
    [{ status: 502, body: {} }, 'unknown'],
  ] as const) {
    platform.billing.info = answer;
    const { port, admin } = await start();
    assert.equal((await call(port, 'GET', '/api/admin/tuition', admin)).json.data?.account, account);
    assert.equal((await call(port, 'POST', '/api/admin/campaigns', admin, appeal('Fees', 'tuition'))).status, 200, account);
  }
});

test('keys typed in here can’t be compared with a vault account, so they count as another one', slow, async () => {
  platform.billing.info = info({ stripeAccountId: 'other' });
  platform.stripeKeys = false;
  try {
    const { port, admin } = await start({ seed: (s) => void s.setLocalStripe({ publishableKey: 'pk_test_x', secretKey: 'sk_test_x' }) });
    assert.equal((await call(port, 'GET', '/api/admin/tuition', admin)).json.data?.account, 'different');
  } finally {
    platform.stripeKeys = true;
  }
});

test('Students hears whether tuition is showing, as soon as that changes', slow, async () => {
  platform.billing.info = info({ stripeAccountId: 'acct' });
  const { port, admin } = await start({
    seed: (s) => void s.createDevice({ name: 'Foyer', platform: 'android', tokenHash: s.hashDeviceToken('ab'.repeat(32)) }),
  });
  const last = () => (platform.billingCalls.filter((c) => c.method === 'info').at(-1)?.body.campaign as { state?: string } | undefined)?.state;
  await eventually(() => last() === 'none', 'the first word');
  const made = await call(port, 'POST', '/api/admin/campaigns', admin, { ...appeal('Fees', 'tuition'), live: true });
  await eventually(() => last() === 'live', 'live');
  await call(port, 'PUT', `/api/admin/campaigns/${(made.json.data?.campaign as { id: string }).id}`, admin, { live: false });
  await eventually(() => last() === 'hidden', 'hidden');
});

test('given no Stripe account, and unable to ask, are different answers', slow, async () => {
  const { port, admin } = await start();
  const problem = async () => ((await call(port, 'GET', '/api/admin/payments', admin)).json.data?.fabric as { problem: string }).problem;
  try {
    assert.equal(await problem(), '');
    platform.accounts = [];
    assert.equal(await problem(), 'none');
    platform.accounts = null;
    assert.equal(await problem(), 'unreachable');
  } finally {
    platform.accounts = [{ id: 'acct', label: 'Main' }];
  }
});

test('a receipt carries the OpenMasjidOS logo only when no other is set and there is one', slow, async () => {
  const { port, admin } = await start();
  const sample = async () => {
    platform.emails.length = 0;
    const r = await call(port, 'POST', '/api/admin/email-receipt/test', admin, { to: 'a@example.org' });
    assert.equal(r.json.data?.sent, true, r.text);
    return platform.emails[0].html;
  };
  const theirs = 'https://apps.example.org/api/public/logo';
  assert.ok(!(await sample()).includes(theirs), 'no logo there, so no broken picture');
  platform.logo = PNG;
  try {
    assert.ok((await sample()).includes(theirs));
    await call(port, 'PUT', '/api/admin/masjid', admin, { name: 'An-Noor', logo: 'https://example.org/own.png' });
    const own = await sample();
    assert.ok(own.includes('https://example.org/own.png') && !own.includes(theirs));
  } finally {
    platform.logo = null;
  }
});

test('links to OpenMasjidOS keep the name the admin came by, and the right root from outside', () => {
  const at = (hostname: string, origin = `https://${hostname}`) => ({ hostname, origin });
  const lan = 'http://192.168.1.5:8080';
  assert.equal(osAddress(lan, '/settings/payments', at('masjid.local'), ''), 'http://masjid.local:8080/settings/payments');
  assert.equal(osAddress('http://omos.example.org', '/', at('10.0.0.2'), ''), 'http://omos.example.org/');
  assert.equal(osAddress('', '/settings/remote', at('omos.example.org'), '/kiosk'), 'https://omos.example.org/settings/remote');
  const students = '/open/students?to=%2F%3Fgo%3Dsettings%2Fpayments';
  assert.equal(osAddress(lan, students, at('masjid.local'), ''), `http://masjid.local:8080${students}`, 'a page of another app');
  assert.equal(osAddress('', '/', at('10.0.0.2'), ''), '', 'standalone: nowhere to go');
});

test('the pairing link carries the address and nothing else', () => {
  assert.equal(
    pairLink('https://omos.example.org/kiosk', 'https://omos.example.org/kiosk/new?app=missing'),
    'intent://pair?server=https%3A%2F%2Fomos.example.org%2Fkiosk#Intent;scheme=openmasjidkiosk;package=org.openmasjidos.kiosk;' +
      'S.browser_fallback_url=https%3A%2F%2Fomos.example.org%2Fkiosk%2Fnew%3Fapp%3Dmissing;end',
  );
});

test('the dashboard’s network address is given on the network and never from outside', slow, async () => {
  const { port } = await start();
  const address = async (headers = {}) => (await call(port, 'GET', '/api/app', headers)).json.data?.dashboardUrl;
  assert.equal(await address(), platformUrl());
  assert.equal(await address({ 'cf-ray': 'x' }), '');
});
