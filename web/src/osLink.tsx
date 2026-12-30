// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 OpenMasjid-Solutions
//
// The way back to OpenMasjidOS: its dashboard, and the pages of its Settings that our own hints name.
import type { ReactNode } from 'react';
import { osAddress } from './osAddress';

let networkUrl = '';
/** Where OpenMasjidOS answers on the masjid's network (GET /api/app), set before anything links to it. */
export const setDashboardUrl = (url: string): void => {
  networkUrl = url;
};

/** A page of OpenMasjidOS, or '' when this app isn't running under it. */
export const osUrl = (path = '/'): string => osAddress(networkUrl, path, window.location);

/** Another app, or '' without OpenMasjidOS. It is the one that knows where that app is, and what to say
 *  when it is turned off. `to` is a page to look at, never something to do. */
export const appUrl = (appId: string, to = ''): string => osUrl(`/open/${encodeURIComponent(appId)}${to && `?to=${encodeURIComponent(to)}`}`);

/** Its pages, by the names our hints use for them. */
const PAGES: Record<string, string> = {
  'Settings → Payments': '/settings/payments',
  'Settings → Email': '/settings/email',
  'Settings → WhatsApp': '/settings/whatsapp',
  'Settings → Remote access': '/settings/remote',
  'Settings → Masjid profile': '/settings/profile',
  Alerts: '/alerts',
};
const HINT = new RegExp(`(OpenMasjidOS → (?:${Object.keys(PAGES).join('|')}))`);

/** A link to OpenMasjidOS or one of its apps, in this tab: they are one product. The browser asks first
 *  when something typed here isn't saved (unsaved.ts). Plain words with nowhere to go. */
export function OutLink({ href, children }: { href: string; children: ReactNode }) {
  if (!href) return <>{children}</>;
  return (
    <a className="os-link" href={href}>
      {children}
    </a>
  );
}

/**
 * A sentence of ours, with any "OpenMasjidOS → Settings → Payments" in it made a link to that page.
 */
export function OsText({ text }: { text: string }) {
  return (
    <>
      {text.split(HINT).map((part, i) => (
        <OutLink key={i} href={i % 2 ? osUrl(PAGES[part.slice('OpenMasjidOS → '.length)]) : ''}>{part}</OutLink>
      ))}
    </>
  );
}
