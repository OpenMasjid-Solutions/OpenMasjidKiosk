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
  /** The kiosk to show (#kiosks/<id>), else ''. */
  kioskId: string;
  /** The donation to show (#donations/<id>), else ''. */
  donationId: string;
  /** The part of the page to show (#settings/payments), else ''. */
  section: string;
}

const NOWHERE: Route = { tab: 'dashboard', monthly: false, campaignId: '', kioskId: '', donationId: '', section: '' };

/** decodeURIComponent, with '' for a cut-off link ("%") instead of a crash. */
const decoded = (s: string): string => {
  try {
    return decodeURIComponent(s);
  } catch {
    return '';
  }
};

/** Anything unknown is the dashboard. */
export function panelRoute(hash: string): Route {
  const h = hash.replace(/^#/, '');
  const editing = /^campaign\/(.+)$/.exec(h);
  if (editing) return { ...NOWHERE, tab: 'appeals', campaignId: decoded(editing[1]) };
  const [id, sub = ''] = (MOVED.get(h) ?? h).split('/');
  const tab = TAB_IDS.includes(id) ? (id as Tab) : 'dashboard';
  // Pairing over the internet is on Kiosks here, while every other app has it in Settings.
  if (tab === 'settings' && sub === 'remote') return { ...NOWHERE, tab: 'kiosks', section: 'remote' };
  return {
    ...NOWHERE,
    tab,
    monthly: tab === 'donations' && sub === 'monthly',
    kioskId: tab === 'kiosks' ? decoded(sub) : '',
    donationId: tab === 'donations' && sub !== 'monthly' ? decoded(sub) : '',
    section: tab === 'settings' ? sub : '',
  };
}

/** What a jump link asks to have ready. It is only ever pointed at: a person still presses the button. */
export type Ready = '' | 'flash' | 'pair';

/**
 * A jump link from OpenMasjidOS or another app: "/?go=kiosks&item=<id>&open=flash". Links use the query
 * because "#omos=" has the hash. The panel then moves to the same page's "#…" address, which is
 * `address` here, so a refresh or a bookmark can't open anything twice. null when it isn't one.
 */
export function jumpLink(search: string): { address: string; route: Route; ready: Ready } | null {
  const q = new URLSearchParams(search);
  const go = q.get('go');
  if (go === null) return null;
  const item = q.get('item') ?? '';
  const open = q.get('open');
  for (const k of ['go', 'item', 'open']) q.delete(k);
  let hash = /^[\w/-]+$/.test(go) ? `#${go}` : '#dashboard';
  if (item && go === 'kiosks') hash = `#kiosks/${encodeURIComponent(item)}`;
  if (item && go === 'appeals') hash = `#campaign/${encodeURIComponent(item)}`;
  if (item && go === 'donations') hash = `#donations/${encodeURIComponent(item)}`;
  const ready = go !== 'kiosks' ? '' : open === 'pair' ? 'pair' : open === 'flash' && item ? 'flash' : '';
  return { address: (q.size ? `?${q}` : '') + hash, route: panelRoute(hash), ready };
}

/** The other way round: the jump link to a page, for the dashboard's address bar. */
export function pageLink(r: Route): string {
  const item = r.campaignId || r.kioskId || r.donationId;
  if (item) return `/?go=${r.tab}&item=${encodeURIComponent(item)}`;
  if (r.monthly) return '/?go=donations/monthly';
  if (/^[\w-]+$/.test(r.section)) return `/?go=settings/${r.section}`;
  return r.tab === 'dashboard' ? '/' : `/?go=${r.tab}`;
}
