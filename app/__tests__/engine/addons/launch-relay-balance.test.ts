// @vitest-environment node
/** The price step of a launch sends the relay what its rent still needs: reckoned from the balance that a node states, so one below nothing is refused. */
import { Keypair } from "@solana/web3.js";
import { beforeEach, describe, expect, it } from "vitest";
import { planPrice } from "@/lib/engine/addons/token-launch/plans";
import { resetRentCache } from "@/lib/engine/rent";

const k = () => Keypair.generate().publicKey;

describe("planPrice", () => {
  beforeEach(() => resetRentCache());
  it("a balance below nothing for the relay is refused", async () => {
    const ctx = { conn: { getMinimumBalanceForRentExemption: async () => 1_000_000, getAccountInfo: async () => ({ lamports: -5_000_000_000 }) } } as never;
    const env = { feedRelay: k(), percolator: k(), relayRoot: k(), registrar: k(), pushSet: k(), pushFeed: k(), insuranceModule: k() } as never;
    await expect(planPrice(ctx, env, { creator: k(), relay: Keypair.generate(), market: k(), feed: k() })).rejects.toThrow(/ask another node/);
  });
});
