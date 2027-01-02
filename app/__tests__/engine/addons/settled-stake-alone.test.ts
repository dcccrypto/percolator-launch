// @vitest-environment node
/**
 * A way out of an opening stake that stands behind the payout of the fees that wait. `alone` leaves that payout out, because somebody else has just sent it.
 * The made-up world of settled-stake.test.ts has no launcher record, so the payout itself is given by a mock here; the rest is the real code.
 */
import { describe, expect, it, vi } from "vitest";
import { Keypair, PublicKey, SystemProgram, SYSVAR_CLOCK_PUBKEY, TransactionInstruction, type AccountInfo } from "@solana/web3.js";
import { DEX_SIZE, DexOff, INS_POOL_SIZE, MAGIC, MARKET_SIZE, MODULE_INS_RECEIPT_SIZE, MktOff, STATUS, deriveInsPool } from "@percolator/lean";
import { PROGRAM_LOADER } from "@/lib/engine/addons/views/programs-now";
import { planLockedAsk, planLockedTake, type OutPlan } from "@/lib/engine/addons/buffer";

// the payout in front: its instruction carries the byte 77, so that it can be found in a plan
vi.mock("@/lib/engine/addons/launcher/earnings", async (orig) => ({ ...(await orig<object>()), planPayoutFirst: async () => ({ label: "pay the waiting fees", signers: [], instructions: [new TransactionInstruction({ programId: Keypair.generate().publicKey, keys: [], data: Buffer.from([77]) })] }) }));

const U = 1_000_000n, key = () => Keypair.generate().publicKey;
const u64 = (b: Buffer, at: number, v: bigint) => b.writeBigUInt64LE(v, at), pk = (b: Buffer, at: number, k: PublicKey) => k.toBuffer().copy(b, at);
/** the programs of update 1 are on the chain: told by the length of the launcher's program account */
const UPDATED = { _rpcRequest: async () => ({ result: { value: { owner: PROGRAM_LOADER.toBase58(), space: 100_000 } } }) };

/** an opening stake in its lock, in an active market where 5 $ of fees wait */
function world() {
  const core = key(), dex = key(), ins = key(), owner = key(), market = key(), mint = key(), vault = key(), receipt = key(), [pool, bump] = deriveInsPool(ins, market, 0n, 150n, 1);
  const d = Buffer.alloc(DEX_SIZE), m = Buffer.alloc(MARKET_SIZE), p = Buffer.alloc(INS_POOL_SIZE), r = Buffer.alloc(MODULE_INS_RECEIPT_SIZE), clock = Buffer.alloc(40);
  for (const [b, v] of [[d, MAGIC.DEX], [m, MAGIC.MARKET], [p, MAGIC.INS_POOL], [r, MAGIC.INS_RECEIPT]] as const) b.writeUInt32LE(Number(v), 0);
  u64(clock, 0, 1_000n); pk(d, DexOff.quoteMint, mint); pk(d, DexOff.vaultPda, vault);
  m[MktOff.status] = STATUS.ACTIVE; u64(m, MktOff.marketId, 7n); pk(m, MktOff.dex, dex); pk(m, MktOff.bufferAuth, pool); u64(m, MktOff.buffer, 1_500n * U); u64(m, MktOff.rewardAccrued, 5n * U);
  p[4] = bump; p[5] = 1; u64(p, 16, 1_000n * U); pk(p, 24, core); pk(p, 56, dex); pk(p, 88, market); pk(p, 120, mint); u64(p, 152, 150n); u64(p, 160, 7n);
  // the receipt: shares, pool, owner, then the request: asked (1), shares, the slot it opens, the pool's number, the most it pays
  u64(r, 8, 100n * U); pk(r, 16, pool); pk(r, 48, owner); u64(r, 80, 1n); u64(r, 88, 100n * U); u64(r, 96, 500n); u64(r, 104, 1n); u64(r, 112, 100n * U);
  const all = new Map<string, AccountInfo<Buffer>>(([[dex, core, d], [market, core, m], [pool, ins, p], [receipt, ins, r], [SYSVAR_CLOCK_PUBKEY, SystemProgram.programId, clock]] as const)
    .map(([at, from, data]) => [at.toBase58(), { owner: from, data, lamports: 1_000_000, executable: false, rentEpoch: 0 }]));
  const get = async (keys: PublicKey[]) => keys.map((k) => all.get(k.toBase58()) ?? null);
  const conn = { ...UPDATED, rpcEndpoint: key().toBase58(), getMultipleAccountsInfo: get, getAccountInfo: async (k: PublicKey) => (await get([k]))[0],
    getProgramAccounts: async () => [{ pubkey: receipt, account: all.get(receipt.toBase58())! }] };
  const ctx = { conn, dep: { launcher: { program: key() }, openingStake: { program: key() }, risk: { program: key() } }, lean: { deployment: { programs: { percolator: core, insuranceModule: ins }, dex, quoteMint: mint }, client: { vaultAccounts: async () => ({ mint, vault }) } } };
  return { ctx: ctx as never, at: { receipt, owner } };
}

/** the instructions of a plan, the payout in front included */
const count = (p: OutPlan) => p.instructions.length + (p.first?.instructions.length ?? 0);
const paid = (p: OutPlan) => [...p.instructions, ...(p.first?.instructions ?? [])].some((i) => i.data[0] === 77);

describe("a way out, behind the payout of the fees that wait", () => {
  it.each([["an ask", planLockedAsk], ["a take", planLockedTake]] as const)("%s: alone leaves the payout out; without alone it is in front", async (_, plan) => {
    const w = world();
    const together = await plan(w.ctx, w.at, false), by = await plan(w.ctx, w.at, true);
    expect(paid(together)).toBe(true); expect(paid(by)).toBe(false); expect(count(by)).toBeLessThan(count(together)); expect(by.first).toBeUndefined();
  });
});
