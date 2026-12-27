// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 OpenMasjid-Solutions

/**
 * What OpenMasjidOS draws on its topology page: our kiosks and their card readers
 * (`fabric.provides: topology`, served at POST /fabric/topology/snapshot).
 *
 * Every field is copied out by name, never spread from the device row, so nothing else about a kiosk
 * (or anything about a donor) can reach the platform by accident. The tablet's own battery is left
 * out on purpose: the tablets are wall-powered and many report nonsense while plugged in.
 */
import type { Device } from './store';

/** How long a reader may be gone before we say so: a short Bluetooth drop is not an outage. */
export const READER_OFFLINE_DEBOUNCE_MS = 120_000;

/** What the heartbeats have said about one kiosk's reader since this process started. */
export interface ReaderWatch {
  /** When it was first reported gone; null while it is fine. */
  offlineSince: number | null;
  /** Really seen connected by this process, not just remembered from its serial. */
  sawConnected: boolean;
}

/** The Kiosk half of the platform's AppTopologyV1. Codes, not English: the dashboard has the words. */
export interface TopologyDevice {
  id: string;
  kind: 'kiosk' | 'reader';
  name: string;
  room?: string;
  state: 'ok' | 'attention' | 'offline' | 'unknown';
  reason?: 'not-seen' | 'battery-low' | 'not-connected' | 'cannot-tell';
  parentId?: string;
  battery?: number | null;
  lastSeen?: string;
  version?: string;
  serial?: string;
  rotation?: string;
}
export interface TopologySnapshot {
  v: 1;
  devices: TopologyDevice[];
  links: never[]; // only Display has links; a reader hangs off its kiosk by parentId
}

const connected = (status: string) => status === 'connected' || status === 'updating';

/** The reader's status for a person to read. What an offline kiosk last said about its reader is old news,
 *  so it is not connected, as on the topology page. One that never had a reader still says so. */
export const readerStatusNow = (status: string, online: boolean): string => (online || !status || status === 'none' ? status : 'not_connected');

function readerOf(d: Device, online: boolean, watch: ReaderWatch | undefined, now: number): TopologyDevice | null {
  // Never had one.
  if (!d.readerSerial.trim() && !connected(d.readerStatus) && !watch?.sawConnected) return null;

  const offlineSince = watch?.offlineSince ?? null;
  // Reconnecting, or gone for under two minutes: it keeps the state it had.
  const held = !!watch?.sawConnected && (offlineSince === null || now - offlineSince < READER_OFFLINE_DEBOUNCE_MS);
  const base = {
    id: `${d.id}-reader`,
    kind: 'reader' as const,
    name: 'Card reader',
    parentId: d.id,
    ...(d.room && { room: d.room }),
    ...(d.readerSerial && { serial: d.readerSerial }),
  };
  if (online && (connected(d.readerStatus) || held)) {
    const battery = d.readerBattery < 0 ? null : d.readerBattery;
    const low = battery !== null && battery >= 1 && battery <= 19;
    return { ...base, battery, ...(low ? { state: 'attention', reason: 'battery-low' } : { state: 'ok' }) };
  }
  // No battery from here on: what we have stored is from before it went.
  const gone = !online || offlineSince !== null || d.readerStatus === 'not_connected' || d.readerStatus === 'error';
  return { ...base, battery: null, ...(gone ? { state: 'offline', reason: 'not-connected' } : { state: 'unknown', reason: 'cannot-tell' }) };
}

export function buildTopology(devices: Device[], watches: ReadonlyMap<string, ReaderWatch>, now: number, onlineMs: number): TopologySnapshot {
  const out: TopologyDevice[] = [];
  for (const d of devices) {
    if (d.revoked) continue;
    const online = !!d.lastSeen && now - Date.parse(d.lastSeen) < onlineMs;
    out.push({
      id: d.id,
      kind: 'kiosk',
      name: d.name || 'Kiosk',
      ...(d.room && { room: d.room }),
      ...(online ? { state: 'ok' } : { state: 'offline', reason: 'not-seen' }),
      ...(d.lastSeen && { lastSeen: d.lastSeen }),
      ...(d.appVersion && { version: d.appVersion }),
      rotation: d.orientation,
    });
    const reader = readerOf(d, online, watches.get(d.id), now);
    if (reader) out.push(reader);
  }
  return { v: 1, devices: out, links: [] };
}
