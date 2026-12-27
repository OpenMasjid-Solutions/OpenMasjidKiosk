// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 OpenMasjid-Solutions

const TOUCHES = ['wheel', 'touchstart', 'pointerdown', 'keydown'] as const;

/**
 * Where a jump link lands: scroll to what it names and put focus there. NOTHING MORE: a link anyone can
 * send must never press the button it points at.
 *
 * The panels above it are often still loading and push it down, so it is kept in view until they settle
 * (5 s) or the admin touches anything. Returns the way to stop early.
 */
export function bringIntoView(find: () => HTMLElement | null, focus: (el: HTMLElement) => HTMLElement = (el) => el): () => void {
  let focused = false;
  const sizes = new ResizeObserver(() => {
    const el = find();
    if (!el) return;
    el.scrollIntoView({ block: el.offsetHeight > window.innerHeight / 2 ? 'start' : 'center' });
    if (focused) return;
    focused = true;
    focus(el).focus({ preventScroll: true });
  });
  const stop = () => {
    clearTimeout(timer);
    sizes.disconnect();
    for (const t of TOUCHES) window.removeEventListener(t, stop);
  };
  const timer = setTimeout(stop, 5000);
  sizes.observe(document.body);
  for (const t of TOUCHES) window.addEventListener(t, stop, { passive: true });
  return stop;
}
