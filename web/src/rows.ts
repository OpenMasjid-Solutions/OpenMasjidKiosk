// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 OpenMasjid-Solutions

/** What a table works out from its rows (OpenMasjidOS packages/ui console/list.ts). No React in here, so
 *  server/src/console-parts.test.ts can check it. */

export type SortValue = string | number | null | undefined;

const missing = (v: SortValue): v is null | undefined | '' => v == null || v === '' || Number.isNaN(v);

/** Sorted copy. Equal rows keep the order they came in, both ways round; "Room 2" is before "Room 10";
 *  a row with nothing to sort by goes last either way. */
export function sortRows<T>(rows: readonly T[], value: (row: T) => SortValue, descending: boolean): T[] {
  const words = new Intl.Collator(undefined, { numeric: true });
  const compare = (a: string | number, b: string | number) => {
    if (typeof a === 'number' && typeof b === 'number') return a - b;
    if (typeof a === 'string' && typeof b === 'string') return words.compare(a, b);
    return typeof a === 'number' ? -1 : 1;
  };
  return rows
    .map((row) => ({ row, by: value(row) }))
    .sort((a, b) => {
      if (missing(a.by) || missing(b.by)) return Number(missing(a.by)) - Number(missing(b.by));
      return descending ? compare(b.by, a.by) : compare(a.by, b.by);
    })
    .map(({ row }) => row);
}

/** The page to show, counted from 0, and which rows are on it. Never past the last one. */
export function pageOf(asked: number, total: number, size: number) {
  const last = Math.max(0, Math.ceil(total / size) - 1);
  const page = Math.min(asked, last);
  return { page, last, from: page * size, to: Math.min((page + 1) * size, total) };
}
