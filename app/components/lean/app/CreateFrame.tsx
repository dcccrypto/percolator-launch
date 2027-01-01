"use client";

/**
 * /create before the app is there: the title, the search box's place, the words about which tokens qualify and the trending list's first rows. It is the server's HTML, and the <head> script writes
 * the rows as soon as the list has arrived (lib/engine/snapshot.ts), long before the app's own code has run. A press on a row is kept, and the app takes it over (early-create.ts).
 * It is in every page's first code, so it takes nothing of the engine with it.
 */
import type { FC } from "react";
import { paintEarly } from "@/lib/engine/early-paint";
import { Card, Page } from "../kit/card";
import { Icon } from "../kit/base";
import { IconButton } from "../kit/button";
import { DETAILS_BOX, DETAILS_LINE, ROW, ROW_FIGURES, ROW_LIQUIDITY, ROW_LIQUIDITY_COMPACT, ROW_NAME, ROW_NOTE, ROW_PICK, ROW_SYMBOL, ShortHeads, StartWhich } from "../addons/start-look";

export const CREATE_ROWS = 4;
const bar = "[&:empty]:inline-block [&:empty]:h-3 [&:empty]:animate-pulse [&:empty]:rounded-[3px] [&:empty]:bg-line motion-reduce:[&:empty]:animate-none";
/** what the script writes stays: React never looks inside (as TradeFrame's Early) */
const Slot: FC<{ what: "s" | "w" | "p" | "c" | "l" | "v"; className: string }> = ({ what, className }) => <span data-early={what} suppressHydrationWarning dangerouslySetInnerHTML={{ __html: "" }} className={className} />;

const Row: FC = () => (
  <li data-early-token="" suppressHydrationWarning className={`${ROW} has-[[aria-pressed=true]]:bg-raised`}>
    <span aria-hidden="true" data-early="i" suppressHydrationWarning dangerouslySetInnerHTML={{ __html: "" }} style={{ fontSize: 14 }} className="relative inline-flex size-8 shrink-0 items-center justify-center overflow-hidden rounded-full bg-[var(--bg-surface)] text-[var(--text-secondary)] before:content-[attr(data-letter)]" />
    <span className={ROW_NAME}>
      <Slot what="s" className={`${ROW_SYMBOL} [&:empty]:w-16 ${bar}`} />
      <Slot what="w" className={`${ROW_NOTE} text-warn [&:empty]:hidden`} />
    </span>
    <span className={ROW_FIGURES}>
      <span><Slot what="p" className={`fig whitespace-nowrap text-cell [&:empty]:w-16 ${bar}`} /></span>
      <span className="sm:text-right"><Slot what="c" className="fig whitespace-nowrap text-cell data-[dir=down]:text-short data-[dir=up]:text-long" /></span>
    </span>
    <span className={`${ROW_LIQUIDITY} ${ROW_LIQUIDITY_COMPACT}`}>
      <Slot what="l" className={`fig block whitespace-nowrap text-cell [&:empty]:ml-auto [&:empty]:w-10 ${bar}`} />
      <Slot what="v" className="block [&:empty]:hidden" />
    </span>
    <IconButton icon="right" label="Pick" data-early-pick="" aria-pressed="false" suppressHydrationWarning className={`!static ${ROW_PICK}`} />
  </li>
);

export const CreateFrame: FC = () => (
  <div data-testid="create-early" className="flex flex-col gap-1">
    {/* in the search box's place; a page on its way says so, in words */}
    <Card pad><div role="status" aria-busy="true" className="flex h-11 items-center gap-2 rounded-panel bg-raised px-2.5 text-soft"><Icon name="search" size={14} /><span className="truncate">This page is loading.</span></div></Card>
    <div className="flex flex-col gap-1">
      <StartWhich />
      <div ref={paintEarly} data-early-tokens="" suppressHydrationWarning>
        <Card testid="start-qualifying" title="Trending">
          <ShortHeads compact />
          <ul>{Array.from({ length: CREATE_ROWS }, (_, i) => <Row key={i} />)}</ul>
        </Card>
      </div>
      <div className={DETAILS_BOX}><div className={DETAILS_LINE}>Details</div></div>
    </div>
  </div>
);
/** the same while the page's own code is on its way */
export const CreateFramePage: FC = () => <Page testid="lean-create-loading" title="Launch a market" width="text"><CreateFrame /></Page>;
