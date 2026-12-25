// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 OpenMasjid-Solutions
//
// Two addresses worked out from this page's own. No React, so the server's tests can check them.
import { BASE } from './base';

const PRIVATE_IPV4 = /^(10|127|192\.168|169\.254|172\.(1[6-9]|2\d|3[01]))\.[\d.]+$/;

/**
 * Where a page of OpenMasjidOS is, seen from this one. '' when we aren't running under it.
 *
 * From outside, its dashboard is the root of this same hostname. On the network we were told its
 * address as a number, but the admin may have come here by name, and it only knows them as signed in
 * at the name they used: so this page's own host is kept, with its port and scheme.
 */
export function osAddress(networkUrl: string, path: string, here: { origin: string; hostname: string }, base = BASE): string {
  if (base) return here.origin + path;
  if (!networkUrl) return '';
  try {
    const url = new URL(path, networkUrl);
    if (PRIVATE_IPV4.test(url.hostname)) url.hostname = here.hostname;
    return url.href;
  } catch {
    return '';
  }
}

/**
 * The link that opens the Kiosk app on this tablet with the server's address filled in.
 *
 * An Android "intent" address, because it is the one kind that can say what to do when the app isn't
 * there: the browser goes to `missing` instead of showing its own error. Only the address travels. The
 * app shows it for a yes and still asks for the 6-digit code, and a paired tablet ignores it
 * (PairLinkActivity.kt).
 */
export const pairLink = (server: string, missing: string): string =>
  `intent://pair?server=${encodeURIComponent(server)}#Intent;scheme=openmasjidkiosk;package=org.openmasjidos.kiosk;` +
  `S.browser_fallback_url=${encodeURIComponent(missing)};end`;
