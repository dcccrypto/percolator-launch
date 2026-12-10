// @vitest-environment node
/**
 * D1: the resolved-exit snapshot reports the registry domain (null when unreadable, no silent 0), and
 * "Finish now" leaves the Earn request out when it is null. Tag 76's [9]/[10] follow the domain (domain 3:
 * [9] = domain-3 ledger, [10] = domain-2 ledger).
 */
import { describe, expect, it, vi } from "vitest";
import { Keypair, PublicKey } from "@solana/web3.js";
import { MARKET_MODE_RESOLVED } from "@/lib/limits/constants";
import { resolveDevnetProgramIds } from "@/lib/program-ids";

const h = vi.hoisted(() => ({ domain: null as number | null }));
vi.mock("@/lib/limits/decode", async (orig) => ({
  ...(await orig<object>()),
  decodeResolvedMarket: () => ({ mode: MARKET_MODE_RESOLVED }),
  decodeMarketEngineView: () => null,
  decodeTerminalBacking: () => null,
  decodeLpVaultRegistryDomain: () => h.domain,
  decodeLpVaultRegistryBound: () => false,
}));
vi.mock("@/lib/limits/resolved-exit", async (orig) => ({
  ...(await orig<object>()),
  planResolvedExit: () => ({ phase: "sweep", steps: [], blockers: [] }),
}));

import { loadResolvedExitSnapshot } from "@/lib/limits/resolved-exit-load";
import { finishWithEarnRequest } from "@/lib/limits/resolved-finish";
import { buildRequestRedeemIx, requestRedeemQuoteAccounts } from "@/lib/limits/earn-ixs";

const k = () => Keypair.generate().publicKey;
const programId = new PublicKey(resolveDevnetProgramIds().wrapper);
const load = (registryOwnedByProgram: boolean) => {
  const connection = {
    getAccountInfo: vi.fn(async () => ({ data: Buffer.alloc(64), owner: registryOwnedByProgram ? programId : k(), lamports: 1, executable: false })),
    getSlot: vi.fn(async () => 100),
    getProgramAccounts: vi.fn(async () => []),
  } as unknown as import("@solana/web3.js").Connection;
  return loadResolvedExitSnapshot({ connection, programId, market: k(), collateralMint: k(), payer: k() });
};

describe("D1: resolved-exit domain", () => {
  it("unreadable registry: domain is null (not 0)", async () => {
    h.domain = null;
    expect((await load(false))?.domain).toBeNull();
    expect((await load(true))?.domain).toBeNull();
  });
  it("readable registry: the registry's domain", async () => {
    h.domain = 3;
    expect((await load(true))?.domain).toBe(3);
  });
  it("Finish now leaves out the Earn request when the domain is null", () => {
    expect(finishWithEarnRequest(5n, null)).toBe(false);
    expect(finishWithEarnRequest(5n, 0)).toBe(true);
    expect(finishWithEarnRequest(0n, 0)).toBe(false);
    expect(finishWithEarnRequest(undefined, 0)).toBe(false);
  });
  it("domain 3: [9] is the domain-3 ledger, [10] the domain-2 ledger", () => {
    const market = k();
    const ledger = (d: number) => {
      const b = Buffer.alloc(2);
      b.writeUInt16LE(d);
      return PublicKey.findProgramAddressSync([Buffer.from("lp_backing_ledger"), market.toBuffer(), b], programId)[0].toBase58();
    };
    const ix = buildRequestRedeemIx({
      programId, redeemer: k(), registry: k(), lpMint: k(), redeemerLpAta: k(), escrow: k(), redemption: k(), shares: 1n, minPayoutAtoms: 1n,
      quote: requestRedeemQuoteAccounts({ programId, market, domain: 3 }),
    });
    expect(ix.keys[9]!.pubkey.toBase58()).toBe(ledger(3));
    expect(ix.keys[10]!.pubkey.toBase58()).toBe(ledger(2));
  });
});
