// @vitest-environment happy-dom
/**
 * A press on "deposit" goes through useSeat: where the page shows no account of this wallet, what a new one needs is read beside the look for an account.
 * Where the page shows the account, nothing of a new one is read before the look has answered.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, renderHook } from "@testing-library/react";
import { Keypair, TransactionInstruction } from "@solana/web3.js";
import { SWRConfig } from "swr";
import type { ReactNode } from "react";
import { fixtureLimits as TERMS } from "@/__tests__/engine/addons/limits-fixture";

const m = vi.hoisted(() => ({ wallet: null as any, lane: null as any, runPlan: vi.fn(), readSeatView: vi.fn(), readPool: vi.fn(), readSeat: vi.fn() }));
vi.mock("@/hooks/useWalletCompat", () => ({ useWalletCompat: () => m.wallet ?? { publicKey: null } }));
vi.mock("@/lib/engine/addons/context", async (o) => ({ ...(await o<object>()), runPlan: (...a: unknown[]) => m.runPlan(...a) }));
vi.mock("@/lib/engine/addons/seat/read", async (o) => ({ ...(await o<object>()), readPool: (...a: unknown[]) => m.readPool(...a), readSeatView: (...a: unknown[]) => m.readSeatView(...a), readSeat: (...a: unknown[]) => m.readSeat(...a) }));
vi.mock("@/lib/engine/addons/seat/servers", async (o) => ({ ...(await o<Record<string, unknown>>()), laneFor: () => m.lane }));
import { useSeat } from "@/hooks/lean/addons/useSeat";
import { deriveSeat } from "@/lib/engine/addons/seat/orders";

const U = 1_000_000n, k = () => Keypair.generate().publicKey;
const wrap = ({ children }: { children: ReactNode }) => <SWRConfig value={{ provider: () => new Map() }}>{children}</SWRConfig>;
const settle = () => act(async () => { await new Promise((r) => setTimeout(r, 30)); });

function mount(page: "none" | "unread" | "there") {
  const prog = k(), core = k(), dex = k(), owner = k(), cfg = k(), mkt = k(), portfolio = k(), dep = k();
  const pool = { program: prog, cfg, percolator: core, dex, market: mkt, lpPortfolio: k(), rcPda: k() }, [address] = deriveSeat(prog, cfg, owner);
  const seat = { wallet: owner, owner, asked: false, forced: false, askSlot: 0n, askTime: 0n, askQty: 0n, seq: 5n, keys: [] as any[], portfolio };
  const view = { address, seat, account: { equity: 5n * U, capital: 5n * U, lockedMargin: 0n, positions: [] }, slot: 100n, at: Date.now() };
  m.readPool.mockResolvedValue({ pool, cfg: {} });
  m.readSeatView.mockImplementation(async () => { if (page === "unread") throw new Error("429"); return page === "none" ? null : view; });
  // the press's own look for the account stays out until the test lets it answer
  let answer!: () => void;
  const look = new Promise<void>((r) => { answer = r; });
  m.readSeat.mockImplementation(async () => { await look; return { address, seat: page === "there" ? seat : null }; });
  m.lane = { state: () => ({ alive: 3, away: false, slot: 100n, prices: [], capUsd: null, minUsd: null }), subscribe: () => () => {}, open: () => () => {}, slot: () => 100n, send: vi.fn() };
  const deposit = vi.fn(async (a: any) => [new TransactionInstruction({ programId: dep, keys: [{ pubkey: a.portfolio, isSigner: false, isWritable: true }], data: Buffer.from(a.amount.toString()) })]);
  const conn = { getSlot: async () => 100, getBalance: vi.fn(async () => 0), getMinimumBalanceForRentExemption: async (n: number) => n * 10, getSignatureStatus: async () => ({ value: { slot: 100, confirmationStatus: "confirmed", err: null } }), getAccountInfo: async () => null, getAccountInfoAndContext: async () => ({ value: null, context: { slot: 100 } }) };
  const ctx = { conn, lean: { deployment: { programs: { percolator: core }, dex }, client: { deposit }, quoteTokenAccount: async () => k(), accountOf: () => view.account }, dep: { risk: { program: prog }, orderServers: [`ws://x-${mkt.toBase58()}`] } } as any;
  m.wallet = { publicKey: owner, signTransaction: async (t: any) => t };
  const h = renderHook(() => useSeat(ctx, { riskCfg: cfg, bySeat: true, limitsInput: TERMS, seat: page === "there" ? view : undefined, asset: "AAA" } as any, async () => {}), { wrapper: wrap });
  return { h, conn, deposit, answer };
}

describe("what a deposit press reads beside the look for an account", () => {
  let labels: string[] = [];
  afterEach(() => { cleanup(); vi.clearAllMocks(); });

  it.each([
    ["shows no account here", "none", 1, "open your account here"],
    ["has not read this wallet's account", "unread", 1, "open your account here"],
    ["shows the account", "there", 0, "deposit"],
  ] as const)("the page %s", async (_what, page, early, label) => {
    labels = [];
    m.runPlan.mockImplementation(async (_d: any, _l: any, p: any) => { labels.push((await p()).label); throw new Error("User rejected the request."); });
    const x = mount(page);
    await settle();
    let pressed!: Promise<boolean>;
    await act(async () => { pressed = x.h.result.current.enter(7n * U, false); });
    await settle();
    expect(m.readSeat).toHaveBeenCalledTimes(1);
    expect(x.deposit).toHaveBeenCalledTimes(early);
    expect(x.conn.getBalance).toHaveBeenCalledTimes(early);
    await act(async () => { x.answer(); await pressed; });
    expect(labels).toEqual([label]);
    expect(x.deposit).toHaveBeenCalledTimes(1);
  });
});
