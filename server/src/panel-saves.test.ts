// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 OpenMasjid-Solutions
//
// Two ways the admin panel lost what someone had just done: a tick on Notifications pressed while the
// last one was still saving was dropped without a word, and leaving the campaign editor threw its
// edits away without asking.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { serialQueue } from '../../web/src/serial';
import { okToLeave, setUnsaved } from '../../web/src/unsaved';

test('a change made while another is saving waits its turn, and builds on the first', async () => {
  const run = serialQueue();
  let server: string[] = [];
  let atOnce = 0;
  const tick = (alert: string) =>
    run(async () => {
      assert.equal(++atOnce, 1, 'one save at a time');
      const list = [...server, alert]; // read when its turn comes, as toggleAlert does
      await new Promise((r) => setTimeout(r, 5));
      atOnce--;
      if (alert === 'refused') throw new Error('refused');
      server = list;
      return server;
    });
  const pressed = [tick('a'), tick('b'), tick('refused'), tick('c')];
  const results = await Promise.allSettled(pressed);
  assert.deepEqual(results.map((r) => r.status), ['fulfilled', 'fulfilled', 'rejected', 'fulfilled']);
  assert.deepEqual(server, ['a', 'b', 'c']);
});

test('what the browser scrolls to stops clear of a table’s header, which stays in view', () => {
  const css = readFileSync(new URL('../../web/src/styles/console.css', import.meta.url), 'utf8');
  const header = Number(/\.c-table th \{[^}]*block-size: (\d+)px/.exec(css)?.[1]);
  const clear = Number(/\.c-page__content \{[^}]*scroll-padding-block-start: (\d+)px/.exec(css)?.[1]);
  assert.ok(header > 0 && clear >= header, `${clear}px clear of a header ${header}px high`);
});

test('the save bar is never see-through: the form goes on under it', () => {
  const css = readFileSync(new URL('../../web/src/styles/console.css', import.meta.url), 'utf8');
  const rule = /\.c-savebar \{([^}]*)\}/.exec(css)?.[1] ?? '';
  assert.match(rule, /position: sticky/);
  assert.match(rule, /background: var\(--bg\)/);
});

test('unsaved edits ask before leaving, and only then', () => {
  let asked = 0;
  let answer = false;
  const win = Object.assign(new EventTarget(), { confirm: () => (asked++, answer) });
  Object.assign(globalThis, { window: win });
  /** Whether the browser would stop to ask when the tab is closed. */
  const closingAsks = () => !win.dispatchEvent(new Event('beforeunload', { cancelable: true }));

  assert.equal(okToLeave(), true);
  assert.equal(closingAsks(), false);

  setUnsaved(true);
  assert.equal(closingAsks(), true);
  assert.equal(okToLeave(), false, 'they chose to stay');
  assert.equal(closingAsks(), true, 'staying keeps the guard');
  answer = true;
  assert.equal(okToLeave(), true);
  assert.equal(asked, 2);
  assert.equal(okToLeave(), true, 'and is not asked twice on the way out');
  assert.equal(asked, 2);
  assert.equal(closingAsks(), false);

  setUnsaved(true);
  setUnsaved(false); // saved
  assert.equal(closingAsks(), false);
});
