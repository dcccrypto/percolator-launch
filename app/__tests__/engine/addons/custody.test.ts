// @vitest-environment node
// Pure / fixture tests for the position NFT custody add-on (run in CI, no validator).
import { describe, it, expect } from "vitest";
import { Keypair, PublicKey, SystemProgram } from "@solana/web3.js";
import { TOKEN_PROGRAM_ID } from "@solana/spl-token";
import type { AddonsContext } from "@/lib/engine/addons/context";
import { addonErrorName } from "@/lib/engine/addons/errors";
import { CUSTODY_REC_SIZE, deriveCustodyPda, parseTransferGuard, checkSaleTransfer, encodeTransfer, type CustodyRec } from "@/lib/engine/addons/vendor/custody";
import { freshMintAccounts, planClose, planMintAccounts, planOpen, planSaleInstructions, holderOf, type PositionRef } from "@/lib/engine/addons/custody/plans";
import { decodeOffer, inspectOffer } from "@/lib/engine/addons/custody/offers";
import { listHeldPositions } from "@/lib/engine/addons/custody/reads";

const k = () => Keypair.generate().publicKey;
const CORE = k(), DEX = k(), PROG = k();
const conn = { getMinimumBalanceForRentExemption: async (n: number) => n * 10 } as never;
const ctx = { conn, lean: { deployment: { programs: { percolator: CORE }, dex: DEX } }, dep: { custody: { program: PROG } } } as unknown as AddonsContext;
const rec = k(), pos: PositionRef = { rec, holderTok: k(), record: { percolator: CORE, dex: DEX, portfolio: k(), nftMint: k(), bump: 255, createdSlot: 1n } as CustodyRec };

describe("custody plans", () => {
  it("mint tx 1 creates the record, the trading account, the NFT mint and the holder's token account; the mint is owned by the custody PDA (mint + freeze authority)", async () => {
    const owner = k(), acc = freshMintAccounts(), p = await planMintAccounts(ctx, { owner, accounts: acc });
    expect(p.instructions).toHaveLength(6);
    expect(p.signers.map((s) => s.publicKey.toBase58()).sort()).toEqual([acc.rec, acc.portfolio, acc.nftMint, acc.tok].map((x) => x.publicKey.toBase58()).sort());
    const creates = p.instructions.filter((i) => i.programId.equals(SystemProgram.programId));
    expect(creates).toHaveLength(4);
    expect(p.instructions[0].data.readBigUInt64LE(12)).toBe(BigInt(CUSTODY_REC_SIZE)); // space of the record
    const pda = deriveCustodyPda(PROG, acc.rec.publicKey)[0];
    const initMint = p.instructions[3];
    expect(initMint.programId.equals(TOKEN_PROGRAM_ID)).toBe(true);
    expect(new PublicKey(initMint.data.subarray(2, 34)).equals(pda)).toBe(true); // mint authority
    expect(initMint.data[34]).toBe(1); expect(new PublicKey(initMint.data.subarray(35, 67)).equals(pda)).toBe(true); // freeze authority
  });
  it("mint tx 2 is custody Open with the opener signing and the config PDA as the 10th account", () => {
    const owner = k(), acc = freshMintAccounts(), p = planOpen(ctx, { owner, accounts: acc });
    expect(p.instructions).toHaveLength(1);
    const ix = p.instructions[0];
    expect(ix.programId.equals(PROG)).toBe(true); expect(ix.data[0]).toBe(0); expect(ix.keys).toHaveLength(10);
    expect(ix.keys[1].pubkey.equals(owner) && ix.keys[1].isSigner).toBe(true);
    expect(ix.keys[3].isSigner).toBe(false); // the custody PDA never signs at the top level
  });
  it("sale = fresh buyer token account + init + custody Transfer (op 7) with the guard and the buyer as destination owner who signs + one checked payment", () => {
    const seller = k(), buyer = k(), dest = k(), mintQ = k(), guard = { minCapital: 100n, maxTotalIm: 20n, maxLegs: 1 };
    const ixs = planSaleInstructions(ctx, pos, { seller, buyer, destTok: dest, guard, price: 30n, quoteMint: mintQ, quoteDecimals: 6, buyerQuoteTok: k(), sellerQuoteTok: k(), rentLamports: 5 });
    expect(ixs.map((i) => i.programId.toBase58())).toEqual([SystemProgram.programId, TOKEN_PROGRAM_ID, PROG, TOKEN_PROGRAM_ID].map((x) => x.toBase58()));
    const t = ixs[2];
    expect(t.data[0]).toBe(7); expect(t.data.length).toBe(18);
    expect(parseTransferGuard(t.data)).toEqual(guard);
    expect(t.keys[1].pubkey.equals(seller) && t.keys[1].isSigner).toBe(true);
    expect(t.keys[9].pubkey.equals(buyer) && t.keys[9].isSigner).toBe(true);
    expect(new PublicKey(ixs[1].data.subarray(1, 33)).equals(buyer)).toBe(true);
    expect(ixs[3].data[0]).toBe(12); expect(ixs[3].data.readBigUInt64LE(1)).toBe(30n);
    // a gift has no payment instruction
    expect(planSaleInstructions(ctx, pos, { seller, buyer, destTok: dest, guard, price: 0n, quoteMint: mintQ, quoteDecimals: 6, rentLamports: 5 })).toHaveLength(3);
    // a priced sale refuses to be built without both quote accounts
    expect(() => planSaleInstructions(ctx, pos, { seller, buyer, destTok: dest, guard, price: 1n, quoteMint: mintQ, quoteDecimals: 6, rentLamports: 5 })).toThrow();
  });
  it("offers: a string that is not an offer is refused with a plain message; guards weaker than agreed are named", async () => {
    expect(() => decodeOffer("hello")).toThrow(/not a position offer/);
    const v = await inspectOffer(ctx, "hello", k());
    expect(v.ok).toBe(false); expect(v.problems[0]).toMatch(/not a position offer/);
    expect(checkSaleTransfer(Buffer.from([7]), { minCapital: 1n, maxTotalIm: 1n, maxLegs: 0 })[0]).toMatch(/no guard/);
    expect(checkSaleTransfer(encodeTransfer({ minCapital: 5n, maxTotalIm: 9n, maxLegs: 2 }), { minCapital: 10n, maxTotalIm: 9n, maxLegs: 1 })).toHaveLength(2);
  });
  it("close = custody Close (op 5); the holder slot carries the signer and the record is writable", () => {
    const holder = k(), p = planClose(ctx, pos, { holder }), ix = p.instructions[0];
    expect(ix.data[0]).toBe(5); expect(ix.keys[0].isWritable).toBe(true); expect(holderOf(ctx, pos, holder).custodyPda.equals(deriveCustodyPda(PROG, rec)[0])).toBe(true);
  });
  it("custody refusals are named by their own table, not Core's", () => {
    expect(addonErrorName(982)).toBe("custody.notHolder (982)");
    expect(addonErrorName(986)).toBe("custody.badTokenAcct (986)");
  });
});

describe("listHeldPositions", () => {
  it("only frozen amount-1 decimals-0 token accounts whose mint has a custody record of this Dex count; a plain USDC account never does", async () => {
    const nft = k(), tok = k(), usdcMint = k(), usdcTok = k(), portfolio = k();
    const recBytes = Buffer.alloc(CUSTODY_REC_SIZE);
    recBytes.writeUInt32LE(0x53554350, 0); recBytes.writeUInt8(250, 4);
    CORE.toBuffer().copy(recBytes, 8); DEX.toBuffer().copy(recBytes, 40); portfolio.toBuffer().copy(recBytes, 72); nft.toBuffer().copy(recBytes, 104);
    const calls: string[] = [];
    const fake = {
      getParsedTokenAccountsByOwner: async () => ({ value: [
        { pubkey: tok, account: { data: { parsed: { info: { mint: nft.toBase58(), state: "frozen", tokenAmount: { amount: "1", decimals: 0 } } } } } },
        { pubkey: usdcTok, account: { data: { parsed: { info: { mint: usdcMint.toBase58(), state: "initialized", tokenAmount: { amount: "5000000", decimals: 6 } } } } } },
      ] }),
      getProgramAccounts: async (_p: PublicKey, o: { filters: { memcmp?: { bytes: string } }[] }) => { calls.push(o.filters[1]?.memcmp?.bytes ?? "all"); return [{ pubkey: rec, account: { data: recBytes } }]; },
    };
    const c = { ...ctx, conn: fake, lean: { ...ctx.lean, getAccount: async () => null } } as unknown as AddonsContext;
    const out = await listHeldPositions(c, k());
    expect(out).toHaveLength(1);
    expect(out[0].holderTok.equals(tok) && out[0].rec.equals(rec) && out[0].nftMint.equals(nft)).toBe(true);
    expect(calls).toEqual([nft.toBase58()]); // one record lookup, only for the NFT-shaped account
  });
});
