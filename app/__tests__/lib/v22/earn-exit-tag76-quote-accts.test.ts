// @vitest-environment node
/**
 * D1: the quote-first exit path's tag 76 (request and pair modes of earn-exit-run) carries the exit-cap quote
 * accounts [8] market, [9] own ledger, [10] sibling ledger (registryDomain ^ 1), read-only: 11 keys.
 * Seeds spelled out: ["lp_backing_ledger", market, u16 LE domain] (v16_program.rs:1066 / :8954); SDK#806 @ 2ee8fa6e.
 */
import { describe, it, expect, vi } from "vitest";
import { Keypair, PublicKey, type TransactionInstruction } from "@solana/web3.js";
import { resolveDevnetProgramIds } from "@/lib/program-ids";
import { parseFailure } from "@/lib/limits/user-message";
import { quoteExit, sendExit, type ExitRunDeps, type ExitRunInput, type SimResult } from "@/lib/v22/earn-exit-run";

const k = () => Keypair.generate().publicKey;
const programId = new PublicKey(resolveDevnetProgramIds().wrapper);
const market = k();
const ledgerOf = (d: number) => {
  const b = Buffer.alloc(2);
  b.writeUInt16LE(d);
  return PublicKey.findProgramAddressSync([Buffer.from("lp_backing_ledger"), market.toBuffer(), b], programId)[0].toBase58();
};
const ok: SimResult = { err: null, logs: [], destAfter: 1_000_000n };
const mkInput = (mode: ExitRunInput["mode"], registryDomain: number): ExitRunInput => ({
  mode,
  estimateAtoms: 1_000_000n,
  ctx: { market: { programId, market, registryDomain }, redeemer: k(), redeemerLpAta: k(), redeemerDest: k(), vaultToken: k(), sourceDomain: registryDomain, shares: 1_000n },
});
function mkDeps(sent: TransactionInstruction[][]): ExitRunDeps {
  return {
    readStale: async () => [],
    readDestBalance: async () => 0n,
    simulate: vi.fn(async (ixs: TransactionInstruction[]) => {
      sent.push(ixs);
      return ok;
    }),
    send: vi.fn(async (ixs: TransactionInstruction[]) => {
      sent.push(ixs);
      return "SIG";
    }),
    parse: parseFailure,
    sleep: async () => {},
  };
}
const tag76 = (all: TransactionInstruction[][]) => all.flat().find((i) => i.data[0] === 76)!;

describe("D1: quote-first exit tag 76 carries [8..10]", () => {
  for (const mode of ["request", "pair"] as const) {
    for (const domain of [0, 1]) {
      it(`${mode}, domain ${domain}: 11 keys, [8] market, [9] own ledger, [10] sibling ledger, read-only`, async () => {
        const seen: TransactionInstruction[][] = [];
        const input = mkInput(mode, domain);
        const d = mkDeps(seen);
        const q = await quoteExit(input, d);
        if (q.status !== "quoted") throw new Error(`quote: ${q.status}`);
        await sendExit(input, q.quote, d);
        const ix = tag76(seen);
        expect(ix.keys.length).toBe(11);
        expect(ix.keys.slice(8).map((x) => [x.pubkey.toBase58(), x.isSigner, x.isWritable])).toEqual([
          [market.toBase58(), false, false],
          [ledgerOf(domain), false, false],
          [ledgerOf(domain ^ 1), false, false],
        ]);
      });
    }
  }
});
