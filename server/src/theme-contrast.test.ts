// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 OpenMasjid-Solutions
//
// IS THE ADMIN PANEL READABLE IN EVERY LOOK A MASJID CAN CHOOSE?
//
// Two themes and two styles, the plain one in five accents, chosen in OpenMasjidOS and set on <html> at
// runtime. Nobody clicks through all of them, so the text and the surfaces it sits on are measured here, from tokens.css itself.
// This lives in the server's test run because it is the only runner CI executes.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { ACCENTS } from '../../web/src/accents';
import { contrastRatio, mixHex } from '../../web/src/contrast';

const styles = new URL('../../web/src/styles/', import.meta.url);
const strip = (css: string) => css.replace(/\/\*[\s\S]*?\*\//g, '');
const css = strip(readFileSync(new URL('tokens.css', styles), 'utf8'));
const sheets = readdirSync(styles).map((name) => ({ name, css: strip(readFileSync(new URL(name, styles), 'utf8')) }));

/** WCAG AA for body text. */
const AA = 4.5;
/** And for the edge of something you can use. */
const EDGE = 3;
const THEMES = ['dark', 'light'] as const;
type Theme = (typeof THEMES)[number];
type Style = 'plain' | 'colorful';
const PLAIN = THEMES.flatMap((theme) => Object.keys(ACCENTS).map((accent) => ({ theme, accent, style: 'plain' as Style })));
// Every accent here too: colorful is Kiosk's violet whichever one the masjid chose.
const LOOKS = [...PLAIN, ...PLAIN.map((look) => ({ ...look, style: 'colorful' as Style }))];

/** The tokens as <html data-theme data-accent data-style> has them: the rules that match, the more specific over the
 *  less, and later ones over earlier. */
function tokens(theme: Theme, accent: string, style: Style = 'plain'): Map<string, string> {
  const hits: { weight: number; body: string }[] = [];
  for (const [, selectors, body] of css.matchAll(/(?:^|[}\n])\s*((?::root|\[data-)[^{}]*)\{([^{}]*)\}/g)) {
    for (const sel of selectors.split(',').map((x) => x.trim())) {
      const attrs = [...sel.matchAll(/\[data-(theme|accent|style)="(\w+)"\]/g)];
      if (sel !== ':root' && !attrs.length) continue;
      if (attrs.every(([, k, v]) => v === { theme, accent, style }[k])) hits.push({ weight: Math.max(1, attrs.length), body });
    }
  }
  const found = new Map<string, string>();
  for (const { body } of hits.sort((a, b) => a.weight - b.weight)) {
    for (const [, name, value] of body.matchAll(/--([\w-]+):\s*([^;]+);/g)) found.set(name, value.trim());
  }
  return found;
}

/** A token as a hex colour, its var()s and color-mix()es worked out. */
function colour(t: Map<string, string>, value: string): string {
  const v = value.replace(/var\(--([\w-]+)\)/g, (_, name: string) => {
    const got = t.get(name);
    assert.ok(got, `--${name} is not defined`);
    return /^\d+%$/.test(got) ? got : colour(t, got);
  });
  if (/^#[0-9a-f]{6}$/i.test(v)) return v;
  const m = /^color-mix\(in srgb, (#\w{6}) ([\d.]+)%, (#\w{6})\)$/.exec(v);
  assert.ok(m, `not a colour this test can read: ${v}`);
  return mixHex(m[3], m[1], Number(m[2]) / 100);
}
const of = (t: Map<string, string>, name: string) => colour(t, `var(--${name})`);

/** Every pair in every look, all at once, so one run names everything that is wrong. */
function check(pairs: [text: string, on: string[], least?: number][]) {
  const failures: string[] = [];
  for (const { theme, accent, style } of LOOKS) {
    const t = tokens(theme, accent, style);
    for (const [text, on, least = AA] of pairs) {
      for (const bg of on) {
        const r = contrastRatio(of(t, text), of(t, bg));
        if (r < least) failures.push(`${style}/${theme}/${accent}: --${text} on --${bg} is ${r.toFixed(2)}:1`);
      }
    }
  }
  assert.deepEqual(failures, [], failures.join('\n'));
}

const SURFACES = ['bg', 'surface-1', 'surface-2'];
const ROWS = ['row-hover', 'row-selected'];

test('text reads on every surface it can sit on, in every look', () => {
  check([
    ['text-1', [...SURFACES, ...ROWS, 'warn-soft', 'bad-soft', 'accent-soft']],
    ['text-2', [...SURFACES, ...ROWS]],
    ['text-3', [...SURFACES, ...ROWS]],
    ['text-4', ['bg', 'surface-1', ...ROWS]],
    ['text-3', ['accent-soft']], // the line under a page's heading
  ]);
});

test('the accent reads as text: links, the page you are on, the ring round what has the focus', () => {
  check([['accent', [...SURFACES, ...ROWS, 'accent-soft']]]);
});

test('a filled button reads, and so does the last press of something that cannot be undone', () => {
  check([
    ['on-accent', ['accent-fill']],
    ['on-solid', ['bad-solid', 'ok-solid', 'warn-solid']],
  ]);
});

test('good, worrying and bad news reads as text, on its own tint as well', () => {
  check([
    ['ok', ['bg', 'surface-1', ...ROWS]],
    ['warn', ['bg', 'surface-1', ...ROWS, 'warn-soft']],
    ['bad', ['bg', 'surface-1', ...ROWS, 'bad-soft']],
  ]);
});

test('the edge of a box, a tick box and a switch can be made out', () => {
  check([['control-line', ['bg', 'surface-1'], EDGE]]);
});

test('every accent has both of its looks, and the two themes really are two', () => {
  for (const accent of Object.keys(ACCENTS)) {
    const [dark, light] = THEMES.map((theme) => tokens(theme, accent));
    for (const name of ['bg', 'surface-1', 'text-1', 'line', 'accent', 'accent-fill']) {
      assert.notEqual(of(dark, name), of(light, name), `${accent}: --${name} is the same in both themes`);
    }
    assert.equal(of(dark, 'accent').toLowerCase(), ACCENTS[accent as keyof typeof ACCENTS].primary);
  }
  const fills = PLAIN.map(({ theme, accent }) => `${theme} ${of(tokens(theme, accent), 'accent-fill')}`);
  assert.equal(new Set(fills).size, PLAIN.length, 'two looks share a fill, so one of them is missing its rule');
});

test('colorful is Kiosk’s violet with cards that stand off the page; plain is as it was', () => {
  for (const accent of Object.keys(ACCENTS)) {
    for (const [theme, violet, ink] of [['dark', '#b794f6', '#160b2c'], ['light', '#6b3fc4', '#ffffff']] as const) {
      const t = tokens(theme, accent, 'colorful');
      assert.deepEqual([of(t, 'accent'), of(t, 'accent-fill'), of(t, 'on-accent')], [violet, violet, ink]);
      assert.notEqual(of(t, 'card'), of(t, 'bg'));
      const plain = tokens(theme, accent);
      assert.equal(of(plain, 'card'), of(plain, 'bg'));
      assert.equal(plain.get('card-shadow'), 'none');
    }
  }
  const rules = sheets.find((s) => s.name === 'colorful.css')!.css.matchAll(/([^{}]+)\{/g);
  for (const [, selectors] of rules) for (const sel of selectors.split(/,(?![^(]*\))/)) assert.match(sel.trim(), /^(\[dir="rtl"\])?\[data-style="colorful"\]/);
});

test('colours come from the tokens, and text never takes a -fill, -solid or -soft one', () => {
  for (const { name, css: sheet } of sheets) {
    if (name === 'tokens.css') continue;
    assert.deepEqual(sheet.match(/#[0-9a-f]{3,8}\b(?=[^{}]*[;}])/gi) ?? [], [], `${name} has a colour of its own`);
    assert.doesNotMatch(sheet, /(?<![-\w])color:\s*var\(--[\w-]+-(?<!on-)(?:fill|solid|soft)\)/, name);
  }
});

test('the panel is flat: no blur, no wallpaper, no floating dock', () => {
  for (const { name, css: sheet } of sheets) {
    assert.doesNotMatch(sheet, /backdrop-filter|\bblur\(|wallpaper|\.dock\b|\.glass\b|\.scene\b|aurora/i, name);
  }
  assert.doesNotMatch(readFileSync(new URL('../../web/index.html', import.meta.url), 'utf8'), /wallpaper/i);
});

test('every token a style asks for exists', () => {
  const defined = new Set(sheets.flatMap((s) => [...s.css.matchAll(/--([\w-]+):/g)].map((m) => m[1])));
  const src = new URL('../../web/src/', import.meta.url);
  const code = readdirSync(src).filter((f) => /\.tsx?$/.test(f)).map((name) => ({ name, css: readFileSync(new URL(name, src), 'utf8') }));
  for (const { name, css: sheet } of [...sheets, ...code]) {
    for (const [, used] of sheet.matchAll(/var\(--([\w-]+)[,)]/g)) assert.ok(defined.has(used), `${name}: --${used}`);
  }
});
