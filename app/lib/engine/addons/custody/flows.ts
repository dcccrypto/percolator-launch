/**
 * Position NFT flows over AddonFlowDeps. Mint = 2 wallet prompts (the fresh accounts do not fit in one transaction with Open); add funds, withdraw,
 * redeem = 1 each; selling = (1 refresh prompt when the position has open trades +) 1 prompt to sign the offer; buying = 1 prompt.
 * Selling and buying a position never touches an order book: the seller hands the buyer a signed offer (text), the buyer's app checks it
 * against the chain (`inspectSaleOffer`) and only then co-signs and sends.
 */
import { Keypair, PublicKey } from "@solana/web3.js";
import { buildSaleOffer, encodeSaleOffer, decodeSaleOffer, inspectSaleOffer, refreshLeg, companions, parsePortfolio, type SaleOfferView, type MintNftAccounts, type MintNftPlan, type HeldPosition } from "@percolator/lean";
import { EngineRefusal, errorCodeOf } from "../../send";
import { addonErrorName, failingProgramOf } from "../errors";
import { runPlan, type AddonFlowDeps, type AddonsContext } from "../context";
import { asEnginePlan, custodyProgram, freshMintNftAccounts, planCustodyClose, planCustodyWithdraw, planMint, replanMint } from "./plans";

const { positionCustody: custody } = companions;
/** First u32 of an opened custody record ("PCUS"); zero while it is only prepared. */
const REC_MAGIC = 0x53554350;
/** CustodyRec layout (RecOff): portfolio at 72, nftMint at 104. */
const REC_PORTFOLIO_OFF = 72, REC_NFT_MINT_OFF = 104, REC_RECHECK_WAIT_MS = 1500;
/** The SDK's refusal when the rebuilt plan is not the one transaction 1 was made from (replanOpen). */
const PLAN_MISMATCH = /^replanOpen: the accounts, owner or program/;
export type { SaleOfferView };

const quoteInfo = async (ctx: AddonsContext) => ({ quoteMint: ctx.lean.deployment.quoteMint, quoteDecimals: (await ctx.lean.info()).quoteDecimals });

/**
 * A mint whose transaction 1 landed but whose transaction 2 did not: kept (per wallet + record) so the next press continues it instead of preparing (and paying rent for) a second set of accounts.
 * Cleared when transaction 2 lands.
 */
const pendingMints = new Map<string, { owner: string; accounts: MintNftAccounts; plan: MintNftPlan }>();
const pendingFor = (owner: PublicKey) => { for (const v of pendingMints.values()) if (v.owner === owner.toBase58()) return v; return undefined; };
const pendingKey = (owner: PublicKey, rec: PublicKey) => `${owner.toBase58()}:${rec.toBase58()}`;
/** test hook */
export const _pendingMintCount = () => pendingMints.size;
export const _clearPendingMints = () => pendingMints.clear();

/** Mint a position NFT: a NEW trading account owned by the custody program + the NFT in your wallet; `deposit` (quote atoms) is funded in the same transaction as the mint. */
export async function mintPositionFlow(d: AddonFlowDeps, a: { deposit?: bigint } = {}): Promise<{ rec: PublicKey; portfolio: PublicKey; nftMint: PublicKey; signatures: string[]; alreadyMinted?: boolean }> {
  const owner = d.wallet.publicKey, signatures: string[] = [];
  let pending = pendingFor(owner);
  if (pending) {
    // The earlier transaction 2 may have landed without being seen (timeout / cancelled wait): look at the record first.
    // Ambiguity KEEPS the entry; it is dropped only on a definitive fact (opened, foreign-owned, or the SDK's plan-mismatch refusal).
    const prev = pending, prevKey = pendingKey(owner, prev.plan.rec), program = custodyProgram(d.ctx);
    const read = (c: "processed" | "confirmed") => d.ctx.conn.getAccountInfo(prev.plan.rec, c);
    let info = await read("processed");
    if (!info) info = await read("confirmed");
    if (!info) { await (d.sleep ?? ((ms) => new Promise<void>((r) => setTimeout(r, ms))))(REC_RECHECK_WAIT_MS); info = (await read("confirmed")) ?? (await read("processed")); }
    if (!info) throw new Error("Could not read your earlier mint from the network just now (it may still be going through). Wait a moment and press Mint again. Nothing new was started.");
    if (!info.owner.equals(program)) { pendingMints.delete(prevKey); pending = undefined; }
    else if (info.data.length >= REC_NFT_MINT_OFF + 32 && info.data.readUInt32LE(0) === REC_MAGIC) {
      pendingMints.delete(prevKey);
      const data = Buffer.from(info.data);
      return { rec: prev.plan.rec, portfolio: new PublicKey(data.subarray(REC_PORTFOLIO_OFF, REC_PORTFOLIO_OFF + 32)), nftMint: new PublicKey(data.subarray(REC_NFT_MINT_OFF, REC_NFT_MINT_OFF + 32)), signatures, alreadyMinted: true };
    } else {
      // transaction 1 already landed: reuse it, and rebuild transaction 2 with a fresh portfolio keypair (the failed one may be pre-funded or half-used)
      const portfolio = Keypair.generate();
      let plan: MintNftPlan;
      try { plan = await replanMint(d.ctx, prev.plan, { owner, accounts: prev.accounts, portfolio }); }
      catch (e) {
        const msg = e instanceof Error ? e.message : String(e);
        if (PLAN_MISMATCH.test(msg)) {
          pendingMints.delete(prevKey);
          throw new Error(`The earlier, unfinished mint does not match this wallet or app any more, so it was dropped (${msg}). Press Mint again to start a new one.`, { cause: e });
        }
        throw new Error(`Could not continue your earlier mint just now (${msg}). It is kept: try again in a moment.`, { cause: e });
      }
      pendingMints.set(pendingKey(owner, plan.rec), (pending = { owner: owner.toBase58(), accounts: { ...prev.accounts, portfolio }, plan }));
    }
  }
  if (!pending) {
    const accounts = freshMintNftAccounts();
    const plan = await planMint(d.ctx, { owner, accounts });
    signatures.push((await runPlan(d, "Preparing your position NFT…", async () => asEnginePlan("prepare position NFT", plan.prepare, plan.rec))).signature);
    pendingMints.set(pendingKey(owner, plan.rec), (pending = { owner: owner.toBase58(), accounts, plan }));
  }
  const plan = pending.plan;
  const src = await d.ctx.lean.quoteTokenAccount(owner);
  try {
    signatures.push((await runPlan(d, "Minting your position NFT…", async () => {
      const open = asEnginePlan("mint position NFT", plan.open);
      if (!a.deposit || a.deposit <= 0n) return open;
      const dep = await d.ctx.lean.planDeposit({ owner, account: plan.portfolio, sourceToken: src, amount: a.deposit });
      return { ...open, instructions: [...open.instructions, ...dep.instructions] };
    })).signature);
  } catch (e) {
    const why = e instanceof Error ? e.message : String(e);
    throw new Error(`Your position NFT was prepared (step 1 of 2 is done), but the minting step did not go through: ${why} Press Mint again before you leave this page: the app first checks what already landed and continues from there.`.replace(/ {2,}/g, " "), { cause: e });
  }
  pendingMints.delete(pendingKey(owner, plan.rec));
  return { rec: plan.rec, portfolio: plan.portfolio, nftMint: plan.nftMint, signatures };
}

/** Anyone may fund any trading account (Core deposit takes no owner signature): your own deposit into a position. */
export async function depositToPositionFlow(d: AddonFlowDeps, pos: HeldPosition, amount: bigint): Promise<{ signature: string }> {
  if (amount <= 0n) throw new Error("The amount must be more than 0.");
  const owner = d.wallet.publicKey, src = await d.ctx.lean.quoteTokenAccount(owner);
  return runPlan(d, "Adding funds to the position…", () => d.ctx.lean.planDeposit({ owner, account: pos.record.portfolio, sourceToken: src, amount }));
}

/** Withdraw (default: all capital) to the holder's own USDC account. */
export async function withdrawFromPositionFlow(d: AddonFlowDeps, pos: HeldPosition, amount?: bigint): Promise<{ signature: string }> {
  const holder = d.wallet.publicKey, dest = await d.ctx.lean.quoteTokenAccount(holder);
  const settle = await d.ctx.lean.planRealizeFlat({ owner: holder, account: pos.record.portfolio });
  if (settle) await runPlan(d, "Settling the closed trades…", async () => (await d.ctx.lean.planRealizeFlat({ owner: holder, account: pos.record.portfolio }))!);
  return runPlan(d, "Withdrawing from the position…", async () => {
    const info = await d.ctx.conn.getAccountInfo(pos.record.portfolio, "confirmed");
    if (!info) throw new Error("The position's account was not found.");
    const cap = parsePortfolio(Buffer.from(info.data)).capital;
    if ((amount ?? cap) <= 0n) throw new Error("There is nothing to withdraw.");
    return planCustodyWithdraw(d.ctx, pos, { holder, destToken: dest, amount: amount ?? cap });
  });
}

/** Redeem = withdraw everything and burn the NFT, in ONE transaction (the order the program documents; the account must have no open trades). */
export async function redeemPositionFlow(d: AddonFlowDeps, pos: HeldPosition): Promise<{ signature: string }> {
  const holder = d.wallet.publicKey, dest = await d.ctx.lean.quoteTokenAccount(holder);
  return runPlan(d, "Redeeming your position NFT…", async () => {
    const info = await d.ctx.conn.getAccountInfo(pos.record.portfolio, "confirmed");
    if (!info) throw new Error("The position's account was not found.");
    const p = parsePortfolio(Buffer.from(info.data));
    if (p.legs.some((l) => l.sideName !== "flat" && l.rawBasis > 0n)) throw new Error("This position has open trades: they must be closed (or the position sold) before it can be redeemed.");
    const w = p.capital > 0n ? await planCustodyWithdraw(d.ctx, pos, { holder, destToken: dest, amount: p.capital }) : { instructions: [], signers: [], label: "" };
    const close = planCustodyClose(d.ctx, pos, holder);
    return { label: "redeem position NFT", signers: [], instructions: [...w.instructions, ...close.instructions] };
  });
}

export interface CreatedOffer { offer: string; price: bigint; gift: boolean; value: bigint; buyer: PublicKey; lastValidBlockHeight: number }
/** SELLER: refresh the open legs (the claim must be in capital before the snapshot), build the transaction, sign it (ONE prompt) and encode it for `to`. `price` in quote atoms; 0 = a gift. */
export async function createSaleOfferFlow(d: AddonFlowDeps, pos: HeldPosition, a: { to: PublicKey; price: bigint; slippageBps?: bigint }): Promise<CreatedOffer> {
  const { ctx, wallet } = d, seller = wallet.publicKey, program = custodyProgram(ctx);
  if (a.price < 0n) throw new Error("The price must not be negative.");
  if (a.to.equals(seller)) throw new Error("Choose another wallet: the buyer must differ from you.");
  d.onStatus?.("Preparing the offer…");
  const sn = await custody.snapshotPosition(ctx.conn, program, pos.rec);
  if (sn.legs.length) {
    const core = ctx.lean.deployment.programs.percolator, dex = ctx.lean.deployment.dex;
    await runPlan(d, "Updating the position's open trades…", async () => ({
      label: "refresh position legs", signers: [], instructions: sn.legs.map((l) => refreshLeg(core, { dex, market: l.market, portfolio: pos.record.portfolio })),
    }));
  }
  const info = await quoteInfo(ctx);
  const b = await buildSaleOffer(ctx.conn, program, { rec: pos.rec, seller, sellerTok: pos.holderTok, buyer: a.to, price: a.price, slippageBps: a.slippageBps, ...info });
  if (!wallet.signTransaction) throw new Error("This wallet cannot sign an offer without sending it: use another wallet to sell.");
  d.onStatus?.("Sign the offer…");
  const signed = await wallet.signTransaction(b.tx);
  return { offer: encodeSaleOffer(signed, b.lastValidBlockHeight), price: b.price, gift: b.gift, value: b.value, buyer: a.to, lastValidBlockHeight: b.lastValidBlockHeight };
}

/** BUYER: everything the offer says is checked against the chain. */
export async function inspectOffer(ctx: AddonsContext, text: string, buyer: PublicKey, o: { maxPrice?: bigint; slippageBps?: bigint } = {}): Promise<SaleOfferView> {
  const d = ctx.lean.deployment;
  return inspectSaleOffer(ctx.conn, custodyProgram(ctx), text, buyer, { percolator: d.programs.percolator, dex: d.dex, ...(await quoteInfo(ctx)), maxPrice: o.maxPrice, slippageBps: o.slippageBps });
}

/** BUYER: inspect, then co-sign (ONE prompt) and send. Nothing is signed while the inspection has problems. */
export async function acceptOfferFlow(d: AddonFlowDeps, text: string, o: { maxPrice?: bigint; slippageBps?: bigint } = {}): Promise<{ signature: string; view: SaleOfferView }> {
  const { ctx, wallet } = d, buyer = wallet.publicKey;
  d.onStatus?.("Checking the offer…");
  const view = await inspectOffer(ctx, text, buyer, o);
  if (!view.ok) throw new Error(`Not signing this offer: ${view.problems.join("; ")}`);
  const { tx, lastValidBlockHeight } = decodeSaleOffer(text);
  if (!wallet.signTransaction) throw new Error("This wallet cannot co-sign an offer without sending it: use another wallet to buy.");
  d.onStatus?.("Confirm the purchase…");
  const signed = await wallet.signTransaction(tx);
  if (!signed.verifySignatures()) throw new Error("The offer is missing a signature: ask the seller to create it again.");
  d.onStatus?.("Buying the position NFT…");
  try {
    const signature = await ctx.conn.sendRawTransaction(signed.serialize(), { skipPreflight: false, maxRetries: 3 });
    const r = await ctx.conn.confirmTransaction({ signature, blockhash: tx.recentBlockhash!, lastValidBlockHeight }, "confirmed");
    if (r.value.err) throw new Error(`transaction failed: ${JSON.stringify(r.value.err)}`);
    return { signature, view };
  } catch (e) {
    const code = errorCodeOf(e);
    if (code === null) throw e;
    throw new EngineRefusal(code, addonErrorName(code, failingProgramOf(e) ?? undefined, ctx.dep) ?? ctx.lean.explainError(e), "accept offer", e);
  }
}
