"use client";

/**
 * Position NFTs: a trading account you can sell. Whoever holds the NFT owns the account behind it and everything in it.
 * Mint one (and put USDC in), add or take out funds, sell it (you sign an offer and send it to the buyer), buy one (paste an offer: the app checks it
 * against the chain before you sign), or redeem it (take everything out and burn the NFT). The checks on offers are the SDK's `inspectSaleOffer`.
 */
import { FC, useState } from "react";
import { PublicKey } from "@solana/web3.js";
import { useWalletCompat } from "@/hooks/useWalletCompat";
import { usePositionNfts, type PositionNftData } from "@/hooks/lean/addons/usePositionNfts";
import type { AddonsContext } from "@/lib/engine/addons/context";
import type { PositionSummary } from "@/lib/engine/addons/custody/reads";
import { formatUnits, parseUnits } from "@/lib/engine/units";
import { UNCLEAR_TEXT, useTypedAmount } from "@/hooks/lean/useTypedAmount";

const box = "rounded-sm border border-[var(--border)] p-4";
const btn = "min-h-10 rounded-sm border border-[var(--border)] px-4 text-[13px] font-medium disabled:opacity-50";
const input = "min-h-10 w-full rounded-sm border border-[var(--border)] bg-transparent px-3 text-[13px]";
const usd = (v: bigint | null | undefined, f = 2) => (v == null ? "-" : `$${formatUnits(v, 6, f)}`);
const short = (a: string) => `${a.slice(0, 4)}…${a.slice(-4)}`;
const pk = (t: string): PublicKey | null => { try { return new PublicKey(t.trim()); } catch { return null; } };

const Held: FC<{ p: PositionSummary; s: PositionNftData; connected: boolean }> = ({ p, s, connected }) => {
  const rec = p.pos.rec.toBase58();
  const addBox = useTypedAmount(`nft-add:${rec}`), takeBox = useTypedAmount(`nft-take:${rec}`, "", true), add = addBox.text ?? "", take = takeBox.text ?? "";
  const [to, setTo] = useState(""), [priceText, setPriceText] = useState("");
  const busy = s.busy !== null, addAmt = parseUnits(add, 6), takeAmt = take.trim() === "" ? undefined : parseUnits(take, 6), price = parseUnits(priceText, 6), buyer = pk(to);
  const flat = p.openTrades === 0;
  return (
    <section data-testid={`nft-${rec}`} className={box}>
      <h3 className="text-[15px] font-semibold">Position NFT {short(rec)}</h3>
      <dl className="mb-3 grid grid-cols-2 gap-1 text-[13px]">
        <dt>Funds in it</dt><dd data-testid={`nft-capital-${rec}`}>{usd(p.capital)}</dd>
        <dt>Margin held for open trades</dt><dd data-testid={`nft-margin-${rec}`}>{usd(p.lockedMargin)}</dd>
        <dt>Open trades</dt><dd data-testid={`nft-trades-${rec}`}>{p.openTrades}</dd>
      </dl>
      <div className="flex flex-col gap-2">
        <div className="flex flex-wrap items-end gap-2">
          <label className="text-[12px]">Add funds (USDC)<input data-testid={`nft-add-amount-${rec}`} className={input} inputMode="decimal" value={add} readOnly={addBox.locked} onChange={(e) => addBox.type(e.target.value)} /></label>
          <button data-testid={`nft-add-${rec}`} className={btn} disabled={addBox.resting || !connected || busy || !addAmt || addAmt <= 0n} onClick={() => addAmt && void s.deposit(p.pos, addAmt, addBox.sending())}>Add funds</button>
        </div>
        <div className="flex flex-wrap items-end gap-2">
          <label className="text-[12px]">Withdraw (USDC, blank = all)<input data-testid={`nft-withdraw-amount-${rec}`} className={input} inputMode="decimal" value={take} readOnly={takeBox.locked} onChange={(e) => takeBox.type(e.target.value)} /></label>
          <button data-testid={`nft-withdraw-${rec}`} className={btn} disabled={!connected || busy || takeBox.resting || (take.trim() !== "" && !takeAmt)} onClick={() => void s.withdraw(p.pos, takeAmt ?? undefined, takeBox.sending())}>Withdraw</button>
        </div>
        {takeBox.waiting && <p data-testid={`nft-withdraw-wait-${rec}`} role="status" className="mt-2 text-[12px] text-[var(--warning)]">{UNCLEAR_TEXT}</p>}
        <div className="flex flex-wrap items-end gap-2">
          <label className="text-[12px]">Sell to (wallet address)<input data-testid={`nft-sell-to-${rec}`} className={input} value={to} onChange={(e) => setTo(e.target.value)} /></label>
          <label className="text-[12px]">Price (USDC, 0 = gift)<input data-testid={`nft-sell-price-${rec}`} className={input} inputMode="decimal" value={priceText} onChange={(e) => setPriceText(e.target.value)} /></label>
          <button data-testid={`nft-sell-${rec}`} className={btn} disabled={!connected || busy || !buyer || price === null} onClick={() => buyer && price !== null && void s.makeOffer(p.pos, buyer, price)}>Create offer</button>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button data-testid={`nft-redeem-${rec}`} className={btn} disabled={!connected || busy || !flat} onClick={() => void s.redeem(p.pos)}>Redeem (take everything out and burn the NFT)</button>
          {!flat && <span data-testid={`nft-redeem-reason-${rec}`} className="text-[12px]">Close the open trades first, or sell the position as it is.</span>}
        </div>
      </div>
    </section>
  );
};

const Check: FC<{ s: PositionNftData }> = ({ s }) => {
  const v = s.inspected;
  if (!v) return null;
  return (
    <div data-testid="nft-check-result" data-state={v.ok ? "ok" : "problem"} className={box} role="status">
      <p className="text-[13px] font-medium">{v.ok ? "This offer checks out." : "Do not sign this offer."}</p>
      {v.ok && (
        <dl className="grid grid-cols-2 gap-1 text-[13px]">
          <dt>You pay</dt><dd data-testid="nft-check-price">{v.gift ? "nothing (a gift)" : usd(v.price)}</dd>
          <dt>Worth now</dt><dd data-testid="nft-check-value">{usd(v.value)}</dd>
          <dt>Funds in it</dt><dd>{usd(v.capital)}</dd>
          <dt>Open trades</dt><dd>{v.legCount}</dd>
        </dl>
      )}
      {!v.ok && <ul data-testid="nft-check-problems" className="list-disc pl-5 text-[13px]">{v.problems.map((x) => <li key={x}>{x}</li>)}</ul>}
      {v.warnings.length > 0 && <ul data-testid="nft-check-warnings" className="list-disc pl-5 text-[12px]">{v.warnings.map((x) => <li key={x}>{x}</li>)}</ul>}
    </div>
  );
};

export const PositionNftList: FC<{ data: PositionNftData; connected: boolean }> = ({ data, connected }) => {
  const depBox = useTypedAmount("nft-mint", "", true), dep = depBox.text ?? "";
  const [text, setText] = useState("");
  const amount = dep.trim() === "" ? undefined : parseUnits(dep, 6), busy = data.busy !== null;
  return (
    <div data-testid="nft-panel" className="flex flex-col gap-3">
      <h2 className="text-[16px] font-semibold">Position NFTs</h2>
      <p className="text-[12px] text-[var(--text-muted)]">A position NFT is a trading account you can sell. Whoever holds the NFT owns the account behind it and everything in it. Open trades in an NFT are made outside this page.</p>
      {(data.actionError || data.status) && <div data-testid="nft-status" data-kind={data.actionError ? "error" : "ok"} className={box} role="status">{data.actionError ?? data.status}</div>}
      <div className={box}>
        <h3 className="text-[15px] font-semibold">Mint</h3>
        <div className="mt-2 flex flex-wrap items-end gap-2">
          <label className="text-[12px]">Funds to put in (USDC)<input data-testid="nft-mint-amount" className={input} inputMode="decimal" placeholder="Optional" value={dep} readOnly={depBox.locked} onChange={(e) => depBox.type(e.target.value)} /></label>
          <button data-testid="nft-mint" className={btn} disabled={!connected || busy || depBox.resting || (dep.trim() !== "" && !amount)} onClick={() => void data.mint(amount ?? undefined, depBox.sending())}>Mint a position NFT</button>
        </div>
        {depBox.waiting && <p data-testid="nft-mint-wait" role="status" className="mt-2 text-[12px] text-[var(--warning)]">{UNCLEAR_TEXT}</p>}
        <p className="mt-1 text-[12px]">Minting takes 2 wallet approvals.</p>
      </div>
      {data.error && !data.held && <div data-testid="nft-unavailable" className={box}>{data.error}</div>}
      {connected && data.held && data.held.length === 0 && <p data-testid="nft-empty" className="text-[13px]">You do not hold a position NFT.</p>}
      {data.held?.map((p) => <Held key={p.pos.rec.toBase58()} p={p} s={data} connected={connected} />)}
      {data.offer && (
        <div data-testid="nft-offer" className={box}>
          <h3 className="text-[15px] font-semibold">Your offer</h3>
          <p className="text-[12px]">Send this text to the buyer ({short(data.offer.buyer.toBase58())}). It is {data.offer.gift ? "a gift" : `for ${usd(data.offer.price)}`} and stays valid for about a minute.</p>
          <textarea data-testid="nft-offer-text" readOnly rows={4} className={input} value={data.offer.offer} />
        </div>
      )}
      <div className={box}>
        <h3 className="text-[15px] font-semibold">Buy a position NFT</h3>
        <textarea data-testid="nft-buy-text" aria-label="Offer text" rows={4} className={input} placeholder="Paste the offer you received" value={text} onChange={(e) => { setText(e.target.value); data.clearCheck(); }} />
        <div className="mt-2 flex flex-wrap gap-2">
          <button data-testid="nft-check" className={btn} disabled={!connected || busy || !text.trim()} onClick={() => void data.check(text)}>Check offer</button>
          <button data-testid="nft-buy" className={btn} disabled={!connected || busy || !data.inspected?.ok} onClick={() => void data.buy(text)}>Buy</button>
        </div>
        <Check s={data} />
      </div>
    </div>
  );
};

export const PositionNftPanel: FC<{ ctx: AddonsContext }> = ({ ctx }) => {
  const wallet = useWalletCompat();
  const data = usePositionNfts(ctx, wallet.publicKey);
  return <PositionNftList data={data} connected={!!wallet.publicKey} />;
};
