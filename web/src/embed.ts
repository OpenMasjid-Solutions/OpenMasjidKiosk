// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 OpenMasjid-Solutions
/**
 * This panel inside the OpenMasjidOS dashboard's own page: a frame under its top bar, on the masjid's
 * network only. The two are separate sites and talk only through the few messages below.
 *
 * Every rule here is about who is on the other side. A page that frames us is believed only when our
 * SERVER names the same dashboard, and each message is checked again as it comes. `navigate` only picks one
 * of this panel's own pages; nothing a message says is ever loaded. React-free, so
 * server/src/embed.test.ts can check it.
 */
import type { OmosAppearance } from './appearance';
import { BASE, stripBase, withBase } from './base';
import { osAddress } from './osAddress';
import { jumpLink, pageLink, panelRoute } from './routes';
import { opensSearch, typing } from './search';
import { okToLeave, onUnsaved } from './unsaved';

const KEY = 'omkiosk-embed';
let claimed = '';

/** The frame's claim, out of the `#omos=` part of the address. Kept for this tab, because the address loses
 *  it and the panel may reload. Only a claim: `trustedParent` decides. */
export function keepClaim(p: { embed?: unknown; parentOrigin?: unknown }): void {
  if (p.embed !== 1 || typeof p.parentOrigin !== 'string') return;
  claimed = p.parentOrigin;
  try {
    sessionStorage.setItem(KEY, claimed);
  } catch {
    /* storage refused: a reload is not framed, this load is */
  }
}

/** The dashboard's origin when `claim` is exactly that, or ''. `dashboardUrl` is what our own server says. */
export function trustedParent(claim: string, dashboardUrl: string, here: { protocol: string; hostname: string }, base = BASE): string {
  // Not from outside the masjid, and not without OpenMasjidOS.
  if (!claim || base || here.protocol !== 'https:' || !/^https?:\/\//i.test(dashboardUrl)) return '';
  try {
    const os = new URL(dashboardUrl);
    // The dashboard may be opened by another of the box's names, and then this page is on that same name.
    const known = [`https://${os.hostname}`, `https://${here.hostname}`];
    if (os.protocol === 'https:') known.push(os.origin);
    return known.includes(claim) ? claim : '';
  } catch {
    return '';
  }
}

export type FromDashboard = { type: 'navigate'; path: string } | { type: 'visibility'; visible: boolean } | { type: 'appearance'; look: OmosAppearance };

/** A message, if it is the dashboard's and one we know. */
export function readMessage(e: { origin: string; source: unknown; data: unknown }, from: string, parent: unknown): FromDashboard | null {
  if (!from || e.origin !== from || e.source !== parent) return null;
  const m = e.data as Record<string, unknown> | null;
  if (!m || typeof m !== 'object' || m.ns !== 'omos-embed' || m.v !== 1) return null;
  if (m.type === 'appearance') return { type: 'appearance', look: { theme: m.theme, accent: m.accent, style: m.style, lang: m.lang } };
  if (m.type === 'visibility') return typeof m.visible === 'boolean' ? { type: 'visibility', visible: m.visible } : null;
  if (m.type !== 'navigate' || typeof m.path !== 'string' || m.path.length > 2048 || !/^\/(new)?(\?[^#\\]*)?$/.test(m.path)) return null;
  return { type: 'navigate', path: m.path };
}

/** The page on screen, as the dashboard's address bar has it: "/", "/new" or "/?go=…". */
export const placeOf = (at: { pathname: string; search: string; hash: string }): string =>
  stripBase(at.pathname) === '/new' ? '/new' : pageLink(jumpLink(at.search)?.route ?? panelRoute(at.hash));

let osOrigin = '';
let ownAddress = '';

/** Inside the dashboard: its top bar is there, so ours is not. */
export const framed = (): boolean => !!osOrigin;

/** Asked once, when our server has said where OpenMasjidOS is and what its own https address was. */
export function settle(dashboardUrl: string, httpsAddress: string): void {
  ownAddress = httpsAddress;
  if (window.self === window.top) return;
  try {
    claimed ||= sessionStorage.getItem(KEY) ?? '';
  } catch {
    /* storage refused */
  }
  osOrigin = trustedParent(claimed, dashboardUrl, window.location);
}

/** The address a tablet types. This page's own, except in the dashboard's page: that port is only for
 *  this frame and refuses tablets. '' when we don't know it. */
export const serverAddress = (): string => (framed() ? ownAddress : `${window.location.origin}${BASE}`);

// ── Out of sight ──
// The dashboard keeps us loaded behind its other pages, and says when.
let visible = true;
const watchers = new Set<() => void>();

/** Somebody can see this page. */
export const showing = (): boolean => visible && document.visibilityState === 'visible';

/** Nothing may be asked for or drawn: we are in the dashboard, out of sight. On its own this panel keeps
 *  going in a browser tab behind another, as it always has. */
export const paused = (): boolean => framed() && !showing();

/** Hear each time `showing` or `paused` may have changed. */
export function onShowing(fn: () => void): () => void {
  watchers.add(fn);
  document.addEventListener('visibilitychange', fn);
  return () => {
    watchers.delete(fn);
    document.removeEventListener('visibilitychange', fn);
  };
}

/** setInterval that stops while we are paused, and catches up once when we are back. */
export function every(ms: number, fn: () => void): () => void {
  let timer = paused() ? undefined : setInterval(fn, ms);
  const stop = () => {
    clearInterval(timer);
    timer = undefined;
  };
  const off = onShowing(() => {
    if (paused()) stop();
    else if (timer === undefined) {
      timer = setInterval(fn, ms);
      fn();
    }
  });
  return () => {
    off();
    stop();
  };
}

/** Talk to the dashboard until the returned function is called. Does nothing when we aren't in it. */
export function startBridge(dashboardUrl: string, onLook: (look: OmosAppearance) => void): () => void {
  if (!osOrigin) return () => undefined;
  const parent = window.parent;
  const post = (type: string, more: { path?: string; dirty?: boolean } = {}) => parent.postMessage({ ns: 'omos-embed', v: 1, type, ...more }, osOrigin);
  const here = () => placeOf(window.location);
  const osNetwork = new URL(osAddress(dashboardUrl, '/', window.location)).origin;

  let said = here();
  const report = () => {
    if (here() === said) return;
    said = here();
    post('route', { path: said });
  };
  // After the panel's own listeners, which may refuse the move and put the address back.
  const moved = () => void setTimeout(report);

  const onMessage = (e: MessageEvent) => {
    const m = readMessage(e, osOrigin, parent);
    if (m?.type === 'appearance') onLook(m.look);
    if (m?.type === 'visibility' && m.visible !== visible) {
      visible = m.visible;
      for (const w of [...watchers]) w();
    }
    if (m?.type !== 'navigate' || m.path === here()) return;
    said = m.path; // what the dashboard shows now; `report` puts it right if we end up elsewhere
    if (okToLeave()) {
      // Replaced, never added: the dashboard has this step in the tab's history already.
      const oldURL = window.location.href;
      history.replaceState(null, '', withBase(m.path));
      window.dispatchEvent(new PopStateEvent('popstate'));
      window.dispatchEvent(new HashChangeEvent('hashchange', { oldURL }));
    }
    moved();
  };
  const onClick = (e: MouseEvent) => {
    const a = e.target instanceof Element ? e.target.closest<HTMLAnchorElement>('a[href]') : null;
    if (!a || e.defaultPrevented || e.button || e.ctrlKey || e.metaKey || e.shiftKey || e.altKey || (a.target && a.target !== '_self')) return;
    if (a.origin !== osOrigin && a.origin !== osNetwork) return;
    e.preventDefault();
    post('open-os', { path: a.pathname + a.search });
  };
  const onKey = (e: KeyboardEvent) => {
    if (e.defaultPrevented || !opensSearch(e, typing(e)) || document.querySelector('dialog[open], .c-drop__menu')) return;
    e.preventDefault();
    post('search');
  };
  window.addEventListener('message', onMessage);
  window.addEventListener('hashchange', moved);
  window.addEventListener('popstate', moved);
  document.addEventListener('click', onClick);
  window.addEventListener('keydown', onKey);
  const stopUnsaved = onUnsaved((dirty) => post('unsaved', { dirty }));
  post('ready', { path: said });
  return () => {
    window.removeEventListener('message', onMessage);
    window.removeEventListener('hashchange', moved);
    window.removeEventListener('popstate', moved);
    document.removeEventListener('click', onClick);
    window.removeEventListener('keydown', onKey);
    stopUnsaved();
  };
}
