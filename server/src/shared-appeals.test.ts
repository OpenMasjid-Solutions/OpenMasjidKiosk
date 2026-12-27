// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 OpenMasjid-Solutions
//
// Appeals from OpenMasjid Donations on the kiosks, against the real server with stand-ins for Donations,
// OpenMasjidOS and Stripe (testing/harness.ts). What must hold: Kiosk's own appeals survive untouched, a
// payment never asks Donations anything, and no gift goes to another account, currency or appeal.
import { after, before, beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import Database from 'better-sqlite3';
import { GOOD, boot, call, eventually, platform, sessionCookie, shutDown, stripe } from './testing/harness';
import { parseAppealList } from './shared-appeals';

const TOKEN = 'cd'.repeat(32);
const KIOSK = { authorization: `Bearer ${TOKEN}` };
const slow = { timeout: 30_000 };

let port = 0;
let dataDir = '';
let admin: { cookie: string };
let deviceId = '';
let ownMain = '';
let ownEid = '';
let ownTuition = '';

const row = (id: string, more: Record<string, unknown> = {}) => ({
  id, slug: id, title: `Appeal ${id}`, type: 'donation', active: true, description: 'Words', image: '', url: '',
  goalAmount: 0, raised: 0, allowMonthly: true, ready: true, readyReason: '', testMode: true,
  giving: { presetAmountsMinor: [1000, 2500], allowCustom: true, minAmountMinor: 100, maxAmountMinor: 0, coverFees: true, forceCoverFees: false },
  thankYou: { heading: 'JazakAllah', message: 'For the roof' },
  images: { cover: '', background: '', logo: '' },
  account: { source: 'default', vaultId: '' },
  ...more,
});
const donations = (appeals: unknown[], more: Record<string, unknown> = {}) => {
  platform.appeals = { status: 200, body: { v: 1, online: false, publicBaseUrl: '', currency: 'usd', truncated: false, appeals, ...more } };
};

const panel = async () => (await call(port, 'GET', '/api/admin/campaigns', admin)).json.data as any;
const appeal = async (id: string) => (await panel()).campaigns.find((c: any) => c.id === id);
const source = (body: unknown) => call(port, 'PUT', '/api/admin/appeals/source', admin, body);
const sync = () => call(port, 'POST', '/api/admin/appeals/sync', admin);
const put = (id: string, body: unknown) => call(port, 'PUT', `/api/admin/campaigns/${id}`, admin, body);
/** What the tablet is told to show. */
const tablet = async () => (await call(port, 'GET', '/api/kiosk/config', KIOSK)).json.data as any;
const shown = async () => (await tablet()).config.campaigns.map((c: any) => c.id);
const give = (campaignId: string, amountMinor = 1000) => call(port, 'POST', '/api/kiosk/payment-intents', KIOSK, { campaignId, amountMinor });
/** Every row of Kiosk's own list exactly as it is on disk. */
const ownRows = () => {
  const db = new Database(path.join(dataDir, 'kiosk.db'), { readonly: true });
  const rows = JSON.stringify(db.prepare('SELECT * FROM campaigns ORDER BY id').all());
  db.close();
  return rows;
};

before(async () => {
  ({ port, dataDir } = await boot({
    seed: (store) => {
      store.setFabricStripeChoice('acct');
      store.setCurrency('USD');
      deviceId = store.createDevice({ name: 'Foyer', platform: 'android', tokenHash: store.hashDeviceToken(TOKEN) }).id;
      ownMain = store.getMainCampaign()!.id;
      ownEid = store.createCampaign({ title: 'Appeal a', primaryColor: '#112233', deviceIds: [deviceId], thankYouMessage: 'Eid Mubarak', stripeAccountId: 'other' } as never).id;
      ownTuition = store.createCampaign({ title: 'School fees', type: 'tuition' } as never).id;
      store.recordDonation({ paymentIntentId: 'pi_old', deviceId, campaignId: ownEid, campaignTitle: 'Eid at the old hall', amountMinor: 500, currency: 'USD', kind: 'one-time', status: 'succeeded' } as never);
    },
  }));
  admin = { cookie: sessionCookie(await call(port, 'GET', '/api/session', { cookie: `omos_session=${GOOD}` })) ?? '' };
});
after(shutDown);
beforeEach(async () => {
  platform.stripeKeys = true;
  platform.appealImages = {};
  donations([row('a'), row('b')]);
  await source({ source: 'local' });
  // Back to a plain start: whatever a test set for these two is unset.
  await source({ source: 'donations', mainId: 'don_a' });
  for (const id of ['don_a', 'don_b']) await put(id, { deviceIds: [], primaryColor: '', thankYouMessage: '', donorInfoThresholdMinor: 0 });
  await source({ source: 'local' });
  stripe.calls.length = 0;
  platform.appealCalls.length = 0;
});

test('nothing changes until an admin switches, and switching back restores our own list exactly', slow, async () => {
  const mine = ownRows();
  const list = await shown();
  assert.deepEqual([...list].sort(), [ownMain, ownTuition, ownEid].sort());
  const preview = await call(port, 'POST', '/api/admin/appeals/preview', admin);
  assert.deepEqual((preview.json.data as any).appeals.map((a: any) => a.id), ['don_a', 'don_b']);
  assert.deepEqual(await shown(), list, 'a preview only looks');

  assert.equal((await source({ source: 'donations', mainId: 'don_b' })).status, 200);
  assert.deepEqual(await shown(), ['don_b', 'don_a', ownTuition], 'theirs, and our own tuition appeal');
  await put('don_a', { primaryColor: '#abcdef', deviceIds: [deviceId] });
  assert.equal(ownRows(), mine);

  assert.equal((await source({ source: 'local' })).status, 200);
  assert.equal(ownRows(), mine);
  assert.deepEqual(await shown(), list);
  const told = await eventually(() => platform.appealCalls.filter((c) => c.method === 'list').at(-1), 'the last list');
  assert.deepEqual(told.body.using, [], 'and Donations hears that we show none of its appeals');
  assert.match((await call(port, 'GET', '/api/admin/donations.csv', admin)).text + (await call(port, 'GET', '/api/admin/donations', admin)).text, /Eid at the old hall[^]*Eid at the old hall/, 'past gifts keep their appeal');

  await source({ source: 'donations' });
  assert.equal((await appeal('don_a')).primaryColor, '#abcdef', 'what was set for a shared appeal waits for the next time');
});

test('it won’t switch to a list the kiosks can’t use, and says why', slow, async () => {
  const refused = async (why: RegExp) => {
    const r = await source({ source: 'donations' });
    assert.equal(r.status, 409, r.text);
    assert.match(r.json.error ?? '', why);
    assert.equal((await panel()).appeals.source, 'local');
  };
  donations([{ ...row('a'), giving: undefined }]);
  await refused(/^Update OpenMasjid Donations first/);
  donations([row('a')], { currency: 'gbp' });
  await refused(/takes GBP and Kiosk takes USD/);
  donations([row('t', { type: 'tuition', giving: undefined })]);
  await refused(/no appeals to show/);
  platform.appeals = { status: 503, body: { fabric_error: { code: 'target_not_installed' } } };
  await refused(/isn’t installed/);
  platform.appeals = null;
  await refused(/didn’t answer/);
});

test('copying takes the look, kiosks and thank-you of the appeal the admin picked, never its Stripe account', slow, async () => {
  await source({ source: 'donations', mainId: 'don_b' });
  assert.equal((await appeal('don_a')).primaryColor, '', 'one of ours has the same title: that alone copies nothing');
  await source({ source: 'donations', copy: { don_a: ownEid } });
  const a = await appeal('don_a');
  assert.equal(a.primaryColor, '#112233');
  assert.deepEqual(a.deviceIds, [deviceId]);
  assert.equal(a.thankYouMessage, 'Eid Mubarak');
  assert.equal(a.stripeAccountId, '');
  assert.equal((await appeal('don_b')).thankYouMessage, 'JazakAllah\nFor the roof', 'Donations’ own words where we have none');
});

test('what belongs to Donations is changed there; what belongs to the tablet is changed here', slow, async () => {
  await source({ source: 'donations' });
  for (const body of [{ title: 'Mine' }, { presetsMinor: [100] }, { live: false }, { monthlyEnabled: false }]) {
    assert.equal((await put('don_a', body)).status, 409, JSON.stringify(body));
  }
  assert.equal((await put('don_a', { theme: 'dark', donorInfoThresholdMinor: 5000 })).status, 200);
  assert.equal((await call(port, 'DELETE', '/api/admin/campaigns/don_b', admin)).status, 409);
  assert.equal((await call(port, 'POST', '/api/admin/campaigns', admin, { title: 'New' })).status, 409);
  assert.equal((await call(port, 'POST', '/api/admin/campaigns/reorder', admin, { ids: ['don_b'] })).status, 409);
  assert.equal((await put(ownTuition, { type: 'donation' })).status, 409);
  assert.equal((await give('don_a', 5000)).status, 400, 'the name-and-email rule set here holds');
});

test('a gift goes through with Donations stopped, and Donations is never asked during one', slow, async () => {
  await source({ source: 'donations' });
  await sync();
  platform.appealCalls.length = 0;
  platform.appeals = null;
  const r = await give('don_a');
  assert.equal(r.status, 200, r.text);
  const pi = (r.json.data as any).paymentIntentId ?? (r.json.data as any).id ?? [...stripe.intents.keys()].at(-1);
  stripe.intents.get(pi)!.status = 'requires_capture';
  const done = await call(port, 'POST', `/api/kiosk/payment-intents/${pi}/complete`, KIOSK, {});
  assert.equal(done.status, 200, done.text);
  assert.equal((await give('don_a', 77_700_000)).status, 400, 'over our own limit, as they set none');
  assert.equal((await give('don_nope')).status, 400);
  assert.equal((await give(ownEid)).status, 400, 'nor one of ours that isn’t in use');
  assert.deepEqual(platform.appealCalls, []);
  assert.match((await call(port, 'GET', '/api/admin/donations', admin)).text, /Appeal a/);
});

test('no answer, a refusal or nonsense keeps the last good list and says so', slow, async () => {
  await source({ source: 'donations' });
  await sync();
  const good = await tablet();
  const bad: (typeof platform.appeals)[] = [
    null,
    { status: 429, body: { error: 'Too many requests.' } },
    { status: 503, body: {} },
    { status: 503, body: { fabric_error: { code: 'target_not_installed' } } },
    { status: 200, body: { hello: 'there' } },
    { status: 200, body: { v: 1, currency: 'usd', truncated: false, appeals: [{ id: '../x', title: 'x', type: 'donation', active: true }] } },
  ];
  for (const answer of bad) {
    platform.appeals = answer;
    await sync();
    const { appeals } = await panel();
    assert.equal(appeals.source, 'donations');
    assert.equal(appeals.sync.problem, 'silent', JSON.stringify(answer));
    assert.ok(appeals.sync.answeredAt);
    assert.deepEqual(await tablet(), good, 'the tablets don’t even fetch it again');
  }
  donations([row('a', { title: 'New name' }), row('b')]);
  await sync();
  assert.equal((await panel()).appeals.sync.problem, '');
  assert.equal((await appeal('don_a')).title, 'New name');
  assert.ok((await tablet()).version > good.version);
});

test('an appeal that left the list goes away, unless the list was cut short', slow, async () => {
  await source({ source: 'donations', mainId: 'don_a' });
  donations([row('a')], { truncated: true });
  await sync();
  assert.ok((await shown()).includes('don_b'));
  donations([row('a')]);
  await sync();
  assert.equal(await appeal('don_b'), undefined);
  assert.equal((await give('don_b')).status, 400);
});

test('hiding the main appeal in Donations moves the kiosks on and asks for a new one', slow, async () => {
  await source({ source: 'donations', mainId: 'don_a' });
  donations([{ id: 'a', slug: 'a', title: 'Appeal a', type: 'donation', active: false }, row('b')]);
  await sync();
  assert.deepEqual(await shown(), ['don_b', ownTuition]);
  assert.equal((await tablet()).config.mainCampaignId, 'don_b');
  let p = await panel();
  assert.equal(p.appeals.lostMain, 'Appeal a');
  assert.equal(p.campaigns.find((c: any) => c.id === 'don_a').shared.hold, 'hidden');
  assert.equal((await give('don_a')).status, 400);
  assert.equal((await call(port, 'POST', '/api/admin/campaigns/don_a/main', admin)).status, 404);
  assert.equal((await call(port, 'POST', '/api/admin/campaigns/don_b/main', admin)).status, 200);
  assert.equal((await panel()).appeals.lostMain, '');
  donations([]);
  await sync();
  p = await tablet();
  assert.equal(p.config.mainCampaignId, ownMain, 'with none left, our own main appeal');
});

test('an appeal on another Stripe account waits for the admin to choose, and again if that changes', slow, async () => {
  const on = async (account: unknown) => {
    donations([row('a', { account }), row('b')]);
    await sync();
    return (await appeal('don_a')).shared.hold;
  };
  await source({ source: 'donations', mainId: 'don_b' });
  assert.equal(await on({ source: 'vault', vaultId: 'acct' }), '', 'the reader’s own account');
  assert.equal(await on({ source: 'vault', vaultId: 'other' }), 'account');
  assert.ok(!(await shown()).includes('don_a'));
  stripe.calls.length = 0;
  assert.equal((await give('don_a')).status, 400);
  assert.deepEqual(stripe.calls, []);

  await put('don_a', { theme: 'dark' });
  assert.equal((await appeal('don_a')).shared.hold, 'account', 'saving something else is not choosing');
  await put('don_a', { stripeAccountId: '' });
  assert.equal((await appeal('don_a')).shared.hold, '');
  assert.equal((await give('don_a')).status, 200);

  assert.equal(await on({ source: 'local', vaultId: '' }), 'account', 'one we can’t check');
  await put('don_a', { stripeAccountId: '' });
  assert.equal((await appeal('don_a')).shared.hold, '');
  assert.equal(await on(undefined), '', 'saying nothing is the same as one we can’t check');
  assert.equal(await on({ source: 'vault', vaultId: 'third' }), 'account');
});

test('another currency is never converted: the old amounts stay, and both apps change together', slow, async () => {
  await source({ source: 'donations' });
  const good = await tablet();
  donations([row('a', { giving: { ...row('a').giving, presetAmountsMinor: [999] } })], { currency: 'gbp' });
  await sync();
  assert.equal((await panel()).appeals.sync.problem, 'currency');
  assert.equal((await panel()).appeals.sync.theirCurrency, 'GBP');
  assert.deepEqual(await tablet(), good);
  const change = (currency: string) => call(port, 'PUT', '/api/admin/payments/currency', admin, { currency });
  assert.match((await change('EUR')).json.error ?? '', /takes GBP/);
  platform.appeals = null;
  assert.equal((await change('GBP')).status, 409, 'nor when it can’t be checked');
  assert.equal((await panel()).currency, 'USD');
  donations([row('a', { giving: { ...row('a').giving, presetAmountsMinor: [999] } })], { currency: 'gbp' });
  assert.equal((await change('GBP')).status, 200);
  assert.deepEqual((await appeal('don_a')).presetsMinor, [999]);
  assert.equal((await panel()).appeals.sync.problem, '');
  donations([row('a'), row('b')]);
  assert.equal((await change('USD')).status, 200);
});

test('test and live don’t match: our own keys are used, and the panel can say so', slow, async () => {
  donations([row('a', { testMode: false }), row('b', { testMode: false })]);
  await source({ source: 'donations' });
  const { appeals } = await panel();
  assert.deepEqual([appeals.testMode, appeals.sync.theirTestMode], [true, false]);
  assert.equal((await give('don_a')).status, 200);
});

test('tuition from Donations is dropped, and tuition is still refused as a gift', slow, async () => {
  await source({ source: 'donations' });
  donations([row('a', { type: 'tuition', giving: undefined }), row('b')]);
  await sync();
  assert.equal(await appeal('don_a'), undefined);
  assert.equal((await give('don_a')).status, 400);
  assert.match((await give(ownTuition)).json.error ?? '', /Tuition is paid on its own screen/);
  assert.ok((await shown()).includes(ownTuition));
});

test('pictures are copied here once; one Donations can’t send falls back to ours', slow, async () => {
  const PNG = Buffer.from('89504e470d0a1a0a', 'hex');
  platform.appealImages = {
    '/uploads/bg.png': { ok: true, contentType: 'image/png', base64: PNG.toString('base64') },
    '/uploads/logo.svg': { ok: true, contentType: 'image/svg+xml', base64: 'PHN2Zz4=' },
    '/uploads/huge.png': { ok: false, error: 'too_large' },
  };
  donations([
    row('a', { images: { cover: '', background: '/uploads/bg.png', logo: '/uploads/logo.svg' } }),
    row('b', { images: { cover: '', background: '/uploads/huge.png', logo: 'https://elsewhere.example/x.png' } }),
  ]);
  await source({ source: 'donations' });
  await sync();
  const a = await appeal('don_a');
  assert.match(a.backgroundImage, /^\/uploads\/shared_[0-9a-f]{24}\.png$/);
  assert.deepEqual(fs.readFileSync(path.join(dataDir, a.backgroundImage)), PNG);
  assert.equal(a.logo, '', 'only the picture types we take ourselves');
  assert.equal((await appeal('don_b')).backgroundImage, '');
  await put('don_b', { backgroundImage: '/uploads/mine.png' });
  assert.equal((await appeal('don_b')).backgroundImage, '/uploads/mine.png');
  await put('don_b', { backgroundImage: '' });
  const asked = () => platform.appealCalls.filter((c) => c.method === 'image').length;
  const before = asked();
  await sync();
  assert.equal(asked(), before, 'and is not asked for again');
});

test('Donations is told which appeals the kiosks show, and how Kiosk is set up', slow, async () => {
  donations([row('a'), row('b', { account: { source: 'local', vaultId: '' } })]);
  await source({ source: 'donations' });
  await sync();
  await sync();
  const { body } = platform.appealCalls.filter((c) => c.method === 'list').at(-1)!;
  assert.deepEqual(body, { v: 1, using: ['a'], currency: 'usd', testMode: true });
});

test('none of it is reachable without signing in', slow, async () => {
  assert.equal((await call(port, 'POST', '/api/admin/appeals/preview')).status, 401);
  assert.equal((await call(port, 'PUT', '/api/admin/appeals/source', KIOSK, { source: 'donations' })).status, 401);
});

test('it is kept up by itself, across a restart with Donations stopped', slow, async () => {
  platform.appeals = null;
  const list = parseAppealList({ v: 1, currency: 'usd', truncated: false, appeals: [row('a')] });
  const kept = await boot({
    env: { TEST_FAST_JOBS: '1' },
    seed: (store) => {
      store.setFabricStripeChoice('acct');
      store.createDevice({ name: 'Foyer', platform: 'android', tokenHash: store.hashDeviceToken(TOKEN) });
      assert.ok(list.ok && store.receiveSharedAppeals(list.list));
      store.setAppealsSource('donations');
    },
  });
  const title = async () => ((await call(kept.port, 'GET', '/api/kiosk/config', KIOSK)).json.data as any).config.campaigns[0].title;
  assert.equal(await title(), 'Appeal a');
  donations([row('a', { title: 'After' })]);
  for (let i = 0; i < 50 && (await title()) !== 'After'; i++) await new Promise((r) => setTimeout(r, 100));
  assert.equal(await title(), 'After');
});
