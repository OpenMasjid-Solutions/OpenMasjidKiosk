// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 OpenMasjid-Solutions

/**
 * What every page of the panel is built from: the page itself, its table, its side panel, its filters and
 * its save bar. They look and behave as OpenMasjidOS's do (its packages/ui/src/console), written here
 * without the libraries it uses.
 */
import { useEffect, useId, useLayoutEffect, useRef, useState, useSyncExternalStore, type KeyboardEvent, type MouseEvent, type ReactNode } from 'react';
import { ArrowDown, ArrowLeftToLine, ArrowUp, ChevronLeft, ChevronRight, ChevronUp, Search, SlidersHorizontal, X, type LucideIcon } from 'lucide-react';
import { figures, Skeleton } from './primitives';
import { pageOf, sortRows, type SortValue } from './rows';
import { setUnsaved } from './unsaved';

const isRtl = () => document.documentElement.dir === 'rtl';

/** Fills the shell's <main>. The content is the one box that scrolls: a table's header sticks to it. */
export function Page({ title, sub, nav, actions, side, panel, children }: {
  title: ReactNode;
  sub?: ReactNode;
  /** The views of this page, beside its heading. */
  nav?: ReactNode;
  actions?: ReactNode;
  /** A <FilterPanel>, or a list of sections. */
  side?: ReactNode;
  /** A <Panel>, or nothing while it is closed. It lies over the content. */
  panel?: ReactNode;
  children: ReactNode;
}) {
  return (
    <div className="console c-page">
      {side}
      {/* Focusable by script: where the focus goes when what had it is gone. */}
      <div className="c-page__content" tabIndex={-1}>
        <header className="page-head">
          <div className="page-head__text">
            <h1>{title}</h1>
            {sub && <p className="muted">{sub}</p>}
          </div>
          {nav}
          {actions && <div className="page-head__acts">{actions}</div>}
        </header>
        {children}
      </div>
      {panel}
    </div>
  );
}

// ── Figures and facts ─────────────────────────────────────────────────────────
export function StatTile({ label, value, sub, alert }: { label: string; value: ReactNode; sub?: string; alert?: boolean }) {
  return (
    <div className={`stat-tile${alert ? ' stat-tile--alert' : ''}`}>
      <span className="stat-tile__label">{label}</span>
      <span className="stat-tile__value">{value}</span>
      <span className="stat-tile__sub">{figures(sub ?? ' ')}</span>
    </div>
  );
}

export function Facts({ rows }: { rows: { k: ReactNode; v: ReactNode }[] }) {
  return (
    <div className="kv">
      {rows.map((r, i) => (
        <div className="kv-row" key={i}>
          <span className="kv-k">{r.k}</span>
          <span className="kv-v">{figures(r.v)}</span>
        </div>
      ))}
    </div>
  );
}

// ── The table ─────────────────────────────────────────────────────────────────
export interface Column<T> {
  id: string;
  header: string;
  /** Only for a screen reader, over a column of buttons. Such a column keeps its full width. */
  headerHidden?: boolean;
  cell: (row: T) => ReactNode;
  /** What to sort by. Without it the header is not a button. */
  sort?: (row: T) => SortValue;
  align?: 'center' | 'end';
  /** Keep on phones, where there is room for two or three. */
  phone?: boolean;
  /** Leave out while the list is under 900px wide. The panel has it. */
  spare?: boolean;
}

/** A click meant for a button or link in the row. */
const forControl = (e: MouseEvent<HTMLElement>) => (e.target as Element).closest('a, button, input, select, textarea, label') !== null;

export function DataTable<T>({ rows, columns, rowId, selectedId, onOpen, dimmed, loading, label, view, pageSize = 100 }: {
  /** Already filtered, in the order to show them until a header is pressed. */
  rows: T[];
  columns: Column<T>[];
  rowId: (row: T) => string;
  selectedId?: string;
  onOpen?: (row: T) => void;
  dimmed?: (row: T) => boolean;
  loading?: boolean;
  /** What the list is of, for a screen reader. */
  label: string;
  /** What the rows are filtered by. Another one starts at the first page; fresh rows don't. */
  view?: string;
  pageSize?: number;
}) {
  const table = useRef<HTMLTableElement>(null);
  const [sort, setSort] = useState({ id: '', descending: false });
  const [asked, setAsked] = useState({ page: 0, view });

  const by = columns.find((c) => c.id === sort.id)?.sort;
  const sorted = by ? sortRows(rows, by, sort.descending) : rows;
  const { page, last, from, to } = pageOf(asked.view === view ? asked.page : 0, rows.length, pageSize);
  const turnTo = (next: number) => {
    if (next < 0 || next > last) return;
    setAsked({ page: next, view });
    table.current?.scrollIntoView();
  };

  const name = columns.find((c) => !c.headerHidden);
  const classOf = (c: Column<T>) =>
    [c.align && `c-table__${c.align}`, !c.phone && 'c-table__wide', c.spare && 'c-table__spare', c === name && 'c-table__name'].filter(Boolean).join(' ') || undefined;

  return (
    <div className="c-list">
      <table ref={table} className="c-table" aria-label={label} aria-busy={loading || undefined}>
        <thead>
          <tr>
            {columns.map((c) => {
              const active = c.id === sort.id;
              const Arrow = sort.descending ? ArrowDown : ArrowUp;
              return (
                <th key={c.id} scope="col" className={classOf(c)} aria-sort={active ? (sort.descending ? 'descending' : 'ascending') : undefined}>
                  {c.sort ? (
                    <button
                      type="button"
                      onClick={() => {
                        setSort({ id: c.id, descending: active && !sort.descending });
                        setAsked({ page: 0, view });
                      }}
                    >
                      {c.header}
                      {active && <Arrow className="c-icon" aria-hidden="true" />}
                    </button>
                  ) : (
                    <span className={c.headerHidden ? 'sr-only' : undefined}>{c.header}</span>
                  )}
                </th>
              );
            })}
          </tr>
        </thead>
        <tbody>
          {!loading &&
            sorted.slice(from, to).map((row) => {
              const id = rowId(row);
              return (
                <tr
                  key={id}
                  data-opens={id} // a <Panel> gives the focus back to the row it was opened from
                  aria-current={id === selectedId || undefined}
                  className={[onOpen && 'c-table__open', dimmed?.(row) && 'c-table__dim'].filter(Boolean).join(' ') || undefined}
                  tabIndex={onOpen && 0}
                  onClick={onOpen && ((e) => !forControl(e) && onOpen(row))}
                  onKeyDown={onOpen && ((e) => e.key === 'Enter' && e.target === e.currentTarget && onOpen(row))}
                >
                  {columns.map((c) => {
                    const content = c.cell(row);
                    return (
                      <td key={c.id} className={classOf(c)}>
                        {c.headerHidden ? content : (
                          <div className="c-table__fit">
                            <div dir={typeof content === 'string' ? 'auto' : undefined}>{content}</div>
                          </div>
                        )}
                      </td>
                    );
                  })}
                </tr>
              );
            })}
        </tbody>
      </table>
      {loading && <Skeleton rows={6} height="1.6rem" />}
      {!loading && last > 0 && (
        <nav className="c-pager" aria-label="Pages">
          <button type="button" className="c-iconbtn" aria-label="Previous page" aria-disabled={page === 0} onClick={() => turnTo(page - 1)}>
            <ChevronLeft className="c-icon rtl-flip" aria-hidden="true" />
          </button>
          <span role="status">{figures(`${from + 1} to ${to} of ${rows.length}`)}</span>
          <button type="button" className="c-iconbtn" aria-label="Next page" aria-disabled={page === last} onClick={() => turnTo(page + 1)}>
            <ChevronRight className="c-icon rtl-flip" aria-hidden="true" />
          </button>
        </nav>
      )}
    </div>
  );
}

// ── The side panel ────────────────────────────────────────────────────────────
export interface PanelTab {
  id: string;
  label: string;
  icon: LucideIcon;
  content: ReactNode;
}

const TYPING = 'input:not([type="checkbox"], [type="radio"]), textarea, select';

/** The arrow keys of a row of tabs: they follow the reading direction. The next index, or null. */
export function tabKey(e: KeyboardEvent<HTMLElement>, i: number, count: number): number | null {
  const onward = isRtl() ? -1 : 1;
  const to = e.key === 'ArrowRight' ? i + onward : e.key === 'ArrowLeft' ? i - onward : e.key === 'Home' ? 0 : e.key === 'End' ? count - 1 : null;
  if (to === null) return null;
  e.preventDefault();
  return (to + count) % count;
}

/** Not a dialog: the page beside it stays usable. Another `id` swaps what it shows. */
export function Panel({ id, title, tabs, children, onClose }: {
  /** What it shows. Closing gives the focus back to the row with `data-opens={id}`. */
  id: string;
  title: ReactNode;
  /** Two or three. Otherwise give it children. */
  tabs?: PanelTab[];
  children?: ReactNode;
  onClose: () => void;
}) {
  const titleId = useId();
  const root = useRef<HTMLElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const close = useRef(onClose);
  close.current = onClose;
  const shows = useRef(id);
  shows.current = id;

  useEffect(() => {
    // A row that comes back after a missed refresh brings its panel with it, and must not take the
    // keys from someone typing in the filters.
    if (document.activeElement?.closest(TYPING)) return;
    heading.current?.focus({ preventScroll: true });
  }, [id]);

  useLayoutEffect(() => {
    const panel = root.current!;
    const onKey = (e: globalThis.KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented || document.querySelector('dialog[open], .c-menu')) return;
      const box = (e.target as Element).closest<HTMLInputElement>(TYPING);
      if (box?.value) return; // Escape there is about the words in it, and closing would lose them
      close.current();
    };
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('keydown', onKey);
      if (!panel.contains(document.activeElement)) return;
      panel.setAttribute('inert', ''); // on a phone what is under the panel can't take the focus before this
      const page = panel.parentElement;
      const row = page?.querySelector<HTMLElement>(`[data-opens="${CSS.escape(shows.current)}"]`);
      (row ?? page?.querySelector<HTMLElement>('.c-page__content'))?.focus({ preventScroll: !row });
    };
  }, []);

  return (
    <aside ref={root} className="c-panel" aria-labelledby={titleId}>
      <header className="c-panel__head">
        <h2 ref={heading} id={titleId} tabIndex={-1} className="c-panel__title">
          <bdi>{title}</bdi>
        </h2>
        <button type="button" className="c-iconbtn" aria-label="Close" onClick={onClose}>
          <X className="c-icon" aria-hidden="true" />
        </button>
      </header>
      {/* By id, so that nothing half done for one row is still there for the next. */}
      {tabs ? <TabbedBody key={id} tabs={tabs} /> : <div key={id} className="c-panel__body">{children}</div>}
    </aside>
  );
}

function TabbedBody({ tabs }: { tabs: PanelTab[] }) {
  const base = useId();
  const [picked, setPicked] = useState(tabs[0].id);
  const at = Math.max(0, tabs.findIndex((t) => t.id === picked));
  const buttons = useRef<(HTMLButtonElement | null)[]>([]);
  return (
    <div className="c-panel__tabbed">
      <div className="c-seg c-panel__tabs" role="tablist">
        {tabs.map(({ id, label, icon: Icon }, i) => (
          <button
            key={id}
            ref={(el) => {
              buttons.current[i] = el;
            }}
            type="button"
            role="tab"
            id={`${base}-${id}`}
            aria-selected={i === at}
            aria-controls={`${base}-body`}
            tabIndex={i === at ? 0 : -1}
            onClick={() => setPicked(id)}
            onKeyDown={(e) => {
              const to = tabKey(e, i, tabs.length);
              if (to === null) return;
              setPicked(tabs[to].id);
              buttons.current[to]?.focus();
            }}
          >
            <Icon className="c-icon" aria-hidden="true" />
            {label}
          </button>
        ))}
      </div>
      <div key={tabs[at].id} className="c-panel__body" role="tabpanel" id={`${base}-body`} aria-labelledby={`${base}-${tabs[at].id}`}>
        {tabs[at].content}
      </div>
    </div>
  );
}

// ── The save bar ──────────────────────────────────────────────────────────────
/** At the foot of a form once something in it has changed, and until its outcome has been read. */
export function SaveBar({ dirty, saving, onSave, onUndo, label = 'Save', children }: {
  dirty: boolean;
  saving: boolean;
  onSave: () => void;
  onUndo: () => void;
  label?: string;
  /** How the last save went: a <ResultLine>. */
  children?: ReactNode;
}) {
  const here = useRef<HTMLDivElement>(null);
  const was = useRef(dirty);
  useEffect(() => {
    setUnsaved(dirty);
    // Both buttons go once it is saved, and the focus with them.
    if (was.current && !dirty && document.activeElement === document.body) {
      here.current?.closest<HTMLElement>('.c-page__content')?.focus({ preventScroll: true });
    }
    was.current = dirty;
  }, [dirty]);
  useEffect(() => () => setUnsaved(false), []);
  return (
    // No box of its own, or the bar would have nothing to stick to.
    <div ref={here} style={{ display: 'contents' }}>
      {(dirty || children) && (
        <div className="c-savebar">
          <div className="c-savebar__say">{children}</div>
          {dirty && (
            <>
              <button type="button" className="c-btn c-btn--quiet" aria-disabled={saving} onClick={() => !saving && onUndo()}>Undo changes</button>
              <button type="button" className="c-btn c-btn--solid" aria-disabled={saving} onClick={() => !saving && onSave()}>{saving ? 'Saving…' : label}</button>
            </>
          )}
        </div>
      )}
    </div>
  );
}

// ── The filters ───────────────────────────────────────────────────────────────
const phone = window.matchMedia('(max-width: 899.98px)'); // where console.css makes the column a sheet
const onPhoneChange = (changed: () => void) => {
  phone.addEventListener('change', changed);
  return () => phone.removeEventListener('change', changed);
};

/** The column beside a list. On a phone it is a sheet over the page, closed to begin with. */
export function FilterPanel({ search, onSearch, searchLabel, children }: {
  search: string;
  onSearch: (v: string) => void;
  searchLabel: string;
  children: ReactNode;
}) {
  const onPhone = useSyncExternalStore(onPhoneChange, () => phone.matches);
  const [column, setColumn] = useState(true);
  const [sheet, setSheet] = useState(false);
  const open = onPhone ? sheet : column;
  const handle = useRef<HTMLButtonElement>(null);
  const Icon = !onPhone ? ArrowLeftToLine : open ? X : SlidersHorizontal;
  return (
    <aside
      className="c-filters"
      data-open={open}
      aria-label="Filters"
      onKeyDown={(e) => {
        if (e.key !== 'Escape' || !onPhone || !sheet) return;
        e.preventDefault();
        setSheet(false);
        handle.current?.focus();
      }}
    >
      <button
        ref={handle}
        type="button"
        className={`c-iconbtn c-filters__handle${onPhone ? '' : ' c-filters__handle--edge'}`}
        aria-label="Filters"
        aria-expanded={open}
        onClick={() => (onPhone ? setSheet(!open) : setColumn(!open))}
      >
        <Icon className="c-icon" aria-hidden="true" />
        {onPhone && 'Filters'}
      </button>
      <div className="c-filters__body">
        <div className="c-filters__scroll">
          <label className="c-search">
            <Search className="c-icon" aria-hidden="true" />
            <input type="search" className="c-input" value={search} placeholder={searchLabel} aria-label={searchLabel} onChange={(e) => onSearch(e.target.value)} />
          </label>
          {children}
        </div>
      </div>
    </aside>
  );
}

/** Tick boxes for one thing about a row: any of the ones ticked. Sections add up. */
export function FilterSection({ title, options, ticked, onChange }: {
  title: string;
  options: { value: string; label: string; count: number }[];
  ticked: string[];
  onChange: (ticked: string[]) => void;
}) {
  return (
    <details className="c-fsec" open>
      <summary>
        {title}
        <ChevronUp className="c-icon" aria-hidden="true" />
      </summary>
      <div role="group" aria-label={title}>
        {options.map(({ value, label, count }) => {
          const on = ticked.includes(value);
          return (
            <label key={value} className="c-check">
              {/* Never one that is ticked: it could not be unticked. */}
              <input type="checkbox" checked={on} disabled={count === 0 && !on} onChange={() => onChange(on ? ticked.filter((v) => v !== value) : [...ticked, value])} />
              <bdi>{label} {figures(`(${count})`)}</bdi>
            </label>
          );
        })}
      </div>
    </details>
  );
}
