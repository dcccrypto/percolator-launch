"use client";

/**
 * The order box of a market whose vault and limits have not reached this page yet: every part in the place it will have (addons/SeatTicket), nothing to press, and one line that says what is
 * still missing. The page around it is the real one, so when the market is there only this box is changed for the one that takes orders.
 */
import type { FC, ReactNode } from "react";
import { AddressLine, Button, Fact, Facts, Field, PoolFacts, PoolMeter, Quick, Segmented, Slider } from "../../kit";
import type { MarketItem } from "@/lib/engine/addons/views/read";
import { useLeanAccount } from "../LeanAppProvider";
import { usd } from "../ui";

/** after this long "within a few seconds" is not true any more */
export const OPENING_LATE_MS = 30_000;
export function openingLine(own: boolean, late: boolean): string {
  if (late) return own ? "This takes longer than usual. Your market is on the chain and your money is in its vault, but its numbers have not reached this page yet. The page keeps asking." : "This takes longer than usual. The market is on the chain, but it cannot be traded here yet: it may never have been opened. The page keeps asking.";
  return own ? "Your market is open. Its vault and limits are on their way: you can trade here within a few seconds." : "This market is new. Its vault and limits are on their way: it opens here within a few seconds.";
}
/** the one line; on a phone it lies over the foot of the chart, so that nothing moves when it goes */
export const OpeningLine: FC<{ children: ReactNode; testid: string; className?: string }> = ({ children, testid, className = "text-label text-soft" }) => <p data-testid={testid} role="status" className={className}>{children}</p>;

const nothing = () => {};
export const OpeningTicket: FC<{ it: MarketItem; line: ReactNode; buys: boolean }> = ({ it, line, buys }) => {
  const a = useLeanAccount();
  return (
    <section data-testid="opening-ticket" aria-label="Order" aria-busy="true" className="flex flex-col gap-2.5 bg-panel p-3 md:rounded-panel">
      <Segmented label="Side" value={buys ? "long" : "short"} onChange={nothing} options={[{ id: "long", label: "Long", tone: "long", disabled: true }, { id: "short", label: "Short", tone: "short", disabled: true }]} />
      <div className="flex flex-col gap-2.5">
        <div className="flex flex-col gap-1.5">
          <Field label="Amount" unit="USDC" testid="opening-amount" placeholder="0" room note={a.wallet ? (a.tokenBalance == null ? "…" : `Wallet ${usd(a.tokenBalance)}`) : undefined} value="" disabled onChange={nothing} />
          <Quick label="A share of your money" disabled items={[25, 50, 75, 100].map((p) => ({ label: p === 100 ? "All" : `${p}%`, onPick: nothing }))} />
        </div>
        <Slider label="Leverage" min={1} max={2} value={1} disabled text="not known yet" shown="–" onChange={nothing} from="1×" to="–" />
        <Facts boxed>
          <Fact label="Position">–</Fact><Fact label="You get in at">–</Fact><Fact label="Cost to open">–</Fact><Fact label="Liquidation at">–</Fact><Fact label="Leaves your wallet">–</Fact>
          <div className="text-right text-label text-soft">–</div>
        </Facts>
      </div>
      <div>
        <Button kind={buys ? "long" : "short"} size="l" full disabled data-testid="opening-press" className="h-auto! min-h-11 py-2">{buys ? "Long" : "Short"}</Button>
        <div className="mt-1.5">{line}</div>
      </div>
      <div className="border-t border-line pt-2.5"><PoolMeter pool={undefined} longUsed={undefined} longRoom={undefined} shortUsed={undefined} shortRoom={undefined}><PoolFacts /></PoolMeter></div>
      <div data-testid="opening-address"><AddressLine address={it.address.toBase58()} /></div>
    </section>
  );
};
