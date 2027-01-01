// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 OpenMasjid-Solutions

/** Typed client for the OpenMasjid Kiosk API. Responses use a { data | error } envelope;
 *  this unwraps `data` and turns `error` into a thrown friendly message. */
import { withBase } from './base';

export interface AppInfo {
  name: string;
  version: string;
  /** The masjid's name as entered in Settings, for the public setup page's header ('' if not set). */
  masjidName: string;
  /** True when running embedded under OpenMasjidOS (Fabric available). */
  embedded: boolean;
  /** Whether the Android kiosk app is bundled in this server image (false in dev / before
   *  the first CI build). */
  apkAvailable: boolean;
  /** Where /new links the download button. */
  apkDownloadPath: string;
  /** Suggested download filename (versioned). */
  apkFilename: string;
  /** Whether the handheld "OpenMasjid Mobile Donations" app is bundled in this image. Checked
   *  separately from the kiosk APK, so a build carrying one and not the other offers exactly the
   *  one it can hand over instead of showing a dead button. */
  mobileApkAvailable: boolean;
  mobileApkDownloadPath: string;
  mobileApkFilename: string;
  /** OpenMasjidOS on the masjid's network; '' standalone, and from outside (see osAddress.ts). */
  dashboardUrl: string;
  /** Kiosk's own https address, once a tablet or an admin has used it since the server started; else ''. */
  httpsAddress: string;
}

export interface Session {
  /** Standalone first-run: no admin password set yet (and not under SSO). */
  needsSetup: boolean;
  /** Signed in (via local password or a confirmed OpenMasjidOS SSO session). */
  authed: boolean;
  /** A local admin password exists. */
  hasPassword: boolean;
  /** Opened from outside the masjid, over the OpenMasjidOS tunnel. Only the dashboard's own sign-in
   *  counts there — the local password and first-run setup work only on the masjid's network. */
  remote?: boolean;
  /** SSO via OpenMasjidOS. `reachable` is false only when SSO is configured but the platform
   *  couldn't be contacted (down / migrated) — the UI then offers the local-password
   *  recovery instead of looping on "open from the dashboard". */
  sso: { enabled: boolean; reachable: boolean; username?: string };
}

/** The release notes shipped inside this image — raw CHANGELOG.md plus the version running,
 *  so "What's new" always describes the build in front of you. */
export interface Changelog {
  version: string;
  markdown: string;
}

/** A recurring plan (a monthly donation). Read LIVE from Stripe on every request — there are no
 *  webhooks here, so anything we cached would be a guess, and this is the screen an admin uses to
 *  cancel someone's standing order. `campaignTitle` is blank for plans created before the kiosk
 *  started recording which campaign they belonged to. */
export interface Plan {
  id: string;
  accountId: string;
  donorName: string;
  donorEmail: string;
  amountMinor: number;
  currency: string;
  interval: string;
  intervalCount: number;
  campaignId: string;
  campaignTitle: string;
  /** Everything collected on this plan so far. */
  totalMinor: number;
  /** True when the first (card-present) payment isn't included above — see the server's `plans` table. */
  totalPartial: boolean;
  startedAt: string;
  lastChargeAt: string;
  nextChargeAt: string;
  cardBrand: string;
  cardLast4: string;
  status: string;
  paused: boolean;
  cancelAt: string;
  cancelAtPeriodEnd: boolean;
  deviceId: string;
  /** The Stripe account's own label from OpenMasjidOS ('' = the primary account, or unknown). */
  accountLabel: string;
  /** The kiosk's current name ('' when that kiosk has since been removed). */
  deviceName: string;
}

/** One renewal attempt on a plan. */
export interface PlanInvoice {
  id: string;
  date: string;
  amountMinor: number;
  currency: string;
  status: string;
  paid: boolean;
  attempts: number;
  failureReason: string;
  hostedUrl: string;
}

/**
 * A failed call, in words a volunteer can act on. `detail` carries technical text the server chose to
 * attach (a Stripe message, say) for a "Technical details" disclosure — never for the main line.
 */
export class ApiError extends Error {
  constructor(message: string, readonly status: number, readonly detail = '') {
    super(message);
    this.name = 'ApiError';
  }
}

/** Fired when an admin call comes back 401, so the shell can re-check the session (which re-mints
 *  an SSO one from the dashboard cookie when it can) instead of every button saying "sign in". */
export const SIGNED_OUT_EVENT = 'kiosk:signed-out';

const NETWORK_ERROR = 'Couldn’t reach the kiosk app. Check this computer is still on the masjid’s network, then try again.';
const RESTARTING = 'The kiosk app isn’t answering right now — it may be restarting after an update. Wait a minute, then try again.';
const SIGNED_OUT = 'You’ve been signed out. Reload this page — or press Open on the Kiosk app in your OpenMasjidOS dashboard — to sign back in.';

/** Turn a response that failed into an ApiError. Shared by the JSON, upload and CSV calls, so a
 *  browser's own "Failed to fetch" or a bare HTTP status never reaches the screen (spec §9). */
async function failure(res: Response, path: string, fallback: string): Promise<ApiError> {
  const body = (await res.json().catch(() => ({}))) as { error?: string; detail?: string };
  if (res.status === 401 && path.startsWith('/api/admin')) {
    window.dispatchEvent(new Event(SIGNED_OUT_EVENT));
    return new ApiError(SIGNED_OUT, 401);
  }
  if (body.error) return new ApiError(body.error, res.status, typeof body.detail === 'string' ? body.detail : '');
  if (res.status === 502 || res.status === 503 || res.status === 504) return new ApiError(RESTARTING, res.status);
  return new ApiError(fallback, res.status);
}

async function send(path: string, init?: RequestInit): Promise<Response> {
  try {
    const headers = new Headers(init?.headers);
    // So the server doesn't take the port of the dashboard's frame for the address tablets use.
    if (window.self !== window.top) headers.set('x-kiosk-framed', '1');
    return await fetch(withBase(path), { ...init, headers });
  } catch {
    // The browser's own wording ("Failed to fetch", "NetworkError when attempting…", "Load failed")
    // says nothing a volunteer can act on.
    throw new ApiError(NETWORK_ERROR, 0);
  }
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await send(path, {
    ...init,
    headers: { accept: 'application/json', ...(init?.body ? { 'content-type': 'application/json' } : {}), ...init?.headers },
  });
  if (!res.ok) throw await failure(res, path, 'Something went wrong. Please try again.');
  const body = (await res.json().catch(() => ({}))) as { data?: T; error?: string; detail?: string };
  if (body.error) throw new ApiError(body.error, res.status, typeof body.detail === 'string' ? body.detail : '');
  return body.data as T;
}

/** The message to show for a caught error. */
export const errorText = (e: unknown, fallback = 'Something went wrong. Please try again.'): string =>
  e instanceof Error && e.message ? e.message : fallback;

export const getAppInfo = () => request<AppInfo>('/api/app');
export const getSession = () => request<Session>('/api/session');
export interface ShellApp {
  id: string;
  name: string;
  running: boolean;
}
/** What the top bar shows (GET /api/admin/shell). No apps standalone, or on an older OpenMasjidOS. */
export interface Shell {
  /** Our own id over there: a second copy of Kiosk is not "kiosk". */
  appId: string;
  /** '' when OpenMasjidOS has none. */
  masjidName: string;
  apps: ShellApp[];
  /** Not said by an older OpenMasjidOS. */
  style?: 'colorful' | 'plain';
  clock?: OsClock;
}
/** The dashboard's own clock. `timezone` '' = this browser's. */
export interface OsClock {
  show: boolean;
  hour24: boolean;
  timezone: string;
}
export const getShell = () => request<Shell>('/api/admin/shell');
export const getChangelog = () => request<Changelog>('/api/admin/changelog');

// ── Recurring plans ──────────────────────────────────────────────────────────
export const getPlans = () => request<{ plans: Plan[]; unavailable: string }>('/api/admin/plans');
export const getPlan = (id: string) => request<{ plan: Plan; invoices: PlanInvoice[] }>(`/api/admin/plans/${encodeURIComponent(id)}`);
export const cancelPlan = (id: string, immediately: boolean) =>
  request<{ plan: Plan }>(`/api/admin/plans/${encodeURIComponent(id)}/cancel`, { method: 'POST', body: JSON.stringify({ immediately }) });
export const pausePlan = (id: string, paused: boolean) =>
  request<{ plan: Plan }>(`/api/admin/plans/${encodeURIComponent(id)}/pause`, { method: 'POST', body: JSON.stringify({ paused }) });
export const schedulePlan = (id: string, body: { endAt?: string | null; charges?: number | null }) =>
  request<{ plan: Plan }>(`/api/admin/plans/${encodeURIComponent(id)}/schedule`, { method: 'POST', body: JSON.stringify(body) });

export const setupAdmin = (password: string, name?: string) =>
  request<{ ok: true }>('/api/setup', { method: 'POST', body: JSON.stringify({ password, name }) });

export const login = (password: string) =>
  request<{ ok: true }>('/api/login', { method: 'POST', body: JSON.stringify({ password }) });

export const logout = () => request<{ ok: true }>('/api/logout', { method: 'POST' });

// ── Notifications: who gets told what ──────────────────────────────────
// The platform's own alerts matrix stays underneath this (that is the `os` flag, per alert). On top
// of it sits a RECIPIENT LIST crossed with the alert catalogue — one row per person or group, one
// column per alert — because "the reader is offline" and "a donation was refunded" are usually two
// different people, and before this there was nowhere to put the second one.

export type RecipientKind = 'email' | 'phone' | 'group';

/** What became of the last WhatsApp to one RECIPIENT. `refused` is the platform rejecting the
 *  message outright with a reason; the rest are its own delivery states. Null until one was tried. */
export interface WhatsAppSendRecord {
  state: 'queued' | 'sent' | 'failed' | 'expired' | 'refused';
  at: number;
  messageId: string;
  reason: string;
  /** How many alerts of this kind our own pacing held back before this one went. */
  suppressed: number;
  /** Which alert the message was about. */
  alertId: string;
  /** The platform later reported the masjid's WhatsApp link was dead when this went, so "sent"
   *  cannot be believed for it. */
  suspect?: boolean;
}

export interface AlertRecipient {
  id: string;
  kind: RecipientKind;
  /** Lowercased email, digits-only international number, or an approved WhatsApp group id. */
  address: string;
  label: string;
  /** The alert ids this recipient hears about. */
  alerts: string[];
  /** Include the donor's name and email in the body? Groups start with this OFF — see the tooltip
   *  on the screen, and `AlertRecipient.includeNames` on the server for the reasoning. */
  includeNames: boolean;
  lastWhatsApp: WhatsAppSendRecord | null;
}

/** What one alert will ACTUALLY do, once unusable addresses are discounted. */
export interface AlertDelivery {
  os: boolean;
  emails: number;
  phones: number;
  groups: number;
  /** Relay off and nobody subscribed — worth saying out loud on the screen. */
  silent: boolean;
}

export interface AlertSetting {
  id: string;
  label: string;
  description: string;
  /** This alert's body names a donor, so the per-group "include names" switch is relevant to it. */
  carriesDonorIdentity: boolean;
  os: boolean;
  delivery: AlertDelivery;
}

/** A WhatsApp group the admin approved in OpenMasjidOS. `label` is their own nickname for it and is
 *  the only name we are given — show it as-is. */
export interface WhatsAppGroup {
  id: string;
  label: string;
}

/** How hard we may lean on the masjid's WhatsApp number. Theirs to set. */
export interface WhatsAppPacing {
  /** Minimum minutes between two WhatsApps for the SAME alert. 0 = no burst gap. */
  minGapMinutes: number;
  maxPerHour: number;
  maxPerDay: number;
}

export interface PacingLimits {
  minGapMinutes: { min: number; max: number };
  maxPerHour: { min: number; max: number };
  maxPerDay: { min: number; max: number };
}

export interface PacingUsage {
  lastHour: number;
  lastDay: number;
  maxPerHour: number;
  maxPerDay: number;
}

export interface WhatsAppAvailability {
  available: boolean;
  reason: 'ready' | 'not-configured' | 'not-linked' | 'unreachable';
  /** The platform can tell us what became of a message (OpenMasjidOS 0.51.1+). Absent on an older
   *  one, and absent must read as false. */
  outcomes?: boolean;
}

/** Why the link was down. Each needs a different thing done about it, so the admin wording is
 *  driven from this rather than guessed. An unrecognised value reads as `unknown` — the platform
 *  says more may be added. */
export type LinkFailureCause = 'session-expired' | 'needs-relink' | 'key-rejected' | 'unknown';

/** A period when the masjid's WhatsApp link was dead but messages were still reported as sent. */
export interface SuspectWindow {
  from: number;
  to: number;
  cause: LinkFailureCause;
  /** How many of this app's messages the platform reported sent inside it. */
  count: number;
  ids: string[];
  /** The platform's 500-id cap bit, so `ids` is incomplete and `count` is the real number. */
  truncated: boolean;
}

export interface AlertsView {
  alerts: AlertSetting[];
  recipients: AlertRecipient[];
  maxRecipients: number;
  groups: WhatsAppGroup[];
  /** Why the group list is empty, when it is. '' means we asked and none are approved — which is a
   *  different thing from not having been able to ask, and the screen says so. */
  groupsProblem: string;
  pacing: WhatsAppPacing;
  pacingLimits: PacingLimits;
  suspectWindows: SuspectWindow[];
  usage: PacingUsage;
  whatsapp: WhatsAppAvailability;
  embedded: boolean;
  emailStatus: string;
}

export const getAlerts = () => request<AlertsView>('/api/admin/alerts');

/** The platform relay for one alert — the only setting still held per alert. */
export const setAlertRelay = (id: string, os: boolean) =>
  request<AlertsView>(`/api/admin/alerts/${encodeURIComponent(id)}`, { method: 'PUT', body: JSON.stringify({ os }) });

export const addAlertRecipient = (kind: RecipientKind, address: string, label: string) =>
  request<AlertsView>('/api/admin/alerts/recipients', { method: 'POST', body: JSON.stringify({ kind, address, label }) });

export const updateAlertRecipient = (id: string, patch: { label?: string; alerts?: string[]; includeNames?: boolean }) =>
  request<AlertsView>(`/api/admin/alerts/recipients/${encodeURIComponent(id)}`, { method: 'PATCH', body: JSON.stringify(patch) });

export const removeAlertRecipient = (id: string) =>
  request<AlertsView>(`/api/admin/alerts/recipients/${encodeURIComponent(id)}`, { method: 'DELETE' });

export const setWhatsAppPacing = (patch: Partial<WhatsAppPacing>) =>
  request<AlertsView>('/api/admin/alerts/pacing', { method: 'PUT', body: JSON.stringify(patch) });

export const refreshWhatsApp = () => request<AlertsView>('/api/admin/alerts/whatsapp/refresh', { method: 'POST' });

export const dismissSuspectWindow = (from: number) =>
  request<AlertsView>(`/api/admin/alerts/suspect/${from}`, { method: 'DELETE' });

export interface AlertTestResult {
  os: boolean;
  /** How many emails actually went. */
  email: number;
  /** How many WhatsApps were accepted for delivery. */
  whatsapp: number;
  reasons: string[];
  delivered: boolean;
}
export const sendTestAlert = () => request<AlertTestResult>('/api/admin/test-alert', { method: 'POST' });
// ── Payments (in-app Stripe setup) ────────────────────────────────────────────
// The Stripe SECRET key never reaches the browser: the server holds it in memory (fetched
// from the OpenMasjidOS Fabric per process start) and only ever tells us *about* it
// (mode, whether it is set). These types mirror that server-side shape.

/** A masjid postal address (used to name/address the reader's Stripe Terminal Location). */
export interface MasjidAddress {
  line1: string;
  line2: string;
  city: string;
  state: string;
  postalCode: string;
  country: string;
}

/** The masjid details typed into this app. `logo`
 *  + the contact fields are optional and only used on the emailed donation receipt. The clock
 *  settings are what every date on screen, on a receipt and in the CSV is formatted with — the
 *  masjid's, never the viewer's device (app UI spec §10). */
export interface Masjid {
  name: string;
  address: MasjidAddress;
  logo: string;
  email: string;
  phone: string;
  website: string;
  /** IANA time zone, e.g. "America/Chicago". '' until it is first set. */
  timeZone: string;
  clock24h: boolean;
  /** −3..3 days, for a masjid whose Hijri date follows a local sighting. */
  hijriOffset: number;
  /** What OpenMasjidOS says, or null. The fields above are only ever what was typed here ('' = nothing),
   *  so a form can show this without saving it as ours. */
  inherited: { name: string; address: string; email: string; phone: string; website: string; timeZone: string; currency: string } | null;
}

/** Non-secret facts about a set of Stripe keys. `publishableKey` is safe to expose; the
 *  secret is represented only by `hasSecretKey`. `keysMismatch` flags a pk/sk from
 *  different accounts. */
export interface StripePublicStatus {
  publishableKey: string;
  hasSecretKey: boolean;
  mode: 'test' | 'live' | 'unknown';
  configured: boolean;
  keysMismatch: boolean;
}

/** A named Stripe account offered by the OpenMasjidOS Fabric (no keys, just id + label). */
export interface StripeAccountRef {
  id: string;
  label: string;
}

/** The keys actually in effect, plus where they came from. */
export interface ResolvedStripe extends StripePublicStatus {
  source: 'fabric' | 'local';
  label: string;
}

/** The Terminal Location currently registered for the readers. */
export interface TerminalLocationRef {
  id: string;
  name: string;
}

/** A Terminal Location as returned when listing/creating (fuller than the in-use ref). */
export interface TerminalLocation {
  id: string;
  displayName: string;
  address: string;
}

/** The address shape accepted when creating a Terminal Location. */
export interface CreateLocationAddress {
  line1: string;
  line2?: string;
  city?: string;
  state?: string;
  postalCode?: string;
  country: string;
}

/** The full picture the Payments screen renders from. */
export type AccountsProblem = '' | 'none' | 'unreachable';

export interface PaymentsStatus {
  /** Running embedded under OpenMasjidOS (so the Fabric account picker is available). */
  embedded: boolean;
  fabric: {
    available: boolean;
    accounts: StripeAccountRef[];
    /** Why there are none: OpenMasjidOS gave this app none, or it couldn't be asked. */
    problem: AccountsProblem;
    chosenId: string;
    status: StripePublicStatus | null;
  };
  local: StripePublicStatus;
  resolved: ResolvedStripe | null;
  currency: string;
  location: TerminalLocationRef | null;
  masjid: Masjid;
  /** True whenever the keys in effect are test keys — surfaces the TEST MODE badge. */
  testMode: boolean;
}

/** Outcome of a live key check (returned by saving keys and by the test button). */
export interface VerifyResult {
  ok: boolean;
  mode?: string;
  message?: string;
}

/** Saving local keys returns the fresh status plus a verification of what was entered. */
export type SetLocalKeysResult = PaymentsStatus & { verify?: VerifyResult };

/** Outcome of the "test connection" probe (mints a Terminal connection token server-side). */
export interface TestPaymentsResult {
  ok: boolean;
  mode?: string;
  source?: string;
  message?: string;
}

export const getPayments = () => request<PaymentsStatus>('/api/admin/payments');

export const setStripeAccount = (accountId: string) =>
  request<PaymentsStatus>('/api/admin/payments/account', { method: 'PUT', body: JSON.stringify({ accountId }) });

export const setLocalKeys = (body: { publishableKey?: string; secretKey?: string }) =>
  request<SetLocalKeysResult>('/api/admin/payments/local', { method: 'PUT', body: JSON.stringify(body) });

/** Changing to a currency with a different number of decimals (USD → KWD, USD → JPY) rescales every
 *  suggested amount so it means the same thing; `rescaled` says that happened, so the screen can say
 *  so rather than let a $10 tile quietly become 0.100 KWD. */
export const setCurrency = (currency: string) =>
  request<PaymentsStatus & { rescaled?: boolean }>('/api/admin/payments/currency', { method: 'PUT', body: JSON.stringify({ currency }) });

export const getMasjid = () => request<Masjid>('/api/admin/masjid');

export type MasjidPatch = {
  name?: string;
  address?: Partial<MasjidAddress>;
  logo?: string;
  email?: string;
  phone?: string;
  website?: string;
  timeZone?: string;
  clock24h?: boolean;
  hijriOffset?: number;
};

export const saveMasjid = (body: MasjidPatch) => request<Masjid>('/api/admin/masjid', { method: 'PUT', body: JSON.stringify(body) });

// ── Emailed donation receipt + admin alerts (via the OpenMasjidOS Fabric) ────────
/** Whether the OS provider has proven it can send email this process — 'ok' after a successful
 *  send, 'not_configured' when the admin hasn't set up email in OpenMasjidOS, etc. */
export type EmailStatus = 'unknown' | 'ok' | 'not_configured' | 'rate_limited' | 'error' | 'no-fabric';

/** The admin-editable receipt template + read-only status (whether we're embedded + email proven). */
export interface EmailReceipt {
  enabled: boolean;
  subject: string;
  heading: string;
  body: string;
  accent: string;
  embedded: boolean;
  emailStatus: EmailStatus;
}

export const getEmailReceipt = () => request<EmailReceipt>('/api/admin/email-receipt');

export const saveEmailReceipt = (patch: Partial<Pick<EmailReceipt, 'enabled' | 'subject' | 'heading' | 'body' | 'accent'>>) =>
  request<EmailReceipt>('/api/admin/email-receipt', { method: 'PUT', body: JSON.stringify(patch) });

// `sendTestAlert` lives with the other notification calls above — it now follows the SAME per-alert
// routing a real alert does, so what it proves is the admin's actual configuration.

/** Email a sample of the branded receipt, with made-up donation details, to one address — the only
 *  way to see the real thing arrive, and a successful send is what switches branded receipts on. */
export const sendSampleReceipt = (to: string) =>
  request<{ sent: boolean; reason: string }>('/api/admin/email-receipt/test', { method: 'POST', body: JSON.stringify({ to }) });

export const listLocations = () => request<{ locations: TerminalLocation[] }>('/api/admin/payments/locations');

export const createLocation = (body: { displayName?: string; address: CreateLocationAddress }) =>
  request<{ location: TerminalLocation }>('/api/admin/payments/location', { method: 'POST', body: JSON.stringify(body) });

export const chooseLocation = (id: string) =>
  request<{ location: TerminalLocation }>('/api/admin/payments/location', { method: 'PUT', body: JSON.stringify({ id }) });

export const testPayments = () => request<TestPaymentsResult>('/api/admin/payments/test', { method: 'POST' });

// ── Devices (fleet management) ─────────────────────────────────────────────────
// The Devices page pairs, renames, and manages the tablets running the giving screen.
// The server owns the truth (heartbeats, revocation, PIN hash); the browser just renders.

/** A paired kiosk tablet as the Devices page renders it. `createdAt`/`lastSeen` are ISO
 *  strings; `battery`/`readerBattery` are 0–100 (or -1 when unknown). `online` is derived
 *  server-side from the last heartbeat. */
export interface Device {
  id: string;
  name: string;
  /** Where it is in the building; '' when the admin hasn't said. */
  room: string;
  platform: string;
  createdAt: string;
  lastSeen: string;
  /** 0–100, or -1 when the tablet hasn't reported a battery level. */
  battery: number;
  charging: boolean;
  readerStatus: string;
  readerSerial: string;
  readerBattery: number;
  appVersion: string;
  configVersion: number;
  /** True while the kiosk has been asked to flash (identify). */
  identify: boolean;
  revoked: boolean;
  online: boolean;
  /** Forced screen orientation set from here (not the tablet's auto-rotate). */
  orientation: DeviceOrientation;
  /** Which side of the tablet the card reader sits on, so the kiosk can point donors to it during the
   *  card step. 'off' = no hint. */
  nfcSide: DeviceNfcSide;
  /** Whether its screen can be opened from here: 'off' = the permission isn't on at the tablet yet,
   *  'unsupported' = Android is older than 11, '' = its app is older than this feature. */
  remoteScreen: 'ready' | 'off' | 'unsupported' | '';
  /** Google Play Protect on the tablet: 'none' = no Play Store, 'unknown' = Android won't say. */
  playProtect: 'on' | 'off' | 'none' | 'unknown' | '';
  /** Fully locked, so it can install an update by itself. null = its app is too old to be updated from here. */
  isDeviceOwner: boolean | null;
  /** Full tablet control: 'needs_home' = the kiosk isn't the tablet's Home app or fully locked, so Android
   *  might not let it come back; '' = no remote screen, or its app is older than this. */
  fullControl: 'ready' | 'needs_home' | '';
  /** How far an update asked for from here has got; '' = none. */
  update: DeviceUpdate | '';
}

export type DeviceUpdate = 'requested' | 'waiting' | 'downloading' | 'installing' | 'prompt' | 'closed' | 'failed' | 'expired';

/** Kiosk UI rotation in degrees ('0' = as mounted). The tablet rotates its own UI by this angle, so it
 *  works even on tablets that ignore system orientation requests. */
export type DeviceOrientation = '0' | '90' | '180' | '270';

/** Where the reader sits relative to the giving screen. Left/right suit a landscape mount; top/bottom
 *  are for a portrait one, where the reader is usually above or below rather than beside the screen. */
export type DeviceNfcSide = 'off' | 'left' | 'right' | 'top' | 'bottom';

/** One structured log line from a kiosk (payments, reader events, errors). */
export interface DeviceLog {
  ts: string;
  level: 'info' | 'warn' | 'error';
  event: string;
  detail: string;
}

/** A single-use pairing code the volunteer types into the tablet app (TTL ~10 min). */
export interface PairCode {
  /** Six digits. */
  code: string;
  /** Epoch milliseconds when the code stops working. */
  expiresAt: number;
}

export const getDevices = () => request<{ devices: Device[] } & RemoteAllowed>('/api/admin/devices');

// ── Remote screen (remoteScreen.tsx) ──
export interface RemoteAllowed {
  remoteScreenAllowed: boolean;
  /** Android's settings and every other app too. */
  remoteFullAllowed: boolean;
}
export type RemoteAction = 'back' | 'home' | 'recents' | 'shade' | 'settings' | 'return' | 'android' | 'notifications' | 'quick';
/** Places are 0..1 across the tablet's real screen, in the picture they were aimed at. */
export type RemoteInput =
  | { kind: 'tap'; picture: number; x: number; y: number }
  | { kind: 'drag'; picture: number; x: number; y: number; x2: number; y2: number; ms: number }
  | { kind: 'action'; picture: number; action: RemoteAction }
  | { kind: 'text'; picture: number; text: string }
  | { kind: 'key'; picture: number; key: 'enter' | 'backspace' }
  | { kind: 'stay' };
export interface RemoteSession {
  session: string;
  full: boolean;
  /** Android 13 or newer, so typing works. */
  typing: boolean;
  /** It is switched on, but not for this tablet: 'needs_home' or 'old_app'. */
  fullWhyNot: string;
}
export interface RemoteView {
  state: 'connecting' | 'live' | 'paused_for_payment' | 'paused_private' | 'ended';
  reason?: string;
  seq: number;
  picture: number;
  /** How far clockwise the kiosk draws itself turned. */
  rotation: number;
  /** The app in front instead of the kiosk ('' = the kiosk). Only with full tablet control. */
  app: string;
  /** They asked for the notification shade, and the tablet didn't open it. */
  noShade: boolean;
  idleLeftMs: number;
}

const remotePath = (id: string, session = '') =>
  `/api/admin/devices/${encodeURIComponent(id)}/remote${session && `/${encodeURIComponent(session)}`}`;

export const setRemoteScreen = (change: { allow?: boolean; full?: boolean }) =>
  request<RemoteAllowed>('/api/admin/remote-screen', { method: 'PUT', body: JSON.stringify(change) });

export const startRemoteScreen = (id: string, takeOver: boolean) =>
  request<RemoteSession | { busy: string }>(remotePath(id), { method: 'POST', body: JSON.stringify({ takeOver }) });

/** `keepalive` so it still goes out when the page is being closed. If it doesn't, the server notices. */
export const endRemoteScreen = (id: string, session: string): void => {
  request(remotePath(id, session), { method: 'DELETE', keepalive: true }).catch(() => {});
};

export const remoteInput = (id: string, session: string, input: RemoteInput) =>
  request<{ ok: true }>(`${remotePath(id, session)}/input`, { method: 'POST', body: JSON.stringify(input) });

/** The next picture or change of state after `after`. Takes up to 10 seconds when nothing happens. */
export async function remoteView(id: string, session: string, after: number, signal: AbortSignal): Promise<{ about: RemoteView; jpeg: Blob | null }> {
  const path = `${remotePath(id, session)}/frame?after=${after}`;
  const res = await send(path, { signal });
  if (!res.ok) throw await failure(res, path, 'Couldn’t show the kiosk’s screen. Please try again.');
  const about = res.headers.get('x-remote-about');
  if (about) return { about: JSON.parse(about) as RemoteView, jpeg: await res.blob() };
  return { about: ((await res.json()) as { data: RemoteView }).data, jpeg: null };
}

export const createPairCode = () => request<PairCode>('/api/admin/devices/pair-code', { method: 'POST' });

/** Remote-adoption status: whether the OpenMasjidOS is exposing us over its Cloudflare tunnel
 *  (`available` + `publicUrl`), and our own opt-in gate (`allowAdoption`, off by default). */
export interface RemoteInfo {
  available: boolean;
  publicUrl: string;
  basePath: string;
  allowAdoption: boolean;
}

export const getRemoteInfo = () => request<RemoteInfo>('/api/admin/remote');

export const setRemoteAdoption = (allowAdoption: boolean) =>
  request<{ allowAdoption: boolean }>('/api/admin/remote', { method: 'PUT', body: JSON.stringify({ allowAdoption }) });

export const renameDevice = (id: string, name: string, room: string) =>
  request<Device>(`/api/admin/devices/${encodeURIComponent(id)}`, { method: 'PUT', body: JSON.stringify({ name, room }) });

/** Set a kiosk's forced screen orientation (delivered to the tablet on its next check-in). */
export const setDeviceOrientation = (id: string, orientation: DeviceOrientation) =>
  request<Device>(`/api/admin/devices/${encodeURIComponent(id)}`, { method: 'PUT', body: JSON.stringify({ orientation }) });

/** Set which side of the tablet the card reader sits on (delivered to the tablet on its next check-in). */
export const setDeviceNfcSide = (id: string, nfcSide: DeviceNfcSide) =>
  request<Device>(`/api/admin/devices/${encodeURIComponent(id)}`, { method: 'PUT', body: JSON.stringify({ nfcSide }) });

export const revokeDevice = (id: string) =>
  request<{ ok: true }>(`/api/admin/devices/${encodeURIComponent(id)}`, { method: 'DELETE' });

export const identifyDevice = (id: string) =>
  request<{ ok: true }>(`/api/admin/devices/${encodeURIComponent(id)}/identify`, { method: 'POST' });

/** Ask a kiosk to update its app; it does so once nobody is using it. */
export const updateDevice = (id: string) =>
  request<Device>(`/api/admin/devices/${encodeURIComponent(id)}/update`, { method: 'POST' });

export const getDeviceLogs = (id: string) =>
  request<{ logs: DeviceLog[] }>(`/api/admin/devices/${encodeURIComponent(id)}/logs`);

/** Set (4–8 digits) or clear (empty string) the kiosk exit PIN. The server hashes it and
 *  syncs it to every kiosk; a non-empty, non-4–8-digit value 400s. */
export const setKioskPin = (pin: string) =>
  request<{ set: boolean }>('/api/admin/pin', { method: 'PUT', body: JSON.stringify({ pin }) });

// ── Giving-screen designer ──────────────────────────────────────────────────────
// The amounts/messages the kiosk shows. Amounts are integer MINOR units (no float ever reaches
// Stripe). Saving pushes live: kiosks pick up the change on their next heartbeat.
export type PromptPolicy = 'off' | 'optional' | 'required';

/** Campaign-tab size on the kiosk. 'medium' matches the original hardcoded size. */
export type TabSize = 'small' | 'medium' | 'large' | 'xlarge';

export interface GivingConfig {
  presetsMinor: number[];
  allowCustom: boolean;
  customMinMinor: number;
  customMaxMinor: number;
  monthlyEnabled: boolean;
  /** Allow keyed/manual card entry (Stripe's on-device card form) as well as / instead of the reader. */
  manualEntryEnabled: boolean;
  namePolicy: PromptPolicy;
  emailPolicy: PromptPolicy;
  thankYouMessage: string;
  /** Force the tablet to maximum screen brightness (a wall kiosk should be as bright as possible). */
  maxBrightness: boolean;
  /** Small tagline shown at the bottom of the kiosk giving screen ('' hides it). */
  footerText: string;
  /** Size of the campaign tabs across the top of the kiosk (shown only with 2+ campaigns).
   *  'medium' is the original size. */
  tabSize: TabSize;
  /** When a donation is at/above this many MINOR units, the kiosk gently suggests a cheaper
   *  alternative (bank transfer / Zelle QR) before the card. 0 disables the prompt. */
  largeAmountThresholdMinor: number;
  /** The note shown on that large-amount screen (bank details / instructions). */
  largeAmountNote: string;
  /** '/uploads/…' | 'https://…' | '' — an optional QR/image on the large-amount screen. */
  largeAmountImage: string;
  /** Play a fireworks celebration on the thank-you screen after a successful donation. */
  celebrateEnabled: boolean;
  /** Only celebrate when the gift is at least this many MINOR units (0 = celebrate every gift). */
  celebrateThresholdMinor: number;
}

/** Per-campaign kiosk appearance: 'light' (bright), 'dark', or 'auto' (bright unless a dark bg image). */
export type CampaignTheme = 'auto' | 'light' | 'dark';

/** Campaign type — required; drives the card-fee rule. Donation: admin may offer fee-covering.
 *  Zakat: fee always covered by the donor. Tuition: admin chooses whether to require it. */
export type CampaignType = 'donation' | 'zakat' | 'tuition';

/** The full giving-designer state: the giving config + the currency and masjid name that share the
 *  same live-push mechanism. */
export interface GivingSettings {
  giving: GivingConfig;
  currency: string;
  /** Typed here; '' = the inherited one is used. */
  masjidName: string;
  inheritedMasjidName: string;
}

/** Fields the designer can save (all optional — send only what changed). */
export type GivingPatch = Partial<GivingConfig> & { masjidName?: string };

export const getGiving = () => request<GivingSettings>('/api/admin/giving');

export const saveGiving = (body: GivingPatch) =>
  request<GivingSettings>('/api/admin/giving', { method: 'PUT', body: JSON.stringify(body) });

// ── Campaigns (giving appeals shown as kiosk tabs) ────────────────────────────────
// Each appeal is its own giving screen: its amounts, color, images, thank-you, monthly /
// cover-fees, and (optionally) its own Stripe account. The MAIN campaign is always shown on
// the kiosk (even when `live` is off) and can't be deleted. Amounts are integer MINOR units.
export interface Campaign {
  id: string;
  title: string;
  /** Required campaign type — drives the card-fee rule (see coverFees/forceCoverFees). */
  type: CampaignType;
  description: string;
  /** '#rrggbb' background color for this tab, or '' to inherit. Drives the giving-screen gradient. */
  primaryColor: string;
  /** '#rrggbb', or '' to inherit the default accent. Drives the tiles' "Donate" band + buttons. */
  accentColor: string;
  /** '/uploads/…' | 'https://…' | '' — this tab's full-screen background. */
  backgroundImage: string;
  coverImage: string;
  logo: string;
  presetsMinor: number[];
  allowCustom: boolean;
  customMinMinor: number;
  customMaxMinor: number;
  monthlyEnabled: boolean;
  coverFees: boolean;
  /** Zakat-only: forces every donation on this campaign to cover the card fee (the donor is
   *  told fees must be covered because it's Zakat). Implies coverFees. */
  forceCoverFees: boolean;
  /** A gift of at least this many MINOR units needs the donor's name and email. 0 = off. */
  donorInfoThresholdMinor: number;
  /** '' inherits the global default thank-you. */
  thankYouMessage: string;
  /** Kiosk appearance for this tab. */
  theme: CampaignTheme;
  /** Which kiosks show this campaign. Empty = all kiosks; otherwise only these device ids. */
  deviceIds: string[];
  /** '' = the primary (reader) Stripe account. */
  stripeAccountId: string;
  live: boolean;
  isMain: boolean;
  sortOrder: number;
  createdAt: string;
  /** Only on an appeal that comes from OpenMasjid Donations. */
  shared?: {
    /** Its id there. */
    appealId: string;
    /** Why it isn't on the kiosks; '' = it is. */
    hold: '' | 'hidden' | 'account' | 'amounts';
    /** Set here, '' = Donations' is used. The fields above are the two put together. */
    own: AppealOverrides;
    theirs: AppealOverrides;
  };
}
type AppealOverrides = Pick<Campaign, 'thankYouMessage' | 'backgroundImage' | 'logo'>;

/** Where the kiosks' appeals come from. The optional fields are there while that is Donations. */
export interface AppealsInfo {
  source: 'local' | 'donations';
  /** Under OpenMasjidOS, so there may be a Donations to share with. */
  available: boolean;
  sync?: { answeredAt: string; updatedAt: string; problem: '' | 'silent' | 'old' | 'currency'; theirCurrency: string; theirTestMode: boolean | null };
  testMode?: boolean | null;
  /** The main appeal an admin chose, when it can't be shown any more. */
  lostMain?: string;
  own?: Campaign[];
}
export interface AppealsPreview {
  appeals: Campaign[];
  own: Campaign[];
  theirTestMode: boolean | null;
  testMode: boolean | null;
}

/** The editable subset sent when creating/updating a campaign (title required on create). */
export type CampaignPatch = Partial<
  Pick<
    Campaign,
    | 'title'
    | 'type'
    | 'description'
    | 'primaryColor'
    | 'accentColor'
    | 'backgroundImage'
    | 'coverImage'
    | 'logo'
    | 'presetsMinor'
    | 'allowCustom'
    | 'customMinMinor'
    | 'customMaxMinor'
    | 'monthlyEnabled'
    | 'coverFees'
    | 'forceCoverFees'
    | 'donorInfoThresholdMinor'
    | 'thankYouMessage'
    | 'theme'
    | 'deviceIds'
    | 'stripeAccountId'
    | 'live'
  >
>;

/** Everything the Campaigns editor renders from: the campaigns (already sorted main first), the
 *  currency, and the Stripe accounts a campaign can settle to (empty when standalone). */
export interface CampaignsData {
  campaigns: Campaign[];
  appeals: AppealsInfo;
  currency: string;
  /** The paired kiosks a campaign can be targeted at ("show on which kiosk"). */
  devices: { id: string; name: string }[];
  accounts: StripeAccountRef[];
  accountsProblem: AccountsProblem;
  /** The reader (primary) account id; a campaign on a different account is keyed-entry only. */
  primaryAccountId: string;
  /** A Stripe account is configured on this device (the standalone fallback). */
  hasLocal: boolean;
  /** Kiosk-wide bottom tagline (shown on the giving screen), so the campaign preview can mirror it. */
  footerText: string;
}

/** How tuition stands with OpenMasjid Students. */
export interface TuitionLink {
  state: 'ready' | 'off' | 'not-installed' | 'unreachable' | 'standalone';
  schoolName: string;
  currency: string;
  /** Students' own policy: the payer covers the card fee. */
  payerCoversFee: boolean;
  /** Whether the reader's Stripe account is the one Students chose. Kiosks take no tuition on 'different' or
   *  'unknown' (Students hasn't answered, or our keys can't be had); 'unnamed' = Students chose none. */
  account: 'same' | 'different' | 'unnamed' | 'unknown';
  accountLabel: string;
  /** '' when this app wasn't given that account, so doesn't know its name. */
  studentsAccountLabel: string;
  hasAppeal: boolean;
}
export const getTuitionLink = () => request<TuitionLink>('/api/admin/tuition');

export const previewAppeals = () => request<AppealsPreview>('/api/admin/appeals/preview', { method: 'POST' });
export const setAppealsSource = (body: { source: 'local' | 'donations'; mainId?: string; copy?: Record<string, string> }) =>
  request<{ ok: true }>('/api/admin/appeals/source', { method: 'PUT', body: JSON.stringify(body) });
export const syncAppeals = () => request<unknown>('/api/admin/appeals/sync', { method: 'POST' });

export const getCampaigns = () => request<CampaignsData>('/api/admin/campaigns');

export const createCampaign = (patch: CampaignPatch) =>
  request<{ campaign: Campaign }>('/api/admin/campaigns', { method: 'POST', body: JSON.stringify(patch) });

export const updateCampaign = (id: string, patch: CampaignPatch) =>
  request<{ campaign: Campaign }>(`/api/admin/campaigns/${encodeURIComponent(id)}`, { method: 'PUT', body: JSON.stringify(patch) });

export const deleteCampaign = (id: string) =>
  request<{ ok: true }>(`/api/admin/campaigns/${encodeURIComponent(id)}`, { method: 'DELETE' });

export const reorderCampaigns = (ids: string[]) =>
  request<{ campaigns: Campaign[] }>('/api/admin/campaigns/reorder', { method: 'POST', body: JSON.stringify({ ids }) });

export const setMainCampaign = (id: string) =>
  request<{ campaigns: Campaign[] }>(`/api/admin/campaigns/${encodeURIComponent(id)}/main`, { method: 'POST' });

/** Upload ONE image (background / cover / logo) and get back its '/uploads/…' URL. Uses fetch +
 *  FormData (the server wants multipart, not JSON) and unwraps { data: { url } }, throwing the
 *  friendly { error } on failure (too big, wrong type, or an expired session). */
export async function uploadImage(file: File): Promise<string> {
  const form = new FormData();
  form.append('file', file);
  const res = await send('/api/admin/upload', { method: 'POST', body: form });
  if (!res.ok) throw await failure(res, '/api/admin/upload', 'That image couldn’t be uploaded — please try another.');
  const body = (await res.json().catch(() => ({}))) as { data?: { url: string }; error?: string };
  if (body.error || !body.data) throw new ApiError(body.error || 'That image couldn’t be uploaded — please try another.', res.status);
  return body.data.url;
}

// ── Donations log + totals + CSV ────────────────────────────────────────────────
/** A recorded donation (recorded only after the server verified it with Stripe). Amounts are
 *  integer MINOR units; `createdAt` is ISO; `deviceName` is '' if that kiosk was removed. */
export interface Donation {
  id: string;
  paymentIntentId: string;
  deviceId: string;
  deviceName: string;
  campaignId: string;
  campaignTitle: string;
  amountMinor: number;
  currency: string;
  kind: string; // 'one_time' | 'monthly'
  status: string; // 'succeeded' | other
  donorName: string;
  donorEmail: string;
  chargeId: string;
  /** How much has been given back, in the same minor units as `amountMinor`. 0 = untouched;
   *  equal to `amountMinor` = refunded in full; anything between = a partial. */
  refundedMinor: number;
  refundId: string;
  refundedAt: string;
  refundReason: string;
  createdAt: string;
}

/** Succeeded-donation totals (integer minor units) + a per-kiosk breakdown. NET OF REFUNDS — a
 *  refunded gift stops counting toward the amounts, though it still counts in `count`. */
export interface DonationTotals {
  today: number;
  thisWeek: number;
  thisMonth: number;
  allTime: number;
  count: number;
  average: number;
  byDevice: { deviceId: string; deviceName: string; amountMinor: number; count: number }[];
}

export interface DonationsData {
  donations: Donation[];
  totals: DonationTotals;
  currency: string;
}

export const getDonations = () => request<DonationsData>('/api/admin/donations');

/** What the server did after a refund — enough for the UI to tell the admin the whole truth in one
 *  go, including the two things they'd otherwise have to guess: whether the donor actually got an
 *  email, and whether a monthly plan is still running. */
export interface RefundResult {
  donation: Donation;
  refundedMinor: number;
  fullyRefunded: boolean;
  donorEmailed: boolean;
  donorEmailAddress: string;
  /** True when this donation was a monthly — refunding a payment does NOT cancel the standing order. */
  monthlyStillLive: boolean;
  /** Stripe's refund status: usually 'succeeded', occasionally 'pending' for slower methods. */
  status: string;
  /** False when this was a retry and the first try had gone through after all. */
  news: boolean;
}

/** Refund a donation. `amountMinor` omitted = give back everything not already refunded. `attempt` is the
 *  same for a retry and different for a new refund: it is what stops the money going back twice. */
export const refundDonation = (id: string, body: { amountMinor?: number; reason?: string; attempt: string }) =>
  request<RefundResult>(`/api/admin/donations/${encodeURIComponent(id)}/refund`, { method: 'POST', body: JSON.stringify(body) });

/** Fetch the donations CSV as a Blob. Uses fetch (not a plain <a download>) so an expired session
 *  surfaces an error instead of silently saving the 401 JSON body as "donations.csv". */
export async function fetchDonationsCsv(): Promise<Blob> {
  const res = await send('/api/admin/donations.csv', { headers: { accept: 'text/csv' } });
  if (!res.ok) throw await failure(res, '/api/admin/donations.csv', 'Couldn’t export the donations just now. Please try again.');
  return res.blob();
}
