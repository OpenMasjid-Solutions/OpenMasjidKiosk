// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 OpenMasjid-Solutions
//
// The way back to OpenMasjidOS: its dashboard, and the pages of its Settings that our own hints name.
import { Fragment } from 'react';
import { ExternalLink } from 'lucide-react';
import { osAddress } from './osAddress';

let networkUrl = '';
/** Where OpenMasjidOS answers on the masjid's network (GET /api/app), set before anything links to it. */
export const setDashboardUrl = (url: string): void => {
  networkUrl = url;
};

/** A page of OpenMasjidOS, or '' when this app isn't running under it. */
export const osUrl = (path = '/'): string => osAddress(networkUrl, path, window.location);

/** Its Settings pages, by the names our hints use for them. */
const SECTIONS: Record<string, string> = { Payments: 'payments', Email: 'email', WhatsApp: 'whatsapp', 'Remote access': 'remote' };
const HINT = /(OpenMasjidOS → Settings → (?:Payments|Email|WhatsApp|Remote access))/;

/**
 * A sentence of ours, with any "OpenMasjidOS → Settings → Payments" in it made a link to that page.
 * It opens beside this one, so nothing typed here is lost. Plain words when there is nowhere to go.
 */
export function OsText({ text }: { text: string }) {
  return (
    <>
      {text.split(HINT).map((part, i) => {
        const href = i % 2 ? osUrl(`/settings/${SECTIONS[part.slice(part.lastIndexOf('→') + 2)]}`) : '';
        return href ? (
          <a key={i} className="os-link" href={href} target="_blank" rel="noopener">
            {part} <ExternalLink size={12} aria-hidden="true" />
            <span className="sr-only"> (opens in a new tab)</span>
          </a>
        ) : (
          <Fragment key={i}>{part}</Fragment>
        );
      })}
    </>
  );
}
