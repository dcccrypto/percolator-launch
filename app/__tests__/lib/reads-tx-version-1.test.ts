import { describe, expect, it } from "vitest";
import { Keypair, PublicKey } from "@solana/web3.js";
import { entryFromChain } from "@/lib/entry-chain";
import { readCreationFromChain } from "@/lib/launch-recovery";
import { FAUCET_MINT_RAW, findRecentOnchainClaim } from "@/lib/sim-usdc-onchain-claim";
import { readClippedFill } from "@/lib/v22/clipped-fill";
import { readNeverPushed } from "@/lib/v22/creator-onchain";
import { readExecFill } from "@/lib/v22/exec-fill";

/** A node that holds one version-1 transaction: like a real one it gives it only to a read that asks for version 1 or higher. */
function node(tx: unknown = null) {
  const asked: (number | undefined)[] = [];
  const give = (cfg: { maxSupportedTransactionVersion?: number }) => {
    asked.push(cfg.maxSupportedTransactionVersion);
    if ((cfg.maxSupportedTransactionVersion ?? -1) < 1) throw new Error("failed to get transaction: Transaction version (1) is not supported by the requesting client");
    return tx;
  };
  const conn = {
    getSignaturesForAddress: async () => [{ signature: "s1", slot: 7, err: null, blockTime: Math.floor(Date.now() / 1000) }],
    getTransaction: async (_s: string, cfg: never) => give(cfg),
    getTransactions: async (s: string[], cfg: never) => s.map(() => give(cfg)),
    getParsedTransactions: async (s: string[], cfg: never) => s.map(() => give(cfg)),
  };
  return { conn: conn as never, asked };
}
const key = () => Keypair.generate().publicKey;
const noWait = async () => {};

describe("every read of a transaction takes version 1", () => {
  it("the entry price walk", async () => {
    const n = node();
    await entryFromChain(n.conn, key(), { market: key(), portfolio: key(), qNow: 1n, baseFeeBps: 0n });
    expect(n.asked).toEqual([1]);
  });
  it("the launch recovery", async () => {
    const n = node();
    await readCreationFromChain(n.conn, key().toBase58(), key().toBase58());
    expect(n.asked).toEqual([1]);
  });
  it("the faucet's look for an earlier claim finds the one made by a version-1 transaction", async () => {
    const ata = key(), authority = key();
    const now = Date.now();
    const n = node({
      transaction: { message: {
        accountKeys: [{ pubkey: authority }],
        instructions: [{ program: "spl-token", parsed: { type: "mintTo", info: { account: ata.toBase58(), amount: FAUCET_MINT_RAW } } }],
      } },
    });
    await expect(findRecentOnchainClaim(n.conn, ata, authority.toBase58(), now)).resolves.toEqual(expect.any(String));
    expect(n.asked).toEqual([1]);
  });
  it("the partial-fill and fill-price reads", async () => {
    const tx = { slot: 7, meta: { err: null, logMessages: [] } };
    const a = node(tx), b = node(tx);
    await readClippedFill(a.conn, "s1", key(), { market: key() }, noWait);
    await readExecFill(b.conn, "s1", key(), { market: key() }, noWait);
    expect(a.asked).toEqual([1]);
    expect(b.asked).toEqual([1]);
  });
  it("the never-priced check of a creator's market", async () => {
    const programId: PublicKey = key();
    const n = node();
    await readNeverPushed(n.conn, programId, key(), 7n, [{ signature: "s1", slot: 7, err: null }], 0);
    expect(n.asked).toEqual([1]);
  });
});
