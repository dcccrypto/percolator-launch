// @vitest-environment node
/**
 * D1 (audit2/upstream U1): tag 76 carries the exit-cap quote accounts, read-only, for every vault:
 * [8] market, [9] own backing ledger, [10] sibling ledger (registryDomain ^ 1). No [11]/[12].
 * Seeds are spelled out here (not through the app helper): ["lp_backing_ledger", market, domain u16 LE]
 * (v16_program.rs LP_BACKING_LEDGER_SEED :1066, derive_lp_backing_ledger :8954); same as percolator-sdk#806.
 */
import { describe, expect, it } from "vitest";
import { Keypair, PublicKey } from "@solana/web3.js";
import { resolveDevnetProgramIds } from "@/lib/program-ids";
import { buildRequestRedeemIx, requestRedeemQuoteAccounts } from "@/lib/limits/earn-ixs";

const pk = () => Keypair.generate().publicKey;
const programId = new PublicKey(resolveDevnetProgramIds().wrapper);
const market = pk();
const ledgerOf = (domain: number) => {
  const d = Buffer.alloc(2);
  d.writeUInt16LE(domain);
  return PublicKey.findProgramAddressSync([Buffer.from("lp_backing_ledger"), market.toBuffer(), d], programId)[0];
};

function build(domain: number) {
  return buildRequestRedeemIx({
    programId, redeemer: pk(), registry: pk(), lpMint: pk(), redeemerLpAta: pk(), escrow: pk(), redemption: pk(),
    shares: 5n, minPayoutAtoms: 4n,
    quote: requestRedeemQuoteAccounts({ programId, market, domain }),
  });
}

describe("D1: tag 76 exit-cap quote accounts", () => {
  for (const domain of [0, 1]) {
    it(`domain ${domain}: [8] market, [9] own ledger, [10] sibling ledger, all read-only, nothing after`, () => {
      const ix = build(domain);
      expect(ix.keys.length).toBe(11);
      expect(ix.keys.slice(8).map((k) => [k.pubkey.toBase58(), k.isSigner, k.isWritable])).toEqual([
        [market.toBase58(), false, false],
        [ledgerOf(domain).toBase58(), false, false],
        [ledgerOf(domain ^ 1).toBase58(), false, false],
      ]);
    });
  }

  it("the first 8 accounts and the 26-byte wire are unchanged", () => {
    const ix = build(0);
    expect(ix.keys.slice(0, 8).map((k) => [k.isSigner, k.isWritable])).toEqual([
      [true, true], [false, true], [false, false], [false, true], [false, true], [false, true], [false, false], [false, false],
    ]);
    expect(ix.data.length).toBe(26);
    expect(ix.data[0]).toBe(76);
  });
});
