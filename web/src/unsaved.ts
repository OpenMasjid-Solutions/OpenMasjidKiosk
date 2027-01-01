// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 OpenMasjid-Solutions

/** Edits on screen that leaving would lose. One flag is enough: a tab shows one editor at a time.
 *  The browser's own question, not our dialog, because closing the tab can only ever ask that way. */
let unsaved = false;
/** Small boxes with something typed in them. Only the dashboard we may be inside is told: on its own this
 *  panel never asked about those. */
const typed = new Set<object>();

let dirty = false;
let listener: ((dirty: boolean) => void) | null = null;
const tell = () => {
  const now = unsaved || typed.size > 0;
  if (now === dirty) return;
  dirty = now;
  listener?.(now);
};

/** Hear each time there starts, or stops, being something to lose. */
export function onUnsaved(fn: (dirty: boolean) => void): () => void {
  listener = fn;
  if (dirty) fn(true);
  return () => {
    listener = null;
  };
}

/** For a box without a save bar: `useEffect(() => holdUnsaved(changed), [changed])`. */
export function holdUnsaved(changed: boolean): (() => void) | undefined {
  if (!changed) return undefined;
  const it = {};
  typed.add(it);
  tell();
  return () => {
    typed.delete(it);
    tell();
  };
}

const ask = (e: BeforeUnloadEvent) => {
  e.preventDefault();
  e.returnValue = ''; // browsers from before 2023 need this as well
};

export function setUnsaved(on: boolean): void {
  if (on === unsaved) return;
  unsaved = on;
  if (on) window.addEventListener('beforeunload', ask);
  else window.removeEventListener('beforeunload', ask);
  tell();
}

/** True when nothing would be lost, or the admin has just agreed to lose it. */
export function okToLeave(): boolean {
  if (!unsaved) return true;
  if (!window.confirm('Leave without saving? Your changes will be lost.')) return false;
  setUnsaved(false);
  return true;
}
