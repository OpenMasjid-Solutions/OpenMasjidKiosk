// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 OpenMasjid-Solutions

/**
 * Appeals kept in OpenMasjid Donations and shown on the kiosks (contract `donations/appeals` v1, over the
 * same broker as tuition). Off until an admin switches it on; Kiosk's own appeals are never touched.
 *
 * NEVER called during a payment. This fills Kiosk's own copy (`shared_appeals` in store.ts), and payments
 * and tablets read only that copy, so Donations can be stopped at any moment.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import { brokerCall } from './students';
import { makeLog } from './logger';
import type { Store } from './store';

const log = makeLog('shared-appeals');
const PATH = 'donations/appeals';

const amount = z.number().int().nonnegative();
const Row = z.object({
  id: z.string().regex(/^[\w-]{1,100}$/), // becomes part of an address here
  title: z.string(),
  type: z.string(),
  active: z.boolean(),
  description: z.string().default(''),
  allowMonthly: z.boolean().default(false),
  ready: z.boolean().default(false),
  testMode: z.boolean().default(false),
  giving: z
    .object({ presetAmountsMinor: z.array(amount), allowCustom: z.boolean(), minAmountMinor: amount, maxAmountMinor: amount, coverFees: z.boolean() })
    .optional(),
  thankYou: z.object({ heading: z.string(), message: z.string() }).default({ heading: '', message: '' }),
  images: z.object({ background: z.string(), logo: z.string() }).default({ background: '', logo: '' }),
  // One that doesn't say is one we can't check.
  account: z.object({ source: z.string(), vaultId: z.string() }).default({ source: 'local', vaultId: '' }),
});
const Reply = z.object({ v: z.literal(1), currency: z.string().regex(/^[A-Za-z]{3}$/), truncated: z.boolean(), appeals: z.array(Row).max(500) });

export type SharedAppeal = z.infer<typeof Row> & { type: 'donation' | 'zakat'; giving: NonNullable<z.infer<typeof Row>['giving']> };
export interface AppealList {
  currency: string;
  /** Not everything fitted, so an appeal that isn't here may still exist. */
  truncated: boolean;
  /** Showing in Donations, in its order. Never tuition. */
  live: SharedAppeal[];
  /** Hidden there: names only. */
  hidden: { id: string; title: string }[];
  /** Whether Donations takes test payments. null = it has none ready, so it can't say. */
  testMode: boolean | null;
}
/** `silent` = no usable answer (`code` says why); `old` = a Donations from before it could share amounts. */
export type AppealAnswer = { ok: true; list: AppealList } | { ok: false; problem: 'silent' | 'old'; code: string };

export function parseAppealList(raw: unknown): AppealAnswer {
  const r = Reply.safeParse(raw);
  if (!r.success) return { ok: false, problem: 'silent', code: 'bad_response' };
  // Tuition is OpenMasjid Students' business and a type we don't know can't be shown: both are dropped.
  const gifts = r.data.appeals.filter((a) => a.type === 'donation' || a.type === 'zakat');
  const live = gifts.filter((a): a is SharedAppeal => a.active && !!a.giving);
  if (live.length < gifts.filter((a) => a.active).length) return { ok: false, problem: 'old', code: 'no_giving' };
  const modes = new Set(live.filter((a) => a.ready).map((a) => a.testMode));
  return {
    ok: true,
    list: {
      currency: r.data.currency.toUpperCase(),
      truncated: r.data.truncated,
      live,
      hidden: gifts.filter((a) => !a.active).map((a) => ({ id: a.id, title: a.title })),
      testMode: modes.size === 1 ? [...modes][0] : null,
    },
  };
}

/** Ask Donations for its list, telling it which of its appeals we show and how we are set up. */
export async function fetchAppealList(using: string[], currency: string, testMode: boolean | null): Promise<AppealAnswer> {
  const r = await brokerCall('list', { using, currency: currency.toLowerCase(), ...(testMode === null ? {} : { testMode }) }, 1, PATH);
  return r.ok ? parseAppealList(r.data) : { ok: false, problem: 'silent', code: r.code };
}

const IMAGE_EXT: Record<string, string> = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp', 'image/gif': 'gif' };
/** Donations sends at most 180 KB, which base64 makes a third longer. */
const MAX_BASE64 = 250_000;

/** Our own copy of one picture: its address, '' when Donations can't give it to us, null for "ask again". */
async function copyImage(remote: string, uploadsDir: string): Promise<string | null> {
  const r = await brokerCall('image', { path: remote }, 1, PATH);
  if (!r.ok) return null;
  const ext = IMAGE_EXT[String(r.data.contentType)];
  const { base64 } = r.data;
  if (r.data.ok !== true || !ext || typeof base64 !== 'string' || base64.length > MAX_BASE64) return '';
  // Named by us, from its address there: nothing Donations says can choose a file name here.
  const name = `shared_${crypto.createHash('sha256').update(remote).digest('hex').slice(0, 24)}.${ext}`;
  await fs.promises.writeFile(path.join(uploadsDir, name), Buffer.from(base64, 'base64'));
  return `/uploads/${name}`;
}

/** The platform allows this app 60 calls a minute, shared with parents' tuition lookups. */
const IMAGES_PER_PASS = 10;

/** A picture can fail for good (over the platform's size limit), so one doesn't end a pass; three do. */
const FAILURES_PER_PASS = 3;

/** One pass: the list, then the pictures we don't have yet. Any failure keeps the last good copy.
 *  shortcut: a picture Donations replaced stays in uploads (180 KB at most), until that is worth a sweep. */
export async function syncAppeals(store: Store, uploadsDir: string, testMode: boolean | null): Promise<void> {
  const answer = await fetchAppealList(store.sharedInUse(), store.getCurrency(), testMode);
  if (store.getAppealsSource() !== 'donations') return; // switched back while we waited
  if (!answer.ok) {
    log.debug(`appeals not updated: ${answer.code}`);
    return store.appealsNotUpdated(answer.problem);
  }
  store.receiveSharedAppeals(answer.list);
  let failures = 0;
  for (const remote of store.sharedImagesMissing().slice(0, IMAGES_PER_PASS)) {
    const local = await copyImage(remote, uploadsDir).catch(() => null);
    if (local !== null) store.setSharedImage(remote, local);
    else if (++failures === FAILURES_PER_PASS) return;
  }
}
