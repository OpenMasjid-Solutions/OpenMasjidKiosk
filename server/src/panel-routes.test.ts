// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 OpenMasjid-Solutions
//
// Where an address in the admin panel leads. The tabs were renamed and Recurring moved inside
// Donations; bookmarks and links in old messages must still open the right page.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { jumpLink, panelRoute } from '../../web/src/routes';

const where = (hash: string) => {
  const r = panelRoute(hash);
  return r.campaignId ? `edit ${r.campaignId}` : r.tab + (r.monthly ? '/monthly' : '');
};

test('every tab opens at its own address', () => {
  for (const t of ['dashboard', 'kiosks', 'appeals', 'donations', 'donations/monthly', 'settings']) assert.equal(where(`#${t}`), t);
});

test('old addresses still open the right page', () => {
  assert.equal(where('#devices'), 'kiosks');
  assert.equal(where('#giving'), 'appeals');
  assert.equal(where('#campaigns'), 'appeals');
  assert.equal(where('#analytics'), 'donations');
  assert.equal(where('#recurring'), 'donations/monthly');
});

test('the appeal editor belongs to Appeals and keeps its id', () => {
  assert.equal(where('#campaign/new'), 'edit new');
  assert.equal(where('#campaign/a%20b'), 'edit a b');
  assert.equal(panelRoute('#campaign/new').tab, 'appeals');
});

test('a cut-off link to an appeal opens the list instead of crashing the panel', () => {
  assert.equal(where('#campaign/%'), 'appeals');
});

test('a kiosk and a part of Settings have addresses of their own', () => {
  assert.equal(panelRoute('#kiosks/a%20b').kioskId, 'a b');
  assert.equal(panelRoute('#settings/payments').section, 'payments');
  const shared = panelRoute('#settings/kiosks');
  assert.deepEqual([shared.tab, shared.section, shared.kioskId], ['settings', 'kiosks', ''], 'Kiosk settings, not the Kiosks page');
  const remote = panelRoute('#settings/remote');
  assert.deepEqual([remote.tab, remote.section, remote.kioskId], ['kiosks', 'remote', ''], 'pairing over the internet is on Kiosks');
});

test('a donation has an address of its own, and Monthly keeps its', () => {
  assert.equal(panelRoute('#donations/d%201').donationId, 'd 1');
  const monthly = panelRoute('#donations/monthly');
  assert.deepEqual([monthly.monthly, monthly.donationId], [true, '']);
});

test('a jump link becomes the same page’s own address, with nothing left to repeat', () => {
  const to = (search: string) => {
    const j = jumpLink(search);
    return j && [j.address, j.ready];
  };
  for (const t of ['dashboard', 'kiosks', 'appeals', 'donations', 'donations/monthly', 'settings', 'settings/payments', 'settings/kiosks', 'settings/email', 'settings/whatsapp', 'settings/remote', 'settings/advanced']) {
    assert.deepEqual(to(`?go=${t}`), [`#${t}`, '']);
  }
  assert.deepEqual(to('?go=kiosks&item=k1'), ['#kiosks/k1', '']);
  assert.deepEqual(to('?go=kiosks&item=k1&open=flash'), ['#kiosks/k1', 'flash']);
  assert.deepEqual(to('?go=kiosks&open=pair'), ['#kiosks', 'pair']);
  assert.deepEqual(to('?go=appeals&item=a%2Fb'), ['#campaign/a%2Fb', '']);
  assert.deepEqual(to('?dir=rtl&go=kiosks'), ['?dir=rtl#kiosks', ''], 'what isn’t ours stays');
  assert.equal(to('?dir=rtl'), null);
});

test('a jump link can’t name anything but a page', () => {
  assert.equal(jumpLink('?go=//evil.example')?.route.tab, 'dashboard');
  assert.equal(jumpLink('?go=javascript:alert(1)')?.address, '#dashboard');
  assert.equal(jumpLink('?go=kiosks&item=k1&open=revoke')?.ready, '');
  assert.equal(jumpLink('?go=kiosks&open=flash')?.ready, '', 'no kiosk named, nothing to point at');
  assert.equal(jumpLink('?go=donations&open=pair')?.ready, '');
});

test('anything unknown is the dashboard', () => {
  for (const h of ['', '#', '#nope', '#toString', '#dashboard/monthly']) assert.equal(where(h), 'dashboard');
});
