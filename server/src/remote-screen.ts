// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 OpenMasjid-Solutions
/**
 * Remote screen: an admin sees and controls a paired tablet from Admin → Devices.
 *
 * This file only passes things along. The TABLET decides what may be seen and touched (RemoteScreen.kt),
 * because it is the only side that knows a donor has just started something: nothing here can make it
 * show or accept more. One admin per tablet, everything in memory, and only ever the newest picture —
 * never written to disk, never logged.
 */
import { randomBytes } from 'node:crypto';

/** What the tablet says about its screen. The two paused states carry no picture. */
export const TABLET_STATES = ['live', 'paused_for_payment', 'paused_private'] as const;
export type TabletState = (typeof TABLET_STATES)[number];

export const REMOTE_ACTIONS = ['back', 'home', 'recents', 'shade', 'settings', 'return'] as const;

/** `picture` is the one the admin was looking at; the tablet drops a tap aimed at a screen that is gone. */
export type RemoteCommand =
  | { kind: 'tap'; picture: number; x: number; y: number }
  | { kind: 'drag'; picture: number; x: number; y: number; x2: number; y2: number; ms: number }
  | { kind: 'action'; picture: number; action: (typeof REMOTE_ACTIONS)[number] }
  | { kind: 'stay' };

export type EndReason = 'disconnected' | 'idle' | 'viewer_lost' | 'tablet_lost' | 'taken_over' | 'kiosk_removed' | 'switched_off';

export const IDLE_MS = 5 * 60_000;
export const LOST_MS = 15_000;
/** The tablet learns of a session at its next check-in (every 10 s), so its first word may take longer. */
export const CONNECT_MS = 40_000;
export const COMMAND_TTL_MS = 3_000;
export const MAX_COMMANDS = 8;

export interface RemoteSession {
  id: string;
  deviceId: string;
  actor: string;
  source: string;
  startedAt: number;
}

interface Live extends RemoteSession {
  state: TabletState | 'connecting';
  /** Goes up whenever there is something new for the viewer. */
  seq: number;
  frame: Buffer | null;
  picture: number;
  rotation: number;
  lastViewer: number;
  lastTablet: number;
  lastInput: number;
  commands: { at: number; command: RemoteCommand }[];
  wakeTablet: () => void;
  wakeViewer: () => void;
}

export interface ViewerUpdate {
  state: TabletState | 'connecting' | 'ended';
  reason?: EndReason;
  seq: number;
  picture: number;
  rotation: number;
  idleLeftMs: number;
  frame: Buffer | null;
}

export class RemoteScreens {
  private byDevice = new Map<string, Live>();
  /** Why recent sessions ended, for a viewer that asks afterwards. */
  private ended = new Map<string, EndReason>();

  constructor(
    private onEnd: (s: RemoteSession, reason: EndReason, ms: number) => void,
    private now: () => number = Date.now,
  ) {}

  start(deviceId: string, actor: string, source: string, takeOver: boolean): { session: RemoteSession } | { busy: string } {
    const current = this.byDevice.get(deviceId);
    if (current && !takeOver) return { busy: current.actor };
    if (current) this.finish(current, 'taken_over');
    const at = this.now();
    const s: Live = {
      id: randomBytes(16).toString('hex'),
      deviceId,
      actor,
      source,
      startedAt: at,
      state: 'connecting',
      seq: 1,
      frame: null,
      picture: 0,
      rotation: 0,
      lastViewer: at,
      lastTablet: at,
      lastInput: at,
      commands: [],
      wakeTablet: () => {},
      wakeViewer: () => {},
    };
    this.byDevice.set(deviceId, s);
    return { session: s };
  }

  /** The session this tablet should join, or ''. */
  wanted(deviceId: string): string {
    return this.byDevice.get(deviceId)?.id ?? '';
  }

  private find(deviceId: string, id: string): Live | null {
    const s = this.byDevice.get(deviceId);
    return s && s.id === id ? s : null;
  }

  /** The admin did something. False when it can't be passed on. */
  input(deviceId: string, id: string, command: RemoteCommand): 'ok' | 'ended' | 'paused' | 'busy' {
    const s = this.find(deviceId, id);
    if (!s) return 'ended';
    s.lastInput = this.now();
    // Another app is in front, or a private screen: the way back is the one thing that still works.
    const wayBack = s.state === 'paused_private' && command.kind === 'action' && command.action === 'return';
    if (s.state !== 'live' && !wayBack && command.kind !== 'stay') return 'paused';
    this.dropOld(s);
    if (s.commands.length >= MAX_COMMANDS) return 'busy';
    s.commands.push({ at: this.now(), command });
    s.wakeTablet();
    return 'ok';
  }

  private dropOld(s: Live): void {
    s.commands = s.commands.filter((c) => this.now() - c.at < COMMAND_TTL_MS);
  }

  /** The tablet's report. `frame` null with state 'live' means the picture has not changed. Answers with
   *  what the admin did, waiting up to `waitMs` for it; null once the session is over. */
  async report(
    deviceId: string,
    id: string,
    r: { state: TabletState; frame: Buffer | null; picture: number; rotation: number },
    waitMs: number,
  ): Promise<RemoteCommand[] | null> {
    const s = this.find(deviceId, id);
    if (!s) return null;
    s.lastTablet = this.now();
    if (r.state !== 'live') {
      // Nothing seen before the donor walked up may still be fetched, and nothing pressed before may land.
      if (s.state !== r.state) {
        s.seq++;
        s.commands = s.commands.filter((c) => c.command.kind === 'stay');
      }
      s.frame = null;
    } else if (r.frame) {
      s.seq++;
      s.frame = r.frame;
      s.picture = r.picture;
      s.rotation = r.rotation;
    } else if (s.state !== 'live') {
      s.seq++;
    }
    s.state = r.state;
    s.wakeViewer();
    this.dropOld(s);
    if (!s.commands.length) await pause(waitMs, (wake) => (s.wakeTablet = wake));
    if (this.find(deviceId, id) !== s) return null;
    this.dropOld(s);
    return s.commands.splice(0).map((c) => c.command);
  }

  /** The newest picture or state after `after`, waiting up to `waitMs` for one. */
  async view(deviceId: string, id: string, after: number, waitMs: number): Promise<ViewerUpdate> {
    const s = this.find(deviceId, id);
    if (s) {
      s.lastViewer = this.now();
      if (s.seq <= after) await pause(waitMs, (wake) => (s.wakeViewer = wake));
    }
    if (!s || this.find(deviceId, id) !== s) {
      return { state: 'ended', reason: this.ended.get(id), seq: after, picture: 0, rotation: 0, idleLeftMs: 0, frame: null };
    }
    return {
      state: s.state,
      seq: s.seq,
      picture: s.picture,
      rotation: s.rotation,
      idleLeftMs: Math.max(0, IDLE_MS - (this.now() - s.lastInput)),
      frame: s.seq > after ? s.frame : null,
    };
  }

  end(deviceId: string, reason: EndReason, id?: string): void {
    const s = this.byDevice.get(deviceId);
    if (s && (id === undefined || s.id === id)) this.finish(s, reason);
  }

  endAll(reason: EndReason): void {
    for (const s of [...this.byDevice.values()]) this.finish(s, reason);
  }

  /** Call every second or so. */
  sweep(): void {
    const at = this.now();
    for (const s of [...this.byDevice.values()]) {
      if (at - s.lastInput >= IDLE_MS) this.finish(s, 'idle');
      else if (at - s.lastViewer >= LOST_MS) this.finish(s, 'viewer_lost');
      else if (at - s.lastTablet >= (s.state === 'connecting' ? CONNECT_MS : LOST_MS)) this.finish(s, 'tablet_lost');
    }
  }

  private finish(s: Live, reason: EndReason): void {
    this.byDevice.delete(s.deviceId);
    s.frame = null;
    this.ended.set(s.id, reason);
    for (const old of [...this.ended.keys()].slice(0, -50)) this.ended.delete(old);
    s.wakeTablet();
    s.wakeViewer();
    this.onEnd({ id: s.id, deviceId: s.deviceId, actor: s.actor, source: s.source, startedAt: s.startedAt }, reason, this.now() - s.startedAt);
  }
}

/** Wait `ms`, or until the function handed to `arm` is called. */
function pause(ms: number, arm: (wake: () => void) => void): Promise<void> {
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, ms);
    arm(() => {
      clearTimeout(timer);
      resolve();
    });
  });
}

/** The end of a session in words, for the audit trail and the kiosk's log. */
export const END_WORDS: Record<EndReason, string> = {
  disconnected: 'disconnected by the admin',
  idle: 'nothing was pressed for 5 minutes',
  viewer_lost: 'the admin’s browser went away',
  tablet_lost: 'the tablet stopped answering',
  taken_over: 'another admin took over',
  kiosk_removed: 'the kiosk was removed',
  switched_off: 'remote screen was switched off',
};
