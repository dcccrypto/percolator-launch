"use client";
/**
 * The words and shapes of the start page of /create that stand there twice: in the frame the server draws before the app is there (components/lean/app/CreateFrame) and in the app's own page.
 * It is in every page's first code, so it takes nothing of the engine with it.
 */
import type { FC } from "react";

/** the two numbers of lib/feeds/rules.ts that the words name; a test holds them together */
export const START_HOURS = 24, START_LIQUIDITY = "$25,000";
/** as many lines with the web font as with the font that stands in until it is there (measured at 320 to 430 px): the list under it does not move when the font arrives. Measure both before changing a word */
export const StartWhich: FC = () => <p data-testid="start-which" className="px-3 pb-1 text-soft">For Solana Mainnet tokens traded for {START_HOURS} hours or more, with {START_LIQUIDITY} or more in their pools. Devnet tokens do not work: the price comes from Mainnet pools. Your market runs on devnet, with test money.</p>;

export const DETAILS_BOX = "rounded-panel bg-panel px-3 text-soft sm:px-5";
export const DETAILS_LINE = "flex min-h-11 cursor-pointer select-none items-center justify-center text-ink underline decoration-line-strong underline-offset-4";

/** a row of the trending list */
export const ROW = "relative flex min-h-14 items-center gap-3 border-t border-line px-3 py-1 hover:bg-raised";
export const ROW_NAME = "min-w-0 flex-1";
export const ROW_SYMBOL = "block truncate text-lead font-semibold text-ink";
export const ROW_NOTE = "block truncate text-label text-soft";
export const ROW_FIGURES = "grid shrink-0 justify-items-end sm:grid-cols-[7rem_5rem] sm:items-center sm:gap-x-3";
export const ROW_LIQUIDITY = "shrink-0 text-right text-label text-soft";
export const ROW_LIQUIDITY_COMPACT = "w-[5.5rem] whitespace-nowrap";
export const ROW_PICK = "inline-flex size-8 shrink-0 cursor-pointer items-center justify-center rounded-btn text-soft after:absolute after:inset-0";

/** one width for the button of every row, so the names stand over their figures */
export const ACTION = "flex w-16 shrink-0 justify-end";
/** the short list of the create page, and every phone: the price stands over its change there */
export const ShortHeads: FC<{ compact: boolean }> = ({ compact }) => (
  <div data-testid={compact ? "trending-heads" : "trending-heads-phone"} className={`flex h-8 items-center gap-3 px-3 text-label text-soft ${compact ? "" : "sm:hidden"}`}>
    <span className="min-w-0 flex-1">Token</span>
    <span className="grid shrink-0 justify-items-end sm:grid-cols-[7rem_5rem] sm:gap-x-3 max-sm:flex max-sm:gap-1"><span>Price</span><span className="sm:hidden">/</span><span>24h</span></span>
    <span className={`shrink-0 text-right ${compact ? "w-[5.5rem]" : "w-16 sm:w-20"}`} title="The money in the token's pools">Liquidity</span>
    <span aria-hidden="true" className={compact ? "size-8 shrink-0" : ACTION} />
  </div>
);
