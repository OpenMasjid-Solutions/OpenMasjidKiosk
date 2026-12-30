// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 OpenMasjid-Solutions

/** What the top bar works out about its row of apps. No React in here, so server/src/console-parts.test.ts
 *  can check it. `fitTabs` and `knownApp` are OpenMasjidOS's own (packages/ui console/shell/tabs.ts and
 *  console/appIcon.ts), so an app stands in the same place in both bars. */

import { isValidTimeZone } from './locale';

/** One app's place in the bar: 20px of symbol and a finger's width around it. */
export const TAB_W = 44;
const AIR = 16;
/** Narrower than this and the masjid's name says nothing. */
const NAME_MIN = 80;
/** From this wide the name is in the middle of the bar; below, in what the apps leave over. */
const WIDE = 1200;

/** How many apps fit, and where the masjid's name goes. `lead` is where the apps start, `room` how much
 *  they have. When some don't fit, the last place is the "More apps" button. */
export function fitTabs(count: number, { bar, lead, room }: { bar: number; lead: number; room: number }) {
  const slots = Math.floor(room / TAB_W);
  const all = count <= slots;
  const shown = all ? count : Math.max(0, slots - 1);
  const end = lead + (all ? count : shown + 1) * TAB_W;
  const centred = bar >= WIDE ? Math.floor(2 * (Math.min(bar / 2 - end, lead + room - bar / 2) - AIR)) : 0;
  if (centred >= NAME_MIN) return { shown, name: { start: (bar - centred) / 2, width: centred } };
  const free = Math.floor(lead + room - end - 2 * AIR);
  return { shown, name: { start: end + AIR, width: free < NAME_MIN ? 0 : free } };
}

/** The same apps with ours moved into the last place that shows, when it would be behind "More apps":
 *  the bar has to say where you are. */
export function keepShown<T extends { id: string }>(apps: T[], ours: string, shown: number): T[] {
  const i = apps.findIndex((a) => a.id === ours);
  if (i < shown || shown < 1) return apps;
  const rest = apps.filter((_, j) => j !== i);
  return [...rest.slice(0, shown - 1), apps[i], ...rest.slice(shown - 1)];
}

/** The clock as OpenMasjidOS writes its own (packages/ui components/Clock.tsx), so both bars say the same
 *  time in the same words: the browser's language, and its zone too when the dashboard has none set. */
export function osClockText(now: Date, clock: { hour24: boolean; timezone: string }, language?: string): { time: string; date: string } {
  const timeZone = clock.timezone && isValidTimeZone(clock.timezone) ? clock.timezone : undefined;
  return {
    time: new Intl.DateTimeFormat(language, { hour: 'numeric', minute: '2-digit', hour12: !clock.hour24, timeZone }).format(now),
    date: new Intl.DateTimeFormat(language, { weekday: 'short', month: 'short', day: 'numeric', timeZone }).format(now),
  };
}

const KNOWN = ['display', 'donations', 'companion', 'kiosk', 'students', 'whatsapp', 'openwa'] as const;
export type KnownApp = (typeof KNOWN)[number];

/** The apps with a symbol of their own. A copy the masjid added itself counts too. */
export function knownApp(id: string): KnownApp | undefined {
  const name = id.replace(/^(?:(?:custom|community)-)?openmasjid-/, '').replace(/-\d+$/, '');
  return KNOWN.find((known) => known === name);
}
