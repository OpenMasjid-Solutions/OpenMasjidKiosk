// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 OpenMasjid-Solutions

/**
 * The fixed lists the dashboard's appearance is checked against — wallpapers and right-to-left
 * languages. React-free, because the pre-paint script in index.html is built from them too
 * (vite.config.ts inlines them), and that script runs before any module has loaded.
 */

import { DEFAULT_ACCENT, isAccentId } from './accents';

/** Here, not in prefs.ts: the server's tests type-check this file where React isn't installed. */
export interface Prefs {
  theme: 'system' | 'dark' | 'light';
  wallpaper: string;
  /** Optional custom wallpaper image URL — overrides the preset when set. */
  wallpaperImage: string;
  /** Accent id, one of the platform's five (accents.ts). */
  accent: string;
  /** The dashboard's language. Only its DIRECTION is used — see applyDir. */
  lang: string;
  /** Mirror OpenMasjidOS's theme (on by default under the platform). */
  followOmos: boolean;
}

/** `none` is a flat colour, which is all a newer OpenMasjidOS has. The rest are an older one's nine. */
export const WALLPAPER_IDS = ['none', 'aurora', 'ocean', 'twilight', 'berry', 'sunset', 'ember', 'forest', 'night', 'graphite'] as const;

/** Languages written right to left, by base subtag. Wider than the dashboard's own two (ar, ur) on
 *  purpose: a language that is RTL is RTL whichever app is asking, so a future Farsi dashboard
 *  mirrors this panel too. */
export const RTL_LANGS = ['ar', 'ur', 'fa', 'he', 'ps', 'sd', 'ug', 'yi', 'ckb', 'dv'] as const;

export function isRtlLang(lang: string): boolean {
  const base = String(lang || '').toLowerCase().split(/[-_]/)[0];
  return (RTL_LANGS as readonly string[]).includes(base);
}

export function isWallpaperId(id: unknown): id is (typeof WALLPAPER_IDS)[number] {
  return typeof id === 'string' && (WALLPAPER_IDS as readonly string[]).includes(id);
}

const THEME_VALUES = ['system', 'dark', 'light'] as const;
export function normTheme(v: unknown): Prefs['theme'] {
  return (THEME_VALUES as readonly string[]).includes(String(v)) ? (v as Prefs['theme']) : 'system';
}

/** Appearance handed over by OpenMasjidOS. `logo` is read by prefs.ts from the relay directly. */
export interface OmosAppearance {
  theme?: unknown;
  wallpaper?: unknown;
  wallpaperImage?: unknown;
  accent?: unknown;
  lang?: unknown;
}

/** What to change here for the look OpenMasjidOS sent. Our relay answers {} when it couldn't ask, and
 *  that must change nothing. */
export function appearancePatch(p: OmosAppearance): Partial<Prefs> {
  const out: Partial<Prefs> = {};
  if (p.theme != null) out.theme = normTheme(p.theme);
  // An unknown accent is the DEFAULT accent, not "leave whatever we had" — the dashboard is saying
  // what it looks like now, and it never sends one we would have to guess about.
  if (p.accent != null) out.accent = isAccentId(p.accent) ? p.accent : DEFAULT_ACCENT;
  if (typeof p.lang === 'string' && /^[A-Za-z]{2,3}([-_][A-Za-z0-9]{2,8})*$/.test(p.lang)) out.lang = p.lang;
  // wallpaperImage is stored AS-IS — the OpenMasjidOS admin types a full image URL, exactly as in the
  // other apps; no proxy. The Scene sanitizes it before use (safeImageUrl: http(s)/data:image only,
  // nothing that could break out of url("…")).
  if (typeof p.wallpaperImage === 'string') out.wallpaperImage = p.wallpaperImage;
  // A real look that names no wallpaper has none; and with none, a picture kept from before goes too.
  const plain = p.wallpaper === 'none' || (!p.wallpaper && !p.wallpaperImage && (p.theme != null || p.accent != null));
  if (plain) {
    out.wallpaper = 'none';
    out.wallpaperImage = '';
  } else if (isWallpaperId(p.wallpaper)) out.wallpaper = p.wallpaper;
  return out;
}
