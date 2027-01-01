"use client";

/** A market with a closing date (views/lock.ts, views/closing.ts): what its traders read on the trade page, with the close that anybody may send after the date, and for its creator the list of who still holds. */
import type { FC } from "react";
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
import { useOfWallet } from "@/hooks/lean/useOfWallet";

/** what a press can cost beside the network's fee: three accounts of 165 bytes at the network's deposit of 754,475 lamports each, where the fees of this market were never paid out, and one where its creator has closed theirs */
export const FEES_FIRST = "Fees waiting here can be paid out on the way: then one press can ask your wallet several times, and what you have approved stands if you stop. If that opens token accounts (up to three), you pay the network's deposit for them, about 0.0023 SOL at most, and do not get it back.";
/** beside each button that closes what is left (planCloseHolders): said before the press */
export const CLOSES_YOURS = `The button closes up to 7 open positions at a time, yours with them if you have one here; one that owes more than it has can come last. ${CLOSE_PRICE} The market's price can be behind the token's: a win can be smaller then, or a loss larger. ${CAN_TAKE_ALL} The program can leave some open: then press again, as long as the market runs. ${FEES_FIRST}`;
type Close = ((cfgAddress: PublicKey) => Promise<string | void>) | undefined;
/** the press, and what it left where it stopped before its end: that stands beside the button until the next press, for the wallet that pressed and on that market */
function useCloseLeft(onClose: Close, cfg: PublicKey | null | undefined, wallet: string | null): { close: () => Promise<void>; stopped: string | null } {
  const [stopped, setStopped] = useOfWallet<string | null>(cfg && wallet ? `${wallet}:${cfg.toBase58()}` : undefined, null);
  return { close: async () => { if (!cfg || !onClose) return; setStopped(null); setStopped((await onClose(cfg)) || null); }, stopped };
}

export const ClosingNotice: FC<{ it: MarketItem; /** who is connected: without a wallet there is nobody to sign */ wallet: string | null; busy: boolean; onClose: Close }> = ({ it, wallet, busy, onClose }) => {
  const { close, stopped } = useCloseLeft(onClose, it.riskCfg, wallet), c = marketGroup(it) === "ended" ? null : closingOf(it); if (!c) return null; // (a market that has ended by its status says so itself, and op 22 closes nobody there)
  const left = c.ended && !!it.limitsInput && lpLockedByRecords(it.limitsInput.cfg, it.status ?? STATUS_ACTIVE), cfg = it.riskCfg; // (a status that is not known counts as active, as in MarketItem)
  return (
    <Notice tone="warn" testid="lean-closing" action={left && wallet && cfg && onClose ? <Button size="s" data-testid="lean-close-left" disabled={busy} onClick={() => void close()}>Close what is left</Button> : undefined}>{left && stopped ? <b data-testid="lean-close-stopped">{stopped} </b> : null}{closingLine(c)}{left && wallet && cfg && onClose ? ` ${CLOSES_YOURS}` : ""}</Notice>
  );
};

const SHOWN = 10;
/** for the creator, from the notice on: whose positions keep the vault's money in. `ended`: then they can be closed here */
export const Holders: FC<{ ctx: AddonsContext; cfgAddress: PublicKey; wallet: string; ended: boolean; busy: boolean; pressCount: number; onClose: Close }> = ({ ctx, cfgAddress, wallet, ended, busy, pressCount, onClose }) => {
  const { close, stopped } = useCloseLeft(onClose, cfgAddress, wallet), id = cfgAddress.toBase58().slice(0, 6), r = useSWR(["pool-holders", cfgAddress.toBase58(), pressCount], () => readHolders(ctx, cfgAddress), { revalidateOnFocus: false, refreshInterval: LEAN_SLOW_POLL_MS });
  if (!r.data) return <p data-testid={`lpw-holders-wait-${id}`} className={r.error ? "text-warn" : "text-soft"}>{r.error ? `Who holds a position could not be read. ${friendlyRpcError(r.error)}` : "Reading who holds a position…"}</p>;
  const { list, whole } = r.data, more = list.length - SHOWN;
  return (
    <div data-testid={`lpw-holders-${id}`} data-count={list.length} className="flex flex-col items-start gap-2">
      <p>{list.length ? `${list.length} open position${list.length === 1 ? "" : "s"}${whole ? "" : " found so far"}:` : whole ? "Nobody has a position now." : "Not everybody's position could be read. This page looks again."}</p>
      {list.length ? <ul className="w-full text-label text-soft">{list.slice(0, SHOWN).map((h) => <li key={h.portfolio.toBase58()} className="flex justify-between gap-2"><span className="fig" title={h.wallet.toBase58()}>{h.wallet.toBase58().slice(0, 4)}…{h.wallet.toBase58().slice(-4)}</span><span>{h.side === "long" ? "Long" : "Short"} <span className="fig">{moneyText(h.notional)}</span></span></li>)}{more > 0 ? <li>and {more} more</li> : null}</ul> : null}
      {list.some((h) => !h.dust) && ended && onClose ? <><Button data-testid={`lpw-close-left-${id}`} disabled={busy} onClick={() => void close()}>Close open positions</Button>{stopped ? <b data-testid={`lpw-close-stopped-${id}`}>{stopped}</b> : null}<p className="text-label text-soft">{CLOSES_YOURS} What is left of the money behind each stays the trader&apos;s.</p></> : null}
    </div>
  );
};
