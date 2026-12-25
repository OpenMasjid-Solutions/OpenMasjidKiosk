// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 OpenMasjid-Solutions

/** Edits on screen that leaving would lose. One flag is enough: a tab shows one editor at a time.
 *  The browser's own question, not our dialog, because closing the tab can only ever ask that way. */
let unsaved = false;

const ask = (e: BeforeUnloadEvent) => {
  e.preventDefault();
  e.returnValue = ''; // browsers from before 2023 need this as well
};

export function setUnsaved(on: boolean): void {
  if (on === unsaved) return;
  unsaved = on;
  if (on) window.addEventListener('beforeunload', ask);
  else window.removeEventListener('beforeunload', ask);
}

/** True when nothing would be lost, or the admin has just agreed to lose it. */
export function okToLeave(): boolean {
  if (!unsaved) return true;
  if (!window.confirm('Leave without saving? Your changes to this campaign will be lost.')) return false;
  setUnsaved(false);
  return true;
}
