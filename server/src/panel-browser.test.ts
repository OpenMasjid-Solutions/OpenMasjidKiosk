// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 OpenMasjid-Solutions
//
// Opens the BUILT panel (web/dist) in a real browser and walks through Settings. Everything else about the
// panel is tested without React, so a page that crashed only once drawn went unnoticed: moving from one
// Settings page to another broke the panel, because an effect handed React a value that wasn't a cleanup.
//
// Build web/ first. Without a build or a browser it is skipped, but never in CI.
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { dist, missing, openBrowser, skip } from './testing/browser';
import { boot, GOOD, shutDown } from './testing/harness';

after(shutDown);

test('every Settings page draws in a real browser, opened by its address or from the page before it', { skip }, async () => {
  assert.equal(missing, '');
  const { port } = await boot({ env: { PUBLIC_DIR: dist } });
  const b = await openBrowser();
  try {
    const base = `http://127.0.0.1:${port}`;
    await b.send('Network.setCookie', { name: 'omos_session', value: GOOD, url: base });
    // What newer browsers do by themselves; said here so an older one finds the same mistakes.
    await b.send('Page.addScriptToEvaluateOnNewDocument', {
      source: 'const scroll = Element.prototype.scrollIntoView; Element.prototype.scrollIntoView = function (o) { scroll.call(this, o); return Promise.resolve(); };',
    });

    const drawn = (label: string) => `document.querySelector('h1')?.textContent === ${JSON.stringify(label)} && !!document.querySelector('.settings-pane')?.innerText.trim() && !document.querySelector('.settings-pane [aria-busy=true]')`;
    const kioskForm = `['Bottom tagline', 'Appeal tab size', 'Force maximum screen brightness', 'Celebrate donations with fireworks'].every((t) => document.querySelector('.settings-pane')?.innerText.includes(t))`;

    await b.send('Page.navigate', { url: `${base}/#settings/kiosks` });
    await b.see(`${drawn('Kiosk settings')} && ${kioskForm}`, 'Kiosk settings, by its address,');

    const pages: { href: string; label: string }[] = await b.run(`[...document.querySelectorAll('.st-nav a[href^="#"]')].map((a) => ({ href: a.getAttribute('href'), label: a.textContent }))`);
    assert.ok(pages.some((p) => p.href === '#settings/kiosks') && pages.length > 5);
    for (const p of [...pages, ...pages.filter((p) => p.href === '#settings/kiosks')]) {
      await b.run(`document.querySelector('.st-nav a[href="${p.href}"]').click()`);
      await b.see(drawn(p.label), p.label);
    }
    await b.see(kioskForm, 'the Kiosk settings form, from another Settings page,');
    assert.deepEqual(b.crashes, []);
  } finally {
    await b.close();
  }
});
