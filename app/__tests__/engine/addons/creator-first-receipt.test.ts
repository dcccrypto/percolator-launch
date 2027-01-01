// @vitest-environment node
/** The stake box says the receipt's rent comes back with a withdrawal of all of a stake: the plan of that withdrawal closes the receipt, a part of it does not. */
import { describe, expect, it, vi } from "vitest";
import { Keypair, SystemProgram, TransactionInstruction } from "@solana/web3.js";
import { planBufferTake } from "@/lib/engine/addons/buffer";

const h = vi.hoisted(() => ({ asked: 0n }));
const key = () => Keypair.generate().publicKey, CLOSE = key();
vi.mock("@/lib/engine/addons/launcher/earnings", async (orig) => ({ ...(await orig<object>()), waitingIn: async () => null }));
vi.mock("@percolator/lean", async (orig) => ({ ...(await orig<object>()),
  readStake: async () => ({ stake: { pool: { address: key(), market: key(), marketId: 1n }, receipt: { shares: 5n }, request: { shares: h.asked } } }),
  quotePayout: () => ({ payout: 10n, shares: h.asked, worth: 10n }),
  poolWithdrawIxs: async () => [],
  insCloseReceipt: () => new TransactionInstruction({ programId: CLOSE, keys: [], data: Buffer.alloc(0) }),
}));

const ctx = { lean: { deployment: { programs: { percolator: key(), insuranceModule: key() }, dex: key() }, client: { vaultAccounts: async () => ({ mint: SystemProgram.programId, vault: key() }) } } } as never;
const closes = async (asked: bigint) => { h.asked = asked; const plan = await planBufferTake(ctx, { receipt: key(), owner: key() }, true); return plan.instructions.some((i) => i.programId.equals(CLOSE)); };

describe("the receipt of a stake", () => {
  it("is closed by the withdrawal of all of it", async () => { expect(await closes(5n)).toBe(true); });
  it("stays where a part stays in", async () => { expect(await closes(3n)).toBe(false); });
});
