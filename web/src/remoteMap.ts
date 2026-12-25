// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 OpenMasjid-Solutions

/** Where a point on the UPRIGHT view (0..1) lies on the tablet's real screen, which is what it sends
 *  and what it taps. `rotation` is how far clockwise the kiosk draws itself turned (RotatedRoot.kt). */
export function onPicture(x: number, y: number, rotation: number): { x: number; y: number } {
  const u = Math.min(1, Math.max(0, x));
  const v = Math.min(1, Math.max(0, y));
  if (rotation === 90) return { x: 1 - v, y: u };
  if (rotation === 180) return { x: 1 - u, y: 1 - v };
  if (rotation === 270) return { x: v, y: 1 - u };
  return { x: u, y: v };
}

/** The swipe up or down that a turn of the wheel stands for: from where to where, as parts of the
 *  view's height. It starts at the pointer when there is room, and keeps off the edges, where Android
 *  has gestures of its own. */
export function wheelSwipe(y: number, by: number): { from: number; to: number } {
  const [top, bottom] = [0.05, 0.95];
  const far = Math.sign(by) * Math.min(0.6, Math.max(0.2, Math.abs(by)));
  const from = far > 0 ? Math.max(Math.min(y, bottom), top + far) : Math.min(Math.max(y, top), bottom + far);
  return { from, to: from - far };
}
