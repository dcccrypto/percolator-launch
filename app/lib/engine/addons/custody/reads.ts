/**
 * Position NFT reads: which custody NFTs a wallet holds (few RPC calls), the position behind each (through the SAME portfolio
 * view the app already uses: LeanAdapter.getAccount), and the buyer-side check.
 */
import { PublicKey } from "@solana/web3.js";
import { TOKEN_PROGRAM_ID } from "@solana/spl-token";
import type { EngineAccount } from "../../types";
import type { AddonsContext } from "../context";
import { CUSTODY_REC_SIZE, parseCustodyRec, verifyPosition, type CustodyRec } from "../vendor/custody";
import { custodyProgram, type PositionRef } from "./plans";

const NFT_MINT_OFFSET = 104; // CustodyRec.nftMint (vendor/custody.ts parseCustodyRec)

export interface PositionNft extends PositionRef {
  nftMint: PublicKey;
  /** the trading account behind the NFT (owner = the custody PDA), through the app's normal account view */
  account: EngineAccount | null;
}

async function recordsForMints(ctx: AddonsContext, mints: PublicKey[]): Promise<{ rec: PublicKey; record: CustodyRec }[]> {
  const program = custodyProgram(ctx);
  const rows = mints.length <= 8
    ? (await Promise.all(mints.map((m) => ctx.conn.getProgramAccounts(program, { commitment: "confirmed", filters: [{ dataSize: CUSTODY_REC_SIZE }, { memcmp: { offset: NFT_MINT_OFFSET, bytes: m.toBase58() } }] })))).flat()
    : await ctx.conn.getProgramAccounts(program, { commitment: "confirmed", filters: [{ dataSize: CUSTODY_REC_SIZE }] });
  const want = new Set(mints.map((m) => m.toBase58()));
  const out: { rec: PublicKey; record: CustodyRec }[] = [];
  for (const r of rows) { try { const record = parseCustodyRec(r.account.data as Buffer); if (want.has(record.nftMint.toBase58())) out.push({ rec: r.pubkey, record }); } catch { /* not a record */ } }
  return out;
}

/** Position NFTs held by `owner`: 1 token-account scan + 1 record lookup per candidate mint (or one scan when there are many). */
export async function listHeldPositions(ctx: AddonsContext, owner: PublicKey): Promise<PositionNft[]> {
  const toks = await ctx.conn.getParsedTokenAccountsByOwner(owner, { programId: TOKEN_PROGRAM_ID }, "confirmed");
  const cand = new Map<string, PublicKey>(); // mint -> token account, only frozen amount-1 decimals-0 accounts (what custody makes)
  for (const t of toks.value) {
    const i = t.account.data.parsed?.info;
    if (i && i.tokenAmount?.amount === "1" && i.tokenAmount?.decimals === 0 && i.state === "frozen") cand.set(i.mint, t.pubkey);
  }
  if (!cand.size) return [];
  const recs = await recordsForMints(ctx, [...cand.keys()].map((m) => new PublicKey(m)));
  const dex = ctx.lean.deployment.dex;
  const out = await Promise.all(recs.filter((r) => r.record.dex.equals(dex)).map(async (r): Promise<PositionNft> => ({
    rec: r.rec, record: r.record, nftMint: r.record.nftMint, holderTok: cand.get(r.record.nftMint.toBase58())!,
    account: await ctx.lean.getAccount(r.record.portfolio),
  })));
  return out.sort((a, b) => a.rec.toBase58().localeCompare(b.rec.toBase58()));
}

/** Resolve what a buyer pasted: a record address, or an NFT mint address. null = neither. */
export async function resolveRecord(ctx: AddonsContext, address: PublicKey): Promise<{ rec: PublicKey; record: CustodyRec } | null> {
  const program = custodyProgram(ctx);
  const info = await ctx.conn.getAccountInfo(address, "confirmed");
  if (info?.owner.equals(program)) { try { return { rec: address, record: parseCustodyRec(info.data as Buffer) }; } catch { return null; } }
  return (await recordsForMints(ctx, [address]))[0] ?? null;
}

/** The token account that currently holds a position's NFT (the seller's), or null. */
export async function currentHolderToken(ctx: AddonsContext, nftMint: PublicKey): Promise<{ tok: PublicKey; owner: PublicKey } | null> {
  const big = await ctx.conn.getTokenLargestAccounts(nftMint, "confirmed");
  const top = big.value.find((v) => v.amount === "1");
  if (!top) return null;
  const info = await ctx.conn.getParsedAccountInfo(top.address, "confirmed");
  const owner = (info.value?.data as { parsed?: { info?: { owner?: string } } } | undefined)?.parsed?.info?.owner;
  return owner ? { tok: top.address, owner: new PublicKey(owner) } : null;
}

export interface BuyCheck { ok: boolean; problems: string[]; rec: PublicKey | null; seller: PublicKey | null; position: EngineAccount | null }

/** Buyer-side check BEFORE paying for a position NFT: the custody program's own `verifyPosition` against THIS deployment's Core and Dex. `ok` only when the problem list is empty. */
export async function checkBeforeBuy(ctx: AddonsContext, address: PublicKey): Promise<BuyCheck> {
  const found = await resolveRecord(ctx, address);
  if (!found) return { ok: false, problems: ["this is not a position NFT of this deployment"], rec: null, seller: null, position: null };
  const holder = await currentHolderToken(ctx, found.record.nftMint);
  const dep = ctx.lean.deployment;
  const problems = await verifyPosition(ctx.conn, custodyProgram(ctx), found.rec, { percolator: dep.programs.percolator, dex: dep.dex, sellerTok: holder?.tok });
  if (!holder) problems.push("nobody holds this NFT right now");
  return { ok: problems.length === 0, problems, rec: found.rec, seller: holder?.owner ?? null, position: await ctx.lean.getAccount(found.record.portfolio) };
}

export async function getPositionNft(ctx: AddonsContext, owner: PublicKey, rec: PublicKey): Promise<PositionNft | null> {
  return (await listHeldPositions(ctx, owner)).find((p) => p.rec.equals(rec)) ?? null;
}
