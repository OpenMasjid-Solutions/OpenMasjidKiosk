// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 OpenMasjid-Solutions
//
// Where an address in the admin panel leads. The tabs were renamed and Recurring moved inside
// Donations; bookmarks and links in old messages must still open the right page.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { panelRoute } from '../../web/src/routes';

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

test('anything unknown is the dashboard', () => {
  for (const h of ['', '#', '#nope', '#toString', '#dashboard/monthly']) assert.equal(where(h), 'dashboard');
});
