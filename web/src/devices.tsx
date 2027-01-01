// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 OpenMasjid-Solutions

/** The Kiosks (fleet) page. A volunteer pairs a tablet by generating a short code, then sees each kiosk's
 *  live status in the list, and in its side panel flashes it to spot it, reads its recent activity,
 *  renames, turns or removes it. The PIN staff use to leave the giving screen is a panel here too. Polls
 *  every ~10s. Every call fails soft to a friendly inline message — the page never crashes.
 *
 *  The server address box lives in serverAddress.tsx, because the public /new page shows it too
 *  and must not load this whole screen to do so. */
import {
  useCallback,
  useEffect,
  useId,
  useRef,
  useState,
  type MouseEvent,
  type ReactNode,
} from 'react';
import {
  Download,
  Globe,
  LayoutList,
  Loader2,
  MonitorSmartphone,
  MonitorUp,
  OctagonAlert,
  Plus,
  ScrollText,
  SlidersHorizontal,
  Trash2,
  TriangleAlert,
  Wifi,
  Zap,
} from 'lucide-react';
import {
  createPairCode,
  errorText,
  getAppInfo,
  getCampaigns,
  getDeviceLogs,
  getDevices,
  getRemoteInfo,
  identifyDevice,
  renameDevice,
  revokeDevice,
  setDeviceOrientation,
  setDeviceNfcSide,
  setRemoteAdoption,
  setRemoteScreen,
  updateDevice,
  type DeviceOrientation,
  type DeviceNfcSide,
  setKioskPin,
  type Campaign,
  type Device,
  type DeviceLog,
  type DeviceUpdate,
  type PairCode,
  type RemoteAllowed,
  type RemoteInfo,
} from './api';
import { BASE, withBase } from './base';
import { versionNewer } from './changelog';
import { DataTable, Facts, Page, Panel, type Column } from './console';
import { DEFAULT_CAMPAIGN_ACCENT } from './contrast';
import { formatDate, formatDateTime, relativeTime } from './dates';
import { OsText } from './osLink';
import { RemoteScreenModal } from './remoteScreen';
import type { Ready } from './routes';
import { CopyableAddress, ServerAddress } from './serverAddress';
import { figures, ResultLine, Skeleton, Toggle, useClock, useReturnFocus } from './ui';
import { holdUnsaved } from './unsaved';

/** Which campaigns a given kiosk is currently showing — mirrors the server's getKioskConfig filter: the
 *  main campaign always shows; others show when live AND targeted at all kiosks ([]) or this device. */
function campaignsForDevice(campaigns: Campaign[], deviceId: string): Campaign[] {
  return campaigns.filter(
    (c) => (c.live || c.isMain) && (c.isMain || c.deviceIds.length === 0 || c.deviceIds.includes(deviceId)),
  );
}

/** Client-side hop to the public /new setup page (same pattern as App.tsx's navigate). */
function goNew(e: MouseEvent<HTMLAnchorElement>) {
  e.preventDefault();
  history.pushState(null, '', withBase('/new'));
  window.dispatchEvent(new PopStateEvent('popstate'));
}

/** Turn a raw reader status into plain words, but keep anything we don't recognize — with its
 *  underscores taken out, so a status a newer tablet adds still reads as words, not as an id.
 *
 *  The keys are every value the tablet actually sends (ReaderManager.statusForHeartbeat: connected,
 *  connecting, discovering, updating, error, not_connected), plus the older spellings a kiosk still on
 *  a previous version may report. This map used to know only the older ones, so the commonest idle
 *  state of all read "Reader: not_connected". server/src/commands.ts readerWords answers the same
 *  question for WhatsApp in its own shorter form; a status added here belongs there too. */
function readerLabel(s: string): string {
  const map: Record<string, string> = {
    connected: 'connected',
    ready: 'ready',
    connecting: 'connecting…',
    discovering: 'looking for it…',
    updating: 'updating — keep it charged',
    error: 'has a problem — check it at the tablet',
    not_connected: 'not connected',
    disconnected: 'not connected',
    offline: 'not connected',
    none: 'not set up',
    '': 'not set up',
  };
  const key = (s || '').toLowerCase();
  return own(map, key) ? map[key] : s.replace(/_/g, ' ');
}

const sentence = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

/** A key of THIS table, not of every object: the status and event strings come from the tablet, and
 *  a plain `map[s]` hands back Object.prototype for "__proto__" — an object React refuses to render,
 *  which would take the whole Kiosks page down with it. */
const own = (map: Record<string, string>, key: string) => Object.prototype.hasOwnProperty.call(map, key);

/**
 * What a kiosk's activity-log events mean, in words (spec §9). The events are ids — the tablet's
 * `repo.log(level, event, detail)` calls, plus the few the server writes itself (index.ts addLogs) —
 * and `donation_collect_failed` is written for a developer, not for a trustee trying to work out why
 * the foyer kiosk had a bad Friday. The id is not thrown away: it sits under "Technical details" with
 * the raw detail, which is exactly where someone helping over the phone will ask them to look.
 *
 * An event not listed here (a newer tablet, say) falls back to its id with the underscores taken
 * out, rather than to nothing.
 */
const EVENT_WORDS: Record<string, string> = {
  // Pairing and the kiosk itself
  paired: 'Paired with this server',
  pair_rejected: 'Pairing code wasn’t accepted',
  pair_cert: 'Couldn’t pair — the secure connection didn’t check out',
  revoked: 'Removed from this server',
  kiosk_unlocked: 'Staff unlocked the kiosk',
  kiosk_settings_opened_remotely: 'An admin opened Kiosk Settings from the panel',
  pin_failed: 'Wrong exit PIN entered',
  remote_screen_started: 'An admin opened this kiosk’s screen',
  remote_screen_ended: 'An admin’s view of this kiosk’s screen ended',
  remote_app_opened: 'An admin opened an app on this tablet',
  remote_screen_setting: 'Remote screen was switched on or off',
  remote_full_setting: 'Full tablet control was switched on or off',
  app_update_requested: 'App update started at the tablet',
  kiosk_update_requested: 'An admin asked this kiosk to update its app',
  app_update_download_failed: 'App update didn’t download',
  app_update_install_failed: 'App update didn’t install by itself',
  app_update_not_installed: 'The Update prompt was closed without installing',
  // The card reader
  reader_scan: 'Looking for a card reader',
  reader_scan_start: 'Looking for a card reader',
  reader_scan_failed: 'Couldn’t look for a card reader',
  reader_found: 'Found a card reader',
  reader_connect: 'Connecting to a card reader',
  reader_connect_start: 'Connecting to the card reader',
  reader_auto_connect: 'Reconnecting to the card reader',
  reader_connect_retry: 'Trying the card reader again',
  reader_connected: 'Card reader connected',
  reader_connect_failed: 'Card reader wouldn’t connect',
  reader_disconnect: 'Staff disconnected the card reader',
  reader_disconnected: 'Card reader disconnected',
  reader_health_stale: 'Card reader stopped answering — reconnecting',
  reader_no_permission: 'Card reader needs a permission on the tablet',
  reader_low_battery: 'Card reader battery is low',
  reader_token_ok: 'Card reader ready to take payments',
  reader_token_failed: 'Card reader couldn’t get ready to take payments',
  reader_reregister: 'Moving the card reader to another Stripe account',
  reader_reregister_failed: 'Couldn’t move the card reader to another Stripe account',
  reader_account_switch_failed: 'Card reader couldn’t switch Stripe account — the card was typed instead',
  reader_update_available: 'Card reader update available',
  reader_update_install: 'Card reader update started',
  reader_update_installing: 'Card reader updating — keep it charged',
  reader_update_finished: 'Card reader update finished',
  // Donations
  donation_started: 'Donation started',
  donation_succeeded: 'Donation received',
  donation_create_failed: 'Couldn’t start a donation',
  donation_collect_failed: 'Card wasn’t read',
  donation_manual_failed: 'Typed card didn’t go through',
  donation_not_succeeded: 'Donation didn’t go through',
  payment_create_failed: 'Stripe wouldn’t start a payment',
  complete_failed: 'Couldn’t confirm a payment with Stripe',
  payment_unconfirmed: 'Card was read, but the payment isn’t confirmed yet',
  payment_confirmed_late: 'An unconfirmed payment went through after all',
  payment_failed_late: 'An unconfirmed payment didn’t go through',
  // Monthly plans (written by the server)
  monthly_customer_failed: 'Couldn’t save the donor’s details for a monthly plan',
  monthly_intent_rejected: 'Stripe wouldn’t set up a monthly plan',
  monthly_setup_failed: 'Monthly plan wasn’t set up',
  plan_record_failed: 'Monthly plan started at Stripe but wasn’t saved here',
  // Tuition
  tuition_started: 'Tuition payment started',
  tuition_succeeded: 'Tuition payment received',
  tuition_fee_quoted: 'Card fee shown for a tuition payment',
  tuition_fee_declined: 'Tuition payment stopped at the card fee',
  tuition_create_failed: 'Couldn’t start a tuition payment',
  tuition_collect_failed: 'Tuition payment: card wasn’t read',
  tuition_not_succeeded: 'Tuition payment didn’t go through',
  tuition_paused: 'Tuition not taken: Stripe account not confirmed',
  tuition_pi_failed: 'Stripe wouldn’t start a tuition payment',
  tuition_not_recorded: 'Tuition was charged but isn’t in Students',
};

function eventWords(event: string, level: DeviceLog['level']): string {
  // The one event whose meaning turns on its level: the tablet logs the end of a reader update either
  // way, as an error when it failed — and "Error: … update finished" contradicts itself.
  if (event === 'reader_update_finished' && level === 'error') return 'Card reader update didn’t finish';
  if (own(EVENT_WORDS, event)) return EVENT_WORDS[event];
  const words = event.replace(/_/g, ' ').trim();
  return words ? sentence(words) : 'Unnamed event';
}

// ── Add a kiosk ────────────────────────────────────────────────────────────────
function AddKiosk({ remote }: { /** A link asked for the "another site" half. */ remote: boolean }) {
  const [mode, setMode] = useState<'local' | 'remote'>(remote ? 'remote' : 'local');
  return (
    <>
      <p className="muted">Link a tablet on this network, or a tablet at another site over the internet.</p>

      {/* Two pressed-or-not buttons, not tabs: this used to claim role="tablist", which promises
          arrow keys, a roving tab stop and a tabpanel — none of which it had (spec §7). */}
      <div className="c-seg" role="group" aria-label="Where is the tablet?">
        <button
          type="button"
          aria-pressed={mode === 'local'}
          onClick={() => setMode('local')}
        >
          <Wifi size={15} aria-hidden="true" /> On this network
        </button>
        <button
          type="button"
          aria-pressed={mode === 'remote'}
          onClick={() => setMode('remote')}
        >
          <Globe size={15} aria-hidden="true" /> Remote (another site)
        </button>
      </div>

      {mode === 'local' ? <LocalAdopt /> : <RemoteAdopt />}
    </>
  );
}

/** Pair a tablet on the SAME network: type the LAN server address + a 6-digit code. */
function LocalAdopt() {
  const [pair, setPair] = useState<PairCode | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const generate = async () => {
    // aria-disabled rather than disabled while busy: disabling the button a keyboard user just
    // pressed throws their focus back to the top of the page (spec §7).
    if (busy) return;
    setErr('');
    setBusy(true);
    try {
      setPair(await createPairCode());
    } catch (e) {
      setErr(errorText(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <>
      <p>
        First install the app from the{' '}
        <a href={withBase('/new')} onClick={goNew}>
          setup page
        </a>
        . Then, on the tablet, enter your <strong>server address</strong> and a <strong>pairing code</strong>:
      </p>
      {BASE ? (
        // Opened from outside the masjid (only the tunnel serves us under a base path): this page's own
        // origin is the OpenMasjidOS dashboard's public hostname, and a tablet that typed it would pair
        // with nothing. The masjid's own address is one this browser cannot see from here.
        <div className="field" style={{ marginBlockEnd: '0.9rem' }}>
          <span className="label">Server address <span className="faint">(type this on the tablet)</span></span>
          <p className="note-amber">
            You’re managing Kiosk from outside the masjid, so this page can’t show its address on the masjid’s
            network. On the tablet, type the <code dir="ltr">https://</code> address you open Kiosk at when you’re at
            the masjid — or choose <strong>Remote (another site)</strong> to pair it over the internet instead.
          </p>
        </div>
      ) : (
        <ServerAddress />
      )}
      {pair ? (
        <PairCodeDisplay pair={pair} onNew={() => void generate()} busy={busy} />
      ) : (
        <button data-add-kiosk className="c-btn c-btn--solid" onClick={() => void generate()} aria-disabled={busy}>
          {busy ? (
            <>
              <Loader2 size={16} className="spin" aria-hidden="true" /> Preparing…
            </>
          ) : (
            <>
              <Plus size={16} aria-hidden="true" /> Add kiosk
            </>
          )}
        </button>
      )}
      {err && <ResultLine ok={false}>{err}</ResultLine>}
    </>
  );
}

/** Pair a tablet at ANOTHER site over the OpenMasjidOS Cloudflare tunnel. Needs remote access on
 *  (OpenMasjidOS → Settings) AND the admin's opt-in "Allow remote adoption" here. The admin-facing
 *  words say "over the internet" instead: "tunnel" and "adoption" are ours, not a volunteer's. */
function RemoteAdopt() {
  const [info, setInfo] = useState<RemoteInfo | null>(null);
  const [loadErr, setLoadErr] = useState('');
  const [checking, setChecking] = useState(false);
  const [checked, setChecked] = useState(0);
  const [saving, setSaving] = useState(false);
  const [pair, setPair] = useState<PairCode | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const wrapRef = useRef<HTMLDivElement>(null);

  const load = useCallback(async () => {
    try {
      setInfo(await getRemoteInfo());
      setLoadErr('');
    } catch (e) {
      setLoadErr(errorText(e));
    }
  }, []);
  useEffect(() => {
    void load();
  }, [load]);

  // "Try again" and "Check again" are the only retries there are — this loads once, and the words
  // used to promise "trying again shortly" with nothing behind them (spec §9: the next step you name
  // must really exist).
  const recheck = async () => {
    if (checking) return;
    setChecking(true);
    await load();
    setChecking(false);
    setChecked((n) => n + 1);
  };
  // A recheck can swap the whole stage (the error gives way to the switch, the "isn't on yet" note
  // to the address), taking the pressed button with it. Put focus on the first control of what
  // replaced it, instead of leaving it on <body> (spec §7). If the button is still there, it still
  // has focus, and this leaves it alone.
  useEffect(() => {
    if (!checked) return;
    const el = wrapRef.current;
    if (el && !el.contains(document.activeElement)) {
      el.querySelector<HTMLElement>('button, a[href], input, select')?.focus();
    }
  }, [checked]);

  const toggle = async (on: boolean) => {
    // Not disabled while saving, for the same reason as the buttons: it is the control with focus.
    if (saving) return;
    setSaving(true);
    setErr('');
    try {
      await setRemoteAdoption(on);
      if (!on) setPair(null);
      await load();
    } catch (e) {
      setErr(errorText(e));
    } finally {
      setSaving(false);
    }
  };
  const generate = async () => {
    if (busy) return;
    setErr('');
    setBusy(true);
    try {
      setPair(await createPairCode());
    } catch (e) {
      setErr(errorText(e));
    } finally {
      setBusy(false);
    }
  };

  let body: ReactNode;
  if (!info) {
    body = loadErr ? (
      <>
        <p className="hint">We couldn’t check remote access just now. {loadErr}</p>
        <button type="button" className="c-btn c-btn--quiet c-btn--sm" onClick={() => void recheck()} aria-disabled={checking}>
          {checking ? 'Checking…' : 'Try again'}
        </button>
      </>
    ) : (
      <Skeleton rows={2} height="1.1rem" widths={['100%', '65%']} label="Checking remote access…" />
    );
  } else if (!info.available) {
    body = (
      <div className="empty-state">
        <div className="empty-emblem" aria-hidden="true">
          <Globe size={26} />
        </div>
        <p className="empty-title">Remote access isn't on yet</p>
        <p className="muted" style={{ maxWidth: '32rem', lineHeight: 1.55 }}>
          <OsText text="To pair a tablet at another site, first turn it on in OpenMasjidOS → Settings → Remote access, and switch it on for OpenMasjid Kiosk there. Then check again here — the internet address to type on the tablet will appear." />
        </p>
        <button type="button" className="c-btn c-btn--quiet c-btn--sm" onClick={() => void recheck()} aria-disabled={checking}>
          {checking ? 'Checking…' : 'Check again'}
        </button>
      </div>
    );
  } else {
    body = (
      <>
        <Toggle
          label="Let tablets at other sites pair"
          hint={
            <>
              Off, no tablet can pair over the internet. Turn it on to let a tablet at another site pair over the
              internet. Only the setup page and the tablet connection are open to anyone there; this admin panel
              answers only to someone signed in to OpenMasjidOS from outside, and its own password works only on
              your network.
            </>
          }
          checked={info.allowAdoption}
          onChange={(v) => void toggle(v)}
        />

        {info.allowAdoption && (
          <>
            <p className="muted" style={{ lineHeight: 1.55, marginBlock: '0.9rem' }}>
              On the tablet, first install the app from <code dir="ltr">{info.publicUrl}/new</code>, then enter this{' '}
              <strong>server address</strong> and a <strong>pairing code</strong>:
            </p>
            <div className="field" style={{ marginBlockEnd: '0.9rem' }}>
              <span className="label">
                Server address <span className="faint">(type this on the tablet)</span>
              </span>
              <CopyableAddress url={info.publicUrl} />
              <p className="hint">Your kiosk’s internet address — it works from anywhere, with no certificate warning to accept.</p>
            </div>
            {pair ? (
              <PairCodeDisplay pair={pair} onNew={() => void generate()} busy={busy} />
            ) : (
              <button className="c-btn c-btn--solid" onClick={() => void generate()} aria-disabled={busy}>
                {busy ? (
                  <>
                    <Loader2 size={16} className="spin" aria-hidden="true" /> Preparing…
                  </>
                ) : (
                  <>
                    <Plus size={16} aria-hidden="true" /> Add remote kiosk
                  </>
                )}
              </button>
            )}
          </>
        )}
        {err && <ResultLine ok={false}>{err}</ResultLine>}
      </>
    );
  }

  return <div ref={wrapRef}>{body}</div>;
}

/** The big 6-digit code with a live mm:ss countdown to its expiry. */
function PairCodeDisplay({ pair, onNew, busy }: { pair: PairCode; onNew: () => void; busy: boolean }) {
  const [now, setNow] = useState(() => Date.now());
  const boxRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const iv = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(iv);
  }, []);
  // The button that asked for this code is gone — it is replaced by the code itself, or ("Make a new
  // code") by the countdown. Move focus to the box, so a screen reader reads out the code that just
  // appeared and a keyboard user is not left at the top of the page.
  useEffect(() => {
    boxRef.current?.focus();
  }, [pair]);

  const remaining = Math.max(0, pair.expiresAt - now);
  const expired = remaining <= 0;
  const mm = Math.floor(remaining / 60000);
  const ss = Math.floor((remaining % 60000) / 1000);
  const clock = `${mm}:${ss.toString().padStart(2, '0')}`;

  return (
    <div className="pair-box" ref={boxRef} tabIndex={-1}>
      <span className="label">Pairing code</span>
      {/* The digits are drawn once for the eye and once, spaced, for the ear: read as a whole,
          "482913" comes out as four hundred and eighty-two thousand… Always left to right — a
          pairing code has no direction to mirror. */}
      <span className="pair-code" dir="ltr" aria-hidden="true">
        {pair.code}
      </span>
      <span className="sr-only">{pair.code.split('').join(' ')}</span>
      {/* A status that is always there (and takes no space), so the moment the code runs out is
          announced. The ticking clock below is deliberately NOT in it: a countdown read out every
          second drowns everything. */}
      <span className="sr-only" role="status">
        {expired ? 'The pairing code has expired.' : ''}
      </span>
      {expired ? (
        <>
          <p className="hint">This code has expired. Make a new one to try again.</p>
          <button className="c-btn c-btn--solid c-btn--sm" onClick={onNew} aria-disabled={busy}>
            {busy ? 'Preparing…' : 'Make a new code'}
          </button>
        </>
      ) : (
        <>
          <p className="muted pair-instr">Enter this pairing code on the tablet (after the server address) within 10 minutes.</p>
          <p className="hint">
            Expires in <span className="pair-clock">{clock}</span>
          </p>
        </>
      )}
    </div>
  );
}

// ── One kiosk, in its panel ─────────────────────────────────────────────────────
const outdated = (device: Device, serverVersion: string): boolean => {
  const outOfDate = !!serverVersion && !!device.appVersion && versionNewer(serverVersion, device.appVersion);
  return outOfDate;
};

/** "Online", or how long since it wasn't. */
function Seen({ device }: { device: Device }) {
  const clock = useClock();
  const ago = relativeTime(device.lastSeen);
  if (device.online) return <>Online</>;
  if (!ago) return <>Hasn’t checked in (a volunteer’s phone never does)</>;
  return (
    <span>
      Offline · last seen{' '}
      <time dateTime={device.lastSeen} title={formatDateTime(device.lastSeen, clock)}>
        {figures(ago)}
      </time>
    </span>
  );
}

function OverviewTab({ device, campaigns, serverVersion, remoteAllowed, onChange, onScreen }: {
  device: Device;
  campaigns: Campaign[];
  serverVersion: string;
  remoteAllowed: boolean;
  onChange: () => void;
  onScreen: () => void;
}) {
  const clock = useClock();
  const [busy, setBusy] = useState<'identify' | 'update' | null>(null);
  const [showUpdateHelp, setShowUpdateHelp] = useState(false);
  const [showScreenHelp, setShowScreenHelp] = useState(false);
  const [note, setNote] = useState('');
  const [err, setErr] = useState('');

  const screenReady = device.remoteScreen === 'ready';
  const outOfDate = outdated(device, serverVersion);
  const updatable = device.isDeviceOwner !== null;
  const updating = !!device.update && UPDATE_UNDER_WAY.includes(device.update);
  const shown = campaignsForDevice(campaigns, device.id);

  const act = async (what: 'identify' | 'update', call: () => Promise<unknown>, done: () => void) => {
    if (busy) return;
    setErr('');
    setNote('');
    setBusy(what);
    try {
      await call();
      done();
    } catch (e) {
      setErr(errorText(e));
    } finally {
      setBusy(null);
    }
  };
  // The server only raises a flag; the kiosk sees it on its next check-in (about every 10 s).
  // So this says what we did, not what the kiosk has done — nobody here watched it flash.
  const identify = () => act('identify', () => identifyDevice(device.id), () => setNote('Asked the kiosk to flash — it should within about 10 seconds.'));
  const update = () => (updating ? undefined : act('update', () => updateDevice(device.id), onChange));

  return (
    <>
      <div className="row" style={{ flexWrap: 'wrap' }}>
        <button
          data-identify
          className="c-btn"
          onClick={() => void identify()}
          disabled={!device.online}
          aria-disabled={busy !== null}
          title={device.online ? 'Flash this kiosk so you can find it' : 'Only works while the kiosk is online'}
        >
          <Zap className="c-icon" aria-hidden="true" /> Identify
        </button>
        {remoteAllowed && (
          <button
            className="c-btn c-btn--quiet"
            onClick={() => (screenReady ? onScreen() : setShowScreenHelp((v) => !v))}
            disabled={!device.online}
            aria-expanded={screenReady ? undefined : showScreenHelp}
            title={device.online ? 'See and control this kiosk’s screen' : 'Only works while the kiosk is online'}
          >
            <MonitorUp className="c-icon" aria-hidden="true" /> View screen
          </button>
        )}
        {outOfDate && device.online && (
          <button
            className="c-btn c-btn--quiet"
            onClick={() => (updatable ? void update() : setShowUpdateHelp((v) => !v))}
            aria-disabled={busy !== null || updating}
            aria-expanded={updatable ? undefined : showUpdateHelp}
          >
            <Download className="c-icon" aria-hidden="true" /> Update tablet
          </button>
        )}
      </div>

      {note && (
        <ResultLine ok tone="info">
          {note}
        </ResultLine>
      )}
      {err && <ResultLine ok={false}>{err}</ResultLine>}
      {remoteAllowed && !screenReady && showScreenHelp && <RemoteScreenHelp why={device.remoteScreen} />}

      {outOfDate && device.online && updatable && !device.update && (
        <p className="hint">
          {device.isDeviceOwner
            ? 'Update tablet installs the new app by itself, once nobody is using the kiosk. The kiosk is back in a minute or two.'
            : `Update tablet opens Android’s Update prompt on the tablet, once nobody is using the kiosk. Someone then has to tap Update there${remoteAllowed && screenReady ? ', or from here with View screen' : ''}.`}
        </p>
      )}
      {outOfDate && device.update && (
        <UpdateProgress state={device.update} onOpenScreen={remoteAllowed && screenReady && device.online ? onScreen : null} />
      )}
      {device.playProtect === 'on' && (
        <p className="note-amber">
          Play Protect is on — sideloaded updates may be blocked. Turn it off in Kiosk Settings → Permissions.
        </p>
      )}

      <Facts
        rows={[
          {
            k: 'Status',
            v: (
              <span className="c-status">
                <i className={`c-dot${device.online ? ' c-dot--ok' : ''}`} aria-hidden="true" />
                <Seen device={device} />
              </span>
            ),
          },
          { k: 'Room', v: device.room || '—' },
          { k: 'Card reader', v: sentence(readerLabel(device.readerStatus)) },
          { k: 'App', v: device.appVersion ? `v${device.appVersion}` : '—' },
          { k: 'Paired on', v: formatDate(device.createdAt, clock) || '—' },
        ]}
      />
      {outOfDate && (
        <div>
          <button type="button" className="c-link text-warn" onClick={() => setShowUpdateHelp((v) => !v)} aria-expanded={showUpdateHelp}>
            Update available (v{serverVersion}). How to update at the tablet
          </button>
          {showUpdateHelp && (
            <div className="update-help">
              <p className="hint" style={{ marginBlockEnd: '0.5rem' }}>
                This kiosk is on <strong>v{device.appVersion}</strong>; the latest is <strong>v{serverVersion}</strong>. The app
                updates itself from this server. To start it <strong>at the tablet</strong>:
              </p>
              <ol className="update-steps">
                <li>On the tablet, tap the giving screen <strong>10 times quickly</strong> (anywhere on the background), then enter the kiosk PIN.</li>
                <li>Open <strong>App &amp; tablet</strong> and tap <strong>Update app</strong>. It downloads the new version from this server and hands it straight to Android — no browser.</li>
                <li>Tap <strong>Update</strong> when Android asks. The first time, it will also ask you to allow this app to install apps; the <strong>Permissions</strong> tab on that same screen has a button for it. A fully locked tablet installs without asking.</li>
                <li>The kiosk relaunches on the new version and re-locks itself automatically.</li>
              </ol>
            </div>
          )}
        </div>
      )}

      {/* Which campaigns this kiosk is showing right now (set per appeal in Appeals → Kiosks). */}
      <h3 className="list-title">Showing</h3>
      <div className="device-pick" style={{ marginBlockStart: 0 }}>
        {campaigns.length === 0 ? (
          <span className="faint">—</span>
        ) : shown.length === 0 ? (
          <span className="faint">No appeals show on this kiosk yet</span>
        ) : (
          shown.map((c) => (
            <span key={c.id} className="camp-pill" title={c.isMain ? 'Your main appeal — always shown' : undefined}>
              {/* A campaign with no accent of its own is painted in the kiosk's default accent on the
                  tablet — not in whatever accent this admin panel happens to wear — so the dot shows
                  that one. Campaign colours are admin data, not theme. */}
              <span className="camp-pill__dot" style={{ background: c.accentColor || DEFAULT_CAMPAIGN_ACCENT }} aria-hidden="true" />
              {/* One flex item, not two: loose text beside a span in a flex box swaps round under
                  dir=rtl and the pill read "· main General Fund". */}
              <span>
                {c.title || 'Untitled appeal'}
                {c.isMain && <span className="camp-pill__main"> · main</span>}
              </span>
            </span>
          ))
        )}
      </div>
    </>
  );
}

function SettingsTab({ device, campaigns, onChange, onRemoved }: {
  device: Device;
  campaigns: Campaign[];
  onChange: () => void;
  onRemoved: (name: string) => void;
}) {
  const [name, setName] = useState(device.name);
  const [room, setRoom] = useState(device.room);
  const [busy, setBusy] = useState<'name' | 'remove' | null>(null);
  const [saved, setSaved] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [err, setErr] = useState('');
  const confirmHintId = useId();
  const removeBtn = useReturnFocus(confirming);
  // Removing this kiosk leaves these aimed at no kiosk, which means every kiosk (server revokeDevice).
  const onlyHere = campaigns.filter((c) => !c.isMain && c.deviceIds.length === 1 && c.deviceIds[0] === device.id);

  const nextName = name.trim() || device.name; // a kiosk keeps its name; a room can be cleared
  const nextRoom = room.trim();
  const changed = nextName !== device.name || nextRoom !== device.room;
  useEffect(() => holdUnsaved(changed), [changed]);

  const saveName = async () => {
    if (busy || !changed) return;
    setErr('');
    setSaved(false);
    setBusy('name');
    try {
      await renameDevice(device.id, nextName, nextRoom);
      setSaved(true);
      onChange();
    } catch (e) {
      setErr(errorText(e));
    } finally {
      setBusy(null);
    }
  };

  const change = async (call: Promise<unknown>) => {
    setErr('');
    try {
      await call;
      onChange();
    } catch (e) {
      setErr(errorText(e));
    }
  };

  const remove = async () => {
    if (busy) return;
    setErr('');
    setBusy('remove');
    try {
      await revokeDevice(device.id);
      onRemoved(device.name);
    } catch (e) {
      setErr(errorText(e));
      setBusy(null);
      setConfirming(false);
    }
  };

  return (
    <>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void saveName();
        }}
      >
        <div className="field">
          <label className="label" htmlFor="kiosk-name">Kiosk name</label>
          <input id="kiosk-name" className="c-input" value={name} onChange={(e) => { setName(e.target.value); setSaved(false); }} />
        </div>
        <div className="field">
          <label className="label" htmlFor="kiosk-room">Room <span className="faint">(optional)</span></label>
          <input id="kiosk-room" className="c-input" value={room} maxLength={80} onChange={(e) => { setRoom(e.target.value); setSaved(false); }} />
        </div>
        <button type="submit" className="c-btn c-btn--solid" aria-disabled={busy !== null || !changed}>
          {busy === 'name' ? 'Saving…' : 'Save'}
        </button>
        {saved && <ResultLine ok>Saved.</ResultLine>}
      </form>
      {err && <ResultLine ok={false}>{err}</ResultLine>}

      <div className="plan-actions">
        <div className="field">
          <label className="label" htmlFor="kiosk-turn">Rotate screen</label>
          <select
            id="kiosk-turn"
            className="c-input"
            value={device.orientation || '0'}
            aria-describedby="kiosk-turn-hint"
            onChange={(e) => void change(setDeviceOrientation(device.id, e.target.value as DeviceOrientation))}
          >
            <option value="0">Default (0°)</option>
            <option value="90">90° ↻</option>
            <option value="180">180°</option>
            <option value="270">270° (−90°) ↺</option>
          </select>
          <p className="hint" id="kiosk-turn-hint">Pick whichever angle looks upright on your mount.</p>
        </div>
        {/* Left and right here are PHYSICAL — where the reader is bolted to the wall, as the donor
            faces it — so these labels and arrows deliberately do not mirror under a right-to-left
            layout. The tablet draws its hint with absolute alignment for the same reason. */}
        <div className="field">
          <label className="label" htmlFor="kiosk-side">Reader side</label>
          <select
            id="kiosk-side"
            className="c-input"
            value={device.nfcSide || 'off'}
            aria-describedby="kiosk-side-hint"
            onChange={(e) => void change(setDeviceNfcSide(device.id, e.target.value as DeviceNfcSide))}
          >
            <option value="off">No hint</option>
            <option value="left">Left ←</option>
            <option value="right">Right →</option>
            <option value="top">Top ↑</option>
            <option value="bottom">Bottom ↓</option>
          </select>
          <p className="hint" id="kiosk-side-hint">
            Which side of the giving screen the card reader sits on, as the donor sees it. The kiosk points donors to it
            during payment. A tablet mounted upright usually needs Top or Bottom.
          </p>
        </div>
      </div>

      <div className="plan-actions">
        {confirming ? (
          <>
            <p className="note-danger" id={confirmHintId}>
              Removing unlinks this kiosk — the tablet returns to its pairing screen until you add it again.
              {onlyHere.length > 0 && (
                <>
                  {' '}
                  <strong>{onlyHere.map((c) => c.title || 'Untitled appeal').join(', ')}</strong> is set to show only here, so it
                  will show on every kiosk instead. To avoid that, change it in Appeals first.
                </>
              )}
            </p>
            <div className="plan-act__row" style={{ marginBlockStart: '0.6rem' }}>
              <button className="c-btn c-btn--confirm" onClick={() => void remove()} aria-disabled={busy !== null} aria-describedby={confirmHintId}>
                {busy === 'remove' ? 'Removing…' : 'Yes, remove this kiosk'}
              </button>
              {/* The harmless choice takes focus, so a second press of Enter or Space backs out
                  rather than removing the kiosk. */}
              <button className="c-btn c-btn--quiet" autoFocus onClick={() => busy !== 'remove' && setConfirming(false)} aria-disabled={busy !== null}>
                Cancel
              </button>
            </div>
          </>
        ) : (
          <button ref={removeBtn} className="c-btn c-btn--danger" onClick={() => setConfirming(true)}>
            <Trash2 className="c-icon" aria-hidden="true" /> Remove
          </button>
        )}
      </div>
    </>
  );
}

const UPDATE_UNDER_WAY: DeviceUpdate[] = ['requested', 'waiting', 'downloading', 'installing', 'prompt'];
const UPDATE_WORDS: Record<DeviceUpdate, string> = {
  requested: 'Update requested — waiting for tablet…',
  waiting: 'Waiting until nobody is using the kiosk…',
  downloading: 'Downloading the update to the tablet…',
  installing: 'Installing. The kiosk closes and comes back by itself.',
  prompt: 'Android is asking on the tablet. Someone has to tap Update there. (The first time it asks to allow installs: turn that on and go back.)',
  closed: 'The update wasn’t installed: the Update prompt was closed. Press Update tablet to try again.',
  failed: 'The update didn’t work, and the kiosk is still on the old version. Activity says why.',
  expired: 'The tablet didn’t finish the update in time. Check it is on and on the Wi-Fi, then try again.',
};

/** How an update asked for from here is getting on. */
function UpdateProgress({ state, onOpenScreen }: { state: DeviceUpdate; onOpenScreen: (() => void) | null }) {
  const underWay = UPDATE_UNDER_WAY.includes(state);
  return (
    <>
      <ResultLine ok={underWay} tone={underWay ? 'info' : undefined}>
        {UPDATE_WORDS[state]}
      </ResultLine>
      {state === 'prompt' && onOpenScreen && (
        <button className="c-btn c-btn--solid c-btn--sm" style={{ alignSelf: 'flex-start' }} onClick={onOpenScreen}>
          <MonitorUp size={14} aria-hidden="true" /> Open Remote screen
        </button>
      )}
    </>
  );
}

/** Why a kiosk's screen can't be opened yet, and what to do about it. */
function RemoteScreenHelp({ why }: { why: Device['remoteScreen'] }) {
  if (why === 'unsupported') return <p className="hint">This tablet’s Android is too old to show its screen here. It needs Android 11 or newer.</p>;
  if (why !== 'off') return <p className="hint">Update the kiosk app on this tablet first. The version it has can’t show its screen here.</p>;
  return (
    <div className="update-help">
      <p className="hint" style={{ marginBlockEnd: '0.5rem' }}>
        Turn this on once, <strong>at the tablet</strong>. It stays on after that, even when the tablet restarts:
      </p>
      <ol className="update-steps">
        <li>Tap the giving screen <strong>10 times quickly</strong> (anywhere on the background), then enter the kiosk PIN.</li>
        <li>Open <strong>Permissions</strong> and press the button beside <strong>Remote screen and shade lock</strong>.</li>
        <li>In Android’s list, open <strong>OpenMasjid Kiosk — remote screen and shade lock</strong> and turn it on.</li>
        <li>
          If Android says <strong>Restricted setting</strong> (Android 13 and newer): open Settings → Apps → OpenMasjid
          Kiosk, tap <strong>⋮</strong>, choose <strong>Allow restricted settings</strong>, then try again.
        </li>
      </ol>
    </div>
  );
}

/** A kiosk's recent activity, newest first, color-coded by level — and, since colour alone says nothing
 *  to a colour-blind trustee or a screen reader, marked by shape and in words too. */
function ActivityTab({ device }: { device: Device }) {
  const clock = useClock();
  const headRef = useRef<HTMLParagraphElement>(null);
  const [logs, setLogs] = useState<DeviceLog[] | null>(null);
  const [err, setErr] = useState('');
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let alive = true;
    getDeviceLogs(device.id)
      .then((r) => alive && setLogs(r.logs))
      .catch((e) => alive && setErr(errorText(e)));
    return () => {
      alive = false;
    };
  }, [device.id, attempt]);

  const retry = () => {
    setErr('');
    setAttempt((n) => n + 1);
    // The Try again button is about to disappear under the loading skeleton; this line stays.
    headRef.current?.focus();
  };

  const sorted = logs ? [...logs].sort((a, b) => Date.parse(b.ts) - Date.parse(a.ts)) : null;

  return (
    <>
      <p className="muted" ref={headRef} tabIndex={-1}>Recent events from this kiosk, newest first.</p>
        {err && (
          <>
            <ResultLine ok={false}>We couldn’t load this kiosk’s activity. {err}</ResultLine>
            <button type="button" className="c-btn c-btn--quiet c-btn--sm" style={{ marginBlockStart: '0.6rem' }} onClick={retry}>
              Try again
            </button>
          </>
        )}
        {!logs && !err && <Skeleton rows={5} height="2.4rem" label="Loading this kiosk’s activity…" />}
        {sorted && sorted.length === 0 && <p className="muted">No activity recorded yet.</p>}
        {sorted && sorted.length > 0 && (
          <ul className="log-list">
            {sorted.map((l, i) => (
              <li key={i} className={`log-item log-item--${l.level}`}>
                <span className="log-dot" aria-hidden="true" />
                <div className="log-body">
                  <div className="log-top">
                    <span className="log-event">
                      {/* Level by shape as well as colour — an octagon for an error, a triangle for a
                          warning — and in words for a screen reader (WCAG 1.4.1). */}
                      {l.level === 'error' && <OctagonAlert size={13} aria-hidden="true" />}
                      {l.level === 'warn' && <TriangleAlert size={13} aria-hidden="true" />}
                      {l.level !== 'info' && <span className="sr-only">{l.level === 'error' ? 'Error: ' : 'Warning: '}</span>}
                      {eventWords(l.event, l.level)}
                    </span>
                    {/* Relative, because "5 min ago" is what someone checking on a kiosk wants; the
                        exact moment, in the masjid's time and with the Hijri date, on hover. */}
                    <time className="log-time faint" dateTime={l.ts} title={formatDateTime(l.ts, clock)}>
                      {figures(relativeTime(l.ts))}
                    </time>
                  </div>
                  {l.detail && (
                    <details className="log-tech">
                      <summary>Technical details</summary>
                      <p className="log-detail muted">
                        <code>{l.event}</code>
                        <br />
                        {l.detail}
                      </p>
                    </details>
                  )}
                </div>
              </li>
            ))}
          </ul>
        )}
    </>
  );
}

// ── Kiosk exit PIN ──────────────────────────────────────────────────────────────
function PinCard() {
  const [pin, setPin] = useState('');
  useEffect(() => holdUnsaved(pin !== ''), [pin]);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const [done, setDone] = useState<'' | 'set' | 'cleared'>('');
  /** Save was pressed on an empty box: ask before taking the PIN off every kiosk. */
  const [removing, setRemoving] = useState(false);
  const hintId = useId();

  const save = async () => {
    if (busy) return;
    setErr('');
    setDone('');
    if (pin && !/^\d{4,8}$/.test(pin)) {
      setErr('Please use 4 to 8 digits, or leave it blank to remove the PIN.');
      return;
    }
    if (!pin && !removing) {
      setRemoving(true);
      return;
    }
    setRemoving(false);
    setBusy(true);
    try {
      const res = await setKioskPin(pin);
      setDone(res.set ? 'set' : 'cleared');
      setPin('');
    } catch (e) {
      setErr(errorText(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="c-card">
      <div className="card-head">
        <div className="card-head__main">
          <h3 className="section-title-inline">Kiosk exit PIN</h3>
          <p className="muted">Staff type this PIN on the tablet to open its settings or leave the giving screen.</p>
        </div>
      </div>
      <p className="hint" id={hintId} style={{ marginBlockEnd: '0.8rem', lineHeight: 1.55 }}>
        This PIN syncs to every kiosk and is checked on the tablet — even when it's offline. Choose 4 to 8 digits.
        Without a PIN nobody can open a kiosk’s settings, so set one before you mount a tablet.
      </p>
      <div className="field">
        <label className="label" htmlFor="kiosk-pin">
          New PIN
        </label>
        {/* Digits only, so always left to right: a mirrored PIN box would fill from the wrong end. */}
        <input
          id="kiosk-pin"
          className="c-input pin-input"
          dir="ltr"
          value={pin}
          inputMode="numeric"
          autoComplete="off"
          maxLength={8}
          placeholder="4–8 digits"
          aria-describedby={hintId}
          onChange={(e) => {
            setPin(e.target.value.replace(/\D/g, '').slice(0, 8));
            setRemoving(false);
          }}
          onKeyDown={(e) => {
            if (e.key === 'Enter') void save();
          }}
        />
      </div>
      {err && <ResultLine ok={false}>{err}</ResultLine>}
      {removing && (
        <p className="note-amber" role="status" style={{ marginBlockEnd: '0.7rem' }}>
          The box is empty, so this takes the PIN off every kiosk, and nobody can open a kiosk’s settings until you set a
          new one.
        </p>
      )}
      <div className="row" style={{ gap: '0.6rem', flexWrap: 'wrap' }}>
        <button className={`c-btn c-btn--sm ${removing ? 'c-btn--confirm' : 'c-btn--solid'}`} onClick={() => void save()} aria-disabled={busy}>
          {busy ? 'Saving…' : removing ? 'Yes, remove the PIN' : 'Save PIN'}
        </button>
        {removing && (
          <button className="c-btn c-btn--quiet c-btn--sm" onClick={() => setRemoving(false)}>
            Keep the PIN
          </button>
        )}
      </div>
      {done === 'set' && <ResultLine ok>PIN saved.</ResultLine>}
      {done === 'cleared' && <ResultLine ok>PIN removed. Kiosk settings are locked until you set a new one.</ResultLine>}
    </section>
  );
}

// ── Remote screen on or off ─────────────────────────────────────────────────────
function RemoteScreenCard({ allowed, onChange }: { allowed: RemoteAllowed; onChange: (allowed: RemoteAllowed) => void }) {
  const [busy, setBusy] = useState(false);
  const [asking, setAsking] = useState(false);
  const [err, setErr] = useState('');
  const change = async (to: { allow?: boolean; full?: boolean }) => {
    setErr('');
    setAsking(false);
    setBusy(true);
    try {
      onChange(await setRemoteScreen(to));
    } catch (e) {
      setErr(errorText(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <section className="c-card">
      <div className="card-head">
        <div className="card-head__main">
          <h3 className="section-title-inline">Remote screen</h3>
          <p className="muted">See and control a kiosk from here, with nobody standing at it.</p>
        </div>
      </div>
      <Toggle
        label="Let admins see and control kiosk screens"
        hint="Each tablet also needs its Remote screen permission turned on once. While a donor is giving, the screen is hidden from here. The tablet shows a notice while someone is connected, and every connection is written in its log."
        checked={allowed.remoteScreenAllowed}
        busy={busy}
        onChange={(v) => void change({ allow: v })}
      />
      <Toggle
        label="Allow full tablet control"
        hint="Admins can also open Android’s settings and every other app on the tablet, and type into them. Works on a kiosk that is the tablet’s Home app or is fully locked."
        checked={allowed.remoteScreenAllowed && allowed.remoteFullAllowed}
        disabled={!allowed.remoteScreenAllowed}
        busy={busy}
        onChange={(v) => (v ? setAsking(true) : void change({ full: false }))}
      />
      {asking && allowed.remoteScreenAllowed && (
        <>
          <div className="note-amber" role="status" style={{ marginBlock: '0.7rem' }}>
            <span>
              This is as good as standing at the tablet with it unlocked. Anyone who can sign in here, from outside the masjid too, could change its Wi-Fi,
              open its apps or remove the kiosk. Donors, their payments and the PIN pad stay hidden, and the tablet goes back to the giving screen afterwards.
              What was opened is written in the kiosk’s log.
            </span>
          </div>
          <div className="row" style={{ gap: '0.6rem', flexWrap: 'wrap' }}>
            <button type="button" className="c-btn c-btn--solid c-btn--sm" onClick={() => void change({ full: true })}>
              Allow full control
            </button>
            <button type="button" className="c-btn c-btn--quiet c-btn--sm" onClick={() => setAsking(false)}>
              Cancel
            </button>
          </div>
        </>
      )}
      {err && <ResultLine ok={false}>{err}</ResultLine>}
    </section>
  );
}

// ── The Kiosks screen ──────────────────────────────────────────────────────────
/** What a link asked this page to show. A new object each time one is followed. */
export interface KioskJump {
  kioskId: string;
  /** The "another site" half of Add a kiosk. */
  remote: boolean;
  ready: Ready;
}

/** The panel a link asks for: a kiosk's own, or the one that adds one. */
const panelFor = (jump: KioskJump) => (jump.remote || jump.ready === 'pair' ? 'add' : jump.kioskId);

export function DevicesSection({ jump }: { jump: KioskJump }) {
  /** '', 'add', 'tools', or a kiosk's id. */
  const [open, setOpen] = useState(() => panelFor(jump));
  /** The kiosk whose screen is up. Held here, so it outlives the panel it was opened from. */
  const [screenId, setScreenId] = useState('');
  const [devices, setDevices] = useState<Device[] | null>(null);
  const [campaigns, setCampaigns] = useState<Campaign[]>([]);
  const [serverVersion, setServerVersion] = useState('');
  const [remoteAllowed, setRemoteAllowed] = useState<RemoteAllowed>({ remoteScreenAllowed: true, remoteFullAllowed: false });
  const [err, setErr] = useState('');
  const [announce, setAnnounce] = useState('');
  const [removed, setRemoved] = useState('');
  // Which kiosks were online at the last successful poll — null until the first one, so the page
  // opening is never announced as a dozen kiosks "coming online".
  const seen = useRef<Map<string, boolean> | null>(null);

  useEffect(() => {
    let alive = true;
    getAppInfo().then((a) => alive && setServerVersion(a.version)).catch(() => {});
    return () => { alive = false; };
  }, []);

  const load = useCallback(async () => {
    try {
      const r = await getDevices();
      // Tell a screen-reader user what changed ON ITS OWN since the last poll: a kiosk dropping off,
      // coming back, or a tablet finishing pairing while the admin waits (spec §7 live regions).
      // Transitions only — never the list, never the "last seen" times that move on every poll —
      // and set to '' when nothing changed, so the same news next time is still a change to announce.
      const prev = seen.current;
      if (prev) {
        const news: string[] = [];
        for (const d of r.devices) {
          const was = prev.get(d.id);
          if (was === undefined) news.push(`${d.name || 'A new kiosk'} just paired.`);
          else if (was && !d.online) news.push(`${d.name || 'A kiosk'} went offline.`);
          else if (!was && d.online) news.push(`${d.name || 'A kiosk'} is back online.`);
        }
        setAnnounce(news.join(' '));
      }
      seen.current = new Map(r.devices.map((d) => [d.id, d.online]));
      setDevices(r.devices);
      setRemoteAllowed(r);
      setErr('');
      // Campaigns feed the "what each kiosk is showing" list — best-effort, never block the fleet view.
      try {
        setCampaigns((await getCampaigns()).campaigns);
      } catch {
        /* keep the last known campaigns */
      }
    } catch (e) {
      setErr(errorText(e));
    }
  }, []);

  useEffect(() => {
    void load();
    // Poll every 10s so a kiosk going offline (server marks it after ~35s) shows here promptly.
    const iv = setInterval(() => void load(), 10_000);
    return () => clearInterval(iv);
  }, [load]);

  const loaded = devices !== null;
  useEffect(() => setOpen(panelFor(jump)), [jump]);
  // From a jump link. The button is only given focus, never pressed: making a code, or making a tablet in
  // another room flash, is for a person. After the panel has taken the focus for its own heading.
  const pointed = useRef<KioskJump | null>(null);
  useEffect(() => {
    if (!jump.ready || pointed.current === jump) return;
    const button = document.querySelector<HTMLElement>(jump.ready === 'pair' ? '[data-add-kiosk]' : '[data-identify]:enabled');
    if (!button) return;
    pointed.current = jump;
    button.focus();
  }, [jump, open, loaded]);
  const wanted = devices?.find((d) => d.id === jump.kioskId);
  const device = devices?.find((d) => d.id === open);
  const screen = devices?.find((d) => d.id === screenId);

  // A removed kiosk's row vanishes on the refresh, so focus goes to the page, with the outcome on it.
  const onRemoved = useCallback(
    (name: string) => {
      setRemoved(name || 'The kiosk');
      setOpen('');
      void load().then(() => document.querySelector<HTMLElement>('.c-page__content')?.focus());
    },
    [load],
  );

  const columns: Column<Device>[] = [
    {
      id: 'name',
      header: 'Name',
      phone: true,
      sort: (d) => d.name,
      cell: (d) => (
        <span className="c-cell">
          <i className={`c-dot${d.online ? ' c-dot--ok' : ''}`} aria-hidden="true" />
          <bdi>{d.name || 'Unnamed kiosk'}</bdi>
        </span>
      ),
    },
    { id: 'status', header: 'Status', phone: true, sort: (d) => (d.online ? Infinity : Date.parse(d.lastSeen)), cell: (d) => (d.online || !d.lastSeen ? (d.online ? 'Online' : 'Hasn’t checked in') : <>Offline · {figures(relativeTime(d.lastSeen))}</>) },
    { id: 'room', header: 'Room', sort: (d) => d.room, cell: (d) => d.room || '—' },
    { id: 'reader', header: 'Card reader', sort: (d) => readerLabel(d.readerStatus), cell: (d) => sentence(readerLabel(d.readerStatus)) },
    {
      id: 'app',
      header: 'App',
      sort: (d) => d.appVersion,
      cell: (d) => (
        <span className="c-cell">
          <bdi dir="ltr">{figures(d.appVersion ? `v${d.appVersion}` : '—')}</bdi>
          {outdated(d, serverVersion) && <span className="badge badge--test">Update available</span>}
        </span>
      ),
    },
    { id: 'showing', header: 'Showing', spare: true, cell: (d) => campaignsForDevice(campaigns, d.id).map((c) => c.title || 'Untitled appeal').join(', ') || '—' },
  ];

  const change = () => void load();
  const panel =
    open === 'add' ? (
      <Panel id="add" title="Add a kiosk" onClose={() => setOpen('')}>
        <AddKiosk key={String(jump.remote)} remote={jump.remote} />
      </Panel>
    ) : open === 'tools' ? (
      <Panel id="tools" title="PIN and remote screen" onClose={() => setOpen('')}>
        <PinCard />
        {loaded && <RemoteScreenCard allowed={remoteAllowed} onChange={setRemoteAllowed} />}
      </Panel>
    ) : device ? (
      <Panel
        id={device.id}
        title={device.name || 'Unnamed kiosk'}
        onClose={() => setOpen('')}
        tabs={[
          {
            id: 'overview',
            label: 'Overview',
            icon: LayoutList,
            content: (
              <>
                {jump.ready === 'flash' && wanted === device && (
                  <p className="hint" role="status">
                    {device.online ? <>Press <b>Identify</b> to make {device.name || 'this kiosk'} flash.</> : <>{device.name || 'This kiosk'} is offline, so it can’t flash just now.</>}
                  </p>
                )}
                <OverviewTab
                  device={device}
                  campaigns={campaigns}
                  serverVersion={serverVersion}
                  remoteAllowed={remoteAllowed.remoteScreenAllowed}
                  onChange={change}
                  onScreen={() => setScreenId(device.id)}
                />
              </>
            ),
          },
          { id: 'activity', label: 'Activity', icon: ScrollText, content: <ActivityTab device={device} /> },
          { id: 'settings', label: 'Settings', icon: SlidersHorizontal, content: <SettingsTab device={device} campaigns={campaigns} onChange={change} onRemoved={onRemoved} /> },
        ]}
      />
    ) : null;

  const addButton = (
    <button type="button" className="c-btn c-btn--solid" data-opens="add" onClick={() => setOpen('add')}>
      <Plus className="c-icon" aria-hidden="true" /> Add a kiosk
    </button>
  );

  return (
    <>
      <Page
        title="Kiosks"
        sub="The tablets running your giving screen."
        actions={
          <>
            <button type="button" className="c-btn c-btn--quiet" data-opens="tools" onClick={() => setOpen('tools')}>
              PIN and remote screen
            </button>
            {devices?.length !== 0 && addButton}
          </>
        }
        panel={panel}
      >
        <p className="sr-only" role="status" aria-live="polite" aria-atomic="true">
          {announce}
        </p>
        {removed && (
          <ResultLine ok>
            {removed} was removed. Its tablet goes back to the pairing screen the next time it checks in.
          </ResultLine>
        )}
        {loaded && jump.kioskId && !wanted && !removed && <ResultLine ok={false}>That kiosk isn’t here any more.</ResultLine>}
        {err && <p className="hint">{loaded ? 'Couldn’t refresh just now — showing the last known status.' : 'We couldn’t load your kiosks just now — trying again shortly.'}</p>}

        {devices?.length === 0 ? (
          <div className="empty-state">
            <div className="empty-emblem" aria-hidden="true">
              <MonitorSmartphone size={26} />
            </div>
            <p className="empty-title">No kiosks paired yet</p>
            <p className="muted">When you pair a tablet it will show up here with its status, reader and app version.</p>
            {addButton}
          </div>
        ) : (
          (loaded || !err) && (
            <DataTable
              label="Your kiosks"
              rows={devices ?? []}
              columns={columns}
              rowId={(d) => d.id}
              selectedId={open}
              onOpen={(d) => setOpen(d.id)}
              loading={!loaded}
            />
          )
        )}
        <p className="hint devices-note">
          First time?{' '}
          <a href={withBase('/new')} onClick={goNew}>
            Install the kiosk app
          </a>{' '}
          on your tablet.
        </p>
      </Page>
      {screen && <RemoteScreenModal device={screen} onClose={() => setScreenId('')} />}
    </>
  );
}
