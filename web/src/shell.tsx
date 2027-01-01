// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 OpenMasjid-Solutions

/**
 * The frame around every page: the bar across the top, the same one OpenMasjidOS has, and the rail of our
 * own pages. Every link in it opens in this tab, so moving between the dashboard and its apps feels like
 * one product. Standalone, with no dashboard to go to, the bar carries only our name and the tray.
 */
import { Fragment, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type FocusEvent, type ReactNode, type Ref } from 'react';
import {
  EllipsisVertical,
  House,
  LayoutDashboard,
  LogOut,
  Moon,
  Settings,
  Sparkles,
  Sun,
  User,
} from 'lucide-react';
import { getSession, getShell, logout, type AppInfo, type OsClock, type Session, type Shell, type ShellApp } from './api';
import { AppIcon, OsMark } from './appIcon';
import { withBase } from './base';
import { formatTime, weekdayDate } from './dates';
import { Search } from './finder';
import { appUrl, osUrl } from './osLink';
import { PAGES } from './pages';
import { prefsStore, resolveTheme, usePrefs } from './prefs';
import { useClock } from './primitives';
import type { Tab } from './routes';
import { fitTabs, keepShown, osClockText } from './shellTabs';
import { useUnreadRelease, WhatsNewModal } from './whatsnew';

/** The pages down the side, and along the bottom on a phone. */
export function Rail({ tab }: { tab: Tab }) {
  return (
    <nav className="c-rail console" aria-label="Pages">
      {PAGES.map(({ id, label, Icon }) => (
        <Fragment key={id}>
          {id === 'settings' && <hr aria-hidden="true" />}
          <a className="c-rail__item" href={`#${id}`} aria-current={tab === id ? 'page' : undefined}>
            <Icon size={20} strokeWidth={1.5} aria-hidden="true" />
            <span className="c-rail__label">{label}</span>
          </a>
        </Fragment>
      ))}
    </nav>
  );
}

/** The dashboard's apps, clock and look, and the masjid's name. The last answer stays while OpenMasjidOS can't be asked. */
function useShell(): Shell | null {
  const [shell, setShell] = useState<Shell | null>(null);
  useEffect(() => {
    let alive = true;
    const load = () => {
      if (document.visibilityState === 'visible') {
        getShell().then((s) => {
          if (!alive) return;
          setShell(s);
          if (s.style) prefsStore.patch({ style: s.style });
        }, () => undefined);
      }
    };
    load();
    const timer = setInterval(load, 30_000);
    document.addEventListener('visibilitychange', load);
    return () => {
      alive = false;
      clearInterval(timer);
      document.removeEventListener('visibilitychange', load);
    };
  }, []);
  return shell;
}

export function TopBar({ info }: { info: AppInfo | null }) {
  const shell = useShell();
  const home = info?.embedded ? osUrl() : '';
  // As the dashboard has it, so blank there is blank here. Ours is for when there is no dashboard.
  const masjid = (shell ? shell.masjidName : home ? '' : info?.masjidName ?? '').trim();
  const others = useMemo(() => (home ? (shell?.apps ?? []).filter((a) => a.id !== shell?.appId) : null), [home, shell]);
  const ours = shell?.appId || 'kiosk';
  // Ours is there from the start, and alone when the dashboard is too old to say what else there is.
  const found = home ? shell?.apps ?? [] : [];
  const apps = !home || found.some((a) => a.id === ours) ? found : [...found, { id: ours, name: 'OpenMasjid Kiosk', running: true }];
  return (
    <>
      <header className="c-topbar console">
        {/* On a phone the bar names the app you are in, and the row under it (PhoneApps) leads elsewhere. */}
        <a className="c-brand c-brand--phone" href="#dashboard">
          <AppIcon id="kiosk" size={22} />
          <span>Kiosk</span>
        </a>
        {home ? (
          <>
            <a className="c-brand c-brand--wide" href={home}>
              <span><OsMark /></span>
              OpenMasjidOS
            </a>
            <a className="c-apptab c-apptab--home" href={home}>
              <House size={20} strokeWidth={1.5} aria-hidden="true" />
              Home
            </a>
          </>
        ) : (
          <a className="c-brand c-brand--wide" href="#dashboard">
            <span style={{ display: 'flex' }}><AppIcon id="kiosk" size={22} /></span>
            OpenMasjid Kiosk
          </a>
        )}
        <AppTabs apps={apps} ours={ours} masjid={masjid} />
        <div className="c-tray">
          <Search apps={others} />
          {/* Not drawn until we know whose time it is, or it would jump to another a moment later. */}
          {home ? shell && <Clock os={shell.clock ?? null} /> : <Clock />}
          <AccountMenu info={info} />
        </div>
      </header>
      {home && <PhoneApps apps={apps} ours={ours} home={home} />}
    </>
  );
}

const offName = (app: ShellApp) => (app.running ? app.name : `${app.name} (turned off)`);

function AppLink({ app, ours, className, children }: { app: ShellApp; ours: string; className: string; children?: ReactNode }) {
  const here = app.id === ours;
  return (
    <a className={className} href={here ? '#dashboard' : appUrl(app.id)} aria-current={here ? 'page' : undefined} aria-label={offName(app)} title={offName(app)}>
      <AppIcon id={app.id} />
      {children}
      <i className={`c-dot c-dot--${app.running ? 'ok' : 'off'}`} aria-hidden="true" />
    </a>
  );
}

const tabClass = (on: boolean) => `c-apptab${on ? ' c-apptab--on' : ''}`;

/** Phones only: Home and every app, in a row of their own that is swiped sideways. */
function PhoneApps({ apps, ours, home }: { apps: ShellApp[]; ours: string; home: string }) {
  const row = useRef<HTMLElement>(null);
  const order = apps.map((a) => a.id).join();
  // Not scrollIntoView: that may move the page too.
  useEffect(() => {
    const el = row.current!;
    const here = el.querySelector('[aria-current]')!.getBoundingClientRect();
    const box = el.getBoundingClientRect();
    el.scrollLeft += here.left + here.width / 2 - (box.left + box.width / 2);
  }, [order]);
  return (
    <nav ref={row} className="c-phone-apps console" aria-label="Your apps">
      <a className={tabClass(false)} href={home} aria-label="Home" title="Home">
        <House size={20} strokeWidth={1.5} aria-hidden="true" />
      </a>
      {apps.map((app) => <AppLink key={app.id} app={app} ours={ours} className={tabClass(app.id === ours)} />)}
    </nav>
  );
}

/** The masjid's apps, and its name in the middle, which makes way for them. No apps standalone. */
function AppTabs({ apps, ours, masjid }: { apps: ShellApp[]; ours: string; masjid: string }) {
  const box = useRef<HTMLDivElement>(null);
  const [space, setSpace] = useState({ bar: 0, lead: 0, room: 0 });
  useLayoutEffect(() => {
    const el = box.current!;
    const measure = () => {
      const bar = el.parentElement!.getBoundingClientRect();
      const room = el.getBoundingClientRect();
      setSpace({ bar: bar.width, lead: document.documentElement.dir === 'rtl' ? bar.right - room.right : room.left - bar.left, room: room.width });
    };
    measure();
    const watch = new ResizeObserver(measure);
    watch.observe(el);
    return () => watch.disconnect();
  }, []);

  const fit = fitTabs(apps.length, space);
  const tabs = keepShown(apps, ours, fit.shown);
  const rest = tabs.slice(fit.shown);
  return (
    <>
      <nav ref={box} className="c-apptabs" aria-label="Your apps">
        {tabs.slice(0, fit.shown).map((app) => <AppLink key={app.id} app={app} ours={ours} className={tabClass(app.id === ours)} />)}
        {rest.length > 0 && (
          <DropMenu label="More apps" className={tabClass(rest.some((a) => a.id === ours))} icon={<EllipsisVertical className="c-icon" aria-hidden="true" />} start>
            {() => <div className="c-menu__scroll">{rest.map((app) => <AppLink key={app.id} app={app} ours={ours} className="c-menu__item"><bdi>{offName(app)}</bdi></AppLink>)}</div>}
          </DropMenu>
        )}
      </nav>
      {masjid && fit.name.width > 0 && (
        <span className="c-masjid" style={{ insetInlineStart: fit.name.start, inlineSize: fit.name.width }}>
          <bdi>{masjid}</bdi>
        </span>
      )}
    </>
  );
}

/**
 * A button that shows and hides a short list of ordinary links and buttons: a disclosure, not an ARIA
 * `menu`, which would promise arrow keys. Escape closes it and gives the button the focus back; so does
 * tabbing out of it.
 */
function DropMenu({ label, className, icon, start, buttonRef, children }: {
  label: string;
  className: string;
  icon: ReactNode;
  /** Opens from the button's start edge, for a button that has room after it and not before. */
  start?: boolean;
  buttonRef?: Ref<HTMLButtonElement>;
  children: (close: () => void) => ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const id = useId();
  const close = () => setOpen(false);
  useEffect(() => {
    if (!open) return;
    const onDown = (e: PointerEvent) => {
      if (!ref.current?.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      e.preventDefault(); // the side panel under it stays open
      setOpen(false);
      ref.current?.querySelector('button')?.focus();
    };
    document.addEventListener('pointerdown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('pointerdown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);
  const onBlur = (e: FocusEvent) => {
    if (open && e.relatedTarget && !ref.current?.contains(e.relatedTarget as Node)) setOpen(false);
  };
  return (
    <div className="c-drop" ref={ref} onBlur={onBlur}>
      <button ref={buttonRef} type="button" className={className} aria-expanded={open} aria-controls={open ? id : undefined} aria-label={label} title={label} onClick={() => setOpen(!open)}>
        {icon}
      </button>
      {open && <div id={id} className={`c-menu c-drop__menu${start ? ' c-drop__menu--start' : ''}`}>{children(close)}</div>}
    </div>
  );
}

/**
 * The clock, the same in every OpenMasjid app: "4:22 AM" over "Fri, Dec 25". Under OpenMasjidOS it is the
 * dashboard's own, set in its Appearance settings, so the time doesn't change on the way from one to the
 * other; `os` is null when it is too old to say how that is set. Standalone it is the masjid's.
 *
 * Deliberately not a live region: announcing a clock every 30 s would drown everything else.
 */
function Clock({ os }: { os?: OsClock | null }) {
  const clock = useClock();
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const iv = setInterval(() => setNow(new Date()), 1000);
    return () => clearInterval(iv);
  }, []);
  if (os?.show === false) return null;
  const { time, date } =
    os === undefined
      ? { time: formatTime(now, clock), date: weekdayDate(now, clock) }
      : osClockText(now, os ?? { hour24: clock.clock24h, timezone: '' });
  return (
    <time className="clock-widget" dateTime={now.toISOString()}>
      <span className="clock-time">{time}</span>
      <span className="clock-date">{date}</span>
    </time>
  );
}

function AccountMenu({ info }: { info: AppInfo | null }) {
  const dark = resolveTheme(usePrefs().theme) === 'dark';
  const [whatsNew, setWhatsNew] = useState(false);
  const [session, setSession] = useState<Session | null>(null);
  const btnRef = useRef<HTMLButtonElement>(null);
  const dashboard = osUrl();
  // A quiet dot when OpenMasjidOS has updated this app since the notes were last opened — otherwise
  // "What's new" is a menu item nobody has a reason to press.
  const unread = useUnreadRelease(info?.version);
  useEffect(() => {
    getSession().then(setSession).catch(() => setSession(null));
  }, []);

  const signOut = async () => {
    try {
      await logout();
    } catch {
      /* ignore */
    }
    window.location.href = withBase('/') || '/';
  };
  // Under SSO the platform owns the session, so a local sign-out wouldn't stick.
  const canSignOut = !!session?.authed && !session.sso.enabled;

  return (
    <>
      <DropMenu
        buttonRef={btnRef}
        label={unread ? 'Account menu — new release notes' : 'Account menu'}
        className="c-iconbtn c-roundbtn"
        icon={
          <>
            <User className="c-icon" aria-hidden="true" />
            {unread && <i className="c-dot c-drop__dot" aria-hidden="true" />}
          </>
        }
      >
        {(close) => (
          <>
            <button type="button" className="c-menu__item" onClick={() => prefsStore.patch({ theme: dark ? 'light' : 'dark', followOmos: false })}>
              {dark ? <Sun className="c-icon" aria-hidden="true" /> : <Moon className="c-icon" aria-hidden="true" />}
              {dark ? 'Light mode' : 'Dark mode'}
            </button>
            <button type="button" className="c-menu__item" onClick={() => { setWhatsNew(true); close(); }}>
              <Sparkles className="c-icon" aria-hidden="true" />
              What’s new
              {unread && <i className="c-dot c-drop__new" aria-hidden="true" />}
              {unread && <span className="sr-only"> — new release notes</span>}
            </button>
            {dashboard && (
              <a className="c-menu__item" href={dashboard}>
                <LayoutDashboard className="c-icon" aria-hidden="true" />
                OpenMasjidOS dashboard
              </a>
            )}
            <a className="c-menu__item" href="#settings" onClick={close}>
              <Settings className="c-icon" aria-hidden="true" />
              Settings
            </a>
            {canSignOut && (
              <>
                <div className="c-menu__rule" />
                <button type="button" className="c-menu__item" onClick={() => void signOut()}>
                  <LogOut className="c-icon rtl-flip" aria-hidden="true" />
                  Sign out
                </button>
              </>
            )}
            <div className="c-menu__foot"><bdi dir="ltr">OpenMasjid Kiosk v{info?.version ?? __APP_VERSION__}</bdi></div>
          </>
        )}
      </DropMenu>
      {/* The item that opened it is gone once the menu closes, so focus goes back to the account button. */}
      {whatsNew && <WhatsNewModal returnFocus={btnRef} onClose={() => setWhatsNew(false)} />}
    </>
  );
}
