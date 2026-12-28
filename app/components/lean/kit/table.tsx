"use client";
/**
 * The one table: rows of 40 px, figures on the right, every column that has a `sort` can be sorted by a press (high first, low first, the list's own order again; what is not known stays last).
 * On a phone a row is a card: `phone` says where a column goes there: "lead" top left, "side" top right, "wide" across the card under these two, "fact" a labelled figure under them (the default), "third" one of three figures side by side, each under its label (`span`: how many of the twelve parts of the card it gets), "by" the figure on the left of the button at the end, "end" the last place on the right (a button), "foot" across the bottom, "hide".
 * A number in a cell is a Figure, which brings its own font; words stay words.
 * With `href` the whole row leads to a page, by one real link in its first cell; what can be pressed inside the row stays its own.
 */
import { Link } from "@/components/lean/kit/link";
import { Fragment, useMemo, useState, type FC, type ReactNode } from "react";
import { ringIn } from "./base";
import { Skeleton } from "./state";

export interface Column<R> {
  id: string; label: ReactNode; cell: (row: R) => ReactNode; /** what it is sorted by; null = not known */ sort?: (row: R) => number | string | bigint | null | undefined;
  align?: "left" | "right" | "center"; phone?: "lead" | "side" | "wide" | "fact" | "third" | "by" | "end" | "foot" | "hide"; span?: 3 | 4 | 5; /** gone below this width: what few need */ from?: "lg" | "xl" | "1400"; /** any CSS width */ width?: string; /** stays in sight on the right when the table is wider than its place: a button that must always be there */ stick?: boolean; title?: string; testid?: string;
}
export interface SortState { id: string; down: boolean }
export const nextSortState = (cur: SortState | null, id: string): SortState | null => (cur?.id !== id ? { id, down: true } : cur.down ? { id, down: false } : null);
const order = (a: number | string | bigint, b: number | string | bigint): number => (typeof a === "string" || typeof b === "string" ? String(a).localeCompare(String(b), "en", { numeric: true, sensitivity: "base" }) : a < b ? -1 : a > b ? 1 : 0);
const known = (v: unknown): v is number | string | bigint => v !== null && v !== undefined && !(typeof v === "number" && Number.isNaN(v));
export function sortRows<R>(rows: readonly R[], cols: readonly Column<R>[], s: SortState | null): readonly R[] {
  const by = s && cols.find((c) => c.id === s.id)?.sort;
  if (!s || !by) return rows;
  return rows.map((r, i) => ({ r, i, v: by(r) })).sort((a, b) => (known(a.v) && known(b.v) ? (s.down ? -1 : 1) * order(a.v, b.v) : Number(known(b.v)) - Number(known(a.v))) || a.i - b.i).map((x) => x.r);
}

const PHONE = { lead: "max-md:order-1 max-md:justify-self-start max-md:min-w-0 max-md:max-w-full", side: "max-md:order-2 max-md:justify-self-end max-md:text-right", wide: "max-md:order-2 max-md:col-span-full", third: "max-md:order-3 max-md:min-w-0 max-md:whitespace-normal max-md:text-left max-md:before:mb-0.5 max-md:before:block max-md:before:font-sans max-md:before:text-label max-md:before:tracking-normal max-md:before:text-soft max-md:before:content-[attr(data-label)]", by: "max-md:order-4 max-md:flex max-md:self-center max-md:gap-2 max-md:before:text-soft max-md:before:content-[attr(data-label)]", fact: "max-md:order-3 max-md:flex max-md:min-w-0 max-md:justify-between max-md:gap-2 max-md:before:font-sans max-md:before:tracking-normal max-md:before:text-soft max-md:before:content-[attr(data-label)]", end: "max-md:order-4 max-md:col-start-2 max-md:justify-self-end", foot: "max-md:order-4 max-md:col-span-full", hide: "max-md:hidden" } as const;
/** a card with a row of three stands on twelve parts, any other on two halves */
const THREE = { lead: "max-md:col-span-7", side: "max-md:col-span-5", fact: "max-md:col-span-6", by: "max-md:col-span-8", end: "max-md:col-span-4 max-md:col-start-9!", wide: "", third: "", foot: "", hide: "" } as const, SPAN = { 3: "max-md:col-span-3", 4: "max-md:col-span-4", 5: "max-md:col-span-5" } as const;
const FROM = { lg: "max-lg:md:hidden", xl: "max-xl:md:hidden", "1400": "max-[1399px]:md:hidden" } as const;
/** the last column in sight ends at the page's edge, also where the ones after it are hidden */
export const edgeOf = (columns: readonly Pick<Column<never>, "from">[], i: number): string => { const after = columns.slice(i + 1); return after.some((c) => !c.from) ? "" : after.some((c) => c.from === "lg") ? "max-lg:md:pr-4" : after.some((c) => c.from === "xl") ? "max-xl:md:pr-4" : after.length ? "max-[1399px]:md:pr-4" : ""; };
/** it lies over what scrolls under it, so it wears the ground of its row, also under the pointer */
const STICK = "md:sticky md:right-0 md:bg-inherit";
const ALIGN = { left: "md:text-left", right: "md:text-right", center: "md:text-center" } as const;

export function DataTable<R>({ rows, columns, rowKey, label, href, onRow, chosen, sort, onSort, start = null, before, empty, loading = 6, foot, sticky, testid, rowTestid, rowProps, rowCount, rowOffset = 0, presorted, className = "" }: {
  /** undefined = on their way */ rows: readonly R[] | undefined; columns: readonly Column<R>[]; rowKey: (row: R) => string; /** what the table lists, for a screen reader */ label: string;
  href?: (row: R) => string | undefined; onRow?: (row: R) => void; chosen?: (row: R) => boolean; /** the page holds the order itself */ sort?: SortState | null; onSort?: (s: SortState | null) => void; start?: SortState | null;
  /** a line across the whole table above this row, e.g. the name of a group; `sorted`: the reader has put the rows in another order, so groups may no longer hold */ before?: (row: R, i: number, sorted: boolean) => ReactNode;
  empty?: ReactNode; /** how many bars while it loads */ loading?: number; /** a row across the bottom */ foot?: ReactNode; /** the head stays while the rows scroll */ sticky?: boolean; /** `rows` is a part of a longer list (only what is near the screen is drawn): how long that is, and how many stand before the first one here. Said to a screen reader */ rowCount?: number; rowOffset?: number; /** `rows` are in the order of `sort` already: the head only says it */ presorted?: boolean; testid?: string; rowTestid?: string; rowProps?: (row: R) => Record<`data-${string}`, string | undefined>; className?: string;
}) {
  const [own, setOwn] = useState<SortState | null>(start), by = sort === undefined ? own : sort, set = (s: SortState | null) => { if (sort === undefined) setOwn(s); onSort?.(s); };
  const list = useMemo(() => rows && (presorted ? rows : sortRows(rows, columns, by)), [rows, columns, by, presorted]);
  const lead = columns.find((c) => c.phone === "lead") ?? columns[0], place = (c: Column<R>) => c.phone ?? (c === lead ? "lead" : "fact"), three = columns.some((c) => c.phone === "third");
  if (list && list.length === 0 && empty) return <div data-testid={testid}>{empty}</div>;
  return (
    <table data-testid={testid} aria-label={label} aria-rowcount={rowCount === undefined ? undefined : rowCount + 1} aria-busy={rows === undefined || undefined} role="table" className={`w-full border-collapse max-md:block ${className}`}>
      <thead role="rowgroup" className={`max-md:hidden ${sticky ? "sticky top-0 z-10 bg-panel" : ""}`}>
        <tr role="row" aria-rowindex={rowCount === undefined ? undefined : 1} className="bg-panel">
          {columns.map((c, i) => {
            const on = by?.id === c.id, a = c.align ?? (i === 0 ? "left" : "right");
            return (
              <th key={c.id} role="columnheader" scope="col" aria-sort={c.sort ? (on ? (by.down ? "descending" : "ascending") : "none") : undefined} title={c.title} style={{ width: c.width }} className={`h-8 whitespace-nowrap px-2.5 first:pl-4 last:pr-4 text-label font-normal text-soft ${ALIGN[a]} ${c.from ? FROM[c.from] : ""} ${edgeOf(columns, i)} ${c.stick ? STICK : ""}`}>
                {c.sort ? <button data-k="sort" type="button" data-testid={c.testid} onClick={() => set(nextSortState(by, c.id))} className={`group inline-flex h-8 cursor-pointer items-center gap-1 rounded-[3px] hover:text-ink ${on ? "text-ink" : ""} ${a === "right" ? "flex-row-reverse" : ""} ${ringIn}`}>{c.label}<span aria-hidden="true" className={`text-[10px] ${on ? "" : "opacity-0 group-hover:opacity-60 group-focus-visible:opacity-60"}`}>{on && !by.down ? "↑" : "↓"}</span></button> : c.label}
              </th>
            );
          })}
        </tr>
      </thead>
      <tbody role="rowgroup" className="max-md:block">
        {(list ?? Array.from({ length: loading }, () => null)).map((r, n) => {
          const to = r !== null ? href?.(r) : undefined, on = r !== null && !!chosen?.(r), over = r !== null ? before?.(r, n, by !== null) : null;
          return (
            <Fragment key={r === null ? n : rowKey(r)}>
            {over ? <tr role="row" className="border-t border-line max-md:block"><td role="cell" colSpan={columns.length} className="px-4 pb-1.5 pt-4 text-left text-label text-soft max-md:block">{over}</td></tr> : null}
            <tr role="row" aria-rowindex={rowCount === undefined ? undefined : rowOffset + n + 2} data-testid={r === null ? undefined : rowTestid} aria-current={on || undefined} {...(r !== null ? rowProps?.(r) : {})} onClick={r !== null && onRow ? (e) => { if (!(e.target as HTMLElement).closest("a,button,input,label,summary")) onRow(r); } : undefined}
              className={`relative border-t border-line transition-colors duration-[120ms] md:h-10 max-md:grid ${three ? "max-md:grid-cols-[repeat(12,minmax(0,1fr))] max-md:gap-x-1 max-md:gap-y-2" : "max-md:grid-cols-[minmax(0,1fr)_minmax(0,1fr)] max-md:gap-x-6 max-md:gap-y-1"} max-md:items-start max-md:px-4 max-md:py-2.5 ${to || onRow ? "cursor-pointer hover:bg-raised" : ""} ${on ? "bg-raised shadow-[inset_3px_0_var(--text)]" : "bg-panel"}`}>
              {columns.map((c, i) => {
                const p = place(c), body = r === null ? <Skeleton w={c === lead ? "9ch" : "6ch"} /> : c.cell(r);
                return (
                  <td key={c.id} role="cell" data-label={typeof c.label === "string" ? c.label : undefined} className={`whitespace-nowrap max-md:p-0 md:px-2.5 md:first:pl-4 md:last:pr-4 ${ALIGN[c.align ?? (i === 0 ? "left" : "right")]} ${PHONE[p]} ${three ? (p === "third" ? SPAN[c.span ?? 4] : THREE[p]) : ""} ${c.from ? FROM[c.from] : ""} ${edgeOf(columns, i)} ${c.stick ? STICK : ""} ${to && c !== lead ? "[&_button]:relative [&_button]:z-[1] [&_a]:relative [&_a]:z-[1]" : ""}`}>
                    {to && c === lead ? <Link href={to} className={`static outline-none after:absolute after:inset-0 after:content-[''] focus-visible:after:outline-2 focus-visible:after:-outline-offset-2 focus-visible:after:outline-act`}>{body}</Link> : body}
                  </td>
                );
              })}
            </tr>
            </Fragment>
          );
        })}
      </tbody>
      {foot ? <tfoot role="rowgroup" className="max-md:block"><tr role="row" className="border-t border-line max-md:block"><td role="cell" colSpan={columns.length} className="px-4 py-3 max-md:block">{foot}</td></tr></tfoot> : null}
    </table>
  );
}

/** two figures over each other in one cell, the lower quieter: a price and its change */
export const TwoLines: FC<{ top: ReactNode; under: ReactNode }> = ({ top, under }) => <span className="inline-grid text-inherit"><span>{top}</span><span className="text-label text-soft">{under}</span></span>;
