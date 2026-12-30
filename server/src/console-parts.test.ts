// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 OpenMasjid-Solutions
//
// What the panel's top bar and tables work out, and that its links stay in one browser tab.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { pageOf, sortRows } from '../../web/src/rows';
import { fitTabs, keepShown, knownApp, TAB_W } from '../../web/src/shellTabs';

const ids = (...list: string[]) => list.map((id) => ({ id }));

test('apps that fit are all shown; otherwise the last place is the "More apps" button', () => {
  assert.equal(fitTabs(5, { bar: 1000, lead: 200, room: 5 * TAB_W }).shown, 5);
  assert.equal(fitTabs(6, { bar: 1000, lead: 200, room: 5 * TAB_W }).shown, 4);
  assert.equal(fitTabs(6, { bar: 300, lead: 200, room: 10 }).shown, 0);
});

test('the masjid’s name is centred on a wide bar, beside the apps on a narrow one, and left out when it can’t be read', () => {
  const wide = fitTabs(3, { bar: 1440, lead: 250, room: 900 });
  assert.equal(wide.name.start + wide.name.width / 2, 720);
  const narrow = fitTabs(3, { bar: 900, lead: 200, room: 500 });
  assert.ok(narrow.name.start >= 200 + 3 * TAB_W && narrow.name.width > 0);
  assert.equal(fitTabs(3, { bar: 390, lead: 60, room: 3 * TAB_W + 40 }).name.width, 0);
});

test('our own app is never behind "More apps"', () => {
  const apps = ids('display', 'donations', 'students', 'kiosk');
  assert.deepEqual(keepShown(apps, 'kiosk', 2), ids('display', 'kiosk', 'donations', 'students'));
  assert.equal(keepShown(apps, 'donations', 2), apps, 'already in view, so nothing moves');
  assert.equal(keepShown(apps, 'other', 2), apps);
  assert.equal(keepShown(apps, 'kiosk', 0), apps);
});

test('an app keeps its symbol when the masjid added it itself, or twice', () => {
  assert.equal(knownApp('kiosk'), 'kiosk');
  assert.equal(knownApp('custom-openmasjid-display-2'), 'display');
  assert.equal(knownApp('toString'), undefined);
  assert.equal(knownApp('jellyfin'), undefined);
});

test('sorting: "Room 2" before "Room 10", equal rows as they came, nothing to sort by last both ways', () => {
  const rows = [{ n: 'Room 10' }, { n: '' }, { n: 'Room 2', first: true }, { n: 'Room 2' }];
  const by = (r: { n: string }) => r.n;
  assert.deepEqual(sortRows(rows, by, false), [rows[2], rows[3], rows[0], rows[1]]);
  assert.deepEqual(sortRows(rows, by, true), [rows[0], rows[2], rows[3], rows[1]]);
  assert.deepEqual(sortRows([NaN, 3, Infinity, 1], (n) => n, false), [1, 3, Infinity, NaN]);
  assert.equal(rows[0].n, 'Room 10', 'the list it was given is left alone');
});

test('a list that got shorter never leaves someone on a page that is gone', () => {
  assert.deepEqual(pageOf(0, 0, 100), { page: 0, last: 0, from: 0, to: 0 });
  assert.deepEqual(pageOf(2, 250, 100), { page: 2, last: 2, from: 200, to: 250 });
  assert.deepEqual(pageOf(2, 100, 100), { page: 0, last: 0, from: 0, to: 100 });
});

test('a link to OpenMasjidOS or an OpenMasjid app opens in this tab; only other sites get a new one', () => {
  const src = new URL('../../web/src/', import.meta.url);
  const away: string[] = [];
  for (const name of readdirSync(src).filter((f) => /\.tsx?$/.test(f))) {
    const code = readFileSync(new URL(name, src), 'utf8');
    assert.doesNotMatch(code, /window\.open\(/, name);
    for (const [tag] of code.matchAll(/<a\b[^>]*target=[^>]*>/g)) away.push(`${name} ${/href=\{([\w.]+)\}/.exec(tag)?.[1]}`);
  }
  assert.deepEqual(away.sort(), ['App.tsx SOURCE_URL', 'plans.tsx inv.hostedUrl'], 'our source on GitHub, and an invoice at Stripe');
});
