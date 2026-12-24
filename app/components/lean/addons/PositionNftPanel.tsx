"use client";

/**
 * Position NFTs: a trading account held by an NFT. Mint one (and put USDC in), add or take out funds, or redeem it (take everything
 * out and burn the NFT). Selling is not in this build.
 */
import { FC, useState } from "react";
import { useWalletCompat } from "@/hooks/useWalletCompat";
import { usePositionNfts, type PositionNftData } from "@/hooks/lean/addons/usePositionNfts";
import type { AddonsContext } from "@/lib/engine/addons/context";
import type { PositionSummary } from "@/lib/engine/addons/custody/reads";
import { formatUnits, parseUnits } from "@/lib/engine/units";
import { UNCLEAR_TEXT, useTypedAmount } from "@/hooks/lean/useTypedAmount";

const box = "rounded-sm border border-[var(--border)] p-4";
const btn = "min-h-10 rounded-sm border border-[var(--border)] px-4 text-[13px] font-medium disabled:opacity-50";
const input = "min-h-10 w-full rounded-sm border border-[var(--border)] bg-transparent px-3 text-[13px]";
const usd = (v: bigint | null | undefined, f = 2) => (v == null ? "–" : `$${formatUnits(v, 6, f)}`);
const short = (a: string) => `${a.slice(0, 4)}…${a.slice(-4)}`;

const Held: FC<{ p: PositionSummary; s: PositionNftData; connected: boolean }> = ({ p, s, connected }) => {
  const rec = p.pos.rec.toBase58();
  const addBox = useTypedAmount(`nft-add:${rec}`), takeBox = useTypedAmount(`nft-take:${rec}`, "", true), add = addBox.text ?? "", take = takeBox.text ?? "";
  const busy = s.busy !== null, addAmt = parseUnits(add, 6), takeAmt = take.trim() === "" ? undefined : parseUnits(take, 6);
  const flat = p.openTrades === 0, unread = p.openTrades === null;
  return (
    <section data-testid={`nft-${rec}`} className={box}>
      <h3 className="text-[15px] font-semibold">Position NFT {short(rec)}</h3>
      <dl className="mb-3 grid grid-cols-2 gap-1 text-[13px]">
        <dt>Funds in it</dt><dd data-testid={`nft-capital-${rec}`}>{usd(p.capital)}</dd>
        <dt>Margin held for open trades</dt><dd data-testid={`nft-margin-${rec}`}>{usd(p.lockedMargin)}</dd>
        <dt>Open trades</dt><dd data-testid={`nft-trades-${rec}`}>{p.openTrades ?? "–"}</dd>
      </dl>
      <div className="flex flex-col gap-2">
        <div className="flex flex-wrap items-end gap-2">
          <label className="text-[12px]">Add funds (USDC)<input data-testid={`nft-add-amount-${rec}`} className={input} inputMode="decimal" value={add} readOnly={addBox.locked} onChange={(e) => addBox.type(e.target.value)} /></label>
          <button data-testid={`nft-add-${rec}`} className={btn} disabled={addBox.resting || !connected || busy || unread || !addAmt || addAmt <= 0n} onClick={() => addAmt && void s.deposit(p.pos, addAmt, addBox.sending())}>Add funds</button>
        </div>
        <div className="flex flex-wrap items-end gap-2">
          <label className="text-[12px]">Withdraw (USDC, blank = all)<input data-testid={`nft-withdraw-amount-${rec}`} className={input} inputMode="decimal" value={take} readOnly={takeBox.locked} onChange={(e) => takeBox.type(e.target.value)} /></label>
          <button data-testid={`nft-withdraw-${rec}`} className={btn} disabled={!connected || busy || unread || takeBox.resting || (take.trim() !== "" && !takeAmt)} onClick={() => void s.withdraw(p.pos, takeAmt ?? undefined, takeBox.sending())}>Withdraw</button>
        </div>
        {takeBox.waiting && <p data-testid={`nft-withdraw-wait-${rec}`} role="status" className="mt-2 text-[12px] text-[var(--warning)]">{UNCLEAR_TEXT}</p>}
        <div className="flex flex-wrap items-center gap-2">
          <button data-testid={`nft-redeem-${rec}`} className={btn} disabled={!connected || busy || !flat} onClick={() => void s.redeem(p.pos)}>Redeem (all out, burn the NFT)</button>
          {!flat && <span data-testid={`nft-redeem-reason-${rec}`} className="text-[12px]">{unread ? "Could not read this position." : "Close the open trades first."}</span>}
        </div>
      </div>
    </section>
  );
};

export const PositionNftList: FC<{ data: PositionNftData; connected: boolean }> = ({ data, connected }) => {
  const depBox = useTypedAmount("nft-mint", "", true), dep = depBox.text ?? "";
  const amount = dep.trim() === "" ? undefined : parseUnits(dep, 6), busy = data.busy !== null;
  return (
    <div data-testid="nft-panel" className="flex flex-col gap-3">
      <h2 className="text-[16px] font-semibold">Position NFTs</h2>
      <details className="text-[12px] text-[var(--text-muted)]"><summary className="cursor-pointer">A trading account held by an NFT.</summary><p className="mt-1">Whoever holds the NFT owns the account and what is in it. Trades are made outside this page. Selling is not available here.</p></details>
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
    </div>
  );
};

export const PositionNftPanel: FC<{ ctx: AddonsContext }> = ({ ctx }) => {
  const wallet = useWalletCompat();
  const data = usePositionNfts(ctx, wallet.publicKey);
  return <PositionNftList data={data} connected={!!wallet.publicKey} />;
};
