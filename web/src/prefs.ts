// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 OpenMasjid-Solutions

/**
 * Per-browser presentation preferences (theme, accent, style, writing direction), persisted in
 * localStorage and applied live. This is NOT masjid config — it mirrors how OpenMasjidOS treats
 * appearance, so the panel looks like the dashboard it was opened from.
 *
 * Two ways in, both from the platform (app UI spec §1):
 *   · the `#omos=…` launch fragment the dashboard appends when it opens us — read on first paint by
 *     the inline script in index.html, then here, then removed from the address bar;
 *   · our own same-origin relay of `GET /api/public/appearance`, polled every 45 s and on focus so a
 *     theme change in the dashboard follows us while we are open. (Same-origin because our page is
 *     HTTPS and the platform's endpoint is plain HTTP — a direct call would be mixed content.)
 *
 * The fragment is attacker-craftable presentation input: anyone can put `#omos=` in a link. So only
 * presentation is ever read from it, every value is checked against a fixed list, and nothing
 * security-relevant can be steered by it.
 */
import { useEffect, useSyncExternalStore } from 'react';
import { withBase } from './base';
import { DEFAULT_ACCENT, isAccentId } from './accents';
import { appearancePatch, isRtlLang, normStyle, normTheme, type OmosAppearance, type Prefs } from './appearance';
import { every, framed, keepClaim } from './embed';

const KEY = 'omkiosk-prefs';
const DEFAULTS: Prefs = { theme: 'system', accent: DEFAULT_ACCENT, style: 'colorful', lang: 'en', followOmos: true };

export function resolveTheme(theme: Prefs['theme']): 'dark' | 'light' {
  if (theme === 'system') {
    return window.matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark';
  }
  return theme;
}

export function applyAccent(id: string): void {
  document.documentElement.setAttribute('data-accent', isAccentId(id) ? id : DEFAULT_ACCENT);
}

export function applyTheme(theme: Prefs['theme'], style: Prefs['style']): void {
  const root = document.documentElement;
  root.setAttribute('data-theme', resolveTheme(theme));
  root.setAttribute('data-style', style);
  // The browser's own chrome (a phone's address bar) takes the page colour too.
  document.querySelector('meta[name="theme-color"]')?.setAttribute('content', getComputedStyle(root).getPropertyValue('--bg').trim());
}

/**
 * Mirror the dashboard's writing direction.
 *
 * `dir` only — `lang` deliberately stays "en". Every string in this panel is English, and a page
 * that told a screen reader it was Arabic would have English read out with Arabic pronunciation
 * rules. The layout mirrors so the panel sits beside a mirrored dashboard; the text stays what it is,
 * and app.css isolates each run of it (`unicode-bidi: plaintext`) so an English sentence keeps its
 * full stop at the end in an RTL page.
 *
 * `?dir=rtl` / `?dir=ltr` in the address overrides it for this page load only — the spec's "test by
 * forcing dir=rtl and looking", without changing the dashboard's language to do it.
 */
export function applyDir(lang: string): void {
  const forced = new URLSearchParams(location.search).get('dir');
  const dir = forced === 'rtl' || forced === 'ltr' ? forced : isRtlLang(lang) ? 'rtl' : 'ltr';
  document.documentElement.setAttribute('dir', dir);
}

/** Read the `#omos=…` fragment (base64url JSON of UTF-8), then take it — and only it — out of the
 *  address bar. The rest of the hash is this panel's router (#settings, #campaign/<id>), so it
 *  stays: a dashboard deep link like `#settings&omos=…` must still land on Settings. */
function readOmosFragment(): OmosAppearance | null {
  const m = /[#&]omos=([A-Za-z0-9_-]*)/.exec(location.hash); // a damaged one still has to go
  if (!m) return null;
  let parsed: OmosAppearance | null = null;
  try {
    let b64 = m[1].replace(/-/g, '+').replace(/_/g, '/');
    b64 += '='.repeat((4 - (b64.length % 4)) % 4);
    const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
    const v = JSON.parse(new TextDecoder().decode(bytes)) as unknown;
    parsed = v && typeof v === 'object' ? (v as OmosAppearance) : null;
    if (parsed) keepClaim(parsed as { embed?: unknown; parentOrigin?: unknown });
  } catch {
    parsed = null;
  }
  const rest = location.hash
    .replace(/^#/, '')
    .split('&')
    .filter((part) => part && !part.startsWith('omos='))
    .join('&');
  history.replaceState(history.state, '', location.pathname + location.search + (rest ? `#${rest}` : ''));
  return parsed;
}

function load(): Prefs {
  try {
    const raw = localStorage.getItem(KEY);
    const saved = raw ? (JSON.parse(raw) as Partial<Prefs>) : {};
    // followOmos is a SESSION flag, never persisted: every load starts by following the OS, so the
    // dashboard's theme passes through on open + refresh. A manual light/dark toggle sets it false for
    // this session only; a refresh returns to following the OS.
    return {
      theme: normTheme(saved.theme ?? DEFAULTS.theme),
      accent: isAccentId(saved.accent) ? saved.accent : DEFAULT_ACCENT,
      style: normStyle(saved.style),
      lang: typeof saved.lang === 'string' ? saved.lang : DEFAULTS.lang,
      followOmos: true,
    };
  } catch {
    return { ...DEFAULTS };
  }
}

let state: Prefs = load();
const listeners = new Set<() => void>();

function persist() {
  try {
    const { followOmos: _session, ...keep } = state;
    localStorage.setItem(KEY, JSON.stringify(keep));
  } catch {
    /* private mode — just won't persist */
  }
}

export const prefsStore = {
  get: () => state,
  subscribe(listener: () => void) {
    listeners.add(listener);
    return () => listeners.delete(listener);
  },
  patch(part: Partial<Prefs>) {
    const before = state;
    state = { ...state, ...part };
    if (
      before.theme === state.theme &&
      before.accent === state.accent &&
      before.style === state.style &&
      before.lang === state.lang &&
      before.followOmos === state.followOmos
    ) {
      return; // the 45 s poll usually changes nothing; don't re-render the whole panel for it
    }
    persist();
    if (part.theme !== undefined || part.style !== undefined) applyTheme(state.theme, state.style);
    if (part.accent !== undefined) applyAccent(state.accent);
    if (part.lang !== undefined) applyDir(state.lang);
    for (const l of listeners) l();
  },
  /** Apply persisted prefs on first load, inherit any OpenMasjidOS hand-off, and follow OS theme
   *  changes live. The inline script in index.html has already done the same before first paint;
   *  this repeats it from the full module so both agree, then takes over. */
  hydrate() {
    const omos = readOmosFragment();
    if (omos) {
      state = { ...state, ...appearancePatch(omos), followOmos: true };
      persist();
    }
    // A link into a tab that is already open brings a new fragment and no page load. This listener is
    // added before the panel's own, so its router never sees the "omos=" part.
    window.addEventListener('hashchange', () => {
      const next = readOmosFragment();
      if (next) prefsStore.patch({ ...appearancePatch(next), followOmos: true });
    });
    applyTheme(state.theme, state.style);
    applyAccent(state.accent);
    applyDir(state.lang);
    window.matchMedia('(prefers-color-scheme: light)').addEventListener('change', () => {
      if (state.theme === 'system') applyTheme('system', state.style);
    });
  },
};

export function usePrefs(): Prefs {
  return useSyncExternalStore(prefsStore.subscribe, prefsStore.get, prefsStore.get);
}

/** The masjid's logo, as the platform reported it through our relay: a same-origin path, or '' when
 *  none is set. Held outside Prefs because it is not a preference and must never be persisted. */
let omosLogo = '';
const logoListeners = new Set<() => void>();
export function useOmosLogo(): string {
  return useSyncExternalStore(
    (l) => {
      logoListeners.add(l);
      return () => logoListeners.delete(l);
    },
    () => omosLogo,
    () => omosLogo,
  );
}

/** The dashboard we are shown in says its look itself, the moment it changes. Our relay is up to a minute
 *  behind, so from then on it must not put the old one back. */
let live = false;
export function adoptLive(look: OmosAppearance): void {
  live = true;
  prefsStore.patch({ ...appearancePatch(look), followOmos: true });
}

/** One pull of OpenMasjidOS's current appearance via our OWN same-origin relay. */
export async function fetchOmosAppearance(): Promise<void> {
  try {
    const res = await fetch(withBase('/api/public/appearance'), { credentials: 'omit' });
    if (!res.ok) return;
    const body = (await res.json()) as OmosAppearance & { logo?: unknown };
    const patch = appearancePatch(body);
    // The panel only lets you override light/dark (the rest belongs to OpenMasjidOS). So the accent,
    // style and direction ALWAYS follow the dashboard; only the THEME is held back once you've picked one by hand this session (followOmos = false).
    if (!prefsStore.get().followOmos) delete patch.theme;
    if (!live) prefsStore.patch(patch);
    // The relay rewrites the platform's logo to our own same-origin path; anything else is refused.
    const logo = typeof body.logo === 'string' && body.logo === '/api/public/logo' ? body.logo : '';
    if (logo !== omosLogo) {
      omosLogo = logo;
      for (const l of logoListeners) l();
    }
  } catch {
    /* platform offline — keep the current look (the #omos fragment already themed us) */
  }
}

/** Keep accent, style and direction (and theme, unless overridden this session) in sync with
 *  the dashboard — on load, every 45 s, and whenever the page regains focus or becomes visible.
 *  Deliberately does NOT gate on being embedded: our own relay returns {} when standalone, which is a
 *  harmless no-op, and gating on a possibly-miscomputed flag was a way for inheritance to silently
 *  never start. */
export function useOmosAppearanceSync(): void {
  useEffect(() => {
    void fetchOmosAppearance();
    const stop = every(45_000, () => void fetchOmosAppearance());
    const onFocus = () => void fetchOmosAppearance();
    const onVisible = () => {
      // In the dashboard `every` has just asked.
      if (document.visibilityState === 'visible' && !framed()) void fetchOmosAppearance();
    };
    window.addEventListener('focus', onFocus);
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      stop();
      window.removeEventListener('focus', onFocus);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, []);
}
