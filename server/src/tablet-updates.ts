// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 OpenMasjid-Solutions

/** Updating a kiosk's app from the panel. The server only passes the request on, in the answer to the
 *  tablet's next check-in; the tablet decides WHEN (never while a donor is using it) and tells us how it
 *  is getting on. In memory only: a restart forgets a request, and the admin can press again. */

/** What the tablet says about an update it was asked for. */
export const UPDATE_STEPS = ['waiting', 'downloading', 'installing', 'prompt', 'closed', 'failed'] as const;
type UpdateStep = (typeof UPDATE_STEPS)[number];
/** 'requested' = the tablet hasn't picked it up yet; 'expired' = nothing heard for too long. */
export type UpdateState = 'requested' | 'expired' | UpdateStep;

const UNDER_WAY: readonly UpdateState[] = ['requested', 'waiting', 'downloading', 'installing', 'prompt'];
/** A request nobody picked up, or a tablet that went quiet halfway, is dropped after this. */
export const UPDATE_QUIET_MS = 10 * 60_000;
/** How long the panel keeps showing how it ended. */
const RESULT_KEPT_MS = 60 * 60_000;

export class TabletUpdates {
  private readonly all = new Map<string, { version: string; state: UpdateState; at: number }>();
  constructor(private readonly now: () => number = Date.now) {}

  request(deviceId: string, version: string): void {
    this.all.set(deviceId, { version, state: 'requested', at: this.now() });
  }

  state(deviceId: string): UpdateState | '' {
    const u = this.all.get(deviceId);
    if (!u) return '';
    const quiet = this.now() - u.at;
    if (quiet >= RESULT_KEPT_MS) {
      this.all.delete(deviceId);
      return '';
    }
    return UNDER_WAY.includes(u.state) && quiet >= UPDATE_QUIET_MS ? 'expired' : u.state;
  }

  underWay(deviceId: string): boolean {
    const s = this.state(deviceId);
    return !!s && UNDER_WAY.includes(s);
  }

  /** What to put in the answer to a check-in: repeated until the tablet says it has it. */
  wanted(deviceId: string): { version: string } | undefined {
    return this.state(deviceId) === 'requested' ? { version: this.all.get(deviceId)!.version } : undefined;
  }

  /** What a check-in says: the version it runs now, and how the update is going. */
  report(deviceId: string, appVersion?: string, step?: UpdateStep): void {
    const u = this.all.get(deviceId);
    if (!u) return;
    if (appVersion && !versionNewer(u.version, appVersion)) this.all.delete(deviceId);
    else if (step) this.all.set(deviceId, { ...u, state: step, at: this.now() });
  }

  forget(deviceId: string): void {
    this.all.delete(deviceId);
  }
}

/** Whether version `a` is newer than `b`: "0.15.0" > "0.15.0-dev.3" > "0.14.0". The panel's copy is
 *  versionNewer in web/src/changelog.ts; tablet-updates.test.ts keeps the two the same. */
export function versionNewer(a: string, b: string): boolean {
  const nums = (v: string) => v.split('.').map((n) => Number.parseInt(n, 10) || 0);
  const cmp = (x: number[], y: number[]) => {
    for (let i = 0; i < Math.max(x.length, y.length); i++) {
      const d = (x[i] ?? 0) - (y[i] ?? 0);
      if (d) return d;
    }
    return 0;
  };
  const split = (v: string) => {
    const [core, ...pre] = v.trim().split('-');
    return { core: nums(core), pre: pre.join('-') };
  };
  const [x, y] = [split(a), split(b)];
  const core = cmp(x.core, y.core);
  if (core) return core > 0;
  if (!x.pre || !y.pre) return !x.pre && !!y.pre;
  return cmp(nums(x.pre), nums(y.pre)) > 0;
}
