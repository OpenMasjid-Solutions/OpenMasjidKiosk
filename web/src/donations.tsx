// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 OpenMasjid-Solutions

/** The Donations screen: what your kiosks have taken. Totals for today / this week / this month /
 *  all time (successful donations only), the full log (amount, kiosk, time, one-time vs monthly,
 *  donor if given, status), a per-kiosk breakdown, and a CSV export. Renewals of monthly
 *  subscriptions are charged by Stripe and shown in the Stripe dashboard, not here (LAN-only, no
 *  webhooks) — these totals are what the kiosks collected directly. Polls ~20s; fails soft. */
import { useCallback, useEffect, useRef, useState, type ReactNode, type RefObject } from 'react';
import { CheckCircle2, Coins, Download, Info, Loader2, TriangleAlert, Undo2 } from 'lucide-react';
import { ApiError, errorText, fetchDonationsCsv, getDonations, refundDonation, type Donation, type DonationsData, type RefundResult } from './api';
import { DataTable, Facts, FilterPanel, FilterSection, Page, Panel, StatTile, type Column } from './console';
import { formatDateTime, relativeTime } from './dates';
import { decimals as decimalsFor, formatMoney, toMinor } from './money';
import { figures, ResultLine, Toggle, useClock } from './ui';

/** A donation's status in words a volunteer can act on. The server records Stripe's own
 *  PaymentIntent status verbatim, so without this a row read "requires_payment_method" — which looks
 *  like the app breaking, when all that happened is a card that didn't go through. Every wording for
 *  a gift that didn't complete says whether money moved, because that is the question an admin
 *  opening the row is asking (and the one a worried donor will ask them). */
function donationStatusWords(status: string): string {
  switch (status) {
    case 'succeeded':
      return 'Paid';
    case 'requires_payment_method':
      return 'Card didn’t go through — no money taken';
    case 'canceled':
      return 'Canceled — no money taken';
    case 'requires_capture':
    case 'processing':
      return 'Still being confirmed with Stripe';
    case 'requires_action':
      return 'Waiting on the donor’s bank';
    default:
      return 'Not completed';
  }
}

/**
 * A polite, screen-reader-only announcement of something that changed ON ITS OWN — a new donation
 * arriving on a poll (spec §7: live regions for anything that changes by itself). Never the clock,
 * never a donor's name: only the transition.
 *
 * The text is cleared a few seconds after it is set, because a live region only speaks when its text
 * CHANGES. A one-kiosk masjid taking two $10 preset gifts on consecutive polls would otherwise produce
 * the identical sentence twice, and the second gift would arrive in silence.
 */
function useAnnouncer(): [string, (message: string) => void] {
  const [text, setText] = useState('');
  const timer = useRef<number | undefined>(undefined);
  useEffect(() => () => window.clearTimeout(timer.current), []);
  const say = useCallback((message: string) => {
    window.clearTimeout(timer.current);
    setText(message);
    timer.current = window.setTimeout(() => setText(''), 8000);
  }, []);
  return [text, say];
}

/** "New donation: $25 at Foyer." — amount and kiosk only. A donor's name must never be read out: the
 *  admin may be screen-sharing, or reading this aloud in a room. */
function newDonationsSentence(fresh: Donation[], pageCurrency: string): string {
  const latest = fresh[0]; // the list is newest first
  const what = `${formatMoney(latest.amountMinor, latest.currency || pageCurrency)} at ${latest.deviceName || 'a kiosk'}`;
  return fresh.length === 1 ? `New donation: ${what}.` : `${fresh.length} new donations — the latest ${what}.`;
}

/** The two views of Donations, beside the heading of both. */
export function DonationsNav({ at }: { at: 'all' | 'monthly' }) {
  return (
    <nav className="c-seg" aria-label="Donations">
      <a href="#donations" aria-current={at === 'all' ? 'page' : undefined}>All</a>
      <a href="#donations/monthly" aria-current={at === 'monthly' ? 'page' : undefined}>Monthly</a>
    </nav>
  );
}

// ── The list ──────────────────────────────────────────────────────────────────
/** How a gift turned out, in the few ways worth filtering by. */
function outcome(d: Donation): 'paid' | 'part' | 'refunded' | 'unpaid' {
  if (d.status !== 'succeeded') return 'unpaid';
  if (d.refundedMinor <= 0) return 'paid';
  return d.refundedMinor >= d.amountMinor ? 'refunded' : 'part';
}

const OUTCOMES = [
  { value: 'paid', label: 'Paid' },
  { value: 'part', label: 'Partly refunded' },
  { value: 'refunded', label: 'Refunded' },
  { value: 'unpaid', label: 'Not completed' },
];
const TYPES = [
  { value: 'one_time', label: 'One-time' },
  { value: 'monthly', label: 'Monthly' },
];

/** `pageCurrency` is only for an old row with none of its own: the server keeps other-currency rows in
 *  the log on purpose, and after an admin switched USD to KWD a $100 gift (10000 minor units) was being
 *  read out as "KWD 10.000". */
export function donationColumns(pageCurrency: string): Column<Donation>[] {
  const code = (d: Donation) => d.currency || pageCurrency;
  return [
    {
      id: 'amount',
      header: 'Amount',
      phone: true,
      sort: (d) => d.amountMinor / 10 ** decimalsFor(code(d)),
      // Struck through once fully given back, so a glance down the list never reads a refunded gift as
      // money the masjid still has. A partial keeps its amount and says how much went.
      cell: (d) => <span className={`num t-amt${outcome(d) === 'refunded' ? ' amt--refunded' : ''}`}>{formatMoney(d.amountMinor, code(d))}</span>,
    },
    {
      id: 'status',
      header: 'Status',
      phone: true,
      sort: (d) => OUTCOMES.findIndex((o) => o.value === outcome(d)),
      cell: (d) => {
        const how = outcome(d);
        if (how === 'refunded') return <span className="badge badge--refunded">Refunded</span>;
        if (how === 'part') return <span className="badge badge--refunded"><span><span className="num">{formatMoney(d.refundedMinor, code(d))}</span> refunded</span></span>;
        return donationStatusWords(d.status);
      },
    },
    // Relative, not a date — so no Hijri and no zone (spec §10 is about dates). The panel has the date.
    { id: 'when', header: 'When', phone: true, sort: (d) => Date.parse(d.createdAt), cell: (d) => <time dateTime={d.createdAt}>{figures(relativeTime(d.createdAt))}</time> },
    { id: 'type', header: 'Type', sort: (d) => d.kind, cell: (d) => (d.kind === 'monthly' ? <span className="badge badge--monthly">Monthly</span> : 'One-time') },
    { id: 'donor', header: 'Donor', sort: (d) => d.donorName || d.donorEmail, cell: (d) => d.donorName || d.donorEmail || '—' },
    { id: 'appeal', header: 'Appeal', spare: true, sort: (d) => d.campaignTitle, cell: (d) => d.campaignTitle || '—' },
    { id: 'kiosk', header: 'Kiosk', spare: true, sort: (d) => d.deviceName, cell: (d) => d.deviceName || 'Kiosk' },
  ];
}

/** How many most recent donations the server sends (listDonations in store.ts). */
const LISTED = 2000;

/** One tick box per kiosk or appeal in the list, under its latest name. */
function choices(rows: Donation[], id: (d: Donation) => string, name: (d: Donation) => string) {
  const found = new Map<string, { value: string; label: string; count: number }>();
  for (const d of rows) {
    const seen = found.get(id(d));
    if (seen) seen.count++;
    else found.set(id(d), { value: id(d), label: name(d), count: 1 });
  }
  return [...found.values()].sort((a, b) => a.label.localeCompare(b.label));
}
const count = (rows: Donation[], options: { value: string; label: string }[], of: (d: Donation) => string) =>
  options.map((o) => ({ ...o, count: rows.filter((d) => of(d) === o.value).length }));
const typeOf = (d: Donation) => (d.kind === 'monthly' ? 'monthly' : 'one_time');

export function DonationsSection({ wanted }: { wanted: { id: string } }) {
  // Re-render when the masjid's locale, zone or hour cycle load: every amount and date below uses them.
  useClock();
  const [data, setData] = useState<DonationsData | null>(null);
  const [err, setErr] = useState('');
  // The export's failure is its OWN message. It used to share `err` with the poll, so a failed export
  // was reported as "Couldn't refresh just now" — a different failure, with nothing to do about it —
  // and the next poll then wiped even that.
  const [exportErr, setExportErr] = useState('');
  const [exporting, setExporting] = useState(false);
  const [selected, setSelected] = useState<Donation | null>(null);
  const [search, setSearch] = useState('');
  const [types, setTypes] = useState<string[]>([]);
  const [outcomes, setOutcomes] = useState<string[]>([]);
  const [kiosks, setKiosks] = useState<string[]>([]);
  const [appeals, setAppeals] = useState<string[]>([]);
  const [announcement, announce] = useAnnouncer();
  /** Every donation id the last load returned — null until the first load, which announces nothing
   *  (the list the admin opened the page to is not "new"). */
  const known = useRef<Set<string> | null>(null);

  const exportCsv = async () => {
    // aria-disabled, not disabled, on the button: disabling the control that has focus drops a
    // keyboard user back to the top of the document mid-export.
    if (exporting) return;
    setExportErr('');
    setExporting(true);
    try {
      const blob = await fetchDonationsCsv();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = 'donations.csv';
      a.click();
      URL.revokeObjectURL(url);
    } catch (e) {
      setExportErr(errorText(e, 'Couldn’t export the donations just now. Please try again.'));
    } finally {
      setExporting(false);
    }
  };

  const load = useCallback(async () => {
    try {
      const next = await getDonations();
      const seen = known.current;
      known.current = new Set(next.donations.map((d) => d.id));
      if (seen) {
        // Only gifts that actually went through: a declined card is not news to announce.
        const fresh = next.donations.filter((d) => d.status === 'succeeded' && !seen.has(d.id));
        if (fresh.length) announce(newDonationsSentence(fresh, next.currency));
      }
      setData(next);
      setErr('');
    } catch (e) {
      setErr(errorText(e));
    }
  }, [announce]);

  useEffect(() => {
    void load();
    const iv = setInterval(() => void load(), 20_000);
    return () => clearInterval(iv);
  }, [load]);

  // From a "#donations/<id>" address: opened once, not again with every refresh.
  const shown = useRef<typeof wanted | null>(null);
  useEffect(() => {
    if (!data || shown.current === wanted) return;
    shown.current = wanted;
    if (wanted.id) setSelected(data.donations.find((d) => d.id === wanted.id) ?? null);
  }, [data, wanted]);

  const totals = data?.totals;
  // The TOTALS are in the page's currency, because the server only totals donations in it. Rows and
  // the side panel are not — see donationColumns.
  const pending = <span className="skeleton" aria-hidden="true" />;
  const money = (m: number | undefined) => (data && m !== undefined ? formatMoney(m, data.currency) : pending);

  const donations = data?.donations ?? [];
  const words = search.trim().toLowerCase();
  const among = (ticked: string[], value: string) => ticked.length === 0 || ticked.includes(value);
  const rows = donations.filter(
    (d) =>
      among(types, typeOf(d)) &&
      among(outcomes, outcome(d)) &&
      among(kiosks, d.deviceId) &&
      among(appeals, d.campaignId) &&
      (!words || [d.donorName, d.donorEmail, d.campaignTitle, d.deviceName, d.paymentIntentId].some((v) => v.toLowerCase().includes(words))),
  );
  const clear = () => {
    setSearch('');
    for (const set of [setTypes, setOutcomes, setKiosks, setAppeals]) set([]);
  };

  return (
    <Page
      title="Donations"
      sub="Every donation your kiosks have taken, newest first."
      nav={<DonationsNav at="all" />}
      actions={
        donations.length > 0 && (
          <button type="button" className="c-btn c-btn--quiet" onClick={() => void exportCsv()} aria-disabled={exporting}>
            <Download className="c-icon" aria-hidden="true" /> {exporting ? 'Exporting…' : 'Export CSV'}
          </button>
        )
      }
      side={
        donations.length > 0 && (
          <FilterPanel search={search} onSearch={setSearch} searchLabel="Search donations">
            <FilterSection title="Type" options={count(donations, TYPES, typeOf)} ticked={types} onChange={setTypes} />
            <FilterSection title="Status" options={count(donations, OUTCOMES, outcome)} ticked={outcomes} onChange={setOutcomes} />
            <FilterSection title="Kiosk" options={choices(donations, (d) => d.deviceId, (d) => d.deviceName || 'Kiosk')} ticked={kiosks} onChange={setKiosks} />
            <FilterSection title="Appeal" options={choices(donations, (d) => d.campaignId, (d) => d.campaignTitle || 'No appeal')} ticked={appeals} onChange={setAppeals} />
          </FilterPanel>
        )
      }
      panel={
        selected && (
          <DonationPanel
            d={selected}
            currency={selected.currency || data?.currency || ''}
            onClose={() => setSelected(null)}
            // Refetch so the row, the badges and above all the TOTALS reflect the refund at once —
            // otherwise the figures keep showing money the masjid has just given back until the next poll.
            onRefunded={() => { void load(); }}
          />
        )
      }
    >
      <p className="sr-only" role="status" aria-live="polite" aria-atomic="true">{announcement}</p>
      {!data && err ? (
        <p className="hint">We couldn’t load donations just now — trying again shortly.</p>
      ) : (
        <div className="stack">
          <div className="stat-grid" aria-busy={!data}>
            <StatTile label="All time" value={money(totals?.allTime)} sub={totals && `${totals.count} donation${totals.count === 1 ? '' : 's'}`} />
            <StatTile label="This month" value={money(totals?.thisMonth)} />
            <StatTile label="This week" value={money(totals?.thisWeek)} />
            <StatTile label="Today" value={money(totals?.today)} sub={data && totals?.count ? `avg ${formatMoney(totals.average, data.currency)}` : undefined} />
          </div>

          {/* Per-kiosk breakdown (only when more than one kiosk has taken money) */}
          {totals && totals.byDevice.length > 1 && (
            <section className="c-card">
              <h2 className="section-title-inline">By kiosk</h2>
              <Facts
                rows={totals.byDevice.map((d) => ({
                  k: <>{d.deviceName || 'Kiosk'} <span className="faint">· <span className="num">{d.count}</span></span></>,
                  v: <span className="num">{money(d.amountMinor)}</span>,
                }))}
              />
            </section>
          )}

          {data && wanted.id && !data.donations.some((d) => d.id === wanted.id) && <ResultLine ok={false}>That donation isn’t in this list.</ResultLine>}
          {exportErr && <ResultLine ok={false}>{exportErr}</ResultLine>}
          {err && <p className="hint">Couldn’t refresh just now — showing the last known list.</p>}

          {data && donations.length === 0 ? (
            <div className="empty-state">
              <div className="empty-emblem" aria-hidden="true"><Coins size={26} /></div>
              <p className="empty-title">No donations yet</p>
              <p className="muted">They’ll appear here as soon as your kiosks start taking payments.</p>
            </div>
          ) : data && rows.length === 0 ? (
            <div className="empty-state">
              <p className="empty-title">No donation matches</p>
              <button type="button" className="c-btn c-btn--quiet" onClick={clear}>Clear the filters</button>
            </div>
          ) : (
            <DataTable
              label="Donations"
              rows={rows}
              columns={donationColumns(data?.currency ?? '')}
              rowId={(d) => d.id}
              selectedId={selected?.id}
              onOpen={setSelected}
              dimmed={(d) => d.status !== 'succeeded'}
              loading={!data}
              view={JSON.stringify([words, types, outcomes, kiosks, appeals])}
            />
          )}
          {donations.length >= LISTED && (
            <p className="hint">{figures(`The list and its filters cover the newest ${LISTED} donations. The figures above count them all.`)}</p>
          )}
        </div>
      )}
    </Page>
  );
}

type Opened = {
  d: Donation;
  /** The ISO code, not just a formatter. See the decimals note below — deriving the scale from
   *  formatted output instead of the code is what made partial refunds give back 1/100th. And it is
   *  THIS DONATION's code, not the page's: typing 5 into the refund box on a dollar gift while the
   *  page was set to KWD sent 5000 minor units — $50 back, while the admin believed it was 5 KWD. */
  currency: string;
  onRefunded: () => void;
};

/** One donation beside the list. The details are the panel's child, so another row starts them afresh. */
export function DonationPanel({ onClose, ...opened }: Opened & { onClose: () => void }) {
  return (
    <Panel id={opened.d.id} title="Donation" onClose={onClose}>
      <DonationDetails {...opened} />
    </Panel>
  );
}

/** Its facts (time, donor name/email, amount, appeal…), and the one place a donation can be given back. */
function DonationDetails({
  d: initial,
  currency,
  onRefunded,
}: Opened) {
  const clock = useClock();
  const money = (m: number) => formatMoney(m, currency);
  const [d, setD] = useState(initial);
  const [stage, setStage] = useState<'view' | 'confirm'>('view');
  const [partial, setPartial] = useState(false);
  const [amountText, setAmountText] = useState('');
  const [reason, setReason] = useState('requested_by_customer');
  const [busy, setBusy] = useState(false);
  // What went wrong, in words — and separately whatever Stripe itself said, which only goes behind a
  // "Technical details" disclosure (spec §9: never a raw error on the main line).
  const [err, setErr] = useState<{ text: string; detail: string } | null>(null);
  const [done, setDone] = useState<RefundResult | null>(null);
  /** The refund being tried: pressing Refund again after a lost answer repeats this id. */
  const attempt = useRef<{ what: string; id: string } | null>(null);
  /** How much THIS action gave back — the running total minus whatever had already been refunded
   *  when the window opened. Reporting the running total would tell an admin refunding the second
   *  half of a gift that they had just refunded the whole thing. */
  const justRefunded = done ? Math.max(0, done.refundedMinor - initial.refundedMinor) : 0;

  // Focus has to go somewhere sensible whenever a stage swap removes the button that held it — or a
  // keyboard user is dropped back at the start of the window with no idea what happened. Set just
  // before the state change; the effect below moves focus once the new stage is on screen.
  const refundBtnRef = useRef<HTMLButtonElement>(null);
  const outcomeRef = useRef<HTMLDivElement>(null);
  const focusNext = useRef<RefObject<HTMLElement | null> | null>(null);
  useEffect(() => {
    const want = focusNext.current;
    if (!want) return;
    focusNext.current = null;
    want.current?.focus();
  });

  const succeeded = d.status === 'succeeded';
  const remaining = d.amountMinor - d.refundedMinor;
  const refunded = d.refundedMinor > 0;
  const canRefund = succeeded && remaining > 0;

  // Minor units from what was typed. The scale comes from the CURRENCY CODE, via the same helper
  // the giving designer and the totals use — never from formatted output.
  //
  // It used to sniff it: `money(0).…includes('.') ? 2 : 0`. That looked defensive and was wrong for
  // every currency at once, because `formatMoney` drops the decimals on a whole number — so
  // `money(0)` is "$0", never "$0.00", and the sniff therefore always answered 0. An admin giving
  // back $50 of a $100 donation typed 50 and refunded **$0.50**, while the placeholder below (also
  // computed from this number) told them to type 10000. Three-decimal currencies were out by 1000.
  const decimals = decimalsFor(currency);
  const typedMinor = toMinor(amountText, currency);
  const wanted = partial ? typedMinor : remaining;
  const amountValid = !partial || (Number.isFinite(typedMinor) && typedMinor > 0 && typedMinor <= remaining);

  const rows: { k: string; v: ReactNode }[] = [
    { k: 'Amount', v: <strong className="num">{money(d.amountMinor)}</strong> },
    ...(refunded
      ? [
          { k: 'Refunded', v: <strong className="num text-warn">{money(d.refundedMinor)}</strong> },
          { k: 'Kept', v: <strong className="num">{money(remaining)}</strong> },
          { k: 'Refunded on', v: (d.refundedAt && formatDateTime(d.refundedAt, clock)) || '—' },
        ]
      : []),
    { k: 'Type', v: d.kind === 'monthly' ? 'Monthly' : 'One-time' },
    { k: 'Status', v: donationStatusWords(d.status) },
    // The masjid's zone and hour cycle, with the Hijri date beside it — not this browser's (spec §10).
    { k: 'When', v: formatDateTime(d.createdAt, clock) || '—' },
    { k: 'Appeal', v: d.campaignTitle || '—' },
    { k: 'Name', v: d.donorName || '—' },
    { k: 'Email', v: d.donorEmail || '—' },
    { k: 'Kiosk', v: d.deviceName || 'Kiosk' },
  ];
  // Stripe's own ids: what you'd paste into the Stripe dashboard's search, and nothing a volunteer
  // reading the window needs — so they sit behind a disclosure rather than in the facts above.
  const techRows: { k: string; v: ReactNode }[] = [
    { k: 'Stripe payment ID', v: <code className="mono">{d.paymentIntentId}</code> },
    ...(d.refundId ? [{ k: 'Stripe refund ID', v: <code className="mono">{d.refundId}</code> }] : []),
  ];

  const openConfirm = () => {
    setStage('confirm');
    setErr(null);
  };

  const backToView = () => {
    if (busy) return;
    focusNext.current = refundBtnRef;
    setStage('view');
  };

  const doRefund = async () => {
    // The button stays focusable while this runs (aria-disabled), so the guard lives here.
    if (busy || !amountValid) return;
    setBusy(true);
    setErr(null);
    const what = `${partial ? wanted : 'all'} ${reason}`;
    if (attempt.current?.what !== what) {
      // Not randomUUID: browsers only offer it on https, and this panel is also opened over plain http.
      attempt.current = { what, id: Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, '0')).join('') };
    }
    try {
      const res = await refundDonation(d.id, {
        ...(partial ? { amountMinor: wanted } : {}),
        reason,
        attempt: attempt.current.id,
      });
      // The Refund button is about to disappear; land on what happened instead.
      focusNext.current = outcomeRef;
      setD(res.donation);
      setDone(res);
      setStage('view');
      onRefunded(); // refresh the list + totals beside the panel
    } catch (e) {
      // A definite no: the next press is a new refund, and the list may have been behind Stripe.
      if (e instanceof ApiError && (e.status === 400 || e.status === 409)) {
        attempt.current = null;
        onRefunded();
      }
      setErr({
        text: errorText(e, 'We don’t know yet whether this refund went through. Press Refund again: the same refund can’t be taken twice.'),
        detail: e instanceof ApiError ? e.detail : '',
      });
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <p className="muted">{d.kind === 'monthly' ? 'Monthly donation' : 'One-time donation'}{succeeded ? '' : ' · ' + donationStatusWords(d.status)}</p>
      <div className={`detail-amt${refunded && remaining <= 0 ? ' detail-amt--refunded' : ''}`}>{money(d.amountMinor)}</div>
      <Facts rows={rows} />
      <details className="tech-details">
        <summary>Technical details</summary>
        <p className="hint">For looking this donation up in your Stripe dashboard.</p>
        <Facts rows={techRows} />
      </details>

      <div className="plan-actions">
        {/* What actually happened, once. Spells out the two things an admin cannot see from the
            row: whether the donor was actually told, and that a monthly plan keeps running.
            One live region for the whole block, so its first line is drawn with the .result classes
            rather than a <ResultLine> — that carries a live role of its own, and nesting two would
            have the headline read out twice. Focus lands here too (tabIndex -1): the Refund button
            that held it has just gone. */}
        {done && (
          <div className="plan-act" role="status" ref={outcomeRef} tabIndex={-1}>
            {/* Only "succeeded" is a refund Stripe has finished. "pending" is real but not done yet,
                and anything else is unconfirmed — telling an admin "refunded" then would have them
                reassure a donor about money that may not be on its way (spec §9). */}
            {done.status === 'succeeded' ? (
              <p className="result result--ok">
                <CheckCircle2 size={15} aria-hidden="true" />
                <span>
                  <strong><span className="num">{money(justRefunded)}</span> refunded.</strong> It goes back to the donor’s card automatically — most
                  banks show it within 5–10 business days.
                </span>
              </p>
            ) : done.status === 'pending' ? (
              <p className="result result--info">
                <Info size={15} aria-hidden="true" />
                <span>
                  <strong><span className="num">{money(justRefunded)}</span> refund requested</strong> — Stripe is still processing it. It usually
                  completes within a day; check the Stripe dashboard if it doesn’t.
                </span>
              </p>
            ) : (
              <p className="result result--bad">
                <TriangleAlert size={15} aria-hidden="true" />
                <span>Stripe hasn’t confirmed this refund yet — check the Stripe dashboard before telling the donor.</span>
              </p>
            )}
            {!done.news ? (
              <p className="hint">Your first try had gone through after all, so nothing was refunded twice.</p>
            ) : done.donorEmailAddress ? (
              <p className="hint">
                {done.donorEmailed
                  ? `We emailed ${done.donorEmailAddress}.`
                  : `We could NOT email ${done.donorEmailAddress} — please contact them yourself.`}
              </p>
            ) : (
              <p className="hint">This donor didn’t leave an email address, so they haven’t been told.</p>
            )}
            {done.monthlyStillLive && (
              <p className="note-amber">
                This donor has a <strong>monthly plan and it is still running</strong> — refunding a payment doesn’t
                cancel it. End it under Donations → Monthly if they asked to stop.
              </p>
            )}
          </div>
        )}

        {err && (
          <>
            <ResultLine ok={false}>{err.text}</ResultLine>
            {err.detail && (
              <details className="tech-details">
                <summary>Technical details</summary>
                <p className="mono">{err.detail}</p>
              </details>
            )}
          </>
        )}

        {stage === 'view' && canRefund && !done && (
          <div className="plan-act">
            <p className="plan-act__title">Refund</p>
            <p className="hint">
              {refunded
                ? figures(`${money(d.refundedMinor)} of this donation has already been given back.`)
                : 'Gives the money back to the donor’s card.'}
            </p>
            <div className="plan-act__row">
              <button ref={refundBtnRef} type="button" className="c-btn c-btn--danger" onClick={openConfirm}>
                <Undo2 size={14} className="rtl-flip" aria-hidden="true" /> {refunded ? figures(`Refund the remaining ${money(remaining)}`) : 'Refund this donation'}
              </button>
            </div>
          </div>
        )}
        {stage === 'view' && succeeded && remaining <= 0 && !done && (
          <p className="hint">This donation has been refunded in full.</p>
        )}
        {stage === 'view' && !succeeded && <p className="hint">Only a successful donation can be refunded.</p>}

        {stage === 'confirm' && (
          <div className="plan-act">
            <p className="plan-act__title">Give this donation back?</p>
            <p className="note-danger">
              <strong className="num">{money(amountValid ? wanted : remaining)}</strong> returns to the donor’s card. This can’t be undone
              from here.
            </p>
            <Toggle
              label="Refund only part of it"
              hint={figures(`Otherwise the whole ${money(remaining)} goes back.`)}
              checked={partial}
              onChange={(v) => {
                setPartial(v);
                setAmountText('');
              }}
            />
            {partial && (
              <div className="field">
                <label className="label" htmlFor="refund-amt">Amount to refund (up to <span className="num">{money(remaining)}</span>)</label>
                <input
                  id="refund-amt"
                  className="c-input"
                  inputMode="decimal"
                  dir="ltr"
                  value={amountText}
                  onChange={(e) => setAmountText(e.target.value)}
                  placeholder={(remaining / 10 ** decimals).toFixed(decimals)}
                  aria-invalid={!amountValid}
                />
              </div>
            )}
            <div className="field">
              <label className="label" htmlFor="refund-reason">Reason (recorded in Stripe)</label>
              <select id="refund-reason" className="c-input" value={reason} onChange={(e) => setReason(e.target.value)}>
                <option value="requested_by_customer">The donor asked for it back</option>
                <option value="duplicate">Duplicate payment</option>
                <option value="fraudulent">Fraudulent</option>
              </select>
            </div>
            {d.kind === 'monthly' && (
              <p className="note-amber">
                This is a <strong>monthly</strong> donation. Refunding this payment does <strong>not</strong> end their
                monthly plan — end it under Donations → Monthly too, or they’ll be charged again next month.
              </p>
            )}
            <div className="plan-act__row">
              {/* Focus starts on the harmless choice: an Enter pressed twice on the Refund button
                  that opened this step backs out rather than giving money away. */}
              <button type="button" className="c-btn c-btn--quiet" onClick={backToView} aria-disabled={busy} autoFocus>
                Cancel
              </button>
              {/* `disabled` only for an amount that can't be refunded — focus is in the amount box
                  when that happens, never on this button. While the refund RUNS it is aria-disabled
                  instead: this is the button that was just pressed, and disabling a focused control
                  throws a keyboard user out to the top of the document. */}
              <button
                type="button"
                className="c-btn c-btn--confirm"
                onClick={() => void doRefund()}
                disabled={!amountValid}
                aria-disabled={busy}
              >
                {busy ? (
                  <>
                    <Loader2 size={14} className="spin" aria-hidden="true" /> Refunding…
                  </>
                ) : (
                  <span>{figures(`Refund ${money(amountValid ? wanted : remaining)}`)}</span>
                )}
              </button>
            </div>
          </div>
        )}
      </div>
    </>
  );
}
