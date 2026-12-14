/**
 * Position NFT flows over AddonFlowDeps: one wallet prompt per user action where the transaction size allows
 * (minting needs two: the fresh accounts do not fit in one transaction with Open; sending needs one).
 */
import { PublicKey } from "@solana/web3.js";
import type { EngineAccount, Side } from "../../types";
import { POS_SCALE } from "../../flows";
import { runPlan, mergePlans, type AddonFlowDeps } from "../context";
import {
  freshMintAccounts, planClose, planCloseTrade, planDepositInto, planMintAccounts, planOpen, planSettle, planTrade, planTransfer, planWithdraw,
  custodyPdaOf, type PositionRef,
} from "./plans";
import { listHeldPositions, type PositionNft } from "./reads";

export { POS_SCALE };

const signedSize = (a: EngineAccount | null, id: string) => { const p = a?.positions.find((x) => x.marketId === id); return !p ? 0n : p.side === "long" ? p.size : -p.size; };

/** Mint a position NFT: a NEW trading account owned by the custody program + the NFT in your wallet; `deposit` (quote atoms) is funded in the same step as the mint. */
export async function mintPositionFlow(d: AddonFlowDeps, a: { deposit?: bigint } = {}): Promise<{ rec: PublicKey; portfolio: PublicKey; nftMint: PublicKey; signatures: string[] }> {
  const owner = d.wallet.publicKey, accounts = freshMintAccounts(), signatures: string[] = [];
  const prep = await runPlan(d, "Preparing your position NFT…", () => planMintAccounts(d.ctx, { owner, accounts }));
  signatures.push(prep.signature);
  const src = await d.ctx.lean.quoteTokenAccount(owner);
  const open = await runPlan(d, "Minting your position NFT…", async () => {
    const o = planOpen(d.ctx, { owner, accounts });
    if (!a.deposit || a.deposit <= 0n) return o;
    return mergePlans(o.label, o, await planDepositInto(d.ctx, { owner, portfolio: accounts.portfolio.publicKey, sourceToken: src, amount: a.deposit }));
  });
  signatures.push(open.signature);
  return { rec: accounts.rec.publicKey, portfolio: accounts.portfolio.publicKey, nftMint: accounts.nftMint.publicKey, signatures };
}

export async function depositToPositionFlow(d: AddonFlowDeps, pos: PositionRef, amount: bigint): Promise<{ signature: string }> {
  if (amount <= 0n) throw new Error("deposit amount must be > 0");
  const owner = d.wallet.publicKey, src = await d.ctx.lean.quoteTokenAccount(owner);
  return runPlan(d, "Adding funds to the position…", () => planDepositInto(d.ctx, { owner, portfolio: pos.record.portfolio, sourceToken: src, amount }));
}

/** Trade through the NFT. The market clamps each fill, so this loops like openFlow: fill, re-read, repeat until >= tolerancePct% of the change is in. */
export async function openThroughNftFlow(d: AddonFlowDeps, pos: PositionRef, a: { marketId: string; side: Side; size: bigint; maxSlippageBps?: bigint; tolerancePct?: bigint; maxFills?: number }) {
  if (a.size <= 0n) throw new Error("size must be > 0");
  const holder = d.wallet.publicKey, signatures: string[] = [];
  let acct = await d.ctx.lean.getAccount(pos.record.portfolio);
  if (!acct) throw new Error("the position's account was not found");
  const dir = a.side === "long" ? 1n : -1n, start = signedSize(acct, a.marketId), target = start + dir * a.size, tol = a.tolerancePct ?? 97n;
  let stalls = 0;
  for (let i = 0; i < (a.maxFills ?? 16); i++) {
    const have = signedSize(acct, a.marketId);
    if ((target - have) * dir <= 0n || (have - start) * dir * 100n >= a.size * tol) break;
    const left = (target - have) * dir;
    const { signature } = await runPlan(d, `Opening ${a.side} ${a.marketId} (fill ${i + 1})…`, () => planTrade(d.ctx, pos, { holder, marketId: a.marketId, side: a.side, qty: left, maxSlippageBps: a.maxSlippageBps }));
    signatures.push(signature);
    acct = (await d.ctx.lean.getAccount(pos.record.portfolio))!;
    stalls = signedSize(acct, a.marketId) === have ? stalls + 1 : 0;
    if (stalls >= 2) throw new Error(`position on ${a.marketId} did not move after ${stalls} landed fills`);
  }
  return { signatures, filled: (signedSize(acct, a.marketId) - start) * dir, wanted: a.size, account: acct };
}

/** Close the market position held by the NFT (several fills if clamped), then settle the closed legs so the funds are withdrawable. */
export async function closeThroughNftFlow(d: AddonFlowDeps, pos: PositionRef, a: { marketId: string; maxSlippageBps?: bigint; maxFills?: number }) {
  const holder = d.wallet.publicKey, signatures: string[] = [];
  let acct = await d.ctx.lean.getAccount(pos.record.portfolio);
  if (!acct) throw new Error("the position's account was not found");
  for (let i = 0; i < (a.maxFills ?? 16); i++) {
    const held = acct.positions.find((p) => p.marketId === a.marketId && p.rawSize > 0n);
    if (!held) break;
    const { signature } = await runPlan(d, `Closing ${a.marketId} (fill ${i + 1})…`, () => planCloseTrade(d.ctx, pos, { holder, marketId: a.marketId, maxSlippageBps: a.maxSlippageBps }));
    signatures.push(signature);
    acct = (await d.ctx.lean.getAccount(pos.record.portfolio))!;
    if (acct.positions.find((p) => p.marketId === a.marketId && p.rawSize >= held.rawSize)) throw new Error(`close on ${a.marketId} did not reduce the position`);
  }
  if (acct.positions.some((p) => p.marketId === a.marketId)) throw new Error(`${a.marketId} is still open`);
  if (await planSettle(d.ctx, pos, holder)) {
    signatures.push((await runPlan(d, "Settling the closed position…", async () => (await planSettle(d.ctx, pos, holder))!)).signature);
  }
  return { signatures, account: (await d.ctx.lean.getAccount(pos.record.portfolio))! };
}

/** Withdraw (default: all capital) to the holder's own quote token account. */
export async function withdrawFromPositionFlow(d: AddonFlowDeps, pos: PositionRef, amount?: bigint) {
  const holder = d.wallet.publicKey, dest = await d.ctx.lean.quoteTokenAccount(holder);
  if (await planSettle(d.ctx, pos, holder)) await runPlan(d, "Settling the closed position…", async () => (await planSettle(d.ctx, pos, holder))!);
  const { signature } = await runPlan(d, "Withdrawing from the position…", async () => {
    const acct = await d.ctx.lean.getAccount(pos.record.portfolio);
    if (!acct) throw new Error("the position's account was not found");
    return planWithdraw(d.ctx, pos, { holder, destToken: dest, amount: amount ?? acct.capital });
  });
  return { signature, account: (await d.ctx.lean.getAccount(pos.record.portfolio))! };
}

/** Send the position NFT to another wallet (the only way it can change hands). One prompt; the buyer needs nothing set up. */
export async function transferPositionFlow(d: AddonFlowDeps, pos: PositionRef, to: PublicKey): Promise<{ signature: string; destToken: PublicKey }> {
  const holder = d.wallet.publicKey;
  const r = await runPlan(d, "Sending the position NFT…", () => planTransfer(d.ctx, pos, { holder, to }));
  return { signature: r.signature, destToken: r.plan.created! };
}

/** Close the position for good (must be flat and empty): burns the NFT and returns the rent. */
export async function closePositionNftFlow(d: AddonFlowDeps, pos: PositionRef) {
  return runPlan(d, "Closing the position and burning the NFT…", async () => planClose(d.ctx, pos, { holder: d.wallet.publicKey }));
}

export const refreshHeld = (d: AddonFlowDeps): Promise<PositionNft[]> => listHeldPositions(d.ctx, d.wallet.publicKey);
export { custodyPdaOf };
