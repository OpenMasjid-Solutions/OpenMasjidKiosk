// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 OpenMasjid-Solutions

/**
 * The landing tab, and the one place that says how things are. With no kiosk paired it is the first
 * step and nothing else; from then on it is the figures, the latest gifts and the everyday links.
 *
 * It says only what it has just checked: a failed request says it failed (never "0 kiosks", a false
 * statement about the fleet), with a button that really checks again.
 */
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { ArrowRight, CalendarDays, Coins, Megaphone, MonitorSmartphone, Plus, ReceiptText, Repeat, RotateCw, Smartphone } from 'lucide-react';
import { errorText, getCampaigns, getDevices, getDonations, getPayments, type CampaignsData, type Device, type Donation, type DonationsData } from './api';
import { withBase } from './base';
import { DonationModal, DonationRow, StatTile } from './donations';
import { formatMoney } from './money';
import { AppealsWarnings } from './sharedAppeals';
import { MismatchText, useTuitionLink } from './tuition';
import { ResultLine, Skeleton, useClock } from './ui';

export function DashboardSection({ onSetup, onKiosks }: {
  /** Opens the public /new page. */
  onSetup: () => void;
  /** How many kiosks are paired, once known: the page head offers "Add kiosk" from the first one on. */
  onKiosks: (count: number) => void;
}) {
  useClock(); // amounts are written in the masjid's locale, which can arrive after this mounts
  const [devices, setDevices] = useState<Device[] | null>(null);
  const [devErr, setDevErr] = useState('');
  const [gifts, setGifts] = useState<DonationsData | null>(null);
  const [giftsErr, setGiftsErr] = useState('');
  const [pay, setPay] = useState<{ configured: boolean; testMode: boolean } | null>(null);
  const [appeals, setAppeals] = useState<CampaignsData | null>(null);
  const [retrying, setRetrying] = useState(false);
  const [selected, setSelected] = useState<Donation | null>(null);
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  // Only for what is wrong with appeals shared from OpenMasjid Donations, so a failure says nothing.
  const loadAppeals = useCallback(() => getCampaigns().then((r) => alive.current && setAppeals(r), () => undefined), []);

  const load = useCallback(async () => {
    setDevErr('');
    setGiftsErr('');
    await Promise.allSettled([
      loadAppeals(),
      getDevices().then(
        (r) => {
          if (!alive.current) return;
          setDevices(r.devices);
          onKiosks(r.devices.length);
        },
        (e) => alive.current && setDevErr(errorText(e, 'We couldn’t check on your kiosks just now. Please try again.')),
      ),
      getDonations().then(
        (r) => alive.current && setGifts(r),
        (e) => alive.current && setGiftsErr(errorText(e, 'We couldn’t check your donations just now. Please try again.')),
      ),
      // Payments only ever ADDS something here: a next step, or the test-mode notice. If it cannot be
      // read we say nothing about payments rather than guess either way.
      getPayments().then(
        (p) => alive.current && setPay({ configured: !!p.resolved?.configured, testMode: p.testMode }),
        () => undefined,
      ),
    ]);
  }, [onKiosks, loadAppeals]);
  useEffect(() => {
    void load();
  }, [load]);

  // The button stays in place (and focused) while it works: it is not disabled, and it does not
  // vanish the instant the old error clears.
  const retry = async () => {
    if (retrying) return;
    setRetrying(true);
    await load();
    if (alive.current) setRetrying(false);
  };

  const tuition = useTuitionLink();

  const failure = devErr || giftsErr;
  // Volunteers' phones are paired too but never check in, so they can't be called offline.
  const kiosks = devices?.filter((d) => d.lastSeen);
  const total = devErr ? null : kiosks?.length ?? null;
  const online = kiosks?.filter((d) => d.online).length ?? 0;
  const noKiosks = !devErr && devices?.length === 0;

  const waiting = <span className="skeleton" aria-hidden="true" />;
  const money = (pick: (t: DonationsData['totals']) => number): ReactNode =>
    giftsErr ? '—' : gifts ? formatMoney(pick(gifts.totals), gifts.currency) : waiting;
  const count = gifts?.totals.count ?? 0;

  return (
    <div className="metrics">
      {pay?.testMode && (
        <p className="banner">
          <span className="badge badge--test">Test mode</span>
          <span>
            No real money is taken. Choose your live Stripe account in <a href="#settings">Settings</a>.
          </span>
        </p>
      )}
      {pay && !pay.configured && (
        <p className="banner">
          <span>
            Kiosks can’t take donations yet. Connect your Stripe account in <a href="#settings">Settings</a>.
          </span>
        </p>
      )}

      {tuition?.hasAppeal && tuition.account === 'different' && (
        <p className="banner banner--danger">
          <span><MismatchText link={tuition} /></span>
        </p>
      )}

      {appeals && !noKiosks && <AppealsWarnings data={appeals} reload={loadAppeals} />}

      {noKiosks && (
        <section className="glass panel empty-state">
          <div className="empty-emblem" aria-hidden="true"><MonitorSmartphone size={26} /></div>
          <h2 className="empty-title">Set up your first kiosk</h2>
          <p className="muted">Put the app on an Android tablet with a Stripe card reader, then pair it here with a 6-digit code.</p>
          <div className="row empty-actions">
            <button type="button" className="btn btn--primary" onClick={onSetup}>
              <Smartphone size={17} aria-hidden="true" /> Set up a tablet <ArrowRight size={16} className="rtl-flip" aria-hidden="true" />
            </button>
            <a className="btn btn--ghost" href="#kiosks">
              <Plus size={16} aria-hidden="true" /> Add a kiosk
            </a>
          </div>
        </section>
      )}

      {/* A masjid that removed its last kiosk still wants to see what was given. */}
      {(!noKiosks || count > 0) && (
        <div className="stat-grid stagger" aria-busy={!failure && (!devices || !gifts)}>
          <StatTile
            i={0}
            icon={<MonitorSmartphone size={17} />}
            label="Kiosks online"
            value={devErr ? '—' : total === null ? waiting : `${online} of ${total}`}
            sub={devErr ? 'Couldn’t check just now' : !total ? ' ' : online === total ? 'Everything is connected' : `${total - online} offline`}
          />
          <StatTile i={1} icon={<ReceiptText size={17} />} label="Today" value={money((t) => t.today)} />
          <StatTile i={2} icon={<CalendarDays size={17} />} label="This month" value={money((t) => t.thisMonth)} />
          <StatTile
            i={3}
            icon={<Coins size={17} />}
            label="Total raised"
            value={money((t) => t.allTime)}
            sub={giftsErr ? 'Couldn’t check just now' : gifts ? `${count} donation${count === 1 ? '' : 's'}` : ' '}
            accent
          />
        </div>
      )}

      {total !== null && online < total && (
        <p className="banner">
          <span>
            {online === 0 && total > 1 ? 'None of your kiosks is online.' : total === 1 ? 'Your kiosk is offline.' : 'Some kiosks are offline.'}{' '}
            Check that the tablet is on and has Wi-Fi. <a href="#kiosks">See your kiosks</a>
          </span>
        </p>
      )}

      {(failure || retrying) && (
        <section className="glass panel">
          {failure && <ResultLine ok={false}>{failure}</ResultLine>}
          <button type="button" className="btn btn--ghost btn--sm" onClick={() => void retry()} aria-disabled={retrying} style={{ marginBlockStart: '0.6rem' }}>
            <RotateCw size={15} aria-hidden="true" /> {retrying ? 'Checking again…' : 'Try again'}
          </button>
        </section>
      )}

      {!giftsErr && (!noKiosks || count > 0) && (
        <section className="glass panel">
          <div className="card-head">
            <Coins size={18} className="panel-ico" aria-hidden="true" />
            <div className="card-head__main">
              <h2 className="section-title-inline">Recent donations</h2>
            </div>
            {count > 0 && <a className="btn btn--ghost btn--sm" href="#donations" style={{ marginInlineStart: 'auto' }}>See all</a>}
          </div>
          {!gifts ? (
            <Skeleton rows={3} height="2.6rem" label="Loading donations…" />
          ) : gifts.donations.length === 0 ? (
            <p className="muted">None yet. They show here as soon as a kiosk takes one.</p>
          ) : (
            <ul className="donation-list">
              {gifts.donations.slice(0, 5).map((d) => (
                <DonationRow key={d.id} d={d} currency={d.currency || gifts.currency} onOpen={() => setSelected(d)} />
              ))}
            </ul>
          )}
        </section>
      )}

      {!noKiosks && (
        <nav className="row quick-links" aria-label="Quick links">
          <a className="btn btn--sm" href="#appeals"><Megaphone size={15} aria-hidden="true" /> Edit your appeals</a>
          <a className="btn btn--sm" href="#donations/monthly"><Repeat size={15} aria-hidden="true" /> Monthly donors</a>
          <a className="btn btn--sm" href={withBase('/new')} onClick={(e) => { e.preventDefault(); onSetup(); }}>
            <Smartphone size={15} aria-hidden="true" /> Set up a tablet
          </a>
        </nav>
      )}

      {selected && (
        <DonationModal
          d={selected}
          currency={selected.currency || gifts?.currency || ''}
          onClose={() => setSelected(null)}
          onRefunded={() => { void load(); }}
        />
      )}
    </div>
  );
}
