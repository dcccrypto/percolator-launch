"use client";
/**
 * The pool meter: how much room each side of a market has now. One bar for all the pool can stand behind: long from the left, short from the right, bright what is taken, pale what is free.
 * What is not known is grey and a dash. Never computes a limit: the page hands in what the program allows.
 */
import Link from "next/link";
import type { FC, ReactNode } from "react";
import { moneyText } from "./figures";
import { SIZE_COST, sizeCostHelp } from "@/lib/engine/addons/seat/size-cost";
import { Fact, Facts } from "./figure";

export interface PoolFigures { /** all in atoms of USDC; null = not known, undefined = on its way */ longUsed: bigint | null | undefined; longRoom: bigint | null | undefined; shortUsed: bigint | null | undefined; shortRoom: bigint | null | undefined }
const n = (v: bigint | null | undefined): number => (v == null || v < 0n ? 0 : Number(v));
/** the four parts of the bar in per cent; null when a side is not known. What is there but tiny keeps a sliver */
export function poolParts(p: PoolFigures): [number, number, number, number] | null {
  const v = [p.longUsed, p.longRoom, p.shortRoom, p.shortUsed];
  if (v.some((x) => x == null)) return null;
  const all = v.map(n), sum = all.reduce((a, b) => a + b, 0);
  if (sum === 0) return null;
  const least = all.map((x) => (x === 0 ? 0 : Math.max(2, (x / sum) * 100))), over = least.reduce((a, b) => a + b, 0);
  return least.map((x) => (x / over) * 100) as [number, number, number, number];
}
/** the bar alone: small in a list */
export const PoolBar: FC<PoolFigures & { h?: number; className?: string }> = ({ h = 8, className = "", ...p }) => {
  const parts = poolParts(p), wait = p.longRoom === undefined;
  const words = parts ? `Long ${moneyText(p.longUsed)} taken, room ${moneyText(p.longRoom)}. Short ${moneyText(p.shortUsed)} taken, room ${moneyText(p.shortRoom)}.` : wait ? "Loading" : "Room not known";
  return (
    <span role="img" aria-label={words} title={parts ? words : undefined} style={{ height: h }} className={`flex w-full gap-0.5 ${className}`}>
      {parts ? parts.map((w, i) => (w > 0 ? <span key={i} style={{ width: `${w}%` }} className={`rounded-[2px] transition-[width] duration-200 ${["bg-long", "bg-long/25", "bg-short/25", "bg-short"][i]} ${i === 2 ? "ml-0.5" : ""}`} /> : null)) : <span className={`w-full rounded-[2px] bg-line ${wait ? "animate-pulse motion-reduce:animate-none" : ""}`} />}
    </span>
  );
};
/** the whole meter. `size` s: bar and room, for a row or a card; m: on the ticket; l: the creator's page, with what is taken */
export const PoolMeter: FC<PoolFigures & { pool: bigint | null | undefined; size?: "s" | "m" | "l"; /** what else stands under it: spread, size cost, loss buffer, as Fact rows */ children?: ReactNode; testid?: string; title?: ReactNode }> = ({ pool, size = "m", children, testid, title = "Vault", ...p }) => {
  const room = (v: bigint | null | undefined) => (v !== null && v !== undefined && v <= 0n ? "full" : <span className="fig">{moneyText(v, { whole: true })}</span>);
  return (
    <div data-testid={testid}>
      {size === "s" ? null : <div className="flex items-baseline justify-between"><span className={`font-semibold ${size === "l" ? "text-lead" : ""}`}>{title}</span><span className={`fig ${size === "l" ? "text-xl font-medium" : "text-cell text-soft"}`}>{moneyText(pool, { whole: size !== "l" })}</span></div>}
      <PoolBar {...p} h={size === "l" ? 14 : size === "s" ? 5 : 8} className={size === "s" ? "mb-1" : "mb-[5px] mt-[7px]"} />
      <div className="flex justify-between gap-3 text-label"><span className="text-long">Long room {room(p.longRoom)}</span><span className="text-right text-short">Short room {room(p.shortRoom)}</span></div>
      {size === "l" ? <div className="flex justify-between gap-3 text-label text-soft"><span>taken <span className="fig">{moneyText(p.longUsed)}</span></span><span>taken <span className="fig">{moneyText(p.shortUsed)}</span></span></div> : null}
      {children ? <Facts className="mt-2">{children}</Facts> : null}
    </div>
  );
};
/** the three that go under it, always in these words */
export const PoolFacts: FC<{ spread?: ReactNode; sizeCost?: ReactNode; sizeSide?: "long" | "short" | null; /** what its "?" says (seat/size-cost.ts) */ sizeHelp?: ReactNode; /** size costs something now */ costs?: boolean; buffer?: bigint | null; /** where this market's insurance fund takes a stake */ stakeHref?: string }> = ({ spread, sizeCost, sizeSide, sizeHelp, costs, buffer, stakeHref }) => (
  <>
    <Fact label="Spread" help="The difference between the price of the market and the price you get, before the size cost. It goes into the vault.">{spread ?? "–"}</Fact>
    <Fact label={sizeSide ? `${SIZE_COST}, ${sizeSide} side` : SIZE_COST} testid="pool-size-cost" tone={costs ? "warn" : null} help={sizeHelp ?? sizeCostHelp()}>{sizeCost ?? "–"}</Fact>
    <Fact label={stakeHref ? <>Insurance fund <Link href={stakeHref} data-testid="pool-stake" className="-my-2 ml-1 inline-block py-2 text-act underline">Stake</Link></> : "Insurance fund"} help="Money that pays first when a trader loses more than they put in.">{moneyText(buffer, { whole: true })}</Fact>
  </>
);
