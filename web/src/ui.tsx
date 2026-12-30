// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 OpenMasjid-Solutions

/** Small shared UI pieces. The primitives every section uses — Skeleton, ResultLine, Toggle, useClock,
 *  figures — live in primitives.tsx and are re-exported from here. */
import { withBase } from './base';

export { figures, ResultLine, Skeleton, Toggle, useClock, useReturnFocus } from './primitives';

/** A simple crescent + star mark (geometric motif — never sacred text in chrome). */
export function Crescent({ size = 22 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <path d="M17 4a8 8 0 1 0 0 16 6.4 6.4 0 1 1 0-16z" fill="currentColor" />
      <path d="M19.5 5.2l.6 1.7 1.7.6-1.7.6-.6 1.7-.6-1.7-1.7-.6 1.7-.6z" fill="currentColor" opacity="0.85" />
    </svg>
  );
}

/** Accept only safe image URLs for a CSS `url()` / an `<img src>`, else ''. Allows same-origin
 *  uploads (`/uploads/<file>`, prefixed with the base path), `http(s):` URLs and `data:image`,
 *  and rejects anything with quotes/backslashes/whitespace that could break out of `url("…")`. */
export function safeImageUrl(v: string): string {
  const s = (v ?? '').trim();
  if (/^\/uploads\/[\w.-]+$/.test(s)) return withBase(s); // our own uploaded file (same origin)
  return /^(https?:\/\/|data:image\/)/i.test(s) && !/["\\\s]/.test(s) ? s : '';
}
