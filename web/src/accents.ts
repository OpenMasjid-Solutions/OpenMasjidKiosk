// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 OpenMasjid-Solutions

/**
 * The five accents OpenMasjidOS offers, by the names it sends them under.
 *
 * What each one looks like (its text shade, its fill and the ink on that fill, in both themes) is in
 * styles/tokens.css, chosen by `data-accent` on <html>. `primary` is the bright shade, kept here for
 * the colour arithmetic in server/src/ink-contrast.test.ts.
 *
 * No React in here: vite.config.ts and the server's tests read it too.
 */
export const ACCENTS = {
  cyan: { primary: '#22d3ee' },
  teal: { primary: '#2dd4bf' },
  sky: { primary: '#38bdf8' },
  violet: { primary: '#a78bfa' },
  gold: { primary: '#fbbf24' },
} as const;

export type AccentId = keyof typeof ACCENTS;
export const DEFAULT_ACCENT: AccentId = 'cyan';

/** An own-property check: `ACCENTS['toString']` exists, and the name comes from a link anyone can write. */
export function isAccentId(id: unknown): id is AccentId {
  return typeof id === 'string' && Object.prototype.hasOwnProperty.call(ACCENTS, id);
}
