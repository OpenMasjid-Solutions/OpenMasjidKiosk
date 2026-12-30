// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 OpenMasjid-Solutions
//
// The accent's name comes from a link anyone can write, and ends up on <html>. What each one looks
// like is measured in theme-contrast.test.ts.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { ACCENTS, DEFAULT_ACCENT, isAccentId } from '../../web/src/accents';

test('the table is the platform’s five, and nothing else', () => {
  assert.deepEqual(Object.keys(ACCENTS).sort(), ['cyan', 'gold', 'sky', 'teal', 'violet']);
});

test('every accent has a rule in the stylesheet, and in light theme one of its own', () => {
  const css = readFileSync(new URL('../../web/src/styles/tokens.css', import.meta.url), 'utf8');
  for (const id of Object.keys(ACCENTS)) {
    const rule = new RegExp(`^\\[data-accent="${id}"\\] \\{([^}]*)\\}`, 'm').exec(css)?.[1] ?? '';
    // "Set the ink in the same breath as the fill, or don't set either." (app UI spec §3)
    for (const token of ['--accent:', '--accent-fill:', '--on-accent:']) assert.ok(rule.includes(token), `${id} has no ${token}`);
    if (id !== DEFAULT_ACCENT) assert.ok(css.includes(`[data-theme="light"][data-accent="${id}"]`), id);
  }
});

test('an id from a crafted link cannot reach an inherited property', () => {
  for (const bad of ['toString', 'constructor', '__proto__', 'hasOwnProperty', '', 'emerald', 'CYAN', undefined, 42]) {
    assert.equal(isAccentId(bad), false, String(bad));
  }
});
