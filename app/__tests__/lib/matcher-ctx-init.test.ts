// @vitest-environment node
/**
 * D2 (audit2/upstream U2): the matcher ctx is created as a fresh keypair and initialised in ONE transaction
 * with the ctx co-signing; the sequential wallet-only tag 83 path is gone.
 */
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { ComputeBudgetProgram, Keypair, PublicKey, SystemProgram, TransactionMessage } from "@solana/web3.js";
import { MATCHER_CONTEXT_LEN } from "@percolatorct/sdk";
import { buildMatcherCtxCreateAndInitIxs, MATCHER_CTX_INIT_CU } from "@/lib/matcher-ctx-init";
import { buildInitMatcherCtxArgs } from "@/lib/matcher-params";
import { deriveLaunchMarketParams } from "@/lib/market-params";

const pk = () => Keypair.generate().publicKey;
const ctxKp = Keypair.generate();
const owner = Keypair.generate();
const ixs = buildMatcherCtxCreateAndInitIxs({
  programId: pk(), matcherProgramId: pk(), market: pk(), lpOwner: owner.publicKey, lpPortfolio: pk(), ctxKp, delegate: pk(),
  ctxRentLamports: 1_000_000,
  setConfig: { portfolioId: 1n, expectedSequence: 0n, assetGenerationFrontier: 15n, enabled: 1, tradeFeeCapBps: 10_000, expirySlot: 2n ** 63n },
  initArgs: buildInitMatcherCtxArgs(10, deriveLaunchMarketParams({ initialMarginBps: 1_000, lpCollateral: 1_000_000_000n, initialPriceE6: 1_000_000n }).matcher),
});

describe("D2: matcher ctx created + initialised in one transaction, ctx co-signs", () => {
  it("[createAccount(ctx), SetMatcherConfig 68, InitMatcherCtx 83] in one list", () => {
    expect(ixs.length).toBe(3);
    expect(ixs[0]!.programId.equals(SystemProgram.programId)).toBe(true);
    expect(ixs[0]!.keys[1]!.pubkey.equals(ctxKp.publicKey)).toBe(true);
    expect(ixs[0]!.keys[1]!.isSigner).toBe(true);
    expect(ixs[0]!.data.length >= 52 && MATCHER_CONTEXT_LEN > 0).toBe(true);
    expect(ixs[1]!.data[0]).toBe(68);
    expect(ixs[2]!.data[0]).toBe(83);
  });

  it("tag 83 lists the ctx as a signer (the wrapper forwards it to the matcher CPI)", () => {
    const m = ixs[2]!.keys.find((k) => k.pubkey.equals(ctxKp.publicKey))!;
    expect(m.isSigner).toBe(true);
    expect(m.isWritable).toBe(true);
  });

  it("compiles to one tx whose message header makes ctx and owner signers, under the 1232-byte limit", () => {
    const msg = new TransactionMessage({
      payerKey: owner.publicKey,
      recentBlockhash: pk().toBase58(),
      instructions: [ComputeBudgetProgram.setComputeUnitLimit({ units: MATCHER_CTX_INIT_CU }), ComputeBudgetProgram.setComputeUnitPrice({ microLamports: 1 }), ...ixs],
    }).compileToLegacyMessage();
    const signers = msg.accountKeys.slice(0, msg.header.numRequiredSignatures).map((k) => k.toBase58());
    expect(signers).toEqual([owner.publicKey.toBase58(), ctxKp.publicKey.toBase58()]);
    expect(msg.serialize().length + 64 * 2 + 1).toBeLessThan(1232);
  });

  it("useCreateMarket's sequential path no longer sends the ctx create or tag 83 as separate wallet-only txs", () => {
    const src = readFileSync(join(__dirname, "../../hooks/useCreateMarket.ts"), "utf8");
    const start = src.indexOf("const createAndInitializeMatcher");
    const body = src.slice(start, src.indexOf("const existingLpPortfolios", start));
    expect(body).toContain("buildMatcherCtxCreateAndInitIxs");
    expect(body).toContain("signers: [matcherCtxKp]");
    expect(body).not.toContain("instructions: [createCtxIx]");
    expect(body).not.toContain("sendMatcherContextInitialization(");
  });
});
