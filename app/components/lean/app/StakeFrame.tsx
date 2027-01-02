"use client";

/**
 * /stake before the app is there, and until its own reads are in: the title, the place of the wallet's stakes, and the insurance funds' table with empty slots. It is the server's HTML, and the
 * <head> script writes market, sum and share into the rows as soon as their file has arrived (lib/engine/snapshot.ts, ?funds=1), with the time they were read beside the title. To look at: the one
 * thing to press is a market's name, which opens its market. An old file writes nothing. It is in every page's first code, so it takes nothing of the engine with it.
 */
import type { FC } from "react";
import { paintEarly } from "@/lib/engine/early-paint";
import { STAKE_PAGE } from "@/lib/stake-page";
import { ConnectButtonPlaceholder } from "@/components/wallet/ConnectButtonPlaceholder";
import { Card, Page } from "../kit/card";
import { Button } from "../kit/button";
import { SearchField } from "../kit/field";
import { Notice, Skeleton } from "../kit/state";
import { DataTable, type Column } from "../kit/table";

/** the rows of the funds table while they are on their way: more than a screen holds, so nothing below them is in sight and moves when they come */
export const LOADING_ROWS = 20;
/** the columns of the funds table that every visitor sees: the page (pages/LeanStake.tsx) fills these same ones, so the two lie alike */
export const FUND_COLUMNS = {
  market: { id: "market", label: "Market", phone: "lead" },
  money: { id: "money", label: "In the fund", phone: "side" },
  share: { id: "share", label: "Share of fees" },
  week: { id: "week", label: "Fees, 7 days" },
  yearly: { id: "yearly", label: "Yearly, past" },
  wait: { id: "wait", label: "Withdraw takes", from: "lg" },
  go: { id: "go", label: "", phone: "end" },
} as const;

const bar = "[&:empty]:inline-block [&:empty]:h-3 [&:empty]:animate-pulse [&:empty]:rounded-[3px] [&:empty]:bg-line motion-reduce:[&:empty]:animate-none";
/** what the script writes stays: React never looks inside (as TradeFrame's Early) */
const slot = (what: "m" | "s") => <span data-early={what} suppressHydrationWarning dangerouslySetInnerHTML={{ __html: "" }} className={`[&:empty]:w-14 ${bar}`} />;
const later = () => <Skeleton w="6ch" />;
const unsorted = () => null;
const columns: Column<number>[] = [
  { ...FUND_COLUMNS.market, sort: unsorted, cell: () => <div className="flex min-w-0 items-center gap-2"><span aria-hidden="true" className="size-6 shrink-0 rounded-full bg-line" /><a data-early="n" suppressHydrationWarning dangerouslySetInnerHTML={{ __html: "" }} className={`truncate text-lead font-semibold text-ink [&:empty]:w-24 ${bar}`} /></div> },
  { ...FUND_COLUMNS.money, sort: unsorted, cell: () => <span className="fig">{slot("m")}<span className="block font-sans text-label text-soft md:hidden">in the fund</span></span> },
  { ...FUND_COLUMNS.share, sort: unsorted, cell: () => <span className="fig">{slot("s")}</span> },
  { ...FUND_COLUMNS.week, sort: unsorted, cell: later },
  { ...FUND_COLUMNS.yearly, sort: unsorted, cell: later },
  { ...FUND_COLUMNS.wait, sort: unsorted, cell: later },
  // the room of the row's button, which comes with the page
  { ...FUND_COLUMNS.go, cell: () => <Button size="s" className="invisible" tabIndex={-1} aria-hidden="true">Stake</Button> },
];
const ROWS = Array.from({ length: LOADING_ROWS }, (_, i) => i);

/** when the first picture's funds were read, beside the card's title */
export const EarlyAsOf: FC = () => <span data-early-funds-asof="" data-testid="stake-early-asof" suppressHydrationWarning dangerouslySetInnerHTML={{ __html: "Loading…" }} className="text-label text-soft" />;
/** the funds' rows, and under them what is left out of them */
export const EarlyFunds: FC = () => (
  <div ref={paintEarly} data-early-funds="" data-testid="stake-early-funds" aria-busy="true" suppressHydrationWarning>
    <DataTable label="Insurance funds" rows={ROWS} columns={columns} rowKey={String} rowProps={() => ({ "data-early-fund": "" })} />
    <p data-early-funds-note="" suppressHydrationWarning dangerouslySetInnerHTML={{ __html: "" }} className="border-t border-line px-3 py-2 text-label text-soft [&:empty]:hidden" />
  </div>
);

/** what stands under the title while the app has nothing of its own yet */
export const StakeFrame: FC = () => (
  <div className="flex min-h-dvh flex-col gap-1">
    {/* whether a wallet will connect is not known here: words that hold either way, in the place of the notice or of the wallet's stakes */}
    <Notice testid="stake-early-mine" action={<ConnectButtonPlaceholder />}>Your stakes show once a wallet is connected.</Notice>
    <Card right={<EarlyAsOf />} title={<>Insurance funds <span aria-hidden="true" className="inline-flex size-[15px] items-center justify-center rounded-full border border-line-strong font-sans text-[10px] font-semibold leading-none text-soft">?</span></>}>
      <div className="px-3 pb-2"><SearchField label="Search funds by token or market address" placeholder="Token or market address" value="" onChange={() => {}} disabled className="max-w-sm" /></div>
      <EarlyFunds />
    </Card>
  </div>
);
/** the same while the page's own code is on its way */
export const StakeFramePage: FC = () => <Page testid="lean-stake-loading" title="Stake" sub={<span>{STAKE_PAGE.description}</span>} width="page"><StakeFrame /></Page>;
