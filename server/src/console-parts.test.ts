// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 OpenMasjid-Solutions
//
// What the panel's top bar and tables work out, and that its links stay in one browser tab.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { pageOf, sortRows } from '../../web/src/rows';
import { asksForSomething, opensSearch, search } from '../../web/src/search';
import { fitTabs, keepShown, knownApp, osClockText, TAB_W } from '../../web/src/shellTabs';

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

test('the clock is the dashboard’s: its zone, or this browser’s own when it has none', () => {
  const at = new Date('2026-12-25T21:22:00Z');
  const text = (hour24: boolean, timezone: string) => osClockText(at, { hour24, timezone }, 'en-US');
  assert.deepEqual(text(false, 'Asia/Karachi'), { time: '2:22 AM', date: 'Sat, Dec 26' });
  assert.equal(text(true, 'America/Chicago').time, '15:22');
  const own = new Intl.DateTimeFormat('en-US', { hour: 'numeric', minute: '2-digit', hour12: true }).format(at);
  assert.equal(text(false, '').time, own);
  assert.equal(text(false, 'Mars/Base').time, own, 'a zone this browser doesn’t know');
});

test('search: every word somewhere, a name before the rest, however it is written', () => {
  const item = (name: string, ...also: string[]) => ({ names: [name], also });
  const sections = [
    { title: 'Pages', items: [item('Donations'), item('Kiosks')] },
    { title: 'Kiosks', items: [item('Women’s Hall', 'Kiosk', 'Level 2'), item('Foyer', 'Kiosk')] },
  ];
  const found = (q: string) => search(q, sections).flatMap((s) => s.items.map((i) => i.names[0]));
  assert.deepEqual(found('foyer'), ['Foyer']);
  assert.deepEqual(found('womens HALL'), ['Women’s Hall']);
  assert.deepEqual(found('hall 2'), ['Women’s Hall']);
  assert.deepEqual(found('kiosk'), ['Kiosks', 'Women’s Hall', 'Foyer']);
  assert.deepEqual(found('foyer 2'), []);
  assert.deepEqual(found('  '), []);
  assert.equal(asksForSomething(' ’ '), false);
});

test('search opens with "/" or Ctrl+K, and "/" stays a letter while typing', () => {
  const key = (k: string, more = {}) => ({ key: k, code: '', ctrlKey: false, metaKey: false, altKey: false, shiftKey: false, ...more });
  assert.equal(opensSearch(key('/'), false), true);
  assert.equal(opensSearch(key('/'), true), false);
  assert.equal(opensSearch(key('k', { ctrlKey: true }), true), true);
  assert.equal(opensSearch(key('K', { metaKey: true }), false), true);
  assert.equal(opensSearch(key('ن', { code: 'KeyK', ctrlKey: true }), false), true, 'an Arabic keyboard');
  assert.equal(opensSearch(key('k'), false), false);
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
