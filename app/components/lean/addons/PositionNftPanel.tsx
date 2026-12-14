"use client";

/**
 * "Position NFTs": a trading position you can hand to someone else. Mint a new one (and fund it), trade through it, send it to an
 * address, and check one before you buy it. Plain wording; the program's own refusal text is shown when something is refused.
 */
import { FC, useState } from "react";
import { PublicKey } from "@solana/web3.js";
import { useWalletCompat } from "@/hooks/useWalletCompat";
import { usePositionNfts } from "@/hooks/lean/addons/usePositionNfts";
import type { AddonsContext } from "@/lib/engine/addons/context";
import type { BuyCheck } from "@/lib/engine/addons/custody/reads";
import { formatUnits, parseUnits } from "@/lib/engine/units";
import type { Side } from "@/lib/engine/types";

const box = "rounded-sm border border-[var(--border)] p-4";
const btn = "min-h-10 rounded-sm border border-[var(--border)] px-4 text-[13px] font-medium disabled:opacity-50";
const input = "min-h-10 w-full rounded-sm border border-[var(--border)] bg-transparent px-3 text-[13px]";
const short = (k: PublicKey) => `${k.toBase58().slice(0, 4)}…${k.toBase58().slice(-4)}`;
const parseKey = (t: string): PublicKey | null => { try { return new PublicKey(t.trim()); } catch { return null; } };

export const PositionNftPanel: FC<{ ctx: AddonsContext }> = ({ ctx }) => {
  const wallet = useWalletCompat();
  const { positions, loading, error, actions } = usePositionNfts(ctx, wallet.publicKey);
  const [fundText, setFundText] = useState("");
  const [addText, setAddText] = useState<Record<string, string>>({});
  const [toText, setToText] = useState<Record<string, string>>({});
  const [tradeText, setTradeText] = useState("");
  const [market, setMarket] = useState("");
  const [side, setSide] = useState<Side>("long");
  const [buyText, setBuyText] = useState("");
  const [buy, setBuy] = useState<BuyCheck | null>(null);
  const [buyErr, setBuyErr] = useState<string | null>(null);
  const [markets, setMarkets] = useState<{ id: string; markPrice: bigint }[]>([]);
  const dec = 6, usd = (v: bigint | null | undefined) => (v == null ? "-" : formatUnits(v, dec, 2));
  const busy = actions.busy !== null, connected = !!wallet.publicKey;
  const fund = parseUnits(fundText, dec), trade = parseUnits(tradeText, dec);

  const loadMarkets = async () => { if (!markets.length) setMarkets((await ctx.lean.getMarkets()).map((m) => ({ id: m.id, markPrice: m.markPrice }))); };
  const mk = markets.find((m) => m.id === (market || markets[0]?.id));

  const doCheck = async () => {
    setBuy(null); setBuyErr(null);
    const k = parseKey(buyText);
    if (!k) { setBuyErr("That is not a valid address."); return; }
    try { setBuy(await actions.check(k)); } catch (e) { setBuyErr(e instanceof Error ? e.message : String(e)); }
  };

  return (
    <div data-testid="nft-panel" className="flex flex-col gap-4">
      <h2 className="font-medium">Position NFTs</h2>
      {(actions.error || actions.status) && (
        <div data-testid="nft-status" data-kind={actions.error ? "error" : "ok"} className={box} role="status">{actions.error ?? actions.status}</div>
      )}

      <section data-testid="nft-check" className={box}>
        <h3 className="mb-2 font-medium">Check before you buy</h3>
        <p className="mb-2 text-[12px] text-[var(--text-muted)]">Paste the position's address or its NFT address. Nothing is sent.</p>
        <div className="flex gap-2">
          <input data-testid="nft-check-input" className={input} value={buyText} onChange={(e) => setBuyText(e.target.value)} placeholder="Position or NFT address" />
          <button data-testid="nft-check-go" className={btn} disabled={!buyText.trim()} onClick={doCheck}>Check</button>
        </div>
        {buyErr && <p data-testid="nft-check-error" className="mt-2 text-[13px]">{buyErr}</p>}
        {buy && (
          <div data-testid="nft-check-result" data-ok={buy.ok ? "yes" : "no"} className="mt-2 text-[13px]">
            {buy.ok ? (
              <p>This position checks out. Held by {buy.seller ? short(buy.seller) : "?"}; funds {usd(buy.position?.capital)}, equity {usd(buy.position?.equity)}.</p>
            ) : (
              <>
                <p className="font-medium">Do not buy this yet. Problems found:</p>
                <ul data-testid="nft-check-problems" className="list-disc pl-5">{buy.problems.map((p) => <li key={p}>{p}</li>)}</ul>
              </>
            )}
          </div>
        )}
      </section>

      {!connected ? (
        <div data-testid="nft-connect-prompt" className={box}>Connect a wallet to see or mint position NFTs.</div>
      ) : (
        <>
          <section data-testid="nft-mint" className={box}>
            <h3 className="mb-2 font-medium">Mint a position NFT</h3>
            <p className="mb-2 text-[12px] text-[var(--text-muted)]">Creates a new trading account that lives in an NFT. Whoever holds the NFT controls it. You approve twice.</p>
            <div className="flex gap-2">
              <input data-testid="nft-fund-input" className={input} inputMode="decimal" placeholder="Starting funds (USDC), optional" value={fundText} onChange={(e) => setFundText(e.target.value)} />
              <button data-testid="nft-mint-go" className={btn} disabled={busy || (fundText.trim() !== "" && !fund)} onClick={() => actions.mint(fund ?? undefined)}>Mint</button>
            </div>
          </section>

          <section data-testid="nft-list" className={box}>
            <h3 className="mb-2 font-medium">Your position NFTs</h3>
            {loading ? <p>Loading…</p> : error ? <p data-testid="nft-list-error">{error}</p> : !positions?.length ? <p data-testid="nft-empty">You hold no position NFTs.</p> : (
              <ul className="flex flex-col gap-3">
                {positions.map((p) => {
                  const id = p.rec.toBase58(), to = parseKey(toText[id] ?? ""), add = parseUnits(addText[id] ?? "", dec);
                  return (
                    <li key={id} data-testid={`nft-${id}`} className="rounded-sm border border-[var(--border)] p-3 text-[13px]">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span>NFT {short(p.nftMint)}</span>
                        <span data-testid={`nft-equity-${id}`}>Equity ${usd(p.account?.equity)} · funds ${usd(p.account?.capital)}</span>
                      </div>
                      <ul className="my-1">
                        {p.account?.positions.length ? p.account.positions.map((x) => (
                          <li key={x.marketId}>{x.side} {x.symbol}: size {formatUnits(x.size, 6, 4)}, worth ${usd(x.notional)}, profit/loss ${usd(x.pnl)}</li>
                        )) : <li>No open trade.</li>}
                      </ul>
                      <div className="mt-2 flex flex-wrap gap-2">
                        <input className={`${input} max-w-40`} inputMode="decimal" placeholder="Add USDC" value={addText[id] ?? ""} onChange={(e) => setAddText({ ...addText, [id]: e.target.value })} />
                        <button className={btn} disabled={busy || !add} onClick={() => actions.deposit(p, add!)}>Add funds</button>
                        <button className={btn} disabled={busy || !p.account || p.account.capital === 0n} onClick={() => actions.withdraw(p)}>Withdraw all</button>
                        {p.account?.positions.map((x) => <button key={x.marketId} className={btn} disabled={busy} onClick={() => actions.close(p, x.marketId)}>Close {x.symbol}</button>)}
                      </div>
                      <div className="mt-2 flex flex-wrap gap-2">
                        <input data-testid={`nft-to-${id}`} className={input} placeholder="Send to address" value={toText[id] ?? ""} onChange={(e) => setToText({ ...toText, [id]: e.target.value })} />
                        <button data-testid={`nft-send-${id}`} className={btn} disabled={busy || !to} onClick={() => actions.send(p, to!)}>Send NFT</button>
                        <button data-testid={`nft-burn-${id}`} className={btn} disabled={busy || !!p.account?.positions.length || (p.account?.capital ?? 0n) > 0n} onClick={() => actions.burn(p)}>Close and burn</button>
                      </div>
                      <div className="mt-2 flex flex-wrap gap-2">
                        <select className={`${input} max-w-32`} value={market || markets[0]?.id || ""} onFocus={loadMarkets} onChange={(e) => setMarket(e.target.value)}>
                          {markets.length ? markets.map((m) => <option key={m.id} value={m.id}>{m.id}</option>) : <option value="">Market</option>}
                        </select>
                        <select className={`${input} max-w-28`} value={side} onChange={(e) => setSide(e.target.value as Side)}><option value="long">Long</option><option value="short">Short</option></select>
                        <input className={`${input} max-w-40`} inputMode="decimal" placeholder="Trade size (USDC)" value={tradeText} onChange={(e) => setTradeText(e.target.value)} />
                        <button className={btn} disabled={busy || !mk || !trade} onClick={() => actions.open(p, { marketId: mk!.id, side, notional: trade!, markPrice: mk!.markPrice })}>Open trade</button>
                      </div>
                    </li>
                  );
                })}
              </ul>
            )}
          </section>
        </>
      )}
    </div>
  );
};
