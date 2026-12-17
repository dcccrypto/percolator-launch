/**
 * Selling / gifting a position NFT. One transaction = [custody Transfer (seller-signed, with a buyer guard), the buyer's payment].
 * The seller partially signs and hands the buyer a base64 OFFER; the buyer's app inspects it (never signs a transaction it has not
 * decoded instruction by instruction), co-signs and sends. A gift is the same path with price 0.
 *
 * An offer carries its blockhash, so it is only valid for roughly a minute (lastValidBlockHeight is checked and shown).
 */
import { readU64LE } from "../u64";
import { Keypair, PublicKey, SystemProgram, Transaction, ComputeBudgetProgram } from "@solana/web3.js";
import { ACCOUNT_SIZE, TOKEN_PROGRAM_ID } from "@solana/spl-token";
import type { EngineAccount } from "../../types";
import { EngineRefusal, errorCodeOf } from "../../send";
import { addonErrorName, failingProgramOf } from "../errors";
import type { AddonFlowDeps, AddonsContext } from "../context";
import { checkSaleTransfer, parseCustodyRec, parseTransferGuard, readPositionState, verifyPosition, type CustodyRec, type TransferGuard } from "../vendor/custody";
import { custodyProgram, planSaleInstructions, type PositionRef } from "./plans";
import { currentHolderToken } from "./reads";

export const OFFER_COMPUTE_UNITS = 400_000;
/** default room the seller leaves for margin drift (IM follows the mark) and the buyer accepts */
export const SELLER_IM_SLACK_PCT = 5n, BUYER_IM_SLACK_PCT = 10n;

interface OfferEnvelope { v: 1; tx: string; lastValidBlockHeight: number }
export const encodeOffer = (tx: Transaction, lastValidBlockHeight: number): string =>
  Buffer.from(JSON.stringify({ v: 1, tx: tx.serialize({ requireAllSignatures: false, verifySignatures: false }).toString("base64"), lastValidBlockHeight } satisfies OfferEnvelope)).toString("base64");
export function decodeOffer(text: string): { tx: Transaction; lastValidBlockHeight: number } {
  let env: OfferEnvelope;
  try { env = JSON.parse(Buffer.from(text.trim(), "base64").toString("utf8")); } catch { throw new Error("This is not a position offer."); }
  if (env?.v !== 1 || typeof env.tx !== "string" || typeof env.lastValidBlockHeight !== "number") throw new Error("This is not a position offer.");
  try { return { tx: Transaction.from(Buffer.from(env.tx, "base64")), lastValidBlockHeight: env.lastValidBlockHeight }; } catch { throw new Error("This is not a position offer."); }
}

/** Council lean-custody-r3 veto: Op 7's guard pins FREE capital only, so a seller can close a leg and withdraw the freed margin and a guard that was exact when signed still lands.
 *  Until the companion pins the exact sold state, the app neither creates nor accepts a sale of a portfolio with open legs. */
export const OPEN_POSITION_SALE_BLOCKED =
  "Selling an open position is not safe yet: the seller could take the margin back before the sale lands. Ask the seller to close the position first";

export interface Agreed { minCapital: bigint; maxTotalIm: bigint; maxLegs: number }
export const withImSlack = (s: { capital: bigint; totalIm: bigint; legCount: number }, pct: bigint): Agreed => ({
  minCapital: s.capital, maxTotalIm: s.totalIm + (s.totalIm * pct) / 100n, maxLegs: s.legCount,
});

/** SELLER: build, sign (ONE wallet prompt) and encode an offer for `to`. `price` in quote atoms (0 = gift). `guard` overrides the default (null = none; tests / advanced). */
export async function createSaleOfferFlow(d: AddonFlowDeps, pos: PositionRef, a: { to: PublicKey; price: bigint; guard?: TransferGuard | null }): Promise<{ offer: string; guard: TransferGuard | null; lastValidBlockHeight: number; destToken: PublicKey }> {
  const { ctx, wallet } = d, seller = wallet.publicKey;
  if (a.price < 0n) throw new Error("price must be >= 0");
  if (a.to.equals(seller)) throw new Error("choose another wallet: the buyer must differ from the seller");
  d.onStatus?.("Preparing the offer…");
  const program = custodyProgram(ctx), info = await ctx.lean.info();
  const state = await readPositionState(ctx.conn, program, pos.rec);
  if (state.legCount > 0) throw new Error("Selling an open position is not safe yet. Close the position first (this settles it), then make the offer.");
  // flat portfolio only: the guard pins the exact funds and allows no open trade
  const guard = a.guard === undefined ? ({ minCapital: state.capital, maxTotalIm: state.totalIm, maxLegs: 0 } satisfies TransferGuard) : a.guard;
  const destTok = Keypair.generate();
  const [rent, bh, buyerQ, sellerQ] = await Promise.all([
    ctx.conn.getMinimumBalanceForRentExemption(ACCOUNT_SIZE), ctx.conn.getLatestBlockhash("confirmed"), ctx.lean.quoteTokenAccount(a.to), ctx.lean.quoteTokenAccount(seller),
  ]);
  const tx = new Transaction({ feePayer: seller, blockhash: bh.blockhash, lastValidBlockHeight: bh.lastValidBlockHeight });
  tx.add(ComputeBudgetProgram.setComputeUnitLimit({ units: OFFER_COMPUTE_UNITS }),
    ...planSaleInstructions(ctx, pos, { seller, buyer: a.to, destTok: destTok.publicKey, guard, price: a.price, quoteMint: info.quoteMint, quoteDecimals: info.quoteDecimals, buyerQuoteTok: buyerQ, sellerQuoteTok: sellerQ, rentLamports: rent }));
  d.onStatus?.("Sign the offer…");
  const signed = await wallet.signTransaction!(tx);
  signed.partialSign(destTok);
  return { offer: encodeOffer(signed, bh.lastValidBlockHeight), guard, lastValidBlockHeight: bh.lastValidBlockHeight, destToken: destTok.publicKey };
}

export interface OfferView {
  /** nothing found that makes signing unsafe */
  ok: boolean;
  /** reasons NOT to sign (the app refuses to co-sign while any exist) */
  problems: string[];
  /** things that will make the chain refuse the sale, or that the buyer should know */
  warnings: string[];
  seller: PublicKey | null; buyer: PublicKey | null; rec: PublicKey | null; nftMint: PublicKey | null;
  price: bigint; guard: TransferGuard | null;
  /** the position as it is on chain right now */
  state: { capital: bigint; totalIm: bigint; legCount: number } | null; account: EngineAccount | null;
  blocksLeft: number | null;
}

const SYSTEM = SystemProgram.programId, CB = ComputeBudgetProgram.programId;

/** BUYER: decode an offer instruction by instruction and compare it to the chain. `agreed` = what the buyer is willing to pay for (default: today's state, + BUYER_IM_SLACK_PCT on margin). */
export async function inspectOffer(ctx: AddonsContext, offerText: string, buyer: PublicKey, o: { agreed?: Agreed; maxPrice?: bigint } = {}): Promise<OfferView> {
  const problems: string[] = [], warnings: string[] = [];
  const view: OfferView = { ok: false, problems, warnings, seller: null, buyer, rec: null, nftMint: null, price: 0n, guard: null, state: null, account: null, blocksLeft: null };
  let dec: ReturnType<typeof decodeOffer>;
  try { dec = decodeOffer(offerText); } catch (e) { problems.push((e as Error).message); return view; }
  const { tx } = dec, program = custodyProgram(ctx), info = await ctx.lean.info(), dep = ctx.lean.deployment;
  const seller = tx.feePayer ?? null; view.seller = seller;
  if (!seller) { problems.push("the offer has no sender"); return view; }
  if (seller.equals(buyer)) problems.push("this offer was made by your own wallet");
  const height = await ctx.conn.getBlockHeight("confirmed");
  view.blocksLeft = dec.lastValidBlockHeight - height;
  if (view.blocksLeft <= 0) problems.push("this offer has expired: ask the seller for a new one");
  else if (view.blocksLeft < 20) warnings.push("this offer is about to expire");

  let transfer: { rec: PublicKey; holderTok: PublicKey; portfolio: PublicKey; nftMint: PublicKey; destTok: PublicKey; guard: TransferGuard | null; data: Buffer } | null = null;
  let created: PublicKey | null = null, inited: PublicKey | null = null, payment = 0, pay: { src: PublicKey; dst: PublicKey; amount: bigint } | null = null;
  const buyerQ = await ctx.lean.quoteTokenAccount(buyer);
  for (const ix of tx.instructions) {
    const id = ix.programId, d = ix.data;
    if (id.equals(CB)) { if (d[0] !== 2 && d[0] !== 3) problems.push("unexpected compute setting in the offer"); continue; }
    if (id.equals(SYSTEM)) {
      if (d.readUInt32LE(0) === 0 && ix.keys.length === 2 && ix.keys[0].pubkey.equals(seller) && !created) {
        // createAccount: [u32 0][lamports u64][space u64][owner 32]
        if (d.length === 52 && readU64LE(d, 12) === BigInt(ACCOUNT_SIZE) && new PublicKey(d.subarray(20, 52)).equals(TOKEN_PROGRAM_ID)) { created = ix.keys[1].pubkey; continue; }
      }
      problems.push("the offer contains a system instruction that is not the NFT account setup"); continue;
    }
    if (id.equals(TOKEN_PROGRAM_ID)) {
      if (d[0] === 18 && ix.keys.length === 2 && d.length === 33 && !inited) { inited = ix.keys[0].pubkey; view.nftMint = ix.keys[1].pubkey; if (!new PublicKey(d.subarray(1, 33)).equals(buyer)) problems.push("the new NFT account would not belong to you"); continue; }
      if (d[0] === 12 && ix.keys.length === 4 && d.length === 10) {
        const [src, mint, dst, auth] = ix.keys.map((k) => k.pubkey);
        if (auth.equals(buyer)) {
          payment++;
          if (!src.equals(buyerQ)) problems.push("the payment would come from an account that is not your USDC account");
          if (!mint.equals(info.quoteMint) || d[9] !== info.quoteDecimals) problems.push("the payment is not in the deployment's USDC");
          pay = { src, dst, amount: readU64LE(d, 1) }; continue;
        }
      }
      problems.push("the offer contains a token instruction that is not the NFT account setup or one payment"); continue;
    }
    if (id.equals(program)) {
      if (d[0] === 7 && !transfer && ix.keys.length === 10) {
        const k = ix.keys.map((x) => x.pubkey);
        let g: TransferGuard | null = null;
        try { g = parseTransferGuard(d); } catch (e) { problems.push((e as Error).message); }
        if (!k[9].equals(buyer) || !ix.keys[9].isSigner) problems.push("the new owner of the NFT is not your wallet");
        if (!k[1].equals(seller) || !ix.keys[1].isSigner) problems.push("the NFT is not sent by the offer's sender");
        transfer = { rec: k[0], holderTok: k[2], portfolio: k[5], nftMint: k[6], destTok: k[7], guard: g, data: d };
        continue;
      }
      problems.push("the offer contains a position instruction that is not a transfer"); continue;
    }
    problems.push(`the offer contains an instruction from an unknown program (${id.toBase58().slice(0, 6)}…)`);
  }
  if (!transfer) { problems.push("the offer does not transfer a position NFT"); return view; }
  if (payment > 1) problems.push("the offer contains more than one payment");
  if (!created || !inited || !created.equals(transfer.destTok) || !inited.equals(transfer.destTok)) problems.push("the new NFT account in the offer does not match the transfer");
  if (view.nftMint && !view.nftMint.equals(transfer.nftMint)) problems.push("the new NFT account is for a different NFT");
  view.rec = transfer.rec; view.nftMint = transfer.nftMint; view.guard = transfer.guard;

  // the record on chain: must agree with what the seller put in the transfer, and be a genuine custody position of this deployment
  const ri = await ctx.conn.getAccountInfo(transfer.rec, "confirmed");
  let rec: CustodyRec | null = null;
  if (ri && ri.owner.equals(program)) { try { rec = parseCustodyRec(ri.data as Buffer); } catch { /* handled below */ } }
  if (!rec) { problems.push("this is not a position NFT of this deployment"); return view; }
  if (!rec.portfolio.equals(transfer.portfolio) || !rec.nftMint.equals(transfer.nftMint)) problems.push("the transfer names a different account than the position's record");
  const holder = await currentHolderToken(ctx, rec.nftMint);
  if (!holder || !holder.tok.equals(transfer.holderTok) || !holder.owner.equals(seller)) problems.push("the sender does not hold this NFT");
  const chainProblems = await verifyPosition(ctx.conn, program, transfer.rec, { percolator: dep.programs.percolator, dex: dep.dex, sellerTok: holder?.tok });
  problems.push(...chainProblems);

  // price
  if (pay) {
    view.price = pay.amount;
    const dst = await ctx.conn.getParsedAccountInfo(pay.dst, "confirmed");
    const di = (dst.value?.data as { parsed?: { info?: { owner?: string; mint?: string } } } | undefined)?.parsed?.info;
    if (di?.owner !== seller.toBase58() || di?.mint !== info.quoteMint.toBase58()) problems.push("the payment would not go to the seller's USDC account");
    const bal = await ctx.conn.getTokenAccountBalance(buyerQ, "confirmed").then((r) => BigInt(r.value.amount), () => 0n);
    if (bal < pay.amount) problems.push("you do not have enough USDC for this offer");
  }
  if (o.maxPrice !== undefined && view.price > o.maxPrice) problems.push("the price is higher than you agreed to");

  // the position the buyer is paying for, and the guard that pins it
  const state = await readPositionState(ctx.conn, program, transfer.rec);
  view.state = state; view.account = await ctx.lean.getAccount(rec.portfolio);
  const agreed = o.agreed ?? withImSlack(state, BUYER_IM_SLACK_PCT);
  problems.push(...checkSaleTransfer(transfer.data, agreed));
  if (state.legCount > 0 || (transfer.guard && transfer.guard.maxLegs > 0)) problems.push(OPEN_POSITION_SALE_BLOCKED);
  if (transfer.guard) {
    if (state.capital < transfer.guard.minCapital) warnings.push("the position no longer has the funds the offer guarantees: the sale will be refused");
    if (state.totalIm > transfer.guard.maxTotalIm) warnings.push("the position now uses more margin than the offer allows: the sale will be refused");
    if (state.legCount > transfer.guard.maxLegs) warnings.push("the position now has more open trades than the offer allows: the sale will be refused");
  }
  view.ok = problems.length === 0;
  return view;
}

/** BUYER: inspect, then co-sign (ONE wallet prompt) and send. Refuses (without signing) while the inspection has problems. */
export async function acceptOfferFlow(d: AddonFlowDeps, offerText: string, o: { agreed?: Agreed; maxPrice?: bigint } = {}): Promise<{ signature: string; view: OfferView }> {
  const { ctx, wallet } = d, buyer = wallet.publicKey;
  d.onStatus?.("Checking the offer…");
  const view = await inspectOffer(ctx, offerText, buyer, o);
  if (!view.ok) throw new Error(`Not signing this offer: ${view.problems.join("; ")}`);
  const { tx, lastValidBlockHeight } = decodeOffer(offerText);
  d.onStatus?.("Confirm the purchase…");
  const signed = await wallet.signTransaction!(tx);
  if (!signed.verifySignatures()) throw new Error("The offer is missing a signature (ask the seller to create it again).");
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
