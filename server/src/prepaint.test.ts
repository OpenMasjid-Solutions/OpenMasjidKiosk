// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 OpenMasjid-Solutions
//
// IS THE MASJID'S LOOK ON <html> BEFORE THE FIRST FRAME?
//
// The inline script in web/index.html runs before any module has loaded; it is what stops a
// light-theme masjid seeing a dark flash, a gold masjid seeing cyan for a moment, or an Arabic
// dashboard's panel painting left-to-right first. It reads the dashboard's `#omos=` launch fragment
// (app UI spec §1a), falls back to what this browser saved, and writes theme, accent and direction
// onto <html>. The colours themselves are the stylesheet's.
//
// This runs THAT script — extracted from the real file, with its two lists filled in the way
// vite.config.ts fills them at build time — against a stub document, so a regression in it fails here
// rather than as a flash nobody can reproduce.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { ACCENTS } from '../../web/src/accents';
import { appearancePatch, RTL_LANGS } from '../../web/src/appearance';

const html = readFileSync(new URL('../../web/index.html', import.meta.url), 'utf8');
const viteConfig = readFileSync(new URL('../../web/vite.config.ts', import.meta.url), 'utf8');

/** The first inline <script> (no src) in the head — the pre-paint one. */
function prepaintSource(): string {
  const m = /<script>([\s\S]*?)<\/script>/.exec(html);
  assert.ok(m, 'no inline script in index.html');
  let src = m[1];
  for (const [marker, value] of [
    ['/*__ACCENT_IDS__*/[]', JSON.stringify(Object.keys(ACCENTS))],
    ['/*__RTL_LANGS__*/[]', JSON.stringify(RTL_LANGS)],
  ] as const) {
    assert.ok(src.includes(marker), `index.html lost its ${marker} marker`);
    assert.ok(viteConfig.includes(`'${marker}'`), `vite.config.ts no longer fills ${marker}`);
    src = src.split(marker).join(value);
  }
  return src;
}

function b64url(o: unknown): string {
  return Buffer.from(JSON.stringify(o), 'utf8').toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function run(opts: { hash?: string; search?: string; saved?: unknown; prefersLight?: boolean }) {
  const attrs: Record<string, string> = { 'data-theme': 'dark', 'data-accent': 'cyan', 'data-style': 'colorful', dir: 'ltr' };
  const meta = { content: '#111316', setAttribute(_k: string, v: string) { this.content = v; } };
  const sandbox = {
    document: {
      documentElement: {
        setAttribute: (k: string, v: string) => { attrs[k] = v; },
        getAttribute: (k: string) => attrs[k] ?? null,
      },
      querySelector: (sel: string) => (sel === 'meta[name="theme-color"]' ? meta : null),
    },
    window: { matchMedia: (q: string) => ({ matches: q.includes('light') ? !!opts.prefersLight : !opts.prefersLight }) },
    localStorage: { getItem: (k: string) => (k === 'omkiosk-prefs' && opts.saved !== undefined ? JSON.stringify(opts.saved) : null) },
    location: { hash: opts.hash ?? '', search: opts.search ?? '' },
    atob, TextDecoder, URLSearchParams, JSON, Object, String, Uint8Array,
  };
  vm.runInNewContext(prepaintSource(), sandbox);
  return { attrs, meta: meta.content };
}

test('with nothing to go on, it follows the device and stays left-to-right', () => {
  const r = run({ prefersLight: false });
  assert.equal(r.attrs['data-theme'], 'dark');
  assert.equal(r.attrs.dir, 'ltr');
  assert.equal(r.attrs['data-accent'], 'cyan');
  assert.equal(run({ prefersLight: true }).attrs['data-theme'], 'light');
});

test('the dashboard’s fragment wins', () => {
  const r = run({ hash: `#omos=${b64url({ v: 1, theme: 'light', accent: 'gold', lang: 'ar' })}`, saved: { theme: 'dark', accent: 'teal' } });
  assert.equal(r.attrs['data-theme'], 'light');
  assert.equal(r.attrs['data-accent'], 'gold');
  assert.equal(r.attrs.dir, 'rtl');
  assert.equal(r.meta, '#f1f4f8', 'the browser’s own bar follows');
});

test('the style: colorful unless the dashboard, or else this browser, says plain', () => {
  const styleOf = (opts: Parameters<typeof run>[0]) => run(opts).attrs['data-style'];
  assert.equal(styleOf({}), 'colorful');
  assert.equal(styleOf({ hash: `#omos=${b64url({ s: 'plain' })}`, saved: { style: 'colorful' } }), 'plain');
  assert.equal(styleOf({ hash: `#omos=${b64url({ s: 'colorful' })}`, saved: { style: 'plain' } }), 'colorful');
  assert.equal(styleOf({ hash: `#omos=${b64url({ theme: 'dark' })}`, saved: { style: 'plain' } }), 'plain', 'an older dashboard says nothing about it');
  assert.equal(styleOf({ hash: `#omos=${b64url({ s: '<b>' })}` }), 'colorful');
  assert.equal(run({ saved: { style: 'plain', theme: 'light' } }).meta, '#ffffff');
  assert.equal(run({ saved: { style: 'plain', theme: 'dark' } }).meta, '#131416');
  assert.deepEqual(appearancePatch({ s: 'plain' }), { style: 'plain' });
  assert.deepEqual(appearancePatch({ style: 'neon' }), { style: 'colorful' });
});

test('a fragment after the router’s own hash is still read', () => {
  const r = run({ hash: `#settings&omos=${b64url({ theme: 'light' })}` });
  assert.equal(r.attrs['data-theme'], 'light');
});

test('without a fragment it restores what this browser saved', () => {
  const r = run({ saved: { theme: 'dark', accent: 'violet', lang: 'ur' } });
  assert.equal(r.attrs['data-theme'], 'dark');
  assert.equal(r.attrs.dir, 'rtl');
  assert.equal(r.attrs['data-accent'], 'violet');
});

test('a wallpaper from an older OpenMasjidOS, or from what this browser saved, is not drawn', () => {
  const saved = { wallpaper: 'forest', wallpaperImage: 'https://example.org/a.jpg' };
  const r = run({ hash: `#omos=${b64url({ theme: 'dark', wallpaper: 'ocean' })}`, saved });
  assert.deepEqual(Object.keys(r.attrs).sort(), ['data-accent', 'data-style', 'data-theme', 'dir']);
  assert.deepEqual(appearancePatch({ theme: 'dark', ...saved }), { theme: 'dark' });
});

test('OpenMasjidOS’s look: no answer changes nothing, and nothing off the lists gets in', () => {
  assert.deepEqual(appearancePatch({}), {});
  assert.deepEqual(appearancePatch({ theme: 'light', accent: 'gold' }), { theme: 'light', accent: 'gold' });
  assert.deepEqual(appearancePatch({ theme: 'neon', accent: 'toString', lang: '<b>' }), { theme: 'system', accent: 'cyan' }, 'an unknown one is the default, not what we had');
});

test('“system” is resolved before it is written', () => {
  assert.equal(run({ hash: `#omos=${b64url({ theme: 'system' })}`, prefersLight: true }).attrs['data-theme'], 'light');
});

test('anything a crafted link sends that is not on the lists is ignored', () => {
  const r = run({ hash: `#omos=${b64url({ accent: 'toString', theme: 'neon' })}`, prefersLight: false });
  assert.equal(r.attrs['data-accent'], 'cyan', 'an inherited property name is not an accent');
  assert.equal(r.attrs['data-theme'], 'dark');
  // A fragment that isn't base64 JSON at all falls back to the saved look.
  assert.equal(run({ hash: '#omos=%%%', saved: { theme: 'light' } }).attrs['data-theme'], 'light');
  assert.equal(run({ hash: '#omos=bm90anNvbg', saved: { theme: 'light' } }).attrs['data-theme'], 'light');
});

test('?dir= forces the direction for one page load, to test RTL by looking', () => {
  assert.equal(run({ search: '?dir=rtl' }).attrs.dir, 'rtl');
  assert.equal(run({ search: '?dir=ltr', saved: { lang: 'ar' } }).attrs.dir, 'ltr');
});
