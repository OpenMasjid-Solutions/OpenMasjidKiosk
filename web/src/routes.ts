// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 OpenMasjid-Solutions

/** What the panel shows for an address like "#donations/monthly". No React in here, so
 *  server/src/panel-routes.test.ts can check it. */

export type Tab = 'dashboard' | 'kiosks' | 'appeals' | 'donations' | 'settings';
const TAB_IDS: string[] = ['dashboard', 'kiosks', 'appeals', 'donations', 'settings'] satisfies Tab[];

/** Addresses from before 0.15.0, and the names people know those tabs by. They are bookmarked. */
const MOVED = new Map([
  ['devices', 'kiosks'],
  ['giving', 'appeals'],
  ['campaigns', 'appeals'],
  ['analytics', 'donations'],
  ['recurring', 'donations/monthly'],
]);

export interface Route {
  tab: Tab;
  /** The Monthly half of Donations. */
  monthly: boolean;
  /** The appeal being edited (or "new"), else ''. The editor is a page of its own that opens in its own
   *  browser tab, so its address has to survive a fresh load. */
  campaignId: string;
}

/** Anything unknown is the dashboard. */
export function panelRoute(hash: string): Route {
  const h = hash.replace(/^#/, '');
  const editing = /^campaign\/(.+)$/.exec(h);
  if (editing) {
    try {
      return { tab: 'appeals', monthly: false, campaignId: decodeURIComponent(editing[1]) };
    } catch {
      return { tab: 'appeals', monthly: false, campaignId: '' }; // a cut-off link ("%"): the list, not a crash
    }
  }
  const [id, sub] = (MOVED.get(h) ?? h).split('/');
  const tab = TAB_IDS.includes(id) ? (id as Tab) : 'dashboard';
  return { tab, monthly: tab === 'donations' && sub === 'monthly', campaignId: '' };
}
