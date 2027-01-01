"use client";

/** A market with a closing date (views/lock.ts, views/closing.ts): what its traders read on the trade page, with the close that anybody may send after the date, and for its creator the list of who still holds. */
import type { FC } from "react";
import Link from "next/link";
import useSWR from "swr";
import type { PublicKey } from "@solana/web3.js";
import type { AddonsContext } from "@/lib/engine/addons/context";
import type { MarketItem } from "@/lib/engine/addons/views/read";
import { readHolders } from "@/lib/engine/addons/views/closing";
import { CAN_TAKE_ALL, CLOSE_PRICE, closingLine, closingOf } from "@/lib/engine/addons/views/lock";
import { STATUS_ACTIVE } from "@/lib/engine/addons/views/limits";
import { marketGroup } from "@/lib/engine/addons/views/market-order";
import { lpLockedByRecords } from "@/lib/engine/addons/views/lp-withdraw";
import { LEAN_SLOW_POLL_MS } from "@/lib/engine/poll";
import { friendlyRpcError } from "@/lib/engine/friendly-error";
import { Button, Notice, moneyText } from "@/components/lean/kit";

/** beside each button that closes what is left (planCloseHolders): said before the press */
export const CLOSES_YOURS = `The button closes up to 7 open positions at a time, yours with them if you have one here. ${CLOSE_PRICE} The market's price can be behind the token's: a win can be smaller then, or a loss larger. ${CAN_TAKE_ALL} The program can leave some open: then press again.`;
/** the creator's order: "Claim" pays out everybody's part of the fees, the insurance fund's too (launcher/earnings.ts, planClaim) */
export const CLAIM_FIRST = "If fees wait in this market, press Claim under Your fees first, so that the insurance fund gets what it is due from them, and then close these positions.";
/** the same where the page has read that some wait */
export const CLAIM_NOW = "Fees wait in this market. Press Claim under Your fees first, so that the insurance fund gets what it is due from them, and then close these positions.";
type Close = ((cfgAddress: PublicKey) => Promise<void>) | undefined;

export const ClosingNotice: FC<{ it: MarketItem; /** without one there is nobody to sign; only the creator has a Claim button, on the market's own page */ wallet: PublicKey | null; busy: boolean; onClose: Close }> = ({ it, wallet, busy, onClose }) => {
  const c = marketGroup(it) === "ended" ? null : closingOf(it); if (!c) return null; // (a market that has ended by its status says so itself, and op 22 closes nobody there)
  const left = c.ended && !!it.limitsInput && lpLockedByRecords(it.limitsInput.cfg, it.status ?? STATUS_ACTIVE), cfg = it.riskCfg; // (a status that is not known counts as active, as in MarketItem)
  return (
    <Notice tone="warn" testid="lean-closing" action={left && wallet && cfg && onClose ? <Button size="s" data-testid="lean-close-left" disabled={busy} onClick={() => void onClose(cfg)}>Close what is left</Button> : undefined}>{closingLine(c)}{left && wallet && cfg && onClose ? <>{it.creator?.equals(wallet) ? <span data-testid="lean-claim-first"> If fees wait in this market, press Claim on <Link className="underline" href={`/my-markets/${it.address.toBase58()}`}>your market&apos;s page</Link> first, so that the insurance fund gets what it is due from them.</span> : null} {CLOSES_YOURS}</> : null}</Notice>
  );
};

const SHOWN = 10;
/** for the creator, from the notice on: whose positions keep the vault's money in. `ended`: then they can be closed here */
export const Holders: FC<{ ctx: AddonsContext; cfgAddress: PublicKey; ended: boolean; busy: boolean; pressCount: number; onClose: Close; /** the creator's part of the fees that wait here; undefined = not known */ waits?: bigint }> = ({ ctx, cfgAddress, ended, busy, pressCount, onClose, waits }) => {
  const id = cfgAddress.toBase58().slice(0, 6), r = useSWR(["pool-holders", cfgAddress.toBase58(), pressCount], () => readHolders(ctx, cfgAddress), { revalidateOnFocus: false, refreshInterval: LEAN_SLOW_POLL_MS });
  if (!r.data) return <p data-testid={`lpw-holders-wait-${id}`} className={r.error ? "text-warn" : "text-soft"}>{r.error ? `Who holds a position could not be read. ${friendlyRpcError(r.error)}` : "Reading who holds a position…"}</p>;
  const { list, whole } = r.data, more = list.length - SHOWN;
  return (
    <div data-testid={`lpw-holders-${id}`} data-count={list.length} className="flex flex-col items-start gap-2">
      <p>{list.length ? `${list.length} open position${list.length === 1 ? "" : "s"}${whole ? "" : " found so far"}:` : whole ? "Nobody has a position now." : "Not everybody's position could be read. This page looks again."}</p>
      {list.length ? <ul className="w-full text-label text-soft">{list.slice(0, SHOWN).map((h) => <li key={h.portfolio.toBase58()} className="flex justify-between gap-2"><span className="fig" title={h.wallet.toBase58()}>{h.wallet.toBase58().slice(0, 4)}…{h.wallet.toBase58().slice(-4)}</span><span>{h.side === "long" ? "Long" : "Short"} <span className="fig">{moneyText(h.notional)}</span></span></li>)}{more > 0 ? <li>and {more} more</li> : null}</ul> : null}
      {list.some((h) => !h.dust) && ended && onClose ? <>{waits === 0n ? null : <p data-testid={`lpw-claim-first-${id}`}>{waits === undefined ? CLAIM_FIRST : CLAIM_NOW}</p>}<Button data-testid={`lpw-close-left-${id}`} disabled={busy} onClick={() => void onClose(cfgAddress)}>Close open positions</Button><p className="text-label text-soft">{CLOSES_YOURS} What is left of the money behind each stays the trader&apos;s.</p></> : null}
    </div>
  );
};
