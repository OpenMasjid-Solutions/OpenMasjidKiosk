// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 OpenMasjid-Solutions

/**
 * What the dashboard's appearance is checked against. React-free, because the pre-paint script in
 * index.html is built from it too (vite.config.ts), and that runs before any module has loaded.
 */

import { DEFAULT_ACCENT, isAccentId } from './accents';

/** Here, not in prefs.ts: the server's tests type-check this file where React isn't installed. */
export interface Prefs {
  theme: 'system' | 'dark' | 'light';
  /** Accent id, one of the platform's five (accents.ts). */
  accent: string;
  /** Colorful: Kiosk's own violet, with cards that stand out. Plain: flat, in the dashboard's accent. */
  style: 'colorful' | 'plain';
  /** The dashboard's language. Only its DIRECTION is used — see applyDir. */
  lang: string;
  /** Mirror OpenMasjidOS's theme (on by default under the platform). */
  followOmos: boolean;
}

/** Languages written right to left, by base subtag. Wider than the dashboard's own two (ar, ur) on
 *  purpose: a language that is RTL is RTL whichever app is asking, so a future Farsi dashboard
 *  mirrors this panel too. */
export const RTL_LANGS = ['ar', 'ur', 'fa', 'he', 'ps', 'sd', 'ug', 'yi', 'ckb', 'dv'] as const;

export function isRtlLang(lang: string): boolean {
  const base = String(lang || '').toLowerCase().split(/[-_]/)[0];
  return (RTL_LANGS as readonly string[]).includes(base);
}

export const normStyle = (v: unknown): Prefs['style'] => (v === 'plain' ? 'plain' : 'colorful');

const THEME_VALUES = ['system', 'dark', 'light'] as const;
export function normTheme(v: unknown): Prefs['theme'] {
  return (THEME_VALUES as readonly string[]).includes(String(v)) ? (v as Prefs['theme']) : 'system';
}

/** Appearance handed over by OpenMasjidOS. `logo` is read by prefs.ts from the relay directly. An older
 *  OpenMasjidOS also sends a wallpaper, which this panel no longer has. */
export interface OmosAppearance {
  theme?: unknown;
  accent?: unknown;
  lang?: unknown;
  style?: unknown;
  /** `style`, as the launch link shortens it. */
  s?: unknown;
}

/** What to change here for the look OpenMasjidOS sent. Our relay answers {} when it couldn't ask, and
 *  that must change nothing. */
export function appearancePatch(p: OmosAppearance): Partial<Prefs> {
  const out: Partial<Prefs> = {};
  if (p.theme != null) out.theme = normTheme(p.theme);
  // An unknown accent is the DEFAULT accent, not "leave whatever we had" — the dashboard is saying
  // what it looks like now, and it never sends one we would have to guess about.
  if (p.accent != null) out.accent = isAccentId(p.accent) ? p.accent : DEFAULT_ACCENT;
  const style = p.style ?? p.s;
  if (style != null) out.style = normStyle(style);
  if (typeof p.lang === 'string' && /^[A-Za-z]{2,3}([-_][A-Za-z0-9]{2,8})*$/.test(p.lang)) out.lang = p.lang;
  return out;
}
