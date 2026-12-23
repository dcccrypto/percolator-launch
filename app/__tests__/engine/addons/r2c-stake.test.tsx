// @vitest-environment happy-dom
/** B5/F-D: a stake carries a share-price floor from the pool's current state; F-E: every stake receipt of the wallet is shown, each with its own unstake actions. No validator. */
import { describe, it, expect, vi, afterEach } from "vitest";
import { render, screen, fireEvent, cleanup } from "@testing-library/react";
import { Keypair, PublicKey } from "@solana/web3.js";
import { getAssociatedTokenAddressSync } from "@solana/spl-token";
import { companions } from "@percolator/lean";

const hooks = vi.hoisted(() => ({ stake: null as unknown }));
vi.mock("@/hooks/useWalletCompat", () => ({ useWalletCompat: () => ({ publicKey: (globalThis as never as { __W: PublicKey }).__W }), useConnectionCompat: () => ({ connection: null }) }));
vi.mock("@/hooks/lean/addons/useStake", () => ({ useStake: () => hooks.stake }));

import { StakePanel } from "@/components/lean/addons/StakePanel";
import { planStake, planRequestUnstake, planUnstake, minSharesForStake, readStakeView, stakeMarket } from "@/lib/engine/addons/earn/stake";
import type { AddonsContext } from "@/lib/engine/addons/context";
import type { StakeView } from "@/lib/engine/addons/earn/stake";

afterEach(() => cleanup());
const S = companions.stake;
const k = () => Keypair.generate().publicKey;
const u64 = (b: Buffer, o: number, v: bigint) => b.writeBigUInt64LE(v, o);

function world(receipts: { shares: bigint; pend?: bigint }[], o: { totalShares?: bigint; buffer?: bigint } = {}) {
  const im = k(), core = k(), dex = k(), mint = k(), vault = k(), market = k(), cooldown = 0n, delay = 300n;
  const cfg = { im, percolator: core, v: { dex, mint, vault, tokenProgram: k() }, cooldown, delay } as never;
  const [pool] = S.stakePool(cfg, market);
  const pb = Buffer.alloc(168); pb.writeUInt32LE(0x50534e49, 0); pb[5] = 1; u64(pb, 16, o.totalShares ?? 1_000_000_000n);
  const mb = Buffer.alloc(464); mb.writeUInt32LE(0x50544b4d, 0); u64(mb, 400, o.buffer ?? 2_000_000_000n); // price: 2 USDC per share
  const owner = k();
  const rows = receipts.map((r) => { const b = Buffer.alloc(136); b.writeUInt32LE(0x52534e49, 0); u64(b, 8, r.shares); pool.toBuffer().copy(b, 16); owner.toBuffer().copy(b, 48); u64(b, 88, r.pend ?? 0n); return { pubkey: k(), account: { owner: im, lamports: 1, data: b } }; });
  const ctx = {
    conn: {
      getAccountInfo: async (x: PublicKey) => (x.equals(pool) ? { data: pb } : x.equals(market) ? { data: mb } : null),
      getProgramAccounts: async () => rows, getSlot: async () => 100, getMinimumBalanceForRentExemption: async () => 1,
    },
    lean: { deployment: { markets: { M: { symbol: "M", market, bufPool: pool, bufCooldownSlots: cooldown, bufWithdrawDelaySlots: delay } }, programs: { insuranceModule: im, percolator: core }, quoteMint: mint }, client: { vaultAccounts: async () => cfg.v } },
    dep: {},
  } as unknown as AddonsContext;
  return { ctx, owner, rows, mint, market, im };
}

describe("B5/F-D: stake share-price floor", () => {
  it("minSharesForStake = shares the pool's CURRENT state mints less 1%; the stake instruction carries it (not 0 / not unbounded)", async () => {
    const w = world([]);
    const m = stakeMarket(w.ctx, "M");
    expect(await minSharesForStake(w.ctx, m, 10_000_000n)).toBe(5_000_000n - 50_000n); // 10 USDC at 2 per share = 5 shares, minus 1%
    const plan = await planStake(w.ctx, { symbol: "M", owner: w.owner, amount: 10_000_000n });
    const ix = plan.instructions.at(-1)!;
    expect(ix.data.length).toBe(17);
    expect(ix.data.readBigUInt64LE(1)).toBe(10_000_000n);
    expect(ix.data.readBigUInt64LE(9)).toBe(4_950_000n);
  });
  it("a pool that cannot price a stake (wiped out) refuses it instead of sending it unbounded", async () => {
    const w = world([], { buffer: 0n });
    await expect(planStake(w.ctx, { symbol: "M", owner: w.owner, amount: 10_000_000n })).rejects.toThrow(/no value left/);
  });
});

describe("F-E: all stake receipts", () => {
  it("readStakeView lists every receipt (richest first), 'your stake' is their sum", async () => {
    const w = world([{ shares: 1_000_000n }, { shares: 3_000_000n }]);
    const v = await readStakeView(w.ctx, "M", w.owner);
    expect(v.user!.receipts.map((r) => r.shares)).toEqual([3_000_000n, 1_000_000n]);
    expect(v.user!.cash).toBe(8_000_000n); // 4 shares at 2
    expect(v.user!.shares).toBe(3_000_000n); // the richest, as before
  });
  it("a request-unstake names one receipt: that receipt is the one in the instruction (not the richest)", async () => {
    const w = world([{ shares: 1_000_000n }, { shares: 3_000_000n }]);
    const small = w.rows[0].pubkey;
    const plan = await planRequestUnstake(w.ctx, { symbol: "M", owner: w.owner, receipt: small });
    expect(plan.instructions[0].keys.some((x) => x.pubkey.equals(small))).toBe(true);
    expect(plan.instructions[0].keys.some((x) => x.pubkey.equals(w.rows[1].pubkey))).toBe(false);
    await expect(planRequestUnstake(w.ctx, { symbol: "M", owner: w.owner, receipt: k() })).rejects.toThrow(/not found/);
  });
  it("the panel shows each receipt with its own actions; the action carries that receipt", async () => {
    const w = world([{ shares: 1_000_000n }, { shares: 3_000_000n, pend: 1_000_000n }]);
    const view: StakeView = await readStakeView(w.ctx, "M", w.owner);
    const s = { views: [view], error: null, busy: null, status: null, actionError: null, stake: vi.fn(), requestUnstake: vi.fn(), unstake: vi.fn(), cancelUnstake: vi.fn(), refresh: vi.fn() };
    hooks.stake = s; (globalThis as never as { __W: PublicKey }).__W = w.owner;
    render(<StakePanel ctx={w.ctx} />);
    expect(screen.getByTestId("stake-receipts-M").querySelectorAll("li")).toHaveLength(2);
    // copy: a direct stake with a withdrawal wait is not presented as first-loss protected (the others take a loss that happens after a matured request is completed)
    const note = screen.getByTestId("stake-note-M").textContent!;
    expect(note).toMatch(/not protected/); expect(note).toMatch(/including before a loss/); expect(note).not.toMatch(/before anyone else/);
    fireEvent.click(screen.getByTestId("stake-receipt-request-M-1"));
    expect(s.requestUnstake).toHaveBeenCalledWith("M", view.user!.receipts[1].receipt);
    expect(screen.getByTestId("stake-receipt-request-M-0")).toBeDisabled(); // the richest receipt (index 0) has the queued request in this fixture
    fireEvent.click(screen.getByTestId("stake-receipt-cancel-M-0"));
    expect(s.cancelUnstake).toHaveBeenCalledWith("M", view.user!.receipts[0].receipt);
    fireEvent.click(screen.getByTestId("stake-receipt-unstake-M-0"));
    expect(s.unstake).toHaveBeenCalledWith("M", view.user!.receipts[0].receipt);
    void getAssociatedTokenAddressSync;
  });
});

describe("core rules: unstake minimum payout", () => {
  afterEach(() => vi.unstubAllEnvs());
  const minOf = async () => {
    const w = world([{ shares: 3_000_000n, pend: 1_000_000n }]);
    const ix = (await planUnstake(w.ctx, { symbol: "M", owner: w.owner })).instructions.at(-1)!;
    return ix.data.length === 17 ? ix.data.readBigUInt64LE(9) : null;
  };
  it("leg-v1 asks for no minimum", async () => { expect(await minOf()).toBeFalsy(); });
  it("portfolio-v1 asks for what the pool would pay now less 1%", async () => {
    vi.stubEnv("NEXT_PUBLIC_LEAN_CORE_RULES", "portfolio-v1");
    expect(await minOf()).toBe(1_980_000n); // 1 share at 2 USDC, minus 1%
  });
});
