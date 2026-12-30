// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 OpenMasjid-Solutions

/**
 * The search in the top bar: the button, its keys and its window are OpenMasjidOS's own (its
 * packages/ui/src/console/shell/Search.tsx). It finds what is in this panel and, under OpenMasjidOS, the
 * masjid's other apps and the dashboard's pages. For anything deeper over there, its last line hands the
 * words to the dashboard's search.
 */
import { Fragment, useEffect, useId, useMemo, useRef, useState, type KeyboardEvent as KeyPress, type ReactNode } from 'react';
import { flushSync } from 'react-dom';
import {
  BellRing,
  CalendarSync,
  FolderOpen,
  Gauge,
  HandCoins,
  LayoutGrid,
  Megaphone,
  MonitorSmartphone,
  Network,
  Search as Glass,
  Settings,
  Store,
  X,
  type LucideIcon,
} from 'lucide-react';
import { getCampaigns, getDevices, getDonations, type Campaign, type Device, type DonationsData, type ShellApp } from './api';
import { AppIcon, OsMark } from './appIcon';
import { relativeTime } from './dates';
import { Modal } from './modal';
import { formatMoney } from './money';
import { appUrl, osUrl } from './osLink';
import { PAGES, SETTINGS } from './pages';
import { asksForSomething, mentions, opensSearch, search, type Findable, type FindSection } from './search';

const COMBO = /Mac|iPhone|iPad/.test(navigator.platform) ? '⌘K' : 'Ctrl+K';

const typing = (e: KeyboardEvent) =>
  e.target instanceof Element && !!e.target.closest('input:not([type=checkbox], [type=radio]), textarea, select');

/** `apps` is the masjid's other apps, or null without OpenMasjidOS. */
export function Search({ apps }: { apps: ShellApp[] | null }) {
  const [open, setOpen] = useState(false);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || !opensSearch(e, typing(e))) return;
      // The same keys again put it away. Under any other window or menu they do nothing.
      if (!open && document.querySelector('dialog[open], .c-drop__menu')) return;
      e.preventDefault();
      setOpen(!open);
    };
    const close = () => setOpen(false); // the Back button
    window.addEventListener('keydown', onKey);
    window.addEventListener('hashchange', close);
    return () => {
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('hashchange', close);
    };
  }, [open]);

  return (
    <>
      <button
        type="button"
        className="c-iconbtn c-roundbtn c-find__open"
        aria-label="Search"
        aria-haspopup="dialog"
        aria-keyshortcuts="/ Control+K Meta+K"
        title={`Search (press / or ${COMBO})`}
        onClick={() => setOpen(true)}
      >
        <Glass className="c-icon" aria-hidden="true" />
        <span>Search</span>
        <kbd>/</kbd>
      </button>
      {open && (
        <Modal label="Search" className="c-find" onClose={() => setOpen(false)}>
          <Finder
            apps={apps}
            onClose={() => setOpen(false)}
            choose={(href) => {
              // Shut first, with the focus back: a form with unsaved changes asks before its page is left,
              // and "stay" comes back to here.
              flushSync(() => setOpen(false));
              if (!href.startsWith('#')) window.location.assign(href);
              // The address we are already at is no change to the browser, but its panel may be closed.
              else if (href === location.hash) window.dispatchEvent(new HashChangeEvent('hashchange', { oldURL: location.href }));
              else location.hash = href;
            }}
          />
        </Modal>
      )}
    </>
  );
}

interface Found extends Findable {
  icon: ReactNode;
  /** The small line under its name. */
  about: (string | false | undefined)[];
  href: string;
}

const icon = (Icon: LucideIcon) => <Icon className="c-icon" aria-hidden="true" />;

/** The dashboard's pages, by its own names for them. */
const OS_PAGES: { to: string; label: string; Icon: LucideIcon; also?: string }[] = [
  { to: '/', label: 'Dashboard', Icon: Gauge, also: 'Home' },
  { to: '/topology', label: 'Topology', Icon: Network, also: 'Map' },
  { to: '/devices', label: 'Devices', Icon: MonitorSmartphone },
  { to: '/apps', label: 'Apps', Icon: LayoutGrid },
  { to: '/store', label: 'App Store', Icon: Store },
  { to: '/alerts', label: 'Alerts', Icon: BellRing },
  { to: '/files', label: 'Files', Icon: FolderOpen },
  { to: '/settings', label: 'Settings', Icon: Settings },
  { to: '/settings/profile', label: 'Masjid profile', Icon: Settings, also: 'Settings name address logo time zone currency' },
  { to: '/settings/appearance', label: 'Appearance', Icon: Settings, also: 'Settings theme accent color clock colorful plain' },
  { to: '/settings/payments', label: 'Payments', Icon: Settings, also: 'Settings Stripe' },
  { to: '/settings/messaging', label: 'Messaging', Icon: Settings, also: 'Settings WhatsApp' },
  { to: '/settings/remote', label: 'Remote access', Icon: Settings, also: 'Settings tunnel domain' },
];

/** More than these and the rest of the list is out of sight. The Donations page has a search of its own. */
const DONATIONS_SHOWN = 6;

const giftsOf = ({ donations, currency }: DonationsData): Found[] =>
  donations.map((d) => {
    const amount = formatMoney(d.amountMinor, d.currency || currency);
    const donor = d.donorName || d.donorEmail;
    return {
      icon: icon(HandCoins),
      names: [donor || `Donation of ${amount}`],
      also: ['Donation', amount, d.donorEmail, d.campaignTitle, d.deviceName, d.paymentIntentId],
      about: [donor && amount, relativeTime(d.createdAt), d.deviceName, d.status !== 'succeeded' && 'Not completed'],
      href: `#donations/${encodeURIComponent(d.id)}`,
    };
  });

/** Only there while the search is open, so nothing here is asked for before. */
function Finder({ apps, onClose, choose }: { apps: ShellApp[] | null; onClose: () => void; choose: (href: string) => void }) {
  const [query, setQuery] = useState('');
  const [picked, setPicked] = useState(0);
  const [kiosks, setKiosks] = useState<Device[] | null>(null);
  const [appeals, setAppeals] = useState<Campaign[] | null>(null);
  const [gifts, setGifts] = useState<Found[] | null>(null);
  const [failed, setFailed] = useState<string[]>([]);
  const listId = useId();
  const box = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLDivElement>(null);

  useEffect(() => {
    box.current?.focus();
    let alive = true;
    const ask = <T,>(what: string, from: Promise<T>, keep: (v: T) => void) =>
      from.then((v) => { if (alive) keep(v); }, () => { if (alive) setFailed((f) => [...f, what]); });
    void ask('kiosks', getDevices(), (d) => setKiosks(d.devices));
    void ask('appeals', getCampaigns(), (c) => setAppeals(c.campaigns));
    void ask('donations', getDonations(), (d) => setGifts(giftsOf(d)));
    return () => { alive = false; };
  }, []);

  const asked = asksForSomething(query);
  const sections = useMemo(() => {
    const all: FindSection<Found>[] = [
      {
        title: 'Pages',
        items: [
          ...PAGES.map((p) => ({ icon: icon(p.Icon), names: [p.label], also: [], about: [], href: `#${p.id}` })),
          { icon: icon(CalendarSync), names: ['Monthly donations'], also: ['Recurring', 'Plans', 'Subscriptions'], about: [], href: '#donations/monthly' },
        ],
      },
      {
        title: 'Settings',
        items: SETTINGS.map((s) => ({ icon: icon(s.Icon), names: [s.label, ...s.inside], also: ['Settings'], about: mentions(query, s.inside), href: `#settings/${s.id}` })),
      },
      {
        title: 'Kiosks',
        items: (kiosks ?? []).map((k) => ({
          icon: icon(MonitorSmartphone), names: [k.name || 'Kiosk'], also: ['Kiosk', k.room, k.readerSerial], about: [k.room], href: `#kiosks/${encodeURIComponent(k.id)}`,
        })),
      },
      {
        title: 'Appeals',
        items: (appeals ?? []).map((a) => ({ icon: icon(Megaphone), names: [a.title || 'Appeal'], also: ['Appeal', 'Campaign'], about: [], href: `#campaign/${encodeURIComponent(a.id)}` })),
      },
      { title: 'Donations', items: gifts ?? [] },
    ];
    if (apps) {
      all.push(
        {
          title: 'Apps',
          items: apps.map((a) => ({ icon: <AppIcon id={a.id} />, names: [a.name], also: ['Apps'], about: [!a.running && 'Turned off'], href: appUrl(a.id) })),
        },
        { title: 'OpenMasjidOS', items: OS_PAGES.map((p) => ({ icon: icon(p.Icon), names: [p.label], also: ['OpenMasjidOS', p.also], about: [], href: osUrl(p.to) })) },
      );
    }
    return search(query, all).map((s) =>
      s.title === 'Donations' && s.items.length > DONATIONS_SHOWN
        ? { title: `Donations (${DONATIONS_SHOWN} of ${s.items.length})`, items: s.items.slice(0, DONATIONS_SHOWN) }
        : s,
    );
  }, [query, kiosks, appeals, gifts, apps]);

  const count = sections.reduce((n, s) => n + s.items.length, 0);
  const shown =
    asked && apps
      ? [...sections, { title: '', items: [{ icon: <OsMark />, names: ['Search all devices & settings in OpenMasjidOS'], also: [], about: [], href: osUrl(`/?search=1&q=${encodeURIComponent(query.trim())}`) }] }]
      : sections;
  const options = shown.flatMap((s) => s.items);
  const at = Math.min(picked, Math.max(0, options.length - 1));

  useEffect(() => {
    list.current?.querySelector('[aria-selected=true]')?.scrollIntoView({ block: 'nearest' });
  }, [at, query]);

  const onKeyDown = (e: KeyPress) => {
    const n = options.length;
    if (!n || e.nativeEvent.isComposing || e.shiftKey || e.ctrlKey || e.altKey || e.metaKey) return;
    const to = { ArrowDown: (at + 1) % n, ArrowUp: (at + n - 1) % n, Home: 0, End: n - 1, Enter: at }[e.key];
    if (to === undefined) return;
    e.preventDefault();
    if (e.key === 'Enter') choose(options[to].href);
    else setPicked(to);
  };

  const loading = [kiosks, appeals, gifts].filter((x) => !x).length > failed.length;
  let drawn = 0; // They are drawn in the order of `options`.

  return (
    <>
      <div className="c-find__bar">
        <Glass className="c-icon" aria-hidden="true" />
        <input
          ref={box}
          type="text"
          role="combobox"
          aria-label="Search"
          aria-autocomplete="list"
          aria-expanded={options.length > 0}
          aria-controls={options.length > 0 ? listId : undefined}
          aria-activedescendant={options.length > 0 ? `${listId}-${at}` : undefined}
          placeholder={apps ? 'Search kiosks, donations, apps and settings' : 'Search kiosks, donations and settings'}
          autoComplete="off"
          autoCapitalize="none"
          spellCheck={false}
          enterKeyHint="go"
          value={query}
          onChange={(e) => {
            setQuery(e.target.value);
            setPicked(0);
          }}
          onKeyDown={onKeyDown}
        />
        <button type="button" className="c-iconbtn" aria-label="Close" onClick={onClose}>
          <X className="c-icon" aria-hidden="true" />
        </button>
      </div>
      {options.length > 0 && (
        // A press must not take the focus from the box: a phone's keyboard would fold away under the finger.
        <div ref={list} id={listId} role="listbox" aria-label="Results" className="c-find__list" onMouseDown={(e) => e.preventDefault()}>
          {shown.map(({ title, items }) => (
            <div key={title} role="group" aria-label={title || 'OpenMasjidOS'} className={title ? undefined : 'c-find__more'}>
              {title && <div className="c-find__title" aria-hidden="true">{title}</div>}
              {items.map((item) => {
                const i = drawn++;
                return (
                  <div key={item.href} id={`${listId}-${i}`} role="option" aria-selected={i === at} className="c-find__option" onClick={() => choose(item.href)}>
                    {item.icon}
                    <span>
                      <bdi>{item.names[0]}</bdi>
                      <small>
                        {item.about.filter(Boolean).map((part, j) => (
                          <Fragment key={j}>
                            {j > 0 && ' · '}
                            <bdi>{part}</bdi>
                          </Fragment>
                        ))}
                      </small>
                    </span>
                  </div>
                );
              })}
            </div>
          ))}
        </div>
      )}
      <p role="status" className={asked && !count && !loading ? 'c-find__note' : 'sr-only'}>
        {asked && !loading && (count ? `${count} result${count === 1 ? '' : 's'}` : apps ? 'Nothing here matches that. OpenMasjidOS may have it.' : 'Nothing matches that.')}
      </p>
      {asked && loading && <p role="status" className="c-find__note">Still loading. More may show here in a moment.</p>}
      {asked && failed.length > 0 && (
        <p role="status" className="c-find__note">Couldn’t load your {failed.join(' and ')} just now, so some may be missing here.</p>
      )}
    </>
  );
}
