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
