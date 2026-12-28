"use client";
/**
 * The vault bar: how much room each side of a market has now. Zero is in the middle; what is taken grows outward from it, long to the left, short to the right, and pale beyond it stands what is free.
 * Both halves have one measure: a side with less room is a shorter bar. An order that is being typed (`own`) grows on top of what is taken, in purple: it is yours.
 * What is not known is grey and a dash. Never computes a limit: the page hands in what the program allows.
 */
import type { FC, ReactNode } from "react";
import { moneyText } from "./figures";
import { SIZE_COST, sizeCostHelp } from "@/lib/engine/addons/seat/size-cost";
import { Fact, Facts } from "./figure";

export interface PoolFigures { /** all in atoms of USDC; null = not known, undefined = on its way */ longUsed: bigint | null | undefined; longRoom: bigint | null | undefined; shortUsed: bigint | null | undefined; shortRoom: bigint | null | undefined }
const n = (v: bigint | null | undefined): number => (v == null || v < 0n ? 0 : Number(v));
/** the order being typed, for its side */
export interface OwnSize { long: boolean; size: bigint }
/** a half of the bar in per cent of it: taken, the own order, free. What is there but tiny keeps a sliver */
export type PoolHalf = readonly [taken: number, own: number, free: number];
/** both halves; null when a side is not known, or when there is nothing on either */
export function poolParts(p: PoolFigures, own?: OwnSize | null): { long: PoolHalf; short: PoolHalf } | null {
  if ([p.longUsed, p.longRoom, p.shortUsed, p.shortRoom].some((x) => x == null)) return null;
  const most = Math.max(n(p.longUsed) + n(p.longRoom), n(p.shortUsed) + n(p.shortRoom));
  if (most === 0) return null;
  const half = (used: number, room: number, mine: number): PoolHalf => {
    // an order over the room takes the room and no more: the button says what fits
    const o = Math.min(mine, room), least = [used, o, room - o].map((x) => (x <= 0 ? 0 : Math.max(2, (x / most) * 100))), over = Math.max(100, least.reduce((a, b) => a + b, 0)) / 100;
    return [least[0]! / over, least[1]! / over, least[2]! / over];
  };
  return { long: half(n(p.longUsed), n(p.longRoom), own?.long ? n(own.size) : 0), short: half(n(p.shortUsed), n(p.shortRoom), own && !own.long ? n(own.size) : 0) };
}
/** the bar alone: small in a list */
export const PoolBar: FC<PoolFigures & { own?: OwnSize | null; h?: number; className?: string }> = ({ h = 8, className = "", own, ...p }) => {
  const parts = poolParts(p, own), wait = p.longRoom === undefined;
  const words = parts ? `Long ${moneyText(p.longUsed)} taken, room ${moneyText(p.longRoom)}. Short ${moneyText(p.shortUsed)} taken, room ${moneyText(p.shortRoom)}.${own && own.size > 0n ? ` This order: ${moneyText(own.size)}.` : ""}` : wait ? "Loading" : "Room not known";
  const side = (half: PoolHalf, long: boolean) => (
    <span className={`flex w-1/2 bg-raised ${long ? "flex-row-reverse" : ""}`}>
      {half.map((w, i) => (w > 0 ? <span key={i} data-part={["taken", "own", "free"][i]} style={{ width: `${w}%` }} className={`transition-[width] duration-200 motion-reduce:transition-none ${i === 1 ? "bg-act" : long ? (i === 0 ? "bg-long" : "bg-long/25") : i === 0 ? "bg-short" : "bg-short/25"}`} /> : null))}
    </span>
  );
  return (
    <span role="img" aria-label={words} title={parts ? words : undefined} style={{ height: h }} className={`relative flex w-full ${className}`}>
      {parts ? <>{side(parts.long, true)}{side(parts.short, false)}<span aria-hidden="true" data-mark="zero" className="absolute -inset-y-0.5 left-1/2 w-px -translate-x-1/2 bg-ink" /></> : <span className={`w-full bg-line ${wait ? "animate-pulse motion-reduce:animate-none" : ""}`} />}
    </span>
  );
};
/** the whole meter. `size` s: bar and room, for a row or a card; m: on the ticket; l: the creator's page, with what is taken */
export const PoolMeter: FC<PoolFigures & { own?: OwnSize | null; pool: bigint | null | undefined; size?: "s" | "m" | "l"; /** what else stands under it: spread, size cost, loss buffer, as Fact rows */ children?: ReactNode; testid?: string; title?: ReactNode; /** nothing can be opened here now, whatever the vault could take */ shut?: boolean }> = ({ pool, size = "m", shut, children, testid, title = "Vault", ...p }) => {
  const room = (v: bigint | null | undefined) => (shut ? "none now" : v !== null && v !== undefined && v <= 0n ? "full" : <span className="fig">{moneyText(v, { whole: true })}</span>);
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
export const PoolFacts: FC<{ spread?: ReactNode; sizeCost?: ReactNode; sizeSide?: "long" | "short" | null; /** what its "?" says (seat/size-cost.ts) */ sizeHelp?: ReactNode; /** size costs something now */ costs?: boolean; buffer?: bigint | null }> = ({ spread, sizeCost, sizeSide, sizeHelp, costs, buffer }) => (
  <>
    <Fact label="Spread" help="The difference between the price of the market and the price you get, before the size cost. It goes into the vault.">{spread ?? "–"}</Fact>
    <Fact label={sizeSide ? `${SIZE_COST}, ${sizeSide} side` : SIZE_COST} testid="pool-size-cost" tone={costs ? "warn" : null} help={sizeHelp ?? sizeCostHelp()}>{sizeCost ?? "–"}</Fact>
    <Fact label="Insurance fund" help="Money that pays first when a trader loses more than they put in.">{moneyText(buffer, { whole: true })}</Fact>
  </>
);
