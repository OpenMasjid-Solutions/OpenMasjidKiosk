// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 OpenMasjid-Solutions

/** Durable store for all app state, kept in the data volume as a single SQLite file
 *  (better-sqlite3, WAL). Everything goes through this thin repository: a small key/value
 *  table for settings (the admin credential, the session-signing secret, the Stripe account
 *  choice, the giving and receipt settings, alert recipients), and proper tables beside it for
 *  devices, pairing codes, campaigns, donations, recurring plans, device logs, the audit trail
 *  and the tuition outbox.
 *
 *  RESTORE-RESILIENCE: nothing derived from the OpenMasjidOS Fabric (base URL, app secret,
 *  fetched Stripe keys, a "linked" flag) is EVER written here — those are read from the
 *  environment every process start. Persisting the admin-chosen Stripe account *id* and the
 *  cookie-signing secret is fine (they aren't platform credentials). */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import Database from 'better-sqlite3';
import { config } from './config';
import { makeLog } from './logger';
import {
  ALERT_IDS,
  DEFAULT_PACING,
  addressLooksValid,
  canonicalAddress,
  defaultRoutes,
  isAlertId,
  isRecipientKind,
  migrateLegacyRoutes,
  pruneLedger,
  sanitizePacing,
  sanitizeRecipient,
  sanitizeRoute,
  type AlertId,
  type AlertRecipient,
  type AlertRoute,
  type AlertRoutes,
  type LegacyAlertRoute,
  type WhatsAppLedger,
  type WhatsAppPacing,
} from './alerts';
import type { Cred } from './auth';
import type { OsMasjid } from './fabric';
import type { AppealList, SharedAppeal } from './shared-appeals';
import { isValidTimeZone, localeForCountry, startOfDay, startOfMonth, type ClockSettings } from './dates';
import { currencyDecimals, minorStep } from './stripe';

const log = makeLog('store');

/**
 * How many recipients an admin may add.
 *
 * Not a technical limit — the list is a small JSON blob and could hold hundreds. It is a WhatsApp
 * one: every individual number on this list is a separate outbound message per alert, and messaging
 * many individuals is, in the platform's own words, "the riskiest thing this number can do". A
 * masjid that needs to reach thirty people should reach them through one GROUP, which is a single
 * send. Twenty-four rows is comfortably more than any masjid needs for the former and leaves plenty
 * of room for the latter.
 */
export const MAX_ALERT_RECIPIENTS = 24;

/** Drop undefined values so a partial update never overwrites a field with nothing. */
function clean<T extends object>(obj: T): Partial<T> {
  return Object.fromEntries(Object.entries(obj).filter(([, v]) => v !== undefined)) as Partial<T>;
}

export interface Admin extends Cred {
  name?: string;
  createdAt: string;
}

/** Standalone-fallback Stripe keys (used only when the Fabric is absent). The secret key is
 *  server-side only. */
export interface LocalStripe {
  publishableKey: string;
  secretKey: string;
}

/** The chosen Terminal Location (readers connect with its id). */
export interface TerminalLocationRef {
  id: string;
  name: string;
}

export interface MasjidAddress {
  line1: string;
  line2: string;
  city: string;
  state: string;
  postalCode: string;
  /** ISO 3166-1 alpha-2 (e.g. "US", "GB"). */
  country: string;
}

export interface MasjidInfo {
  name: string;
  address: MasjidAddress;
  /** Logo image URL (an uploaded '/uploads/…' path or an external https link) shown at the top of
   *  the emailed receipt. '' → the receipt falls back to the masjid name as a text header. */
  logo: string;
  /** Contact details shown on the emailed receipt's footer ('' hides each). Not required. */
  email: string;
  phone: string;
  website: string;
  /**
   * The masjid's clock — what every date a person reads is formatted in: the panel, receipts, the CSV,
   * WhatsApp replies, and "today's takings" (app UI spec §10: the masjid's time zone and 12/24-hour
   * choice, never the device's, and never the container's, which is UTC). An IANA zone, or '' until it
   * is first set: on first sign-in the panel fills it from OpenMasjidOS, else from the admin's own
   * computer. From then on it is Kiosk's, and never follows OpenMasjidOS by itself.
   */
  timeZone: string;
  clock24h: boolean;
  /** Days to nudge the Hijri date by (−3..3), for a masjid that follows a local moon sighting.
   *  The same setting, and range, as OpenMasjidDisplay's. */
  hijriOffset: number;
}

/** A Hijri adjustment kept to the range a sighting can actually differ by. */
export function clampHijriOffset(v: unknown): number {
  const n = Math.round(Number(v));
  return Number.isFinite(n) ? Math.max(-3, Math.min(3, n)) : 0;
}

/** The giving screen the kiosk shows (designed in the admin panel; the designer UI is a later
 *  slice). Amounts are stored in integer MINOR units so no float rounding ever reaches Stripe. */
export interface GivingConfig {
  presetsMinor: number[];
  allowCustom: boolean;
  customMinMinor: number;
  customMaxMinor: number;
  monthlyEnabled: boolean;
  /** Allow keyed/manual card entry (Stripe's on-device card form) — as a fallback beside the reader,
   *  and the only way to pay in "No reader" mode. Off by default (reader-only is the safest posture). */
  manualEntryEnabled: boolean;
  namePolicy: 'off' | 'optional' | 'required';
  emailPolicy: 'off' | 'optional' | 'required';
  thankYouMessage: string;
  /** Force the tablet to maximum screen brightness (a wall kiosk should be as bright as possible). */
  maxBrightness: boolean;
  /** Small tagline shown at the bottom of the kiosk giving screen ('' hides it). */
  footerText: string;
  /** Size of the campaign tabs across the top of the kiosk (only shown when 2+ campaigns).
   *  'medium' is the original size, so existing kiosks are unchanged. */
  tabSize: 'small' | 'medium' | 'large' | 'xlarge';
  /** For a large donation the kiosk suggests a fee-free alternative (e.g. bank transfer). 0 = off. */
  largeAmountThresholdMinor: number;
  /** Message shown in the large-donation dialog (e.g. bank / Zelle transfer details). */
  largeAmountNote: string;
  /** Optional image (e.g. a Zelle/bank QR code) shown in the large-donation dialog. */
  largeAmountImage: string;
  /** Play a fireworks celebration on the thank-you screen after a successful donation. */
  celebrateEnabled: boolean;
  /** Only celebrate when the gift is at least this many MINOR units (0 = celebrate every gift). */
  celebrateThresholdMinor: number;
}

/**
 * The starting giving settings. The amounts are WRITTEN IN A 2-DECIMAL CURRENCY'S MINOR UNITS and are
 * never read raw.
 *
 * Every amount here is scaled to the masjid's own currency before anything sees it (see
 * [Store.givingDefaults] and [rescaleMinor]). Read as-is they only mean what they say for dollars,
 * pounds or euros: in yen `500` is ¥500 rather than ¥5, and in Kuwaiti dinar it is 0.500 KWD rather
 * than 5 — so a masjid in Tokyo or Kuwait City used to start with tiles a hundredth or a tenth of
 * what anyone intended, and nothing on screen said the numbers had been chosen for somebody else.
 */
const GIVING_DEFAULTS: GivingConfig = {
  // 5 / 10 / 20 / 50 / 100 / 250 in major units (sensible starting points; editable).
  presetsMinor: [500, 1000, 2000, 5000, 10000, 25000],
  allowCustom: true,
  customMinMinor: 100,
  customMaxMinor: 1_000_000,
  monthlyEnabled: true,
  manualEntryEnabled: false,
  namePolicy: 'optional',
  emailPolicy: 'optional',
  thankYouMessage: 'JazākAllāhu khayran — thank you for your generous donation.',
  maxBrightness: true,
  footerText: 'OpenMasjid Solutions',
  tabSize: 'medium',
  largeAmountThresholdMinor: 0,
  largeAmountNote: '',
  largeAmountImage: '',
  celebrateEnabled: false,
  celebrateThresholdMinor: 0,
};

/** How many decimals GIVING_DEFAULTS (and FEE_FIXED_MINOR) are written in. */
const DEFAULTS_DECIMALS = 2;

/**
 * Move an amount in minor units by `delta` decimal places (new currency's decimals − old's).
 *
 * Rounds when scaling down, and never lets a nonzero amount become 0: a preset of 0.500 KWD moved to
 * yen is ¥1, not a free tile, and a threshold that was ON must not quietly switch itself OFF (0 means
 * "off" for both thresholds). 0 stays 0 for the same reason.
 */
export function rescaleMinor(minor: number, delta: number): number {
  const n = Math.round(Number(minor) || 0);
  if (n === 0 || delta === 0) return n;
  // Divide rather than multiply by a fraction: 10 ** -2 is 0.01, which is not exactly representable,
  // and "1234 × 0.001" is a worse place to start rounding from than "1234 ÷ 1000".
  const out = delta > 0 ? n * 10 ** delta : Math.round(n / 10 ** -delta);
  return n > 0 ? Math.max(1, out) : out;
}

/** A giving campaign (an "appeal") the kiosk shows as a tab — its own amounts, color,
 *  background, thank-you, monthly/cover-fees options and (optionally) its own Stripe account.
 *  Exactly one campaign is the **main** one (the always-present first tab). Amounts are integer
 *  MINOR units. Colors are '#rrggbb' or '' (inherit the default). Images are URLs (an uploaded
 *  '/uploads/…' path, or an external https URL) or '' (the default look; a blank logo shows none). */
/** Every campaign has a type, which drives the card-fee rule (see deriveFees): a **Donation** lets the
 *  admin offer fee-covering; **Zakat** always enforces it (so the full Zakat reaches the masjid);
 *  **Tuition** lets the admin choose whether to require it. (Mirrors OpenMasjidDonations.) */
export type CampaignType = 'donation' | 'zakat' | 'tuition';

export interface Campaign {
  id: string;
  title: string;
  /** Required campaign type — drives the fee rule (see coverFees/forceCoverFees + deriveFees). */
  type: CampaignType;
  description: string;
  /** Primary color hex ('#rrggbb') — drives the giving screen's background gradient. '' inherits
   *  the accent (or the kiosk default). Think of it as the campaign's "wallpaper" color. */
  primaryColor: string;
  /** Accent color hex ('#rrggbb') or '' to inherit the kiosk default (cyan). Drives the tiles'
   *  "Donate" band, pills and buttons. */
  accentColor: string;
  /** Full-screen background image URL for this campaign's tab, or '' for the default scene. */
  backgroundImage: string;
  /** Optional banner image shown on the giving card, or ''. */
  coverImage: string;
  /** Per-campaign logo URL shown at the top, or '' to show no logo — the campaign title leads.
   *  (This used to promise a fallback to the masjid's logo. Nothing ever implemented one: the tablet
   *  draws a logo only when this is set, and the kiosk config carries no masjid logo to fall back to.) */
  logo: string;
  presetsMinor: number[];
  allowCustom: boolean;
  customMinMinor: number;
  customMaxMinor: number;
  monthlyEnabled: boolean;
  /** Offer donors the option to add an estimated card fee so the masjid nets the full amount. */
  coverFees: boolean;
  /** REQUIRE donors to cover the card fee (they can't opt out). Intended for Zakat, so the full
   *  zakat amount reaches the masjid. Implies cover-fees is offered. */
  forceCoverFees: boolean;
  /** A gift of at least this many MINOR units needs the donor's name and email. 0 = off. */
  donorInfoThresholdMinor: number;
  /** Per-campaign thank-you; '' inherits the global default message. */
  thankYouMessage: string;
  /** Kiosk appearance for this campaign's tab: 'light' (bright), 'dark', or 'auto' (bright unless a
   *  dark background image is set). Drives the vibrant bright look the giving screen defaults to. */
  theme: string;
  /** Which kiosks show this campaign. Empty = ALL kiosks (the default). Otherwise only the listed
   *  device ids see it (the main campaign is always shown regardless). */
  deviceIds: string[];
  /** Which Stripe account this campaign settles to. '' = the kiosk's primary account (the one the
   *  reader connects to). A different id routes the money elsewhere — but the physical reader is
   *  locked to the primary account, so a cross-account campaign is taken by keyed entry. */
  stripeAccountId: string;
  /** Visible to donors (shown as a tab). The main campaign is always shown regardless. */
  live: boolean;
  /** The main campaign: the always-present first tab the kiosk idles on. Exactly one is main. */
  isMain: boolean;
  sortOrder: number;
  createdAt: string;
  /** Only on an appeal that comes from OpenMasjid Donations. */
  shared?: SharedInfo;
}

/** What the panel needs beside a shared appeal, whose fields above are already Donations' and ours put
 *  together. */
export interface SharedInfo {
  /** Its id in Donations. */
  appealId: string;
  /** Why it isn't on the kiosks: hidden there, a Stripe account an admin must choose here first, or no
   *  amount a donor could give. '' = it is. */
  hold: '' | 'hidden' | 'account' | 'amounts';
  /** Set here, so '' = Donations' is used. */
  own: Pick<Campaign, 'thankYouMessage' | 'backgroundImage' | 'logo'>;
  /** Donations' own. */
  theirs: Pick<Campaign, 'thankYouMessage' | 'backgroundImage' | 'logo'>;
}

/** What Kiosk keeps for itself about a shared appeal. */
const TABLET_ONLY = ['primaryColor', 'accentColor', 'backgroundImage', 'logo', 'theme', 'deviceIds', 'donorInfoThresholdMinor', 'thankYouMessage', 'stripeAccountId'] as const;
type TabletOnly = Pick<Campaign, (typeof TABLET_ONLY)[number]>;
export const isTabletOnly = (field: string): boolean => (TABLET_ONLY as readonly string[]).includes(field);

export interface AppealsSync {
  /** The last usable answer, and the last one we took over. ISO, or ''. */
  answeredAt: string;
  updatedAt: string;
  /** Why the last answer wasn't taken over; the list we had goes on. */
  problem: '' | 'silent' | 'old' | 'currency';
  theirCurrency: string;
  theirTestMode: boolean | null;
}
const NEVER_SYNCED: AppealsSync = { answeredAt: '', updatedAt: '', problem: '', theirCurrency: '', theirTestMode: null };

/** Which of Donations' accounts an admin's choice of ours was made for. */
const accountKey = (a: SharedAppeal['account']): string => `${a.source}:${a.vaultId}`;

/** Defaults for a freshly-created campaign (seeded from the global giving defaults). Its amounts are
 *  in the same 2-decimal scale as GIVING_DEFAULTS and are scaled the same way before use
 *  ([Store.campaignDefaults]). */
const CAMPAIGN_DEFAULTS: Omit<Campaign, 'id' | 'title' | 'sortOrder' | 'createdAt' | 'isMain'> = {
  type: 'donation',
  description: '',
  primaryColor: '',
  accentColor: '',
  backgroundImage: '',
  coverImage: '',
  logo: '',
  presetsMinor: [...GIVING_DEFAULTS.presetsMinor],
  allowCustom: true,
  customMinMinor: GIVING_DEFAULTS.customMinMinor,
  customMaxMinor: GIVING_DEFAULTS.customMaxMinor,
  monthlyEnabled: true,
  coverFees: false,
  forceCoverFees: false,
  donorInfoThresholdMinor: 0,
  thankYouMessage: '',
  theme: 'auto',
  deviceIds: [],
  stripeAccountId: '',
  live: true,
};

// Cover-fees is an ESTIMATE (real Stripe fees vary by country, account and card type). A generic
// online-card estimate: 2.9% + a small fixed fee, grossed up so the masjid nets roughly the base
// amount. The donor sees the computed total before paying; the server re-computes it authoritatively.
export const FEE_BPS = 290; // 2.9%
/**
 * The fixed part of the estimate — 30¢ / 30p — written in a 2-DECIMAL currency's minor units.
 *
 * Only correct as-is for such a currency: the old comment said "≈ 30¢ / 30p" for every currency, but
 * 30 minor units is ¥30 and 0.030 KWD. [feeFixedMinorFor] scales it to the currency actually being
 * charged, which is what the tablet is told (getKioskConfig) and what the server must charge with.
 */
export const FEE_FIXED_MINOR = 30;

/** The fixed fee in `currency`'s own minor units: 30 for USD/GBP/EUR (unchanged, to the byte), 0 for
 *  yen (30 × 10⁻² rounds to nothing), 300 — 0.300 — for a three-decimal dinar. */
export function feeFixedMinorFor(currency: string): number {
  const d = currencyDecimals(currency || 'USD');
  return d === DEFAULTS_DECIMALS ? FEE_FIXED_MINOR : Math.round(FEE_FIXED_MINOR * 10 ** (d - DEFAULTS_DECIMALS));
}

/**
 * Gross up a base amount so that, after the estimated card fee, the masjid nets ≈ the base.
 *
 * `currency` is REQUIRED, not optional: the fixed part of the fee is scaled to it, and it is what makes
 * the server charge the same total the tablet displayed (the tablet computes it from getKioskConfig's
 * `feeFixedMinor`, which is scaled the same way). It was briefly optional, and the one call site that
 * charges a donor left it off — a yen or dinar masjid's donor would have been charged a different total
 * from the one on the screen. Required, the compiler refuses that.
 */
export function grossUpForFees(baseMinor: number, currency: string): number {
  if (!Number.isInteger(baseMinor) || baseMinor <= 0) return baseMinor;
  const fixed = feeFixedMinorFor(currency);
  // Up to the next amount Stripe can charge (minorStep) — never down, so the fee is always covered.
  // The tablet's estimate (GivingScreen.kt feeExtra) is this same arithmetic, operation for operation.
  const step = minorStep(currency);
  const total = Math.ceil((baseMinor + fixed) / (1 - FEE_BPS / 10000) / step) * step;
  return Math.max(baseMinor, total);
}

/** The emailed donation receipt (sent via the OpenMasjidOS Fabric email provider when the admin
 *  enables it). subject/heading/body are the admin-editable text (the {name} {amount} {campaign}
 *  {masjid} variables work); the receipt DETAILS (amount, date, payment method, fund), the masjid
 *  logo + contact info are filled in automatically (see email.ts renderReceipt), so the paragraph
 *  stays a clean thank-you. `accent` is a hex tint. Off by default — nothing is emailed until the
 *  admin turns it on AND the OS has an email provider set up. */
export interface EmailReceipt {
  enabled: boolean;
  subject: string;
  heading: string;
  body: string;
  accent: string;
}
export const EMAIL_RECEIPT_DEFAULT: EmailReceipt = {
  enabled: false,
  subject: 'Your donation receipt — {masjid}',
  heading: 'JazākAllāhu khayran, {name}!',
  body: 'Thank you for your generous donation to {masjid}. May Allah accept it from you and reward you abundantly. Your receipt is below — please keep it for your records.',
  accent: '',
};

/** A recorded donation as the admin views it (device + campaign names resolved). Amounts are
 *  integer minor units; `createdAt` is an ISO string. `deviceName` is '' if the kiosk was removed. */
export interface DonationRecord {
  id: string;
  paymentIntentId: string;
  deviceId: string;
  deviceName: string;
  campaignId: string;
  campaignTitle: string;
  amountMinor: number;
  currency: string;
  kind: string; // 'one_time' | 'monthly'
  status: string; // 'succeeded' | other Stripe status
  donorName: string;
  donorEmail: string;
  /** Card brand + last 4 captured from Stripe on verify (for the receipt's "payment method" line). */
  cardBrand: string;
  cardLast4: string;
  /** Branded-receipt-email lifecycle, DECIDED ONCE at intent (carried in PI metadata) and recorded
   *  here on verify — so the send/outbox stays consistent with whether Stripe's own receipt was
   *  suppressed. 'stripe' = Stripe sent its built-in receipt, we owe nothing; 'pending' = we
   *  suppressed Stripe's and owe a branded one (retried); 'sent' = delivered; 'skipped' =
   *  permanently un-sendable (no/invalid donor email, or the provider rejected it). */
  receipt: 'stripe' | 'pending' | 'sent' | 'skipped';
  chargeId: string;
  /** How much of this donation has been given back, in the SAME minor units as `amountMinor`.
   *  0 = untouched. Partial refunds accumulate here, so `amountMinor - refundedMinor` is always what
   *  the masjid actually kept — which is what every total on the Donations screen is summed from. */
  refundedMinor: number;
  /** The most recent Stripe refund id (`re_…`), for tracing a row back to the dashboard. */
  refundId: string;
  /** When the latest refund was issued (UTC ISO), or '' if never. */
  refundedAt: string;
  /** Stripe's reason code for the latest refund: 'requested_by_customer' | 'duplicate' | 'fraudulent'. */
  refundReason: string;
  createdAt: string;
}

/** A tuition (students/billing) payment in the outbox — held only to push it into the Students ledger
 *  and retry until recorded. Deliberately holds NO PIN / typed name. `allocations` null = pay-full. */
/** One WhatsApp send, as far as we know about it. `refused` is OURS — the platform rejected the
 *  message outright with a reason (an unapproved group, a number with no country code, our own
 *  gateway number) and nothing was ever queued. The other four are the platform's own states. */
export interface WhatsAppSendRecord {
  state: 'queued' | 'sent' | 'failed' | 'expired' | 'refused';
  at: number;
  /** The platform's message id, so a `queued` can later be resolved. Empty for `refused`. */
  messageId: string;
  /** Plain language, from the platform. Empty unless something went wrong. */
  reason: string;
  /** How many alerts of this kind our own pacing gate held back before this one. */
  suppressed: number;
  /** Which alert this message was for. Recorded because these are now keyed by RECIPIENT, so the
   *  row on the settings screen has to be able to say what the last message was about. */
  alertId: string;
  /** The platform later reported that the masjid's WhatsApp link was dead when this was sent, so
   *  `sent` cannot be believed for it. See [Store.markWhatsAppSuspect]. */
  suspect?: boolean;
}

export interface TuitionOutboxRow {
  paymentIntentId: string;
  deviceId: string;
  campaignId: string;
  stripeAccountId: string;
  familyId: string;
  studentId: string;
  familyLabel: string;
  /** The TUITION — what the family owed, and what goes to Students as `amountCents`. */
  amountMinor: number;
  /** Stripe's cut when the PAYER covered it (0.51.0); 0 = the school absorbed it. Kept SEPARATE
   *  from `amountMinor` on purpose — the charge is their sum, the ledger only ever sees the tuition. */
  feeMinor: number;
  currency: string;
  allocations: { invoiceId: string; amountCents: number }[] | null;
  /** The per-CHILD split (contract v2) — null = let Students derive it (a pay-full charge). */
  students: { studentId: string; amountCents: number }[] | null;
  /** The exact bill LINES the parent ticked (contract 0.43.0). Supersedes the two above, so when this
   *  is set it is the only breakdown sent. Null = nothing was ticked at line level. */
  lines: { itemId: string; amountCents: number }[] | null;
  chargeId: string;
  payStatus: string; // pending | succeeded | failed
  recordStatus: string; // pending | recorded | skipped
  studentsPaymentId: string;
  createdAt: string;
  occurredAt: string;
}

/** The local half of a recurring plan — only what Stripe can't tell us about it (see the `plans`
 *  table comment). Everything that CHANGES about a plan is read live from Stripe. */
export interface PlanRecord {
  subscriptionId: string;
  customerId: string;
  stripeAccountId: string;
  campaignId: string;
  campaignTitle: string;
  deviceId: string;
  /** Month one — the card-present charge on the reader, which is never an invoice. */
  firstPaymentIntentId: string;
  firstAmountMinor: number;
  currency: string;
  donorName: string;
  donorEmail: string;
  /** HMAC of the donor's cancel-link token. The token itself lives only in their email. */
  cancelTokenHash: string;
  createdAt: string;
}

/** One line of the admin audit trail (see the `admin_audit` table comment). */
export interface AuditEntry {
  ts: string;
  action: string;
  target: string;
  detail: string;
  actor: string;
  source: string;
}

/** How many audit rows to keep. Generous on purpose — this is financial history, not log noise. */
const AUDIT_KEEP = 20_000;

/** Buckets in each range of the giving chart: hours for 24h, days for the rest. */
export const GIVING_RANGES = { '24h': 24, '7d': 7, '30d': 30 } as const;
export type GivingRange = keyof typeof GIVING_RANGES;

/** A paired kiosk (tablet). `token_hash` (not the token) is stored. */
export interface Device {
  id: string;
  name: string;
  /** Where it is in the building, if the admin said. '' = not set. */
  room: string;
  platform: string;
  createdAt: string;
  lastSeen: string;
  battery: number; // 0-100, -1 = unknown
  charging: boolean;
  readerStatus: string;
  readerSerial: string;
  readerBattery: number; // -1 = unknown
  appVersion: string;
  configVersion: number;
  identify: boolean;
  revoked: boolean;
  /** Kiosk UI rotation in DEGREES, set from the web UI: '0' (as mounted) | '90' | '180' | '270'. The
   *  tablet rotates its own content by this angle (works even where the device ignores orientation
   *  requests). Legacy named values are normalized to degrees on read. */
  orientation: string;
  /** Which side of the giving screen the card reader sits on, as the donor sees it, so the kiosk can
   *  point donors to it during the card step: 'off' (no hint) | 'left' | 'right' | 'top' | 'bottom'
   *  (DEVICE_NFC_SIDES). */
  nfcSide: string;
}

/** Valid device orientations — a rotation applied to the kiosk UI in DEGREES ('0' = as mounted). We
 *  rotate the app's own content by this angle (the tablet applies it itself), which works even on
 *  tablets that ignore system orientation requests. '0' means no rotation. */
export const DEVICE_ORIENTATIONS = ['0', '90', '180', '270'] as const;
export type DeviceOrientation = (typeof DEVICE_ORIENTATIONS)[number];

/** Legacy named orientations (from the first cut of this feature) → their rotation in degrees. */
const LEGACY_ORIENTATION: Record<string, DeviceOrientation> = {
  auto: '0',
  landscape: '0',
  portrait: '90',
  landscapeReverse: '180',
  portraitReverse: '270',
};

/** Normalize any stored/incoming orientation to a valid degree string (default '0'). */
export function normalizeOrientation(v: unknown): DeviceOrientation {
  const s = String(v ?? '');
  if ((DEVICE_ORIENTATIONS as readonly string[]).includes(s)) return s as DeviceOrientation;
  return LEGACY_ORIENTATION[s] ?? '0';
}

// Where the reader physically sits, relative to the giving screen as the donor sees it. Left/right
// suit a landscape mount; TOP/BOTTOM exist because a portrait-mounted tablet usually has the reader
// above or below the screen, and "left" on a tall narrow screen points at a bezel nobody's card is
// near. The kiosk lays the hint out along the matching axis — arrows march sideways for left/right
// and up/down for top/bottom.
export const DEVICE_NFC_SIDES = ['off', 'left', 'right', 'top', 'bottom'] as const;
export type DeviceNfcSide = (typeof DEVICE_NFC_SIDES)[number];

/** Normalize any stored/incoming NFC side to a valid value (default 'off'). */
export function normalizeNfcSide(v: unknown): DeviceNfcSide {
  const s = String(v ?? '');
  return (DEVICE_NFC_SIDES as readonly string[]).includes(s) ? (s as DeviceNfcSide) : 'off';
}

/** Short, URL-safe id with a kind prefix, e.g. "dev_a1b2c3d4". */
export function rid(prefix: string): string {
  return `${prefix}_${crypto.randomBytes(6).toString('hex')}`;
}

export class Store {
  private readonly db: Database.Database;
  private cachedSecret: Buffer | null = null;

  constructor(dbPath = path.join(config.dataDir, 'kiosk.db')) {
    fs.mkdirSync(path.dirname(dbPath), { recursive: true });
    this.db = new Database(dbPath);
    this.db.pragma('journal_mode = WAL');
    this.db.pragma('foreign_keys = ON');
    // A small key/value table for singletons (the admin credential, signing secret, chosen Stripe
    // account id, config version, kiosk PIN hash, Terminal locations and the other settings).
    // Structured data has its own tables below.
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS kv (key TEXT PRIMARY KEY, value TEXT NOT NULL);

      CREATE TABLE IF NOT EXISTS devices (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL DEFAULT '',
        token_hash TEXT NOT NULL,
        platform TEXT NOT NULL DEFAULT '',
        created_at TEXT NOT NULL,
        last_seen TEXT NOT NULL DEFAULT '',
        battery INTEGER NOT NULL DEFAULT -1,
        charging INTEGER NOT NULL DEFAULT 0,
        reader_status TEXT NOT NULL DEFAULT '',
        reader_serial TEXT NOT NULL DEFAULT '',
        reader_battery INTEGER NOT NULL DEFAULT -1,
        app_version TEXT NOT NULL DEFAULT '',
        config_version INTEGER NOT NULL DEFAULT 0,
        identify INTEGER NOT NULL DEFAULT 0,
        revoked INTEGER NOT NULL DEFAULT 0,
        orientation TEXT NOT NULL DEFAULT 'auto',
        nfc_side TEXT NOT NULL DEFAULT 'off',
        room TEXT NOT NULL DEFAULT ''
      );
      CREATE UNIQUE INDEX IF NOT EXISTS idx_devices_token ON devices(token_hash);

      CREATE TABLE IF NOT EXISTS pairing_codes (
        code TEXT PRIMARY KEY,
        expires_at INTEGER NOT NULL,
        used INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS device_logs (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        device_id TEXT NOT NULL,
        ts TEXT NOT NULL,
        level TEXT NOT NULL DEFAULT 'info',
        event TEXT NOT NULL DEFAULT '',
        detail TEXT NOT NULL DEFAULT ''
      );
      CREATE INDEX IF NOT EXISTS idx_logs_device ON device_logs(device_id, id);

      CREATE TABLE IF NOT EXISTS donations (
        id TEXT PRIMARY KEY,
        payment_intent_id TEXT NOT NULL DEFAULT '',
        device_id TEXT NOT NULL DEFAULT '',
        campaign_id TEXT NOT NULL DEFAULT '',
        campaign_title TEXT NOT NULL DEFAULT '',
        amount_minor INTEGER NOT NULL,
        currency TEXT NOT NULL,
        kind TEXT NOT NULL DEFAULT 'one_time',
        status TEXT NOT NULL DEFAULT '',
        donor_name TEXT NOT NULL DEFAULT '',
        donor_email TEXT NOT NULL DEFAULT '',
        card_brand TEXT NOT NULL DEFAULT '',
        card_last4 TEXT NOT NULL DEFAULT '',
        receipt TEXT NOT NULL DEFAULT 'stripe',
        charge_id TEXT NOT NULL DEFAULT '',
        created_at TEXT NOT NULL
      );
      CREATE UNIQUE INDEX IF NOT EXISTS idx_donations_pi ON donations(payment_intent_id);
      CREATE INDEX IF NOT EXISTS idx_donations_created ON donations(created_at);

      CREATE TABLE IF NOT EXISTS campaigns (
        id TEXT PRIMARY KEY,
        title TEXT NOT NULL DEFAULT '',
        type TEXT NOT NULL DEFAULT 'donation',
        description TEXT NOT NULL DEFAULT '',
        primary_color TEXT NOT NULL DEFAULT '',
        accent_color TEXT NOT NULL DEFAULT '',
        background_image TEXT NOT NULL DEFAULT '',
        cover_image TEXT NOT NULL DEFAULT '',
        logo TEXT NOT NULL DEFAULT '',
        presets_minor TEXT NOT NULL DEFAULT '[]',
        allow_custom INTEGER NOT NULL DEFAULT 1,
        custom_min_minor INTEGER NOT NULL DEFAULT 100,
        custom_max_minor INTEGER NOT NULL DEFAULT 1000000,
        monthly_enabled INTEGER NOT NULL DEFAULT 1,
        cover_fees INTEGER NOT NULL DEFAULT 0,
        force_cover_fees INTEGER NOT NULL DEFAULT 0,
        donor_info_threshold_minor INTEGER NOT NULL DEFAULT 0,
        thank_you_message TEXT NOT NULL DEFAULT '',
        theme TEXT NOT NULL DEFAULT 'auto',
        stripe_account_id TEXT NOT NULL DEFAULT '',
        device_ids TEXT NOT NULL DEFAULT '[]',
        live INTEGER NOT NULL DEFAULT 1,
        is_main INTEGER NOT NULL DEFAULT 0,
        sort_order INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_campaigns_sort ON campaigns(sort_order, created_at);

      -- Appeals from OpenMasjid Donations, apart from our own above so neither can change the other.
      -- appeal is theirs as last received, own is what was set for it here, images maps a picture's
      -- address there to our copy ('' = they can't send it). A row is never deleted: an appeal that comes
      -- back finds its settings again.
      CREATE TABLE IF NOT EXISTS shared_appeals (
        id TEXT PRIMARY KEY,
        state TEXT NOT NULL,
        appeal TEXT NOT NULL,
        own TEXT NOT NULL DEFAULT '{}',
        images TEXT NOT NULL DEFAULT '{}',
        sort_order INTEGER NOT NULL DEFAULT 0
      );

      CREATE TABLE IF NOT EXISTS pi_accounts (
        pi TEXT PRIMARY KEY,
        account TEXT NOT NULL,
        created_at TEXT NOT NULL
      );

      -- Tuition (students/billing) payments outbox — a SEPARATE table from donations on purpose, so
      -- tuition never pollutes donation totals / CSV / metrics (contract §5). One row per PaymentIntent;
      -- after a card-present charge succeeds we push it to the Students ledger via the Fabric broker,
      -- retrying from here until recorded (Students' daily reconciliation is the ultimate backstop).
      CREATE TABLE IF NOT EXISTS tuition_outbox (
        payment_intent_id TEXT PRIMARY KEY,
        device_id TEXT NOT NULL DEFAULT '',
        campaign_id TEXT NOT NULL DEFAULT '',
        stripe_account_id TEXT NOT NULL DEFAULT '',
        family_id TEXT NOT NULL,
        student_id TEXT NOT NULL DEFAULT '',
        family_label TEXT NOT NULL DEFAULT '',
        amount_minor INTEGER NOT NULL,                 -- the TUITION (net). NEVER the grossed-up charge.
        fee_minor INTEGER NOT NULL DEFAULT 0,          -- Stripe's cut, when the PAYER covered it (0.51.0)
        currency TEXT NOT NULL,
        allocations TEXT NOT NULL DEFAULT '',          -- JSON [{invoiceId,amountCents}] or '' for pay-full
        student_shares TEXT NOT NULL DEFAULT '',       -- JSON [{studentId,amountCents}] (v2 per-child split) or ''
        bill_lines TEXT NOT NULL DEFAULT '',           -- JSON [{itemId,amountCents}] (0.43.0 ticked lines) or ''
        charge_id TEXT NOT NULL DEFAULT '',
        pay_status TEXT NOT NULL DEFAULT 'pending',     -- pending | succeeded | failed
        record_status TEXT NOT NULL DEFAULT 'pending',  -- pending | recorded | skipped
        students_payment_id TEXT NOT NULL DEFAULT '',
        created_at TEXT NOT NULL,
        occurred_at TEXT NOT NULL DEFAULT '',
        alerted INTEGER NOT NULL DEFAULT 0              -- 1 = an admin was told Students still hasn't recorded it
      );
      CREATE INDEX IF NOT EXISTS idx_tuition_outbox ON tuition_outbox(pay_status, record_status);

      -- Admin audit trail. Append-only, and deliberately narrow: the actions recorded here are the
      -- ones that reach out and change something outside this app — ending or altering a real
      -- donor's standing order, cutting a kiosk off, rotating the exit PIN. Everything else the
      -- admin panel does is a settings edit that the settings themselves already show.
      --
      -- WHY: a masjid's admin login is shared in practice (the standalone fallback is one password,
      -- and SSO sessions mint the same cookie), and Stripe's own dashboard only ever says "canceled
      -- by API key" — the same key for every admin. Without this there is no way to answer "who
      -- canceled Fatima's monthly gift, and when?". Best-effort: a failure to write an audit row
      -- must never fail the action it describes.
      CREATE TABLE IF NOT EXISTS admin_audit (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        ts TEXT NOT NULL,
        action TEXT NOT NULL,            -- plan.cancel | plan.pause | plan.schedule | device.revoke | pin.set …
        target TEXT NOT NULL DEFAULT '', -- the subscription / device id the action was aimed at
        detail TEXT NOT NULL DEFAULT '', -- human-readable "what", never a secret
        actor TEXT NOT NULL DEFAULT '',  -- who, as far as we can tell (SSO username, or 'local admin')
        source TEXT NOT NULL DEFAULT ''  -- the peer address the request came from
      );
      CREATE INDEX IF NOT EXISTS idx_admin_audit_ts ON admin_audit(id DESC);

      -- Recurring plans (monthly donations). Stripe is the SOURCE OF TRUTH for a plan's status,
      -- next charge, card and renewals — we hold no copy of any of that, and the Recurring screen
      -- reads it live. This table exists only for the three things Stripe cannot tell us:
      --   1. WHICH CAMPAIGN the donor was giving to. Nothing on a Stripe subscription knows about
      --      our campaigns unless we put it there, and metadata we set today can't be backfilled
      --      onto plans created before this feature existed.
      --   2. THE FIRST PAYMENT. Month one is the card-present charge taken on the reader — a
      --      PaymentIntent, not an invoice — so "total collected on this plan" is short by that
      --      amount if you only add up invoices.
      --   3. WHICH ACCOUNT the subscription lives on, since a campaign may use its own.
      -- A plan with no row here still shows; it just can't name its campaign and says its total is
      -- partial rather than quietly under-reporting.
      CREATE TABLE IF NOT EXISTS plans (
        subscription_id TEXT PRIMARY KEY,
        customer_id TEXT NOT NULL DEFAULT '',
        stripe_account_id TEXT NOT NULL DEFAULT '',
        campaign_id TEXT NOT NULL DEFAULT '',
        campaign_title TEXT NOT NULL DEFAULT '',
        device_id TEXT NOT NULL DEFAULT '',
        first_payment_intent_id TEXT NOT NULL DEFAULT '',
        first_amount_minor INTEGER NOT NULL DEFAULT 0,
        currency TEXT NOT NULL DEFAULT '',
        donor_name TEXT NOT NULL DEFAULT '',
        donor_email TEXT NOT NULL DEFAULT '',
        cancel_token_hash TEXT NOT NULL DEFAULT '',
        created_at TEXT NOT NULL
      );
    `);
    // The donor's cancel-link token, for plans created before that link existed. Blank means no link
    // was ever issued for that plan, and the lookup refuses blanks — so an old plan simply has no
    // self-service cancel rather than a guessable one.
    {
      const pc = (this.db.prepare(`PRAGMA table_info(plans)`).all() as { name: string }[]).map((c) => c.name);
      if (!pc.includes('cancel_token_hash')) this.db.exec("ALTER TABLE plans ADD COLUMN cancel_token_hash TEXT NOT NULL DEFAULT ''");
    }
    // Migrate older donation rows (pre-campaigns) to carry the new columns. This MUST run before any
    // index on those columns — an existing `donations` table isn't recreated by CREATE TABLE IF NOT
    // EXISTS, so the columns don't exist yet on an upgrade (a fresh DB has them from the CREATE above).
    for (const col of ['campaign_id', 'campaign_title', 'card_brand', 'card_last4']) {
      const exists = (this.db.prepare(`PRAGMA table_info(donations)`).all() as { name: string }[]).some((c) => c.name === col);
      if (!exists) this.db.exec(`ALTER TABLE donations ADD COLUMN ${col} TEXT NOT NULL DEFAULT ''`);
    }
    // Branded-receipt lifecycle column (added with email receipts). Legacy rows default to 'stripe'
    // (their receipts, if any, were Stripe's built-in ones) so the outbox never re-sends them.
    {
      const has = (this.db.prepare(`PRAGMA table_info(donations)`).all() as { name: string }[]).some((c) => c.name === 'receipt');
      if (!has) this.db.exec("ALTER TABLE donations ADD COLUMN receipt TEXT NOT NULL DEFAULT 'stripe'");
    }
    // Refunds (added when the admin gained a Refund button). Legacy rows default to "nothing given
    // back", which is true of every donation taken before refunds existed. refunded_minor is INTEGER
    // and the rest TEXT, so they can't share the TEXT loop above.
    {
      const dc = (this.db.prepare(`PRAGMA table_info(donations)`).all() as { name: string }[]).map((c) => c.name);
      if (!dc.includes('refunded_minor')) this.db.exec('ALTER TABLE donations ADD COLUMN refunded_minor INTEGER NOT NULL DEFAULT 0');
      for (const col of ['refund_id', 'refunded_at', 'refund_reason']) {
        if (!dc.includes(col)) this.db.exec(`ALTER TABLE donations ADD COLUMN ${col} TEXT NOT NULL DEFAULT ''`);
      }
    }
    // Now that campaign_id is guaranteed to exist, its index is safe to create.
    this.db.exec('CREATE INDEX IF NOT EXISTS idx_donations_campaign ON donations(campaign_id)');
    // Add later per-campaign columns to an existing campaigns table.
    {
      const cols = (this.db.prepare('PRAGMA table_info(campaigns)').all() as { name: string }[]).map((c) => c.name);
      if (!cols.includes('theme')) this.db.exec("ALTER TABLE campaigns ADD COLUMN theme TEXT NOT NULL DEFAULT 'auto'");
      if (!cols.includes('force_cover_fees')) this.db.exec('ALTER TABLE campaigns ADD COLUMN force_cover_fees INTEGER NOT NULL DEFAULT 0');
      if (!cols.includes('primary_color')) this.db.exec("ALTER TABLE campaigns ADD COLUMN primary_color TEXT NOT NULL DEFAULT ''");
      // Legacy campaigns default to 'donation' (a valid required type). BUT v0.9.8–v0.9.11 already had a
      // `force_cover_fees` "require the fee" toggle (pre-`type`), so a legacy row can be force=1 with no
      // type. Leaving it as 'donation' + force=1 is inconsistent — the kiosk would keep forcing the fee
      // while the admin panel shows it as an optional-fee donation. Those rows were effectively Zakat, so
      // map them to type='zakat' (preserving intent + making the row consistent). Only safe inside this
      // one-time upgrade: pre-migration no row has a type yet, so force=1 unambiguously means "was forced"
      // (a NEW install's force=1 tuition campaign already has its correct type from the CREATE + writes).
      if (!cols.includes('type')) {
        this.db.exec("ALTER TABLE campaigns ADD COLUMN type TEXT NOT NULL DEFAULT 'donation'");
        this.db.exec("UPDATE campaigns SET type = 'zakat' WHERE force_cover_fees = 1");
      }
      // Per-campaign device targeting (which kiosks show this campaign; '[]' = all).
      if (!cols.includes('device_ids')) this.db.exec("ALTER TABLE campaigns ADD COLUMN device_ids TEXT NOT NULL DEFAULT '[]'");
      // Name and email required at or above this amount (0 = off).
      if (!cols.includes('donor_info_threshold_minor')) this.db.exec('ALTER TABLE campaigns ADD COLUMN donor_info_threshold_minor INTEGER NOT NULL DEFAULT 0');
    }
    // Per-device screen orientation + NFC-reader side (both set from the web UI).
    {
      const dcols = (this.db.prepare('PRAGMA table_info(devices)').all() as { name: string }[]).map((c) => c.name);
      if (!dcols.includes('orientation')) this.db.exec("ALTER TABLE devices ADD COLUMN orientation TEXT NOT NULL DEFAULT 'auto'");
      if (!dcols.includes('nfc_side')) this.db.exec("ALTER TABLE devices ADD COLUMN nfc_side TEXT NOT NULL DEFAULT 'off'");
      if (!dcols.includes('room')) this.db.exec("ALTER TABLE devices ADD COLUMN room TEXT NOT NULL DEFAULT ''");
    }
    // The per-child split of a tuition charge (students/billing v2) and the ticked bill lines (0.43.0).
    // Absent on installs that predate them; an in-flight outbox row without either simply lets Students
    // derive the split, as before.
    {
      const tcols = (this.db.prepare('PRAGMA table_info(tuition_outbox)').all() as { name: string }[]).map((c) => c.name);
      if (!tcols.includes('student_shares')) this.db.exec("ALTER TABLE tuition_outbox ADD COLUMN student_shares TEXT NOT NULL DEFAULT ''");
      if (!tcols.includes('bill_lines')) this.db.exec("ALTER TABLE tuition_outbox ADD COLUMN bill_lines TEXT NOT NULL DEFAULT ''");
      // Payer-covered processing fee (0.51.0, §11.2). 0 is correct for every legacy row: before this
      // existed the school absorbed the fee, so the tuition and the charge were the same number.
      if (!tcols.includes('fee_minor')) this.db.exec('ALTER TABLE tuition_outbox ADD COLUMN fee_minor INTEGER NOT NULL DEFAULT 0');
      if (!tcols.includes('alerted')) this.db.exec('ALTER TABLE tuition_outbox ADD COLUMN alerted INTEGER NOT NULL DEFAULT 0');
    }
    // Tighten file perms where the OS supports it (the admin hash + signing secret live here).
    try {
      fs.chmodSync(dbPath, 0o600);
    } catch {
      /* best-effort (e.g. Windows dev) */
    }
    log.info(`data store ready at ${dbPath}`);
    // Ensure a main campaign always exists (seeded from the giving defaults on first run, or
    // migrating an existing single-giving install into its first campaign).
    this.ensureMainCampaign();
    this.migrateUgxScale();
  }

  /**
   * UGX was zero-decimal here until 0.14.0, but Stripe takes it as two-decimal (stripe.ts), so an
   * existing Ugandan install's amounts are scaled by 100 once — a USh 10,000 tile still means USh
   * 10,000. Recorded donations are left alone on purpose: their minor units are what Stripe actually
   * charged, and with the right scale they now read as that.
   */
  private migrateUgxScale(): void {
    if (this.getRaw('ugx_two_decimal')) return;
    if (this.getCurrency().toUpperCase() === 'UGX') this.rescaleAllAmounts(2, 'UGX');
    this.setRaw('ugx_two_decimal', new Date().toISOString());
  }

  private getRaw(key: string): string | null {
    const row = this.db.prepare('SELECT value FROM kv WHERE key = ?').get(key) as { value: string } | undefined;
    return row ? row.value : null;
  }

  private setRaw(key: string, value: string): void {
    this.db
      .prepare('INSERT INTO kv (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value')
      .run(key, value);
  }

  /** The HMAC secret that signs session cookies. Generated once and persisted, so sessions
   *  survive restarts but are invalidated if the data volume is wiped. Reused (later) to
   *  HMAC device tokens at rest. */
  get secret(): Buffer {
    if (this.cachedSecret) return this.cachedSecret;
    let hex = this.getRaw('session_secret');
    if (!hex) {
      hex = crypto.randomBytes(32).toString('hex');
      this.setRaw('session_secret', hex);
    }
    this.cachedSecret = Buffer.from(hex, 'hex');
    return this.cachedSecret;
  }

  getAdmin(): Admin | null {
    const raw = this.getRaw('admin');
    if (!raw) return null;
    try {
      return JSON.parse(raw) as Admin;
    } catch {
      return null;
    }
  }

  hasAdmin(): boolean {
    return this.getRaw('admin') !== null;
  }

  setAdmin(cred: Cred, name?: string): void {
    const admin: Admin = { ...cred, name: name || undefined, createdAt: new Date().toISOString() };
    this.setRaw('admin', JSON.stringify(admin));
  }

  private getJson<T>(key: string, fallback: T): T {
    const raw = this.getRaw(key);
    if (!raw) return fallback;
    try {
      return { ...fallback, ...(JSON.parse(raw) as Partial<T>) };
    } catch {
      return fallback;
    }
  }

  // ── Payments config (all non-secret except localStripe.secretKey) ──────────────
  /** The admin-chosen OpenMasjidOS-vault Stripe account id (picked in-app from
   *  GET /api/fabric/stripe/accounts). '' = the only/first vault account. Storing the id is
   *  fine (NOT a secret); the keys are always fetched fresh from the Fabric. */
  getFabricStripeChoice(): string {
    return this.getRaw('fabric_stripe_account') ?? '';
  }
  setFabricStripeChoice(id: string): void {
    this.setRaw('fabric_stripe_account', id);
  }

  /** Standalone fallback keys, entered in-app only when the platform/Fabric is absent. The
   *  secret key is server-side only (never returned to the browser/tablet). */
  getLocalStripe(): LocalStripe {
    return this.getJson<LocalStripe>('local_stripe', { publishableKey: '', secretKey: '' });
  }
  /** Partial update; an omitted key is left untouched (so the admin can update one field
   *  without resending the secret). A provided '' clears it. */
  setLocalStripe(patch: Partial<LocalStripe>): LocalStripe {
    const merged: LocalStripe = { ...this.getLocalStripe(), ...clean(patch) };
    this.setRaw('local_stripe', JSON.stringify(merged));
    return merged;
  }

  getCurrency(): string {
    return (this.getRaw('currency') || 'USD').toUpperCase();
  }
  setCurrency(currency: string): string {
    const c = currency.trim().toUpperCase().slice(0, 8) || 'USD';
    this.setRaw('currency', c);
    this.bumpConfigVersion(); // kiosks refetch config when currency changes
    return c;
  }

  /**
   * Keep every saved amount meaning the same thing when the currency's SCALE changes.
   *
   * Amounts are stored in minor units, and a minor unit is a different size in different currencies:
   * 500 is $5.00, but it is ¥500 and 0.500 KWD. So switching a masjid from USD to KWD used to turn its
   * $5…$250 tiles into 0.5…25 KWD without a word, and to JPY into ¥5…¥250 — a donor-facing change
   * of 10× or 100× that nobody asked for and nothing announced. Rescaling by 10^(new − old) keeps
   * "5" meaning five of whatever the masjid now takes; it deliberately does NOT convert the VALUE
   * (5 dollars is not 5 dinar), which is the admin's call — so the caller reports that a rescale
   * happened, and the panel can ask them to look the amounts over.
   *
   * Every campaign's presets, custom bounds and donor-info threshold, and the global giving
   * settings' presets, bounds and two thresholds. Only fields actually SAVED in the giving settings are touched: an unsaved field
   * is derived from the defaults in the current currency's scale on every read, so rescaling it too
   * would scale it twice.
   *
   * Independent of the order it is called in relative to setCurrency: it works only from the two codes
   * it is given and the amounts already saved, never from the stored currency. Returns true if
   * anything changed (and bumps the config version so the tablets refetch); false when the two
   * currencies share a scale, e.g. USD → GBP.
   */
  rescaleAmountsForCurrency(oldCurrency: string, newCurrency: string): boolean {
    const delta = currencyDecimals(newCurrency || 'USD') - currencyDecimals(oldCurrency || 'USD');
    if (delta === 0) return false;
    return this.rescaleAllAmounts(delta, newCurrency || 'USD');
  }

  /** Every stored amount — campaigns and the saved giving settings — moved by `delta` decimal places,
   *  and onto `currency`'s step. The currency is passed rather than read, so the result does not
   *  depend on whether the caller saved the new currency first. */
  private rescaleAllAmounts(delta: number, currency: string): boolean {
    const scale = (n: number) => rescaleMinor(n, delta);
    // Scaling down can merge two tiles (0.500 and 1.000 KWD both become ¥1) — keep one of each.
    const scaleList = (list: unknown): number[] =>
      Array.from(new Set((Array.isArray(list) ? list : []).map((n) => scale(Number(n))).filter((n) => Number.isFinite(n) && n > 0)));
    let changed = false;
    const tx = this.db.transaction(() => {
      // Donations' amounts are never converted. The one amount we keep for its appeals is ours.
      for (const r of this.sharedRows()) {
        if (!r.own.donorInfoThresholdMinor) continue;
        this.writeOwn(r.id, { ...r.own, donorInfoThresholdMinor: scale(r.own.donorInfoThresholdMinor) });
        changed = true;
      }
      for (const c of this.ownCampaigns()) {
        const next: Campaign = {
          ...c,
          presetsMinor: scaleList(c.presetsMinor),
          customMinMinor: scale(c.customMinMinor),
          customMaxMinor: scale(c.customMaxMinor),
          donorInfoThresholdMinor: scale(c.donorInfoThresholdMinor),
        };
        if (
          next.customMinMinor !== c.customMinMinor ||
          next.customMaxMinor !== c.customMaxMinor ||
          next.donorInfoThresholdMinor !== c.donorInfoThresholdMinor ||
          next.presetsMinor.join(',') !== c.presetsMinor.join(',')
        ) {
          this.writeCampaign(this.sanitizeCampaign(next, currency));
          changed = true;
        }
      }
      const raw = this.getRaw('giving');
      if (raw) {
        let saved: Record<string, unknown> | null = null;
        try {
          const parsed = JSON.parse(raw) as unknown;
          if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) saved = parsed as Record<string, unknown>;
        } catch {
          saved = null; // unreadable → getGiving already reads it as the defaults, which follow the currency
        }
        if (saved) {
          const before = JSON.stringify(saved);
          if (Array.isArray(saved.presetsMinor)) saved.presetsMinor = scaleList(saved.presetsMinor);
          for (const k of ['customMinMinor', 'customMaxMinor', 'largeAmountThresholdMinor', 'celebrateThresholdMinor'] as const) {
            if (typeof saved[k] === 'number') saved[k] = scale(saved[k] as number);
          }
          const after = JSON.stringify(saved);
          if (after !== before) {
            this.setRaw('giving', after);
            changed = true;
          }
        }
      }
    });
    tx();
    if (changed) this.bumpConfigVersion();
    return changed;
  }

  /**
   * The chosen Terminal Location, PER STRIPE ACCOUNT.
   *
   * A Location belongs to one Stripe account, and a reader is registered to a Location — which is why
   * a reader connected for the primary account cannot collect a PaymentIntent belonging to a second
   * one. Serving a campaign that settles elsewhere means re-registering the reader against a Location
   * on THAT account, so a single stored Location was never going to be enough.
   *
   * `accountId` is '' for the primary/current account, which is also where the original single-value
   * setting is read from — so an install that predates this keeps its Location without a migration
   * step, and only ever grows entries as other accounts are actually used.
   */
  getLocation(accountId = ''): TerminalLocationRef | null {
    const key = (accountId || '').trim();
    if (!key) {
      const raw = this.getRaw('terminal_location');
      if (!raw) return null;
      try {
        const o = JSON.parse(raw) as TerminalLocationRef;
        return o.id ? o : null;
      } catch {
        return null;
      }
    }
    const map = this.getJson<Record<string, TerminalLocationRef>>('terminal_locations', {});
    const o = map[key];
    return o && o.id ? o : null;
  }

  setLocation(loc: TerminalLocationRef | null, accountId = ''): void {
    const key = (accountId || '').trim();
    if (!key) {
      if (!loc) this.setRaw('terminal_location', '');
      else this.setRaw('terminal_location', JSON.stringify({ id: loc.id, name: loc.name }));
    } else {
      const map = this.getJson<Record<string, TerminalLocationRef>>('terminal_locations', {});
      if (!loc) delete map[key];
      else map[key] = { id: loc.id, name: loc.name };
      this.setRaw('terminal_locations', JSON.stringify(map));
    }
    this.bumpConfigVersion(); // kiosks refetch config (locationId) when this changes
  }

  /** The masjid's details as everything but their own forms should use them: what was typed here, and
   *  OpenMasjidOS's name, email, phone and website where nothing was. Its address, time zone and currency
   *  are never filled in this way: Stripe, past records and "today" depend on those. */
  getMasjid(): MasjidInfo {
    const own = this.getOwnMasjid();
    const os = this.getOsMasjid();
    if (!os) return own;
    return { ...own, name: own.name || os.name, email: own.email || os.email, phone: own.phone || os.phone, website: own.website || os.website };
  }

  /** The last good masjid profile from OpenMasjidOS. Kept apart from what was typed here, so it can never
   *  overwrite it, and saved, so receipts keep their name through a restart while OpenMasjidOS is down. */
  getOsMasjid(): OsMasjid | null {
    return this.getJson<OsMasjid | null>('os_masjid', null);
  }
  setOsMasjid(profile: OsMasjid): void {
    const next = JSON.stringify(profile);
    if (next === this.getRaw('os_masjid')) return;
    const name = this.getMasjid().name;
    this.setRaw('os_masjid', next);
    if (this.getMasjid().name !== name) this.bumpConfigVersion(); // the name is in the kiosks' config
  }

  /** Start a brand-new install in the masjid's own currency. Only while nothing has been set up: once a
   *  currency is saved, or a kiosk, payment or Stripe choice exists, only an admin changes it. */
  adoptCurrencyOnFirstSetup(currency: string): boolean {
    const used = ['currency', 'giving', 'fabric_stripe_account', 'local_stripe', 'terminal_location', 'appeals_source'].some((k) => this.getRaw(k)) || !!this.getOwnMasjid().name;
    const { n } = this.db
      .prepare('SELECT (SELECT COUNT(*) FROM devices) + (SELECT COUNT(*) FROM donations) + (SELECT COUNT(*) FROM tuition_outbox) + (SELECT COUNT(*) FROM campaigns WHERE is_main = 0) AS n')
      .get() as { n: number };
    if (!currency || used || n > 0) return false;
    const before = this.getCurrency();
    this.rescaleAmountsForCurrency(before, this.setCurrency(currency));
    return true;
  }

  /** What was typed into Kiosk itself: masjid name + address (which name the Terminal Location), the
   *  logo and contact details for the emailed receipt, and the clock. '' = never typed here. */
  getOwnMasjid(): MasjidInfo {
    const s = this.getJson<Partial<MasjidInfo>>('masjid', {});
    return {
      name: s.name ?? '',
      address: {
        line1: s.address?.line1 ?? '',
        line2: s.address?.line2 ?? '',
        city: s.address?.city ?? '',
        state: s.address?.state ?? '',
        postalCode: s.address?.postalCode ?? '',
        country: s.address?.country ?? '',
      },
      logo: s.logo ?? '',
      email: s.email ?? '',
      phone: s.phone ?? '',
      website: s.website ?? '',
      // A stored zone this runtime no longer knows reads as unset rather than throwing at every format.
      timeZone: typeof s.timeZone === 'string' && isValidTimeZone(s.timeZone) ? s.timeZone : '',
      clock24h: s.clock24h === true,
      hijriOffset: clampHijriOffset(s.hijriOffset ?? 0),
    };
  }
  setMasjid(patch: {
    name?: string;
    address?: Partial<MasjidAddress>;
    logo?: string;
    email?: string;
    phone?: string;
    website?: string;
    timeZone?: string;
    clock24h?: boolean;
    hijriOffset?: number;
  }): MasjidInfo {
    const cur = this.getOwnMasjid();
    const nextZone = patch.timeZone === undefined ? cur.timeZone : patch.timeZone === '' || isValidTimeZone(patch.timeZone) ? patch.timeZone : cur.timeZone;
    const merged: MasjidInfo = {
      name: patch.name ?? cur.name,
      address: { ...cur.address, ...clean(patch.address ?? {}) },
      logo: (patch.logo ?? cur.logo).slice(0, 500),
      email: (patch.email ?? cur.email).slice(0, 200),
      phone: (patch.phone ?? cur.phone).slice(0, 60),
      website: (patch.website ?? cur.website).slice(0, 200),
      timeZone: nextZone,
      clock24h: patch.clock24h ?? cur.clock24h,
      hijriOffset: patch.hijriOffset === undefined ? cur.hijriOffset : clampHijriOffset(patch.hijriOffset),
    };
    this.setRaw('masjid', JSON.stringify(merged));
    // Tablets refetch their config only when its version moves, and two of these fields are in it: the
    // NAME (the keyed-entry page's "<masjid> · Secured by Stripe", the fallback campaign title) and the
    // COUNTRY, which picks the locale amounts are written in. The clock settings are not — a tablet
    // shows no dates of its own (a Students due date arrives already formatted, from these settings) —
    // so changing them has nothing to push.
    if (merged.name !== cur.name || merged.address.country !== cur.address.country) {
      this.bumpConfigVersion();
    }
    return merged;
  }

  /** The masjid's clock as the date formatters want it (dates.ts). The locale is English in the
   *  masjid's own region — "30 Sept 2026" for a UK masjid, "Sep 30, 2026" for a US one — because the
   *  copy is English and only the conventions should follow the country. */
  getClock(): ClockSettings {
    const m = this.getMasjid();
    return { timeZone: m.timeZone, clock24h: m.clock24h, hijriOffset: m.hijriOffset, locale: localeForCountry(m.address.country) };
  }

  // ── Where each admin alert goes (see alerts.ts) ─────────────────────────────
  /** Stored per alert, merged over the defaults on read — so an alert added in a later release
   *  arrives at its default (relay on) rather than missing from a saved blob. */
  getAlertRoutes(): AlertRoutes {
    const saved = this.getJson<Partial<Record<string, Partial<AlertRoute>>>>('alert_routes', {});
    const out = defaultRoutes();
    for (const id of ALERT_IDS) {
      const s = saved?.[id];
      if (s) out[id] = sanitizeRoute(s, out[id]);
    }
    return out;
  }

  setAlertRoute(id: AlertId, patch: Partial<AlertRoute>): AlertRoutes {
    const all = this.getAlertRoutes();
    all[id] = sanitizeRoute(patch, all[id]);
    this.setRaw('alert_routes', JSON.stringify(all));
    return all;
  }

  /**
   * The recipient list: one row per person or group, each carrying the alerts they hear about.
   *
   * THE MIGRATION IS THE INTERESTING PART. Before 0.12.0-dev.10 each alert held a single email and
   * a single phone number, so an upgrade has to turn "these six alerts each had an address in a
   * box" into "these addresses are subscribed to these alerts" without losing a single one. It runs
   * exactly once, marked by `alert_recipients_migrated`, and is driven by [migrateLegacyRoutes] so
   * the grouping rule is unit-tested rather than buried in a method.
   *
   * The marker is separate from the list being empty: an admin who deliberately removes every
   * recipient must not have the old ones resurrected on the next read.
   */
  getAlertRecipients(): AlertRecipient[] {
    if (!this.getRaw('alert_recipients_migrated')) this.migrateAlertRecipients();
    const saved = this.getJson<{ list?: unknown[] }>('alert_recipients', {});
    const list = Array.isArray(saved.list) ? saved.list : [];
    const out: AlertRecipient[] = [];
    // One row per address. Repairing a stored number on read (normalisePhone's trunk 0) can make it
    // equal to one already listed, and two rows for one number would send everything twice.
    const seen = new Set<string>();
    for (const raw of list) {
      if (!raw || typeof raw !== 'object') continue;
      const r = raw as Partial<AlertRecipient>;
      if (typeof r.id !== 'string' || !r.id) continue;
      if (!isRecipientKind(r.kind)) continue;
      const address = canonicalAddress(r.kind, typeof r.address === 'string' ? r.address : '');
      if (!address || seen.has(`${r.kind}:${address}`)) continue;
      seen.add(`${r.kind}:${address}`);
      const base: AlertRecipient = {
        id: r.id.slice(0, 40),
        kind: r.kind,
        address,
        label: '',
        alerts: [],
        // An older row written before this field existed behaves as it did then: names included.
        includeNames: r.includeNames !== false,
      };
      out.push(sanitizeRecipient({ label: r.label, alerts: r.alerts, includeNames: base.includeNames }, base));
    }
    return out;
  }

  private writeAlertRecipients(list: AlertRecipient[]): void {
    this.setRaw('alert_recipients', JSON.stringify({ list: list.slice(0, MAX_ALERT_RECIPIENTS) }));
  }

  /** Carry a pre-recipient-list install's addresses across. Runs once; see [getAlertRecipients]. */
  private migrateAlertRecipients(): void {
    const legacy = this.getJson<Partial<Record<string, Partial<LegacyAlertRoute>>>>('alert_routes', {});
    const { routes, recipients } = migrateLegacyRoutes(legacy);
    // Rewrite the routes blob in the new (relay-only) shape, keeping each alert's own `os` value.
    this.setRaw('alert_routes', JSON.stringify(routes));
    this.writeAlertRecipients(recipients.map((r) => ({ ...r, id: rid('rcp') })));
    this.setRaw('alert_recipients_migrated', new Date().toISOString());
  }

  /** Add one. Returns null when the address is already on the list — the same inbox or number
   *  subscribed twice would simply double every message it gets. */
  addAlertRecipient(draft: Omit<AlertRecipient, 'id'>): AlertRecipient | null {
    const list = this.getAlertRecipients();
    if (list.length >= MAX_ALERT_RECIPIENTS) return null;
    const address = canonicalAddress(draft.kind, draft.address);
    if (!address || !addressLooksValid(draft.kind, address)) return null;
    if (list.some((r) => r.kind === draft.kind && r.address === address)) return null;
    const row = sanitizeRecipient(
      { label: draft.label, alerts: draft.alerts, includeNames: draft.includeNames },
      { id: rid('rcp'), kind: draft.kind, address, label: '', alerts: [], includeNames: draft.includeNames },
    );
    this.writeAlertRecipients([...list, row]);
    return row;
  }

  updateAlertRecipient(id: string, patch: Partial<AlertRecipient>): AlertRecipient | null {
    const list = this.getAlertRecipients();
    const i = list.findIndex((r) => r.id === id);
    if (i < 0) return null;
    const next = sanitizeRecipient(patch, list[i]);
    // Changing an address onto one already present would create the duplicate `add` refuses.
    if (next.address !== list[i].address && list.some((r, j) => j !== i && r.kind === next.kind && r.address === next.address)) {
      return null;
    }
    const copy = [...list];
    copy[i] = next;
    this.writeAlertRecipients(copy);
    return next;
  }

  removeAlertRecipient(id: string): boolean {
    const list = this.getAlertRecipients();
    const next = list.filter((r) => r.id !== id);
    if (next.length === list.length) return false;
    this.writeAlertRecipients(next);
    // Their delivery record goes with them — it is about a row that no longer exists.
    const outcomes = this.getWhatsAppOutcomes();
    if (outcomes[id]) {
      delete outcomes[id];
      this.setRaw('whatsapp_outcomes', JSON.stringify(outcomes));
    }
    return true;
  }

  /** How hard we are allowed to lean on the masjid's WhatsApp number. See alerts.ts. */
  getWhatsAppPacing(): WhatsAppPacing {
    const s = this.getJson<Partial<WhatsAppPacing>>('whatsapp_pacing', {});
    return sanitizePacing(s, { ...DEFAULT_PACING });
  }

  setWhatsAppPacing(patch: Partial<WhatsAppPacing>): WhatsAppPacing {
    const next = sanitizePacing(patch, this.getWhatsAppPacing());
    this.setRaw('whatsapp_pacing', JSON.stringify(next));
    return next;
  }

  /**
   * The pacing ledger — every WhatsApp handover in the last day.
   *
   * PERSISTED, deliberately. The first version of the gate kept this in memory and argued that a
   * restart letting one extra message through was the right direction to fail. That holds for a
   * burst gap measured in minutes; it does not hold for a DAILY cap, which an in-memory ledger
   * resets on every deploy — and on the dev channel that is several times an afternoon, so the
   * limit the admin set would have been close to fiction.
   */
  getWhatsAppLedger(): WhatsAppLedger {
    const s = this.getJson<{ sends?: unknown; perAlert?: unknown }>('whatsapp_ledger', {});
    const sends = Array.isArray(s.sends) ? s.sends.filter((n): n is number => typeof n === 'number' && n > 0) : [];
    const perAlert: WhatsAppLedger['perAlert'] = {};
    if (s.perAlert && typeof s.perAlert === 'object') {
      for (const [k, v] of Object.entries(s.perAlert as Record<string, unknown>)) {
        if (!isAlertId(k) || !v || typeof v !== 'object') continue;
        const e = v as { lastSentAt?: unknown; suppressed?: unknown };
        perAlert[k] = {
          lastSentAt: Math.max(0, Math.trunc(Number(e.lastSentAt) || 0)),
          suppressed: Math.max(0, Math.trunc(Number(e.suppressed) || 0)),
        };
      }
    }
    return pruneLedger({ sends, perAlert }, Date.now());
  }

  /** Kiosks a "kiosk offline" alert went out for. Kept, so a restart neither repeats it nor loses the
   *  "back online" that should follow. */
  getKiosksToldOffline(): Set<string> {
    const { list } = this.getJson<{ list?: unknown }>('kiosks_told_offline', {});
    return new Set(Array.isArray(list) ? list.filter((x): x is string => typeof x === 'string') : []);
  }

  setKiosksToldOffline(ids: Set<string>): void {
    this.setRaw('kiosks_told_offline', JSON.stringify({ list: [...ids] }));
  }

  setWhatsAppLedger(ledger: WhatsAppLedger): void {
    this.setRaw('whatsapp_ledger', JSON.stringify(pruneLedger(ledger, Date.now())));
  }

  /**
   * The last thing that happened to a WhatsApp message for each alert.
   *
   * WHY THIS IS PERSISTED. Before OpenMasjidOS 0.51.1 there was no way to learn the fate of a
   * message: we were told `queued: true` and that was the end of it, so an admin whose alerts
   * silently stopped arriving had nothing to look at and no reason to suspect the platform rather
   * than us. Now the platform can tell us, and the only useful place to put that answer is in front
   * of the admin on the screen where they turned the channel on.
   *
   * Kept in the kv table rather than its own: it is one small record per recipient, overwritten each
   * time, and nothing reads it but the settings screen.
   *
   * KEYED BY RECIPIENT, not by alert (0.12.0-dev.10). It used to be one record per alert id, which
   * was unambiguous only while an alert had exactly one destination. With a recipient list, "the
   * last WhatsApp for this alert" could mean any of five rows, and the one thing an admin actually
   * wants to know is whether the message to THIS number arrived. The alert id rides along in the
   * record so the row can still say what the message was about.
   *
   * NO MESSAGE TEXT AND NO PHONE NUMBER is stored here — a state, a platform-authored reason, and a
   * timestamp. The number already lives in the recipient row; the text is not ours to keep.
   */
  getWhatsAppOutcomes(): Record<string, WhatsAppSendRecord> {
    const saved = this.getJson<Record<string, Partial<WhatsAppSendRecord>>>('whatsapp_outcomes', {});
    const out: Record<string, WhatsAppSendRecord> = {};
    for (const [key, r] of Object.entries(saved ?? {})) {
      if (!key || key.length > 40 || !r || typeof r !== 'object') continue;
      const state = r.state;
      if (state !== 'queued' && state !== 'sent' && state !== 'failed' && state !== 'expired' && state !== 'refused') continue;
      out[key] = {
        state,
        at: Number(r.at) || 0,
        messageId: typeof r.messageId === 'string' ? r.messageId.slice(0, 128) : '',
        reason: typeof r.reason === 'string' ? r.reason.slice(0, 200) : '',
        suppressed: Math.max(0, Math.trunc(Number(r.suppressed) || 0)),
        alertId: typeof r.alertId === 'string' && isAlertId(r.alertId) ? r.alertId : '',
        suspect: r.suspect === true,
      };
    }
    return out;
  }

  /**
   * Suspect windows the admin has already dealt with.
   *
   * ONLY THE DISMISSALS ARE OURS NOW. The first version of this hoarded the windows themselves,
   * because the platform reported one only while the outage was open and forgot it the instant an
   * admin re-linked — so the evidence vanished exactly when someone went looking. We reported that
   * and OpenMasjidOS 0.51.1-dev.13 fixed it: windows are retained for seven days after recovery. The
   * platform is the source of truth again, and all this app needs to remember is which ones a human
   * has ticked off, because that is a fact about our UI that the platform has no idea about.
   *
   * Keyed by `from`, which identifies an incident. Pruned at 30 days — comfortably past the
   * platform's 7-day retention, so a dismissal can never expire before the thing it dismissed and
   * resurrect a banner someone already dealt with.
   */
  getDismissedSuspectWindows(): number[] {
    const saved = this.getJson<{ list?: unknown[] }>('whatsapp_suspect_dismissed', {});
    const list = Array.isArray(saved.list) ? saved.list : [];
    const cutoff = Date.now() - 30 * 24 * 60 * 60_000;
    return list
      .map((v) => Math.trunc(Number(v) || 0))
      .filter((v) => v > cutoff)
      .slice(0, 100);
  }

  dismissSuspectWindow(from: number): boolean {
    const list = this.getDismissedSuspectWindows();
    if (list.includes(from)) return false;
    this.setRaw('whatsapp_suspect_dismissed', JSON.stringify({ list: [from, ...list].slice(0, 100) }));
    return true;
  }

  /**
   * Flag delivery records the platform named by message id.
   *
   * PREFERRED OVER MATCHING BY TIMESTAMP. The platform now hands back the actual ids of our
   * messages that fell in a window, so there is no need to reason about whether a record's single
   * timestamp lands inside an interval — a comparison that is ambiguous for anything queued on one
   * side of the boundary and sent on the other. Exact is better than close.
   */
  markWhatsAppSuspectByIds(ids: string[]): number {
    if (ids.length === 0) return 0;
    const wanted = new Set(ids);
    const all = this.getWhatsAppOutcomes();
    let n = 0;
    for (const [key, rec] of Object.entries(all)) {
      if (rec.suspect || !rec.messageId || !wanted.has(rec.messageId)) continue;
      all[key] = { ...rec, suspect: true };
      n += 1;
    }
    if (n > 0) this.setRaw('whatsapp_outcomes', JSON.stringify(all));
    return n;
  }

  /**
   * Flag by time window — the fallback for a platform too old to send ids, and for a window whose
   * id list was truncated at the platform's 500 cap.
   *
   * Only records we were told reached WhatsApp: a `refused` was never handed over and was honestly
   * reported at the time, so it is not in doubt and flagging it would send someone to re-check a
   * known failure.
   *
   * A CAVEAT WORTH KNOWING: we keep only the LAST outcome per recipient, so this can flag at most
   * one message per recipient even when the platform counted nine. The window itself is the
   * reliable artefact; these flags are a convenience on top of it.
   */
  markWhatsAppSuspect(from: number, to: number): number {
    const all = this.getWhatsAppOutcomes();
    let n = 0;
    for (const [key, rec] of Object.entries(all)) {
      if (rec.suspect) continue;
      if (rec.at < from || rec.at > to) continue;
      // `sent` ONLY — not `queued`, which this used to include and which was wrong twice over.
      //
      // The claim being doubted is "reported SENT but may never have arrived". A record still
      // reading `queued` was never claimed delivered, so there is nothing about it to disbelieve.
      // Worse, it is exactly the false positive the platform warned about: a message queued DURING
      // an outage is held, released when the admin re-links, and delivered perfectly well — its
      // record carries the queue-time timestamp, lands inside the window, and would be flagged for
      // a delivery that succeeded. `refused` is excluded for the opposite reason: it never reached
      // WhatsApp at all and was reported honestly at the time.
      if (rec.state !== 'sent') continue;
      all[key] = { ...rec, suspect: true };
      n += 1;
    }
    if (n > 0) this.setRaw('whatsapp_outcomes', JSON.stringify(all));
    return n;
  }

  /** `key` is a RECIPIENT id. */
  setWhatsAppOutcome(key: string, rec: WhatsAppSendRecord): void {
    const all = this.getWhatsAppOutcomes();
    all[key] = {
      state: rec.state,
      at: rec.at || Date.now(),
      messageId: (rec.messageId || '').slice(0, 128),
      reason: (rec.reason || '').slice(0, 200),
      suppressed: Math.max(0, Math.trunc(rec.suppressed || 0)),
      alertId: rec.alertId || '',
      // A NEW message to this recipient is not in doubt just because an older one was, so this is
      // taken from the incoming record (normally absent = false) rather than carried over.
      suspect: rec.suspect === true,
    };
    this.setRaw('whatsapp_outcomes', JSON.stringify(all));
  }

  /** The emailed donation-receipt template (admin-editable). Off by default. */
  getEmailReceipt(): EmailReceipt {
    const s = this.getJson<Partial<EmailReceipt>>('email_receipt', {});
    return {
      enabled: s.enabled ?? EMAIL_RECEIPT_DEFAULT.enabled,
      subject: s.subject ?? EMAIL_RECEIPT_DEFAULT.subject,
      heading: s.heading ?? EMAIL_RECEIPT_DEFAULT.heading,
      body: s.body ?? EMAIL_RECEIPT_DEFAULT.body,
      accent: s.accent ?? EMAIL_RECEIPT_DEFAULT.accent,
    };
  }
  setEmailReceipt(patch: Partial<EmailReceipt>): EmailReceipt {
    const merged = { ...this.getEmailReceipt(), ...clean(patch) };
    merged.enabled = !!merged.enabled;
    merged.subject = String(merged.subject ?? '').slice(0, 200);
    merged.heading = String(merged.heading ?? '').slice(0, 200);
    merged.body = String(merged.body ?? '').slice(0, 4000);
    const a = String(merged.accent ?? '').trim();
    merged.accent = /^#[0-9a-fA-F]{3,8}$/.test(a) ? a : '';
    this.setRaw('email_receipt', JSON.stringify(merged));
    return merged;
  }

  // ── Kiosk config version (kiosks refetch config when this bumps) ────────────
  getConfigVersion(): number {
    return Number(this.getRaw('config_version') ?? '0') || 0;
  }
  bumpConfigVersion(): number {
    const v = this.getConfigVersion() + 1;
    this.setRaw('config_version', String(v));
    return v;
  }

  /** The kiosk exit-PIN hash (scrypt string; '' if unset). Verified offline on the tablet. */
  getPinHash(): string {
    return this.getRaw('kiosk_pin') ?? '';
  }
  setPinHash(hash: string): void {
    this.setRaw('kiosk_pin', hash);
    this.bumpConfigVersion();
  }

  /** Whether the admin has opted in to REMOTE adoption (a tablet at another site pairing over the
   *  OS Cloudflare tunnel). OFF by default — remote pairing is refused until this is turned on AND
   *  the platform actually exposes us. Doesn't affect LAN pairing. */
  getRemoteAdoption(): boolean {
    return this.getRaw('remote_adoption') === '1';
  }
  setRemoteAdoption(on: boolean): void {
    this.setRaw('remote_adoption', on ? '1' : '0');
  }

  /** Whether an admin may open a kiosk's screen from Admin → Devices. ON unless switched off: it still
   *  needs the Accessibility permission, which someone turns on at the tablet itself. */
  getRemoteScreen(): boolean {
    return this.getRaw('remote_screen') !== '0';
  }
  setRemoteScreen(on: boolean): void {
    this.setRaw('remote_screen', on ? '1' : '0');
  }

  /** Whether that also reaches Android's settings and every other app. OFF unless switched on: it is as
   *  good as standing at an unlocked tablet. */
  getRemoteFull(): boolean {
    return this.getRaw('remote_full') === '1';
  }
  setRemoteFull(on: boolean): void {
    this.setRaw('remote_full', on ? '1' : '0');
  }

  /** GIVING_DEFAULTS in the CURRENT currency's scale — the only form in which anything reads them. For
   *  a 2-decimal currency this is GIVING_DEFAULTS exactly. */
  private givingDefaults(): GivingConfig {
    const delta = currencyDecimals(this.getCurrency()) - DEFAULTS_DECIMALS;
    if (delta === 0) return GIVING_DEFAULTS;
    return {
      ...GIVING_DEFAULTS,
      presetsMinor: GIVING_DEFAULTS.presetsMinor.map((n) => rescaleMinor(n, delta)),
      customMinMinor: rescaleMinor(GIVING_DEFAULTS.customMinMinor, delta),
      customMaxMinor: rescaleMinor(GIVING_DEFAULTS.customMaxMinor, delta),
      largeAmountThresholdMinor: rescaleMinor(GIVING_DEFAULTS.largeAmountThresholdMinor, delta),
      celebrateThresholdMinor: rescaleMinor(GIVING_DEFAULTS.celebrateThresholdMinor, delta),
    };
  }

  /** CAMPAIGN_DEFAULTS in the current currency's scale, for the same reason. */
  private campaignDefaults(): typeof CAMPAIGN_DEFAULTS {
    const g = this.givingDefaults();
    return { ...CAMPAIGN_DEFAULTS, presetsMinor: [...g.presetsMinor], customMinMinor: g.customMinMinor, customMaxMinor: g.customMaxMinor };
  }

  getGiving(): GivingConfig {
    return this.getJson<GivingConfig>('giving', this.givingDefaults());
  }
  setGiving(patch: Partial<GivingConfig>): GivingConfig {
    const cur = this.getGiving();
    const merged: GivingConfig = { ...cur, ...clean(patch as Record<string, unknown>) } as GivingConfig;
    // Sanitize: at most 6 positive integer presets; sane custom bounds; known policies.
    merged.presetsMinor = (Array.isArray(merged.presetsMinor) ? merged.presetsMinor : [])
      .map((n) => Math.round(Number(n)))
      .filter((n) => Number.isFinite(n) && n > 0)
      .slice(0, 6);
    merged.customMinMinor = Math.max(1, Math.round(Number(merged.customMinMinor) || this.givingDefaults().customMinMinor));
    merged.customMaxMinor = Math.max(merged.customMinMinor, Math.round(Number(merged.customMaxMinor) || this.givingDefaults().customMaxMinor));
    const pol = (v: unknown): 'off' | 'optional' | 'required' => (v === 'off' || v === 'required' ? v : 'optional');
    merged.namePolicy = pol(merged.namePolicy);
    merged.emailPolicy = pol(merged.emailPolicy);
    merged.allowCustom = merged.allowCustom !== false;
    merged.monthlyEnabled = merged.monthlyEnabled !== false;
    merged.manualEntryEnabled = merged.manualEntryEnabled === true;
    merged.thankYouMessage = String(merged.thankYouMessage ?? GIVING_DEFAULTS.thankYouMessage).slice(0, 500);
    merged.maxBrightness = merged.maxBrightness !== false; // default ON — a wall kiosk wants max brightness
    merged.footerText = String(merged.footerText ?? GIVING_DEFAULTS.footerText).slice(0, 80);
    merged.tabSize = (['small', 'medium', 'large', 'xlarge'] as const).includes(merged.tabSize) ? merged.tabSize : 'medium';
    merged.largeAmountThresholdMinor = Math.max(0, Math.round(Number(merged.largeAmountThresholdMinor) || 0));
    merged.largeAmountNote = String(merged.largeAmountNote ?? '').slice(0, 600);
    {
      const s = String(merged.largeAmountImage ?? '').trim().slice(0, 500);
      merged.largeAmountImage = /^\/uploads\/[A-Za-z0-9._-]+$/.test(s) || /^https?:\/\/[^"'\\\s]+$/i.test(s) ? s : '';
    }
    merged.celebrateEnabled = merged.celebrateEnabled === true;
    merged.celebrateThresholdMinor = Math.max(0, Math.round(Number(merged.celebrateThresholdMinor) || 0));
    this.setRaw('giving', JSON.stringify(merged));
    this.bumpConfigVersion();
    return merged;
  }

  // (There used to be an `isAllowedAmount(amountMinor)` here, checking the amount against the
  // single global giving config. Campaigns replaced it: every appeal carries its own presets and
  // bounds, so the guard that actually runs is `isAllowedAmountForCampaign` below, and the payment
  // route has only ever called that one. Removed 2026-08-17 — a second, laxer amount guard sitting
  // next to the real one is worth deleting rather than leaving for someone to reach for.)

  // ── Campaigns (giving appeals, shown as kiosk tabs) ─────────────────────────
  private rowToCampaign(r: Record<string, unknown>): Campaign {
    let presets: number[] = [];
    try {
      const arr = JSON.parse(String(r.presets_minor ?? '[]'));
      if (Array.isArray(arr)) presets = arr.map((n) => Number(n)).filter((n) => Number.isFinite(n) && n > 0);
    } catch {
      /* keep [] */
    }
    let deviceIds: string[] = [];
    try {
      const arr = JSON.parse(String(r.device_ids ?? '[]'));
      if (Array.isArray(arr)) deviceIds = arr.map((s) => String(s)).filter((s) => s.length > 0);
    } catch {
      /* keep [] */
    }
    return {
      id: String(r.id),
      title: String(r.title),
      type: (['donation', 'zakat', 'tuition'] as const).includes(String(r.type) as CampaignType) ? (String(r.type) as CampaignType) : 'donation',
      description: String(r.description),
      primaryColor: String(r.primary_color ?? ''),
      accentColor: String(r.accent_color),
      backgroundImage: String(r.background_image),
      coverImage: String(r.cover_image),
      logo: String(r.logo),
      presetsMinor: presets,
      allowCustom: !!r.allow_custom,
      customMinMinor: Number(r.custom_min_minor),
      customMaxMinor: Number(r.custom_max_minor),
      monthlyEnabled: !!r.monthly_enabled,
      coverFees: !!r.cover_fees,
      forceCoverFees: !!r.force_cover_fees,
      donorInfoThresholdMinor: Number(r.donor_info_threshold_minor),
      thankYouMessage: String(r.thank_you_message),
      theme: String(r.theme || 'auto'),
      deviceIds,
      stripeAccountId: String(r.stripe_account_id),
      live: !!r.live,
      isMain: !!r.is_main,
      sortOrder: Number(r.sort_order),
      createdAt: String(r.created_at),
    };
  }

  /** Clamp/normalize campaign fields (server-authoritative — never trust the client). */
  private sanitizeCampaign(c: Campaign, currency = this.getCurrency()): Campaign {
    const hex = (v: string): string => (/^#[0-9a-fA-F]{6}$/.test(v) ? v.toLowerCase() : '');
    const img = (v: string): string => {
      const s = String(v ?? '').trim().slice(0, 500);
      if (!s) return '';
      if (/^\/uploads\/[A-Za-z0-9._-]+$/.test(s)) return s; // our own uploaded file
      if (/^https?:\/\/[^"'\\\s]+$/i.test(s)) return s; // external URL (no quotes/space)
      return '';
    };
    // Every amount lands on one Stripe can charge (minorStep): whole shillings and krónur, a last 0 for
    // the dinars. A preset is rounded to the nearest; the custom bounds move inward-safe (min up).
    const step = minorStep(currency);
    const onStep = (n: number) => Math.max(step, Math.round(n / step) * step);
    const presets = Array.from(
      new Set(
        (Array.isArray(c.presetsMinor) ? c.presetsMinor : [])
          .map((n) => Math.round(Number(n)))
          .filter((n) => Number.isFinite(n) && n > 0)
          .map(onStep),
      ),
    ).slice(0, 6);
    const min = Math.max(step, Math.ceil(Math.max(1, Math.round(Number(c.customMinMinor) || this.givingDefaults().customMinMinor)) / step) * step);
    const max = Math.max(min, Math.floor(Math.round(Number(c.customMaxMinor) || this.givingDefaults().customMaxMinor) / step) * step);
    // Device targeting: unique non-empty strings (which kiosks show this campaign; [] = all). Capped.
    const deviceIds = Array.from(new Set((Array.isArray(c.deviceIds) ? c.deviceIds : []).map((s) => String(s).trim()).filter((s) => s.length > 0 && s.length <= 60))).slice(0, 200);
    // The campaign TYPE is the single source of truth for the fee rule (so a hand-crafted API body
    // can't create a non-enforcing Zakat campaign): Zakat always forces the fee (offering implied);
    // Donation never forces (coverFees stays the admin's optional offer); Tuition leaves it to the
    // admin's require toggle (offered iff required). Mirrors OpenMasjidDonations' deriveFees.
    const type: CampaignType = (['donation', 'zakat', 'tuition'] as const).includes(c.type as CampaignType) ? (c.type as CampaignType) : 'donation';
    let coverFees: boolean;
    let forceCoverFees: boolean;
    if (type === 'zakat') {
      forceCoverFees = true;
      coverFees = true;
    } else if (type === 'tuition') {
      forceCoverFees = c.forceCoverFees === true;
      coverFees = forceCoverFees;
    } else {
      forceCoverFees = false;
      coverFees = c.coverFees === true;
    }
    return {
      ...c,
      title: String(c.title ?? '').trim().slice(0, 120) || 'Donations',
      type,
      description: String(c.description ?? '').slice(0, 1000),
      primaryColor: hex(String(c.primaryColor ?? '')),
      accentColor: hex(String(c.accentColor ?? '')),
      backgroundImage: img(String(c.backgroundImage ?? '')),
      coverImage: img(String(c.coverImage ?? '')),
      logo: img(String(c.logo ?? '')),
      presetsMinor: presets,
      allowCustom: c.allowCustom !== false,
      customMinMinor: min,
      customMaxMinor: max,
      monthlyEnabled: c.monthlyEnabled !== false,
      coverFees,
      forceCoverFees,
      donorInfoThresholdMinor: Math.max(0, Math.round(Number(c.donorInfoThresholdMinor) || 0)),
      thankYouMessage: String(c.thankYouMessage ?? '').slice(0, 500),
      theme: (['auto', 'light', 'dark'] as const).includes(c.theme as 'auto' | 'light' | 'dark') ? c.theme : 'auto',
      deviceIds,
      stripeAccountId: String(c.stripeAccountId ?? '').trim().slice(0, 120),
      live: c.live !== false,
    };
  }

  private writeCampaign(c: Campaign): void {
    this.db
      .prepare(
        `INSERT INTO campaigns (id, title, type, description, primary_color, accent_color, background_image, cover_image, logo,
           presets_minor, allow_custom, custom_min_minor, custom_max_minor, monthly_enabled, cover_fees,
           force_cover_fees, donor_info_threshold_minor, thank_you_message, theme, device_ids, stripe_account_id, live, is_main, sort_order, created_at)
         VALUES (@id, @title, @type, @description, @primaryColor, @accentColor, @backgroundImage, @coverImage, @logo,
           @presetsJson, @allowCustom, @customMinMinor, @customMaxMinor, @monthlyEnabled, @coverFees,
           @forceCoverFees, @donorInfoThresholdMinor, @thankYouMessage, @theme, @deviceIdsJson, @stripeAccountId, @live, @isMain, @sortOrder, @createdAt)
         ON CONFLICT(id) DO UPDATE SET title=excluded.title, type=excluded.type, description=excluded.description,
           primary_color=excluded.primary_color,
           accent_color=excluded.accent_color, background_image=excluded.background_image,
           cover_image=excluded.cover_image, logo=excluded.logo, presets_minor=excluded.presets_minor,
           allow_custom=excluded.allow_custom, custom_min_minor=excluded.custom_min_minor,
           custom_max_minor=excluded.custom_max_minor, monthly_enabled=excluded.monthly_enabled,
           cover_fees=excluded.cover_fees, force_cover_fees=excluded.force_cover_fees,
           donor_info_threshold_minor=excluded.donor_info_threshold_minor,
           thank_you_message=excluded.thank_you_message,
           theme=excluded.theme, device_ids=excluded.device_ids, stripe_account_id=excluded.stripe_account_id, live=excluded.live,
           is_main=excluded.is_main, sort_order=excluded.sort_order`,
      )
      .run({
        id: c.id,
        title: c.title,
        type: c.type,
        description: c.description,
        primaryColor: c.primaryColor,
        accentColor: c.accentColor,
        backgroundImage: c.backgroundImage,
        coverImage: c.coverImage,
        logo: c.logo,
        presetsJson: JSON.stringify(c.presetsMinor),
        allowCustom: c.allowCustom ? 1 : 0,
        customMinMinor: c.customMinMinor,
        customMaxMinor: c.customMaxMinor,
        monthlyEnabled: c.monthlyEnabled ? 1 : 0,
        coverFees: c.coverFees ? 1 : 0,
        forceCoverFees: c.forceCoverFees ? 1 : 0,
        donorInfoThresholdMinor: c.donorInfoThresholdMinor,
        thankYouMessage: c.thankYouMessage,
        theme: c.theme,
        deviceIdsJson: JSON.stringify(c.deviceIds ?? []),
        stripeAccountId: c.stripeAccountId,
        live: c.live ? 1 : 0,
        isMain: c.isMain ? 1 : 0,
        sortOrder: c.sortOrder,
        createdAt: c.createdAt,
      });
  }

  /** The appeals the kiosks and payments go by, MAIN first: Kiosk's own, or Donations' (and then our
   *  tuition appeals too, which Donations never sends). */
  listCampaigns(): Campaign[] {
    return this.getAppealsSource() === 'donations' ? this.sharedCampaigns() : this.ownCampaigns();
  }

  getCampaign(id: string): Campaign | null {
    return this.listCampaigns().find((c) => c.id === id) ?? null;
  }

  getMainCampaign(): Campaign | null {
    return this.listCampaigns().find((c) => c.isMain) ?? null;
  }

  // ── Appeals from OpenMasjid Donations (shared-appeals.ts) ───────────────────
  getAppealsSource(): 'local' | 'donations' {
    return this.getRaw('appeals_source') === 'donations' ? 'donations' : 'local';
  }
  setAppealsSource(source: 'local' | 'donations'): void {
    this.setRaw('appeals_source', source);
    this.bumpConfigVersion();
  }

  /** The Stripe account the card reader uses, as last resolved ('local' = keys typed in here). A shared
   *  appeal is held back while Donations pays it into another one. */
  setPrimaryAccount(id: string): void {
    if (id === this.getRaw('primary_account')) return;
    this.setRaw('primary_account', id);
    if (this.getAppealsSource() === 'donations') this.bumpConfigVersion();
  }

  private sharedRows(): { id: string; state: string; appeal: SharedAppeal; own: Partial<TabletOnly> & { accountFor?: string }; images: Record<string, string> }[] {
    return (this.db.prepare('SELECT * FROM shared_appeals ORDER BY sort_order ASC').all() as Record<string, string>[]).map((r) => ({
      id: r.id,
      state: r.state,
      appeal: JSON.parse(r.appeal),
      own: JSON.parse(r.own),
      images: JSON.parse(r.images),
    }));
  }
  private writeOwn(id: string, own: object): void {
    this.db.prepare('UPDATE shared_appeals SET own = ? WHERE id = ?').run(JSON.stringify(own), id);
  }

  /** A shared appeal as every other part of the app knows one. */
  private rowToShared(r: ReturnType<Store['sharedRows']>[number], sortOrder: number): Campaign {
    const { accountFor, ...own } = r.own;
    const { giving, thankYou, account, images } = r.appeal;
    const theirs = {
      thankYouMessage: [thankYou.heading, thankYou.message].map((s) => s.trim()).filter(Boolean).join('\n').slice(0, 500),
      backgroundImage: r.images[images.background] ?? '',
      logo: r.images[images.logo] ?? '',
    };
    const c = this.sanitizeCampaign({
      ...this.campaignDefaults(),
      id: r.id,
      title: r.appeal.title,
      type: r.appeal.type,
      description: r.appeal.description,
      presetsMinor: giving.presetAmountsMinor,
      allowCustom: giving.allowCustom,
      customMinMinor: giving.minAmountMinor,
      customMaxMinor: giving.maxAmountMinor, // 0 = no maximum there, and becomes our own limit
      monthlyEnabled: r.appeal.allowMonthly,
      coverFees: giving.coverFees,
      ...own,
      isMain: false,
      sortOrder,
      createdAt: '',
    });
    const payable = c.presetsMinor.length > 0 || c.allowCustom;
    // 'default' is Donations' ordinary account, which is ours too as far as either app can say.
    const accountOk =
      account.source === 'default' ||
      (account.source === 'vault' && account.vaultId !== '' && account.vaultId === (c.stripeAccountId || this.getRaw('primary_account'))) ||
      accountFor === accountKey(account);
    const hold = r.state !== 'live' ? 'hidden' : !accountOk ? 'account' : !payable ? 'amounts' : '';
    return {
      ...c,
      thankYouMessage: c.thankYouMessage || theirs.thankYouMessage,
      backgroundImage: c.backgroundImage || theirs.backgroundImage,
      logo: c.logo || theirs.logo,
      live: hold === '',
      shared: { appealId: r.appeal.id, hold, own: { thankYouMessage: c.thankYouMessage, backgroundImage: c.backgroundImage, logo: c.logo }, theirs },
    };
  }

  /** How Donations' appeals would look here, before anything is switched on. */
  previewShared(list: AppealList): Campaign[] {
    const known = new Map(this.sharedRows().map((r) => [r.id, r]));
    return list.live.map((appeal, i) => {
      const id = `don_${appeal.id}`;
      return this.rowToShared({ id, state: 'live', appeal, own: known.get(id)?.own ?? {}, images: known.get(id)?.images ?? {} }, i);
    });
  }

  private sharedCampaigns(): Campaign[] {
    const own = this.ownCampaigns();
    const list = [
      ...this.sharedRows().filter((r) => r.state !== 'gone').map((r, i) => this.rowToShared(r, i)),
      // The main appeal of our own list shows everywhere, hidden or not, and still does.
      ...own.filter((c) => c.type === 'tuition').map((c) => (c.isMain ? { ...c, isMain: false, live: true, deviceIds: [] } : c)),
    ];
    const chosen = this.getRaw('shared_main');
    const shown = list.filter((c) => c.live && c.shared);
    // With the chosen one gone the next takes over, first one meant for every kiosk. Then our own main.
    const main =
      list.find((c) => c.id === chosen && c.live) ?? shown.find((c) => !c.deviceIds.length) ?? shown[0] ?? own.find((c) => c.isMain);
    return main ? [{ ...main, isMain: true }, ...list.filter((c) => c.id !== main.id)] : list;
  }

  /** The main appeal an admin chose, when it can't be shown any more: its name, for asking them again. */
  lostMainTitle(): string {
    const id = this.getRaw('shared_main');
    if (!id || this.getAppealsSource() !== 'donations' || this.getMainCampaign()?.id === id) return '';
    return this.sharedRows().find((r) => r.id === id)?.appeal.title ?? this.ownCampaigns().find((c) => c.id === id)?.title ?? 'Your main appeal';
  }

  /** The ids, in Donations, of the appeals the kiosks are showing. */
  sharedInUse(): string[] {
    return this.listCampaigns().flatMap((c) => (c.shared && c.live ? [c.shared.appealId] : []));
  }

  private sync: AppealsSync | null = null;
  getAppealsSync(): AppealsSync {
    return (this.sync ??= this.getJson<AppealsSync>('appeals_sync', NEVER_SYNCED));
  }
  private setAppealsSync(patch: Partial<AppealsSync>): void {
    this.sync = { ...this.getAppealsSync(), ...patch };
    // It is asked every minute; times alone are saved every ten, to spare an SD card.
    const saved = this.getJson<AppealsSync>('appeals_sync', NEVER_SYNCED);
    const untimed = (s: AppealsSync) => JSON.stringify({ ...s, answeredAt: '', updatedAt: '' });
    if (untimed(saved) !== untimed(this.sync) || Date.now() - (Date.parse(saved.answeredAt) || 0) > 600_000) this.setRaw('appeals_sync', JSON.stringify(this.sync));
  }
  appealsNotUpdated(problem: 'silent' | 'old'): void {
    this.setAppealsSync(problem === 'silent' ? { problem } : { problem, answeredAt: new Date().toISOString() });
  }

  /** Take over Donations' list. One in another currency is refused whole: its amounts would be charged as
   *  ours. Returns whether it was taken over. */
  receiveSharedAppeals(list: AppealList): boolean {
    const now = new Date().toISOString();
    const said = { answeredAt: now, theirCurrency: list.currency, theirTestMode: list.testMode };
    if (list.currency !== this.getCurrency()) {
      this.setAppealsSync({ ...said, problem: 'currency' });
      return false;
    }
    const shown = () => JSON.stringify(this.listCampaigns());
    const before = shown();
    this.db.transaction(() => {
      const known = new Map(this.sharedRows().map((r) => [r.id, r]));
      const seen = new Set<string>();
      list.live.forEach((a, i) => {
        seen.add(`don_${a.id}`);
        this.db
          .prepare(
            `INSERT INTO shared_appeals (id, state, appeal, sort_order) VALUES (?, 'live', ?, ?)
             ON CONFLICT(id) DO UPDATE SET state = 'live', appeal = excluded.appeal, sort_order = excluded.sort_order`,
          )
          .run(`don_${a.id}`, JSON.stringify(a), i);
      });
      // A hidden one arrives as a name only, so the rest of what we have is kept for when it is back.
      for (const h of list.hidden) {
        const id = `don_${h.id}`;
        const old = known.get(id);
        seen.add(id);
        if (old) this.db.prepare("UPDATE shared_appeals SET state = 'hidden', appeal = ? WHERE id = ?").run(JSON.stringify({ ...old.appeal, title: h.title }), id);
      }
      if (!list.truncated) for (const id of known.keys()) if (!seen.has(id)) this.db.prepare("UPDATE shared_appeals SET state = 'gone' WHERE id = ?").run(id);
    })();
    this.setAppealsSync({ ...said, problem: '', updatedAt: now });
    if (shown() !== before) this.bumpConfigVersion();
    return true;
  }

  /** Pictures in the list we have no answer about yet, by their address in Donations. */
  sharedImagesMissing(): string[] {
    const missing = this.sharedRows()
      .filter((r) => r.state === 'live')
      .flatMap((r) => [r.appeal.images.background, r.appeal.images.logo].filter((p) => /^\/uploads\/[\w.-]+$/.test(p) && r.images[p] === undefined));
    return [...new Set(missing)];
  }
  setSharedImage(remote: string, local: string): void {
    for (const r of this.sharedRows()) {
      const { background, logo } = r.appeal.images;
      if (background !== remote && logo !== remote) continue;
      const images = { ...r.images, [remote]: local };
      this.db.prepare('UPDATE shared_appeals SET images = ? WHERE id = ?').run(JSON.stringify(images), r.id);
    }
    if (local) this.bumpConfigVersion();
  }

  /** Change what Kiosk keeps for itself about a shared appeal; everything else in `patch` is ignored.
   *  Naming a Stripe account, the reader's own ('') included, is what releases one that is held back. */
  updateSharedAppeal(id: string, patch: Partial<Campaign>): Campaign | null {
    const r = this.sharedRows().find((x) => x.id === id && x.state !== 'gone');
    if (!r) return null;
    const next = this.sanitizeCampaign({ ...this.campaignDefaults(), ...r.own, ...clean(patch as Record<string, unknown>) } as Campaign);
    const accountFor = patch.stripeAccountId === undefined ? r.own.accountFor : accountKey(r.appeal.account);
    this.writeOwn(id, { ...Object.fromEntries(TABLET_ONLY.map((k) => [k, next[k]])), accountFor });
    this.bumpConfigVersion();
    return this.getCampaign(id);
  }

  /** Copy the look, the kiosks, the thank-you and the name-and-email rule of one of our own appeals onto
   *  a shared one. Not its Stripe account: that has to be chosen. */
  copyToShared(ownId: string, sharedId: string): void {
    const c = this.ownCampaigns().find((x) => x.id === ownId);
    if (!c) return;
    const { stripeAccountId: _, ...look } = Object.fromEntries(TABLET_ONLY.map((k) => [k, c[k]])) as TabletOnly;
    void _;
    // A main appeal shows on every kiosk, whatever list it still carries.
    this.updateSharedAppeal(sharedId, { ...look, deviceIds: c.isMain ? [] : c.deviceIds });
  }

  /** Every Stripe account an appeal here has ever been pointed at, whichever list is in use. */
  appealAccountIds(): string[] {
    return [...this.ownCampaigns(), ...this.sharedRows().map((r) => r.own)].flatMap((c) => c.stripeAccountId || []);
  }

  /** Kiosk's own appeals, MAIN first, then by sort order (created_at breaks ties). */
  ownCampaigns(): Campaign[] {
    return (
      this.db.prepare('SELECT * FROM campaigns ORDER BY is_main DESC, sort_order ASC, created_at ASC').all() as Record<string, unknown>[]
    ).map((r) => this.rowToCampaign(r));
  }

  private ownCampaign(id: string): Campaign | null {
    const r = this.db.prepare('SELECT * FROM campaigns WHERE id = ?').get(id) as Record<string, unknown> | undefined;
    return r ? this.rowToCampaign(r) : null;
  }

  /** Ensure exactly one main campaign exists. On first run (no campaigns) seed one from the
   *  global giving defaults so an existing install keeps its single giving screen seamlessly. */
  ensureMainCampaign(): Campaign {
    const existing = this.ownCampaigns().find((c) => c.isMain);
    if (existing) return existing;
    const any = this.db.prepare('SELECT COUNT(*) AS n FROM campaigns').get() as { n: number };
    if (any.n > 0) {
      // Campaigns exist but none is main (shouldn't happen) — promote the first.
      const first = this.ownCampaigns()[0];
      this.db.prepare('UPDATE campaigns SET is_main = 1 WHERE id = ?').run(first.id);
      return this.ownCampaign(first.id)!;
    }
    const g = this.getGiving();
    const seeded: Campaign = this.sanitizeCampaign({
      ...this.campaignDefaults(),
      id: rid('cmp'),
      title: this.getMasjid().name || 'General Fund',
      presetsMinor: g.presetsMinor,
      allowCustom: g.allowCustom,
      customMinMinor: g.customMinMinor,
      customMaxMinor: g.customMaxMinor,
      monthlyEnabled: g.monthlyEnabled,
      thankYouMessage: '',
      isMain: true,
      sortOrder: 0,
      createdAt: new Date().toISOString(),
    });
    this.writeCampaign(seeded);
    this.bumpConfigVersion();
    return seeded;
  }

  createCampaign(input: Partial<Campaign>): Campaign {
    const maxSort = (this.db.prepare('SELECT COALESCE(MAX(sort_order), 0) AS m FROM campaigns').get() as { m: number }).m;
    const c = this.sanitizeCampaign({
      ...this.campaignDefaults(),
      ...clean(input as Record<string, unknown>),
      id: rid('cmp'),
      isMain: false, // only the seed/main-switch sets this
      sortOrder: maxSort + 1,
      createdAt: new Date().toISOString(),
    } as Campaign);
    this.writeCampaign(c);
    this.bumpConfigVersion();
    return c;
  }

  updateCampaign(id: string, patch: Partial<Campaign>): Campaign | null {
    const cur = this.ownCampaign(id);
    if (!cur) return null;
    // id / isMain / sortOrder / createdAt are not editable via a field patch.
    const { id: _i, isMain: _m, sortOrder: _s, createdAt: _c, ...editable } = patch;
    void _i; void _m; void _s; void _c;
    const merged = this.sanitizeCampaign({ ...cur, ...clean(editable as Record<string, unknown>) } as Campaign);
    merged.isMain = cur.isMain; // preserve
    merged.sortOrder = cur.sortOrder;
    merged.createdAt = cur.createdAt;
    this.writeCampaign(merged);
    this.bumpConfigVersion();
    return merged;
  }

  /** Delete a campaign. The main campaign can never be deleted (returns false). */
  deleteCampaign(id: string): boolean {
    const c = this.ownCampaign(id);
    if (!c || c.isMain) return false;
    this.db.prepare('DELETE FROM campaigns WHERE id = ?').run(id);
    this.bumpConfigVersion();
    return true;
  }

  /** Reorder campaigns by the given id order (the main campaign stays first regardless). */
  reorderCampaigns(ids: string[]): void {
    const tx = this.db.transaction((order: string[]) => {
      order.forEach((id, i) => this.db.prepare('UPDATE campaigns SET sort_order = ? WHERE id = ? AND is_main = 0').run(i + 1, id));
    });
    tx(ids);
    this.bumpConfigVersion();
  }

  /** Make `id` the main campaign (the always-shown first tab). The previous main becomes a normal
   *  live campaign. */
  setMainCampaign(id: string): boolean {
    if (this.getAppealsSource() === 'donations') {
      if (!this.getCampaign(id)?.live) return false;
      this.setRaw('shared_main', id);
      this.bumpConfigVersion();
      return true;
    }
    if (!this.ownCampaign(id)) return false;
    const tx = this.db.transaction(() => {
      this.db.prepare('UPDATE campaigns SET is_main = 0').run();
      this.db.prepare('UPDATE campaigns SET is_main = 1, live = 1 WHERE id = ?').run(id);
    });
    tx();
    this.bumpConfigVersion();
    return true;
  }

  /** Server-side amount guard for a specific campaign (never trust the tablet): an allowed amount
   *  is one of the campaign's presets, or — when custom is enabled — within its [min,max]. */
  isAllowedAmountForCampaign(c: Campaign, amountMinor: number): boolean {
    if (!Number.isInteger(amountMinor) || amountMinor <= 0) return false;
    if (amountMinor % minorStep(this.getCurrency()) !== 0) return false; // e.g. 5.125 KWD, USh 100.50
    if (c.presetsMinor.includes(amountMinor)) return true;
    return c.allowCustom && amountMinor >= c.customMinMinor && amountMinor <= c.customMaxMinor;
  }

  /** Whether a gift this size needs the donor's name and email: at or above the campaign's threshold,
   *  on the amount the donor chose (before any card fee). The tablet applies the same rule. */
  requiresDonorInfo(c: Campaign, amountMinor: number): boolean {
    return c.donorInfoThresholdMinor > 0 && amountMinor >= c.donorInfoThresholdMinor;
  }

  /** Remember which Stripe account a PaymentIntent was created on, so /complete verifies it with
   *  the SAME account's key (campaigns can settle to different accounts). If lost (e.g. a restart
   *  between create and complete), the caller falls back to primary.
   *
   *  THE PRUNE USED TO DROP EVERYTHING AFTER 7 DAYS, and its reasoning — "a PI is completed within
   *  seconds, so 7 days is generous" — was right about the only reader it had at the time. Then
   *  refunds shipped, and `/api/admin/donations/:id/refund` reads the same table to pick the key to
   *  refund WITH. A refund happens days or weeks later, which is precisely when the row was gone:
   *  the lookup fell back to the primary account, Stripe correctly answered "no such
   *  payment_intent" for a PI that lives on a campaign's own account, and the admin got a 502 they
   *  could never get past. A donor asking for their money back a month later is the ordinary case,
   *  not the edge one.
   *
   *  So a row is now kept for as long as its donation exists, and only ABANDONED attempts — PIs
   *  that never became a donation, a tuition payment or a plan's first payment — are pruned. Those
   *  are the ones that would otherwise accumulate, and nothing can ever need their account again. */
  rememberPiAccount(pi: string, account: string): void {
    this.db.prepare('INSERT OR REPLACE INTO pi_accounts (pi, account, created_at) VALUES (?, ?, ?)').run(pi, account, new Date().toISOString());
    this.db
      .prepare(
        `DELETE FROM pi_accounts
          WHERE created_at < ?
            AND pi NOT IN (SELECT payment_intent_id FROM donations)
            AND pi NOT IN (SELECT payment_intent_id FROM tuition_outbox)
            AND pi NOT IN (SELECT first_payment_intent_id FROM plans)`,
      )
      .run(new Date(Date.now() - 7 * 24 * 3600 * 1000).toISOString());
  }
  getPiAccount(pi: string): string {
    const r = this.db.prepare('SELECT account FROM pi_accounts WHERE pi = ?').get(pi) as { account?: string } | undefined;
    return r?.account ?? '';
  }

  // ── Recurring plans: the local half of a monthly donation ───────────────────
  /** Remember a plan the moment its Subscription is created. Insert-only: Stripe owns everything
   *  that can change, so a replay must never overwrite the campaign or the first payment we
   *  recorded the first time round. */
  recordPlan(d: {
    subscriptionId: string;
    customerId?: string;
    stripeAccountId?: string;
    campaignId?: string;
    campaignTitle?: string;
    deviceId?: string;
    firstPaymentIntentId?: string;
    firstAmountMinor?: number;
    currency?: string;
    donorName?: string;
    donorEmail?: string;
    cancelTokenHash?: string;
  }): void {
    this.db
      .prepare(
        `INSERT INTO plans (subscription_id, customer_id, stripe_account_id, campaign_id, campaign_title,
           device_id, first_payment_intent_id, first_amount_minor, currency, donor_name, donor_email,
           cancel_token_hash, created_at)
         VALUES (@subscriptionId, @customerId, @stripeAccountId, @campaignId, @campaignTitle, @deviceId,
           @firstPaymentIntentId, @firstAmountMinor, @currency, @donorName, @donorEmail,
           @cancelTokenHash, @createdAt)
         ON CONFLICT(subscription_id) DO NOTHING`,
      )
      .run({
        subscriptionId: d.subscriptionId,
        customerId: d.customerId || '',
        stripeAccountId: d.stripeAccountId || '',
        campaignId: d.campaignId || '',
        campaignTitle: d.campaignTitle || '',
        deviceId: d.deviceId || '',
        firstPaymentIntentId: d.firstPaymentIntentId || '',
        firstAmountMinor: Math.max(0, Math.round(d.firstAmountMinor ?? 0)),
        currency: (d.currency || '').toUpperCase(),
        donorName: d.donorName || '',
        donorEmail: d.donorEmail || '',
        cancelTokenHash: d.cancelTokenHash || '',
        createdAt: new Date().toISOString(),
      });
  }

  getPlanRecord(subscriptionId: string): PlanRecord | null {
    const r = this.db.prepare('SELECT * FROM plans WHERE subscription_id = ?').get(subscriptionId) as Record<string, unknown> | undefined;
    return r ? this.rowToPlan(r) : null;
  }

  listPlanRecords(): PlanRecord[] {
    const rows = this.db.prepare('SELECT * FROM plans ORDER BY created_at DESC').all() as Record<string, unknown>[];
    return rows.map((r) => this.rowToPlan(r));
  }

  /** Every Stripe account we know a plan lives on — so the Recurring screen can look beyond the
   *  primary account when a campaign was taking money into its own. */
  listPlanAccountIds(): string[] {
    const rows = this.db.prepare("SELECT DISTINCT stripe_account_id AS a FROM plans WHERE stripe_account_id <> ''").all() as { a: string }[];
    return rows.map((r) => r.a);
  }

  private rowToPlan(r: Record<string, unknown>): PlanRecord {
    return {
      subscriptionId: String(r.subscription_id),
      customerId: String(r.customer_id ?? ''),
      stripeAccountId: String(r.stripe_account_id ?? ''),
      campaignId: String(r.campaign_id ?? ''),
      campaignTitle: String(r.campaign_title ?? ''),
      deviceId: String(r.device_id ?? ''),
      firstPaymentIntentId: String(r.first_payment_intent_id ?? ''),
      firstAmountMinor: Number(r.first_amount_minor ?? 0),
      currency: String(r.currency ?? ''),
      donorName: String(r.donor_name ?? ''),
      donorEmail: String(r.donor_email ?? ''),
      cancelTokenHash: String(r.cancel_token_hash ?? ''),
      createdAt: String(r.created_at),
    };
  }

  // ── Admin audit trail (append-only; see the table comment) ──────────────────
  /** Record an admin action that changed something outside this app. NEVER throws: an audit row
   *  that can't be written must not take a donor's cancellation down with it — we would rather
   *  perform the action and lose the note than refuse the action. Trimmed and capped so a long
   *  history can't grow the database without bound. */
  recordAudit(entry: { action: string; target?: string; detail?: string; actor?: string; source?: string }): void {
    try {
      this.db
        .prepare('INSERT INTO admin_audit (ts, action, target, detail, actor, source) VALUES (?, ?, ?, ?, ?, ?)')
        .run(
          new Date().toISOString(),
          String(entry.action).slice(0, 60),
          String(entry.target ?? '').slice(0, 200),
          String(entry.detail ?? '').slice(0, 500),
          String(entry.actor ?? '').slice(0, 120),
          String(entry.source ?? '').slice(0, 60),
        );
      // Keep the newest AUDIT_KEEP rows. Financial history is worth more than log noise, so this
      // is generous — at a realistic rate it is many years of admin actions.
      this.db.prepare('DELETE FROM admin_audit WHERE id <= (SELECT MAX(id) FROM admin_audit) - ?').run(AUDIT_KEEP);
    } catch (e) {
      log.warn(`audit write failed: ${e instanceof Error ? e.message : 'error'}`);
    }
  }

  /** The audit trail, newest first. */
  listAudit(limit = 200): AuditEntry[] {
    const n = Math.min(Math.max(1, Math.round(limit)), 1000);
    return (
      this.db.prepare('SELECT ts, action, target, detail, actor, source FROM admin_audit ORDER BY id DESC LIMIT ?').all(n) as Record<string, unknown>[]
    ).map((r) => ({
      ts: String(r.ts),
      action: String(r.action),
      target: String(r.target ?? ''),
      detail: String(r.detail ?? ''),
      actor: String(r.actor ?? ''),
      source: String(r.source ?? ''),
    }));
  }

  // ── Donations (recorded ONLY after the server verifies the PI with Stripe) ──────
  /** Record (or idempotently refresh) a verified donation. Returns `firstRecord` — true only when
   *  this call INSERTED a new row — and the row's effective `receipt` lifecycle state, so the caller
   *  sends a branded receipt exactly once. On a retried /complete (conflict) we refresh status/charge/
   *  card details but NEVER overwrite `receipt` (a row already advanced to 'sent'/'skipped' must not
   *  regress to 'pending', which would double-send). */
  recordDonation(d: {
    paymentIntentId: string;
    deviceId: string;
    campaignId?: string;
    campaignTitle?: string;
    amountMinor: number;
    currency: string;
    kind: string;
    status: string;
    donorName?: string;
    donorEmail?: string;
    cardBrand?: string;
    cardLast4?: string;
    receipt?: DonationRecord['receipt'];
    chargeId?: string;
  }): { firstRecord: boolean; receipt: DonationRecord['receipt'] } {
    const existing = this.db.prepare('SELECT receipt FROM donations WHERE id = ?').get(d.paymentIntentId) as { receipt?: string } | undefined;
    const firstRecord = !existing;
    this.db
      .prepare(
        `INSERT INTO donations (id, payment_intent_id, device_id, campaign_id, campaign_title, amount_minor, currency, kind, status, donor_name, donor_email, card_brand, card_last4, receipt, charge_id, created_at)
         VALUES (@id, @paymentIntentId, @deviceId, @campaignId, @campaignTitle, @amountMinor, @currency, @kind, @status, @donorName, @donorEmail, @cardBrand, @cardLast4, @receipt, @chargeId, @createdAt)
         ON CONFLICT(id) DO UPDATE SET status = excluded.status, charge_id = excluded.charge_id, card_brand = excluded.card_brand, card_last4 = excluded.card_last4`,
      )
      .run({
        id: d.paymentIntentId,
        paymentIntentId: d.paymentIntentId,
        deviceId: d.deviceId,
        campaignId: d.campaignId || '',
        campaignTitle: d.campaignTitle || '',
        amountMinor: d.amountMinor,
        currency: d.currency,
        kind: d.kind,
        status: d.status,
        donorName: d.donorName || '',
        donorEmail: d.donorEmail || '',
        cardBrand: d.cardBrand || '',
        cardLast4: d.cardLast4 || '',
        receipt: d.receipt ?? 'stripe',
        chargeId: d.chargeId || '',
        createdAt: new Date().toISOString(),
      });
    // On a conflict the INSERT keeps the ORIGINAL receipt state; report that, not the passed value.
    const receipt = firstRecord ? (d.receipt ?? 'stripe') : ((['stripe', 'pending', 'sent', 'skipped'] as const).includes(existing!.receipt as DonationRecord['receipt']) ? (existing!.receipt as DonationRecord['receipt']) : 'stripe');
    return { firstRecord, receipt };
  }

  /** One recorded donation by its PaymentIntent id (for building/retrying its receipt). */
  getDonationByPaymentIntent(pi: string): DonationRecord | null {
    const r = this.db.prepare('SELECT d.*, dev.name AS device_name FROM donations d LEFT JOIN devices dev ON dev.id = d.device_id WHERE d.payment_intent_id = ?').get(pi) as
      | Record<string, unknown>
      | undefined;
    return r ? this.rowToDonation(r) : null;
  }

  /** Set the branded-receipt lifecycle state for a donation (idempotent). */
  setDonationReceipt(pi: string, receipt: DonationRecord['receipt']): void {
    this.db.prepare('UPDATE donations SET receipt = ? WHERE payment_intent_id = ?').run(receipt, pi);
  }

  /** Succeeded donations that still owe a branded receipt (receipt='pending'), aged between `minAgeMs`
   *  and `maxAgeMs`. The `minAgeMs` FLOOR keeps the retry outbox from racing the inline send fired at
   *  /complete: that send holds the row 'pending' for the few seconds its fabricEmail POST is in flight,
   *  so without a floor a 60s outbox tick landing in that window would re-select the same row and send a
   *  SECOND identical receipt. With the floor the outbox only ever retries a row that has been pending a
   *  good while — i.e. one whose inline send genuinely didn't land. */
  /** Branded rows the outbox has given up on: still 'pending' and now OLDER than the retry window.
   *  Selected so the caller can hand the receipt back to Stripe and close them, instead of leaving
   *  a donor whose Stripe receipt we suppressed with nothing at all. Complement of
   *  [listPendingReceipts]'s age window, so a row is in exactly one of the two. */
  listExpiredPendingReceipts(maxAgeMs: number, limit = 50): DonationRecord[] {
    const floor = new Date(Date.now() - maxAgeMs).toISOString();
    return (
      this.db
        .prepare(`SELECT d.*, dev.name AS device_name FROM donations d LEFT JOIN devices dev ON dev.id = d.device_id WHERE d.status = 'succeeded' AND d.receipt = 'pending' AND d.created_at < ? ORDER BY d.created_at LIMIT ?`)
        .all(floor, limit) as Record<string, unknown>[]
    ).map((r) => this.rowToDonation(r));
  }

  listPendingReceipts(maxAgeMs: number, minAgeMs = 0, limit = 50): DonationRecord[] {
    const now = Date.now();
    const floor = new Date(now - maxAgeMs).toISOString(); // oldest we still bother retrying
    const ceil = new Date(now - minAgeMs).toISOString(); // youngest — skip rows the inline send still owns
    return (
      this.db
        .prepare(`SELECT d.*, dev.name AS device_name FROM donations d LEFT JOIN devices dev ON dev.id = d.device_id WHERE d.status = 'succeeded' AND d.receipt = 'pending' AND d.created_at >= ? AND d.created_at <= ? ORDER BY d.created_at LIMIT ?`)
        .all(floor, ceil, limit) as Record<string, unknown>[]
    ).map((r) => this.rowToDonation(r));
  }

  // ── Tuition (students/billing) outbox — separate from donations (contract §5) ──────
  /** Enqueue a tuition payment the moment its PaymentIntent is minted (pay+record both pending). Keyed
   *  by PI id, so a re-mint/replay is idempotent. Holds only what record-payment needs — never the PIN
   *  or the typed name. */
  enqueueTuitionPayment(d: {
    paymentIntentId: string;
    deviceId: string;
    campaignId: string;
    stripeAccountId: string;
    familyId: string;
    studentId?: string;
    familyLabel?: string;
    /** The TUITION — what the family owed. Never the grossed-up charge: this is the number sent to
     *  Students as `amountCents`, and a gross there is booked as an overpayment. */
    amountMinor: number;
    /** Stripe's cut, when the payer covered it (0.51.0). 0 = the school absorbed it, as before. */
    feeMinor?: number;
    currency: string;
    allocations?: { invoiceId: string; amountCents: number }[] | null;
    students?: { studentId: string; amountCents: number }[] | null;
    lines?: { itemId: string; amountCents: number }[] | null;
  }): void {
    this.db
      .prepare(
        `INSERT INTO tuition_outbox (payment_intent_id, device_id, campaign_id, stripe_account_id, family_id,
           student_id, family_label, amount_minor, fee_minor, currency, allocations, student_shares, bill_lines, created_at)
         VALUES (@pi, @deviceId, @campaignId, @stripeAccountId, @familyId, @studentId, @familyLabel,
           @amountMinor, @feeMinor, @currency, @allocations, @studentShares, @billLines, @createdAt)
         ON CONFLICT(payment_intent_id) DO NOTHING`,
      )
      .run({
        pi: d.paymentIntentId,
        deviceId: d.deviceId,
        campaignId: d.campaignId,
        stripeAccountId: d.stripeAccountId,
        familyId: d.familyId,
        studentId: d.studentId || '',
        familyLabel: d.familyLabel || '',
        amountMinor: d.amountMinor,
        feeMinor: Math.max(0, Math.trunc(d.feeMinor ?? 0)),
        currency: d.currency,
        allocations: d.allocations && d.allocations.length ? JSON.stringify(d.allocations) : '',
        studentShares: d.students && d.students.length ? JSON.stringify(d.students) : '',
        billLines: d.lines && d.lines.length ? JSON.stringify(d.lines) : '',
        createdAt: new Date().toISOString(),
      });
  }

  /** Mark the card-present outcome for a tuition PI (after server-side Stripe verification). */
  markTuitionPaid(pi: string, payStatus: 'succeeded' | 'failed', chargeId = '', occurredAt = ''): void {
    this.db
      .prepare('UPDATE tuition_outbox SET pay_status = ?, charge_id = ?, occurred_at = ? WHERE payment_intent_id = ?')
      .run(payStatus, chargeId, occurredAt || new Date().toISOString(), pi);
  }

  /** Record the result of pushing to the Students ledger. `recorded` = booked; `skipped` = a permanent
   *  app rejection (reconciliation is the backstop). Leave `pending` to let the outbox retry. */
  setTuitionRecordStatus(pi: string, recordStatus: 'recorded' | 'skipped', studentsPaymentId = ''): void {
    this.db
      .prepare('UPDATE tuition_outbox SET record_status = ?, students_payment_id = ? WHERE payment_intent_id = ?')
      .run(recordStatus, studentsPaymentId, pi);
  }

  getTuitionOutbox(pi: string): TuitionOutboxRow | null {
    const r = this.db.prepare('SELECT * FROM tuition_outbox WHERE payment_intent_id = ?').get(pi) as Record<string, unknown> | undefined;
    return r ? this.rowToTuitionOutbox(r) : null;
  }

  /** The retry queue: charges that succeeded but aren't recorded in Students yet. */
  listPendingTuitionRecords(limit = 50): TuitionOutboxRow[] {
    const rows = this.db
      .prepare("SELECT * FROM tuition_outbox WHERE pay_status = 'succeeded' AND record_status = 'pending' ORDER BY created_at LIMIT ?")
      .all(limit) as Record<string, unknown>[];
    return rows.map((r) => this.rowToTuitionOutbox(r));
  }

  /** Charged before [before] (an ISO time), still not in Students, and no admin told yet. */
  listStuckTuition(before: string): TuitionOutboxRow[] {
    const rows = this.db
      .prepare("SELECT * FROM tuition_outbox WHERE pay_status = 'succeeded' AND record_status = 'pending' AND alerted = 0 AND occurred_at < ? ORDER BY created_at")
      .all(before) as Record<string, unknown>[];
    return rows.map((r) => this.rowToTuitionOutbox(r));
  }

  markTuitionAlerted(pi: string): void {
    this.db.prepare('UPDATE tuition_outbox SET alerted = 1 WHERE payment_intent_id = ?').run(pi);
  }

  private rowToTuitionOutbox(r: Record<string, unknown>): TuitionOutboxRow {
    /** Both breakdowns are stored as JSON; a null/garbled one just means "let Students derive it". */
    const parseJsonArray = <T>(raw: unknown): T[] | null => {
      const s = String(raw ?? '');
      if (!s) return null;
      try {
        const arr = JSON.parse(s);
        return Array.isArray(arr) ? (arr as T[]) : null;
      } catch {
        return null;
      }
    };
    const allocations = parseJsonArray<{ invoiceId: string; amountCents: number }>(r.allocations);
    const students = parseJsonArray<{ studentId: string; amountCents: number }>(r.student_shares);
    const lines = parseJsonArray<{ itemId: string; amountCents: number }>(r.bill_lines);
    return {
      paymentIntentId: String(r.payment_intent_id),
      deviceId: String(r.device_id ?? ''),
      campaignId: String(r.campaign_id ?? ''),
      stripeAccountId: String(r.stripe_account_id ?? ''),
      familyId: String(r.family_id),
      studentId: String(r.student_id ?? ''),
      familyLabel: String(r.family_label ?? ''),
      amountMinor: Number(r.amount_minor),
      feeMinor: Number(r.fee_minor ?? 0),
      currency: String(r.currency),
      allocations,
      students,
      lines,
      chargeId: String(r.charge_id ?? ''),
      payStatus: String(r.pay_status),
      recordStatus: String(r.record_status),
      studentsPaymentId: String(r.students_payment_id ?? ''),
      createdAt: String(r.created_at),
      occurredAt: String(r.occurred_at ?? ''),
    };
  }

  private rowToDonation(r: Record<string, unknown>): DonationRecord {
    return {
      id: String(r.id),
      paymentIntentId: String(r.payment_intent_id),
      deviceId: String(r.device_id),
      deviceName: String(r.device_name ?? ''),
      campaignId: String(r.campaign_id ?? ''),
      campaignTitle: String(r.campaign_title ?? ''),
      amountMinor: Number(r.amount_minor),
      currency: String(r.currency),
      kind: String(r.kind),
      status: String(r.status),
      donorName: String(r.donor_name),
      donorEmail: String(r.donor_email),
      cardBrand: String(r.card_brand ?? ''),
      cardLast4: String(r.card_last4 ?? ''),
      receipt: (['stripe', 'pending', 'sent', 'skipped'] as const).includes(String(r.receipt) as DonationRecord['receipt'])
        ? (String(r.receipt) as DonationRecord['receipt'])
        : 'stripe',
      chargeId: String(r.charge_id),
      refundedMinor: Number(r.refunded_minor ?? 0),
      refundId: String(r.refund_id ?? ''),
      refundedAt: String(r.refunded_at ?? ''),
      refundReason: String(r.refund_reason ?? ''),
      createdAt: String(r.created_at),
    };
  }

  /**
   * Add a refund to a donation. ACCUMULATES, so several partial refunds add up rather than the last
   * one overwriting the others — the running total is what every figure on the Donations screen is
   * netted against, so an overwrite would quietly re-inflate the totals.
   *
   * Clamped to the donation's own amount: Stripe already refuses to refund more than was charged, but
   * a clamp here means a bug or a racing double-click can never drive `amountMinor - refundedMinor`
   * negative and start SUBTRACTING from the masjid's totals. The same Stripe refund reported twice
   * counts once.
   *
   * Returns the new refunded total, or null if there is no such donation.
   */
  recordRefund(
    donationId: string,
    r: { refundId: string; amountMinor: number; reason?: string; at?: string },
  ): number | null {
    const row = this.db.prepare('SELECT amount_minor, refunded_minor, refund_id FROM donations WHERE id = ?').get(donationId) as
      | { amount_minor: number; refunded_minor: number; refund_id: string }
      | undefined;
    if (!row) return null;
    const already = Number(row.refunded_minor ?? 0);
    if (r.refundId && r.refundId === row.refund_id) return already;
    const add = Math.max(0, Math.round(r.amountMinor));
    const total = Math.min(Number(row.amount_minor), already + add);
    this.db
      .prepare('UPDATE donations SET refunded_minor = ?, refund_id = ?, refunded_at = ?, refund_reason = ? WHERE id = ?')
      .run(total, r.refundId, r.at ?? new Date().toISOString(), r.reason ?? '', donationId);
    return total;
  }

  /** One donation by our own row id (the Refund route's handle on it). */
  getDonation(id: string): DonationRecord | null {
    const r = this.db
      .prepare('SELECT d.*, dev.name AS device_name FROM donations d LEFT JOIN devices dev ON dev.id = d.device_id WHERE d.id = ?')
      .get(id) as Record<string, unknown> | undefined;
    return r ? this.rowToDonation(r) : null;
  }

  /** Recorded donations, newest first, with the kiosk name resolved (LEFT JOIN, so a removed
   *  kiosk's donations still appear). `limit` caps the on-screen log; pass -1 (SQLite = no limit)
   *  for the full CSV export. */
  listDonations(limit = 2000): DonationRecord[] {
    const rows = this.db
      .prepare(
        `SELECT d.*, dev.name AS device_name
         FROM donations d LEFT JOIN devices dev ON dev.id = d.device_id
         ORDER BY d.created_at DESC LIMIT ?`,
      )
      .all(limit) as Record<string, unknown>[];
    return rows.map((r) => this.rowToDonation(r));
  }

  /** Succeeded-donation totals over the WHOLE table (SQL aggregates — NOT the capped log, so they
   *  never undercount). Restricted to the CURRENT currency, because summing amounts across different
   *  currencies would be meaningless; donations in other currencies stay in the log/CSV with their
   *  own currency but are excluded from these headline figures. All amounts are integer minor units.
   *
   *  "Today" and "this month" are the MASJID'S today and month (its time zone, Settings → Masjid
   *  details), not the container's. This used `setHours(0,0,0,0)` on the server clock, and a Docker
   *  container runs in UTC — so for a masjid in Chicago "today's takings" rolled over at 7 pm, and a
   *  Friday-evening fundraiser was reported on Saturday, in the panel and over WhatsApp alike. Until a
   *  zone is chosen the runtime's own zone is used, which is exactly what this did before.
   *
   *  `now` exists for the tests; every caller passes nothing. */
  donationTotals(now: Date = new Date()): {
    today: number;
    thisWeek: number;
    thisMonth: number;
    allTime: number;
    count: number;
    average: number;
    byDevice: { deviceId: string; deviceName: string; amountMinor: number; count: number }[];
  } {
    const currency = this.getCurrency();
    const clock = this.getClock();
    const startOfToday = startOfDay(now, clock);
    const monthStart = startOfMonth(now, clock);
    // "This week" is the last seven days, rolling — a length of time, not a calendar boundary, so it
    // needs no time zone.
    const weekAgo = new Date(now.getTime() - 7 * 24 * 3600 * 1000);
    // created_at is a UTC ISO string; ISO sorts lexicographically = chronologically, so a `>=` string
    // compare against a UTC-ISO cutoff (an instant, already worked out in the masjid's zone) gives the
    // right day/week/month windows.
    // NET OF REFUNDS. Every sum is `amount_minor - refunded_minor`, so a refunded gift stops counting
    // the moment it is given back. Showing gross here would have the Donations screen state a figure
    // the bank account cannot back — the number an admin repeats to a committee. The COUNT is left
    // gross on purpose: a refunded donation still happened, and "2 donations" going to "1" would look
    // like a lost record rather than returned money. Refunds are visible per row and in the CSV.
    const sumSince = (iso: string): number =>
      Number(
        (this.db
          .prepare(
            `SELECT COALESCE(SUM(amount_minor - refunded_minor), 0) AS s FROM donations WHERE status = 'succeeded' AND currency = ? AND created_at >= ?`,
          )
          .get(currency, iso) as { s: number }).s,
      );
    const all = this.db
      .prepare(
        `SELECT COALESCE(SUM(amount_minor - refunded_minor), 0) AS s, COUNT(*) AS n FROM donations WHERE status = 'succeeded' AND currency = ?`,
      )
      .get(currency) as { s: number; n: number };
    const rows = this.db
      .prepare(
        `SELECT d.device_id AS deviceId, COALESCE(dev.name, '') AS deviceName,
                COALESCE(SUM(d.amount_minor - d.refunded_minor), 0) AS amountMinor, COUNT(*) AS count
         FROM donations d LEFT JOIN devices dev ON dev.id = d.device_id
         WHERE d.status = 'succeeded' AND d.currency = ?
         GROUP BY d.device_id ORDER BY amountMinor DESC`,
      )
      .all(currency) as { deviceId: string; deviceName: string; amountMinor: number; count: number }[];
    const count = Number(all.n);
    return {
      today: sumSince(startOfToday.toISOString()),
      thisWeek: sumSince(weekAgo.toISOString()),
      thisMonth: sumSince(monthStart.toISOString()),
      allTime: Number(all.s),
      count,
      average: count ? Math.round(Number(all.s) / count) : 0,
      byDevice: rows.map((r) => ({ deviceId: r.deviceId || 'unknown', deviceName: r.deviceName || 'Kiosk', amountMinor: Number(r.amountMinor), count: Number(r.count) })),
    };
  }

  /** Totals for the "Money coming in" chart on the OpenMasjidOS dashboard: today, this month, and one
   *  bucket per hour or day up to now, by the masjid's clock. Same rules as donationTotals (net of
   *  refunds, current currency, a refunded gift still counted). Tuition has its own table, so it is
   *  never in here. */
  givingStats(range: GivingRange, now: Date = new Date()): { todayMinor: number; monthMinor: number; series: { at: string; totalMinor: number; count: number }[] } {
    const clock = this.getClock();
    const HOUR = 3_600_000;
    const today = startOfDay(now, clock).getTime();
    // Hours start where the masjid's do: half past, in UTC, for a masjid in India.
    let start = range === '24h' ? now.getTime() - ((now.getTime() - today) % HOUR) : today;
    const starts: string[] = [];
    for (let i = 0; i < GIVING_RANGES[range]; i++) {
      starts.unshift(new Date(start).toISOString());
      // Twelve hours before midnight is always the day before, even when the clocks change.
      start = range === '24h' ? start - HOUR : startOfDay(new Date(start - 12 * HOUR), clock).getTime();
    }
    const bucket = this.db.prepare(
      `SELECT COALESCE(SUM(amount_minor - refunded_minor), 0) AS s, COUNT(*) AS n FROM donations
       WHERE status = 'succeeded' AND currency = ? AND created_at >= ? AND created_at < ?`,
    );
    const totals = this.donationTotals(now);
    return {
      todayMinor: totals.today,
      monthMinor: totals.thisMonth,
      series: starts.map((at, i) => {
        const r = bucket.get(this.getCurrency(), at, starts[i + 1] ?? '9999') as { s: number; n: number };
        return { at, totalMinor: Number(r.s), count: Number(r.n) };
      }),
    };
  }

  /** The versioned config a paired kiosk pulls: the PIN, currency, location, masjid name and the
   *  locale amounts are written in, the global giving settings (name/email prompts, default
   *  thank-you, cover-fee estimate), and the ordered list of live CAMPAIGNS (main first) it shows as
   *  tabs. Each campaign carries `readerCapable` — whether it settles to the primary account — which
   *  only OLDER tablets act on (they route a cross-account campaign to keyed entry; current ones
   *  re-register the reader), and the phone app, which never re-registers. Pass the primary account
   *  id so it can be computed; '' treats every campaign as reader-capable. */
  getKioskConfig(primaryAccountId = '', deviceId = ''): { version: number; config: Record<string, unknown> } {
    const g = this.getGiving();
    const all = this.listCampaigns();
    const main = all.find((c) => c.isMain);
    const campaigns = all
      .filter((c) => c.live || c.isMain) // main is always shown; others only when live
      // Device targeting: the main campaign is always shown; others show on ALL kiosks (empty
      // deviceIds) or only on the kiosks they list. A blank deviceId (no device context) sees the
      // untargeted set.
      .filter((c) => c.isMain || c.deviceIds.length === 0 || (deviceId !== '' && c.deviceIds.includes(deviceId)))
      .map((c) => ({
        id: c.id,
        title: c.title,
        type: c.type,
        description: c.description,
        primaryColor: c.primaryColor,
        accentColor: c.accentColor,
        backgroundImage: c.backgroundImage,
        coverImage: c.coverImage,
        logo: c.logo,
        presetsMinor: c.presetsMinor,
        allowCustom: c.allowCustom,
        customMinMinor: c.customMinMinor,
        customMaxMinor: c.customMaxMinor,
        monthlyEnabled: c.monthlyEnabled,
        coverFees: c.coverFees,
        forceCoverFees: c.forceCoverFees,
        donorInfoThresholdMinor: c.donorInfoThresholdMinor,
        thankYouMessage: c.thankYouMessage || g.thankYouMessage,
        theme: c.theme || 'auto',
        isMain: c.isMain,
        // Only meaningful to OLDER tablets now: they cannot re-register the reader onto another Stripe
        // account, so they must still route a cross-account campaign to keyed entry. Current builds
        // ignore this and re-register instead (ReaderManager.registerFor).
        readerCapable: !c.stripeAccountId || c.stripeAccountId === primaryAccountId,
      }));
    const currency = this.getCurrency();
    const clock = this.getClock();
    return {
      version: this.getConfigVersion(),
      config: {
        pinHash: this.getPinHash(),
        currency,
        locationId: this.getLocation()?.id ?? '',
        masjidName: this.getMasjid().name,
        // So the tablet writes an amount the way the panel and the receipts do (app UI spec §10):
        // English in the masjid's own region ("en-GB"), never the tablet's system locale. The rest of
        // the masjid's clock (zone, 12/24-hour, Hijri adjustment) is deliberately NOT sent: the tablet
        // formats no dates itself, and a field nothing reads is a promise nobody keeps.
        locale: clock.locale,
        // The UI rotation in degrees for THIS device (from the web UI); '0' = as mounted.
        orientation: (deviceId !== '' ? this.getDevice(deviceId)?.orientation : '') || '0',
        // Which side the reader sits on for THIS device, so the card step can point donors to it.
        nfcSide: (deviceId !== '' ? this.getDevice(deviceId)?.nfcSide : '') || 'off',
        // Global giving policy (per-campaign amounts/monthly/thank-you live on each campaign).
        manualEntryEnabled: g.manualEntryEnabled,
        namePolicy: g.namePolicy,
        emailPolicy: g.emailPolicy,
        maxBrightness: g.maxBrightness !== false,
        footerText: g.footerText,
        tabSize: g.tabSize,
        largeAmountThresholdMinor: g.largeAmountThresholdMinor,
        largeAmountNote: g.largeAmountNote,
        largeAmountImage: g.largeAmountImage,
        celebrateEnabled: g.celebrateEnabled === true,
        celebrateThresholdMinor: g.celebrateThresholdMinor,
        // Cover-fee estimate so the tablet can display the same total the server will charge. The fixed
        // part is in THIS currency's minor units (30 for USD, unchanged; 300 for KWD; 0 for JPY) —
        // the tablet adds it to minor units as-is, so a 2-decimal figure here was ¥30 and 0.030 KWD.
        feeBps: FEE_BPS,
        feeFixedMinor: feeFixedMinorFor(currency),
        mainCampaignId: main?.id ?? '',
        campaigns,
      },
    };
  }

  // ── Device tokens ────────────────────────────────────────────────────────────
  /** HMAC of a device token, using the app's signing secret — only this is stored, so a
   *  DB leak can't reveal usable device tokens. */
  hashDeviceToken(token: string): string {
    return crypto.createHmac('sha256', this.secret).update(token).digest('hex');
  }

  /** HMAC for a donor's plan-cancel token. Same construction as a device token and for the same
   *  reason: what we store must be useless to anyone who reads the database. The token itself is only
   *  ever in the donor's own email. */
  hashCancelToken(token: string): string {
    return crypto.createHmac('sha256', this.secret).update(`cancel:${token}`).digest('hex');
  }

  /** The plan a donor's cancel link refers to, or null. Looked up BY HASH — the raw token is never
   *  stored, so a leaked database cannot cancel anyone's donation. */
  getPlanByCancelToken(token: string): PlanRecord | null {
    const t = (token ?? '').trim();
    if (!/^[a-f0-9]{64}$/i.test(t)) return null; // wrong shape — don't even hash it
    const r = this.db.prepare('SELECT * FROM plans WHERE cancel_token_hash = ?').get(this.hashCancelToken(t)) as
      | Record<string, unknown>
      | undefined;
    return r ? this.rowToPlan(r) : null;
  }

  // ── Pairing codes (single-use, short TTL) ───────────────────────────────────
  createPairingCode(code: string, ttlMs = 10 * 60_000): { code: string; expiresAt: number } {
    const expiresAt = Date.now() + ttlMs;
    // Best-effort cleanup of expired/used codes so the table stays tiny.
    this.db.prepare('DELETE FROM pairing_codes WHERE expires_at < ? OR used = 1').run(Date.now());
    this.db.prepare('INSERT OR REPLACE INTO pairing_codes (code, expires_at, used, created_at) VALUES (?, ?, 0, ?)').run(code, expiresAt, new Date().toISOString());
    return { code, expiresAt };
  }
  /** Atomically validate + consume a pairing code (true only if valid, unused, unexpired). */
  consumePairingCode(code: string): boolean {
    const res = this.db.prepare('UPDATE pairing_codes SET used = 1 WHERE code = ? AND used = 0 AND expires_at > ?').run(code, Date.now());
    return res.changes > 0;
  }

  // ── Devices ─────────────────────────────────────────────────────────────────
  private rowToDevice(r: Record<string, unknown>): Device {
    return {
      id: String(r.id),
      name: String(r.name),
      room: String(r.room),
      platform: String(r.platform),
      createdAt: String(r.created_at),
      lastSeen: String(r.last_seen),
      battery: Number(r.battery),
      charging: !!r.charging,
      readerStatus: String(r.reader_status),
      readerSerial: String(r.reader_serial),
      readerBattery: Number(r.reader_battery),
      appVersion: String(r.app_version),
      configVersion: Number(r.config_version),
      identify: !!r.identify,
      revoked: !!r.revoked,
      orientation: normalizeOrientation(r.orientation),
      nfcSide: normalizeNfcSide(r.nfc_side),
    };
  }

  /** Set a device's UI rotation (from the web UI). Bumps the config version so the tablet refetches +
   *  applies it. Returns the updated device (null if unknown). */
  setDeviceOrientation(id: string, orientation: string): Device | null {
    const o = normalizeOrientation(orientation);
    const res = this.db.prepare('UPDATE devices SET orientation = ? WHERE id = ?').run(o, id);
    if (res.changes === 0) return null;
    this.bumpConfigVersion(); // the tablet picks up the new orientation on its next heartbeat
    return this.getDevice(id);
  }

  /** Set which side of the tablet the card reader sits on (from the web UI), so the kiosk can point
   *  donors to it during the card step. Bumps the config version. Returns the updated device (null if
   *  unknown). */
  setDeviceNfcSide(id: string, nfcSide: string): Device | null {
    const s = normalizeNfcSide(nfcSide);
    const res = this.db.prepare('UPDATE devices SET nfc_side = ? WHERE id = ?').run(s, id);
    if (res.changes === 0) return null;
    this.bumpConfigVersion(); // the tablet picks up the new NFC hint on its next heartbeat
    return this.getDevice(id);
  }

  createDevice(input: { name: string; platform: string; tokenHash: string }): Device {
    const id = rid('dev');
    this.db
      .prepare('INSERT INTO devices (id, name, token_hash, platform, created_at, config_version) VALUES (?, ?, ?, ?, ?, ?)')
      .run(id, input.name || 'Kiosk', input.tokenHash, input.platform || '', new Date().toISOString(), this.getConfigVersion());
    return this.getDevice(id)!;
  }

  getDevice(id: string): Device | null {
    const r = this.db.prepare('SELECT * FROM devices WHERE id = ?').get(id) as Record<string, unknown> | undefined;
    return r ? this.rowToDevice(r) : null;
  }

  /** Look up a device by its token hash (INCLUDING revoked ones — callers check `.revoked`).
   *  Heartbeat returns `revoked:true` so the tablet can re-pair cleanly; other routes 401. */
  getDeviceByTokenHash(hash: string): Device | null {
    const r = this.db.prepare('SELECT * FROM devices WHERE token_hash = ?').get(hash) as Record<string, unknown> | undefined;
    return r ? this.rowToDevice(r) : null;
  }

  /** The admin fleet list — excludes revoked devices so "Remove" makes a kiosk disappear.
   *  (The revoked row is kept for its token so heartbeat can still answer `revoked:true`.) */
  listDevices(): Device[] {
    return (this.db.prepare('SELECT * FROM devices WHERE revoked = 0 ORDER BY created_at').all() as Record<string, unknown>[]).map((r) => this.rowToDevice(r));
  }

  renameDevice(id: string, name: string): Device | null {
    this.db.prepare('UPDATE devices SET name = ? WHERE id = ?').run(name.slice(0, 80), id);
    return this.getDevice(id);
  }

  /** Which room it is in ('' clears it). The tablet never shows this, so the config version stays put. */
  setDeviceRoom(id: string, room: string): Device | null {
    this.db.prepare('UPDATE devices SET room = ? WHERE id = ?').run(room.slice(0, 80), id);
    return this.getDevice(id);
  }

  /** Revoke a device (kills its token; the kiosk returns to pairing on its next heartbeat). Also
   *  removes this device's id from every campaign's targeting list, so a campaign that was aimed at
   *  this (now-gone) kiosk doesn't silently vanish from the whole fleet — a targeted campaign whose
   *  only kiosk is revoked falls back to "all kiosks" ([] = all) rather than showing nowhere. */
  revokeDevice(id: string): void {
    this.db.prepare('UPDATE devices SET revoked = 1 WHERE id = ?').run(id);
    let changed = false;
    for (const r of this.sharedRows()) {
      if (r.own.deviceIds?.includes(id)) {
        this.writeOwn(r.id, { ...r.own, deviceIds: r.own.deviceIds.filter((x) => x !== id) });
        changed = true;
      }
    }
    for (const c of this.ownCampaigns()) {
      if (c.deviceIds.includes(id)) {
        this.writeCampaign(this.sanitizeCampaign({ ...c, deviceIds: c.deviceIds.filter((x) => x !== id) }));
        changed = true;
      }
    }
    if (changed) this.bumpConfigVersion(); // affected kiosks refetch their (now-corrected) campaign set
  }

  updateHeartbeat(
    id: string,
    hb: { battery?: number; charging?: boolean; readerStatus?: string; readerSerial?: string; readerBattery?: number; appVersion?: string; configVersion?: number },
  ): void {
    const cur = this.getDevice(id);
    if (!cur) return;
    this.db
      .prepare(
        `UPDATE devices SET last_seen = @lastSeen, battery = @battery, charging = @charging, reader_status = @readerStatus,
         reader_serial = @readerSerial, reader_battery = @readerBattery, app_version = @appVersion, config_version = @configVersion
         WHERE id = @id`,
      )
      .run({
        id,
        lastSeen: new Date().toISOString(),
        battery: hb.battery ?? cur.battery,
        charging: hb.charging === undefined ? (cur.charging ? 1 : 0) : hb.charging ? 1 : 0,
        readerStatus: hb.readerStatus ?? cur.readerStatus,
        readerSerial: hb.readerSerial ?? cur.readerSerial,
        readerBattery: hb.readerBattery ?? cur.readerBattery,
        appVersion: hb.appVersion ?? cur.appVersion,
        configVersion: hb.configVersion ?? cur.configVersion,
      });
  }

  setIdentify(id: string): void {
    this.db.prepare('UPDATE devices SET identify = 1 WHERE id = ?').run(id);
  }

  /** Read + clear the "identify" flag (the kiosk flashes once when it sees it). */
  consumeIdentify(id: string): boolean {
    const row = this.db.prepare('SELECT identify FROM devices WHERE id = ?').get(id) as { identify?: number } | undefined;
    if (row?.identify) {
      this.db.prepare('UPDATE devices SET identify = 0 WHERE id = ?').run(id);
      return true;
    }
    return false;
  }

  // ── Device logs ───────────────────────────────────────────────────────────
  addLogs(deviceId: string, entries: { level?: string; event?: string; detail?: string; ts?: number }[]): void {
    const stmt = this.db.prepare('INSERT INTO device_logs (device_id, ts, level, event, detail) VALUES (?, ?, ?, ?, ?)');
    const tx = this.db.transaction((rows: typeof entries) => {
      for (const e of rows.slice(0, 200)) {
        const ts = typeof e.ts === 'number' ? new Date(e.ts).toISOString() : new Date().toISOString();
        const level = ['info', 'warn', 'error'].includes(String(e.level)) ? String(e.level) : 'info';
        stmt.run(deviceId, ts, level, String(e.event ?? '').slice(0, 200), String(e.detail ?? '').slice(0, 2000));
      }
    });
    tx(entries);
    // Cap history per device (keep the latest ~1000 lines).
    this.db.prepare('DELETE FROM device_logs WHERE device_id = ? AND id NOT IN (SELECT id FROM device_logs WHERE device_id = ? ORDER BY id DESC LIMIT 1000)').run(deviceId, deviceId);
  }

  listLogs(deviceId: string, limit = 200): { ts: string; level: string; event: string; detail: string }[] {
    return (
      this.db.prepare('SELECT ts, level, event, detail FROM device_logs WHERE device_id = ? ORDER BY id DESC LIMIT ?').all(deviceId, limit) as {
        ts: string;
        level: string;
        event: string;
        detail: string;
      }[]
    );
  }

  close(): void {
    try {
      this.db.close();
    } catch {
      /* already closed */
    }
  }
}
