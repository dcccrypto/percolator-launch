// @vitest-environment happy-dom
import { describe, it, expect, vi, afterEach } from "vitest";
import { act, cleanup, fireEvent, render, renderHook, screen, waitFor } from "@testing-library/react";
import { SWRConfig } from "swr";
import { Keypair } from "@solana/web3.js";

const S = vi.hoisted(() => ({ wallet: null as unknown, stored: null as unknown, seat: null as unknown, orders: [] as unknown[], unfinished: [] as unknown[], launched: [] as unknown[][], terms: null as unknown, slowPool: 0, stakes: [] as bigint[] }));
vi.mock("@/hooks/useWalletCompat", () => ({ useWalletCompat: () => ({ publicKey: S.wallet, signTransaction: async (x: unknown) => x, signAllTransactions: async (x: unknown) => x }) }));
vi.mock("@/lib/engine/addons/seat/keys", () => ({ browserKeys: () => ({ get: async () => S.stored, make: async () => S.stored, put: async () => {}, drop: async () => {} }) }));
vi.mock("@/lib/engine/addons/context", async (o) => ({ ...(await o() as object), runPlan: async (_d: unknown, _l: string, plan: () => Promise<unknown>) => ({ plan: await plan(), signature: "S" }) }));
vi.mock("@/lib/engine/addons/seat/read", async (o) => ({ ...(await o() as object), readPool: async () => (S.slowPool-- > 0 ? new Promise(() => {}) : { pool: { cfg: K.cfg, program: K.program, percolator: K.program, market: K.market } }), readSeat: async () => ({ address: K.at, seat: (S.seat as { seat: unknown }).seat }), readSeatView: async () => S.seat }));
vi.mock("@/lib/engine/addons/seat/servers", async (o) => ({ ...(await o() as object), laneFor: () => LANE }));
vi.mock("@/lib/engine/addons/seat/flow", async (o) => ({ ...(await o() as object), seatOrder: async (_d: unknown, _v: unknown, w: unknown) => { S.orders.push(w); return { kind: "refused", why: "x", text: "stand-in" }; } }));
vi.mock("@/hooks/lean/addons/useTokenLaunch", () => ({ useTokenLaunch: () => ({ offer: null, askAgain() {}, busy: false, stage: null, feed: null, status: null, error: null, paused: false, opened: null, reset() {}, unfinished: S.unfinished, launch: async (...a: unknown[]) => { S.launched.push(a); } }) }));
vi.mock("@/components/lean/addons/TokenPicker", () => ({ TokenPicker: () => <i />, MintChip: () => null, TokenFactsLine: () => null, TokenIcon: () => null }));
vi.mock("@/components/wallet/ConnectButton", () => ({ ConnectButton: () => null }));
const k = () => Keypair.generate().publicKey, U = 1_000_000n;
const K = { cfg: k(), program: k(), market: k(), at: k(), trader: k() };
const LANE = { state: () => ({ alive: 3, away: false, slot: 1000n, prices: [U, U, U], capUsd: null, minUsd: null }), subscribe: () => () => {}, open: () => () => {}, slot: () => 1000n };
import { useSeat } from "@/hooks/lean/addons/useSeat";
import { LaunchTokenPanel } from "@/components/lean/addons/LaunchTokenPanel";

afterEach(() => { cleanup(); });

describe("two tabs of one browser", () => {
  it("a tab that was open before the other one allowed trading can still close", async () => {
    S.wallet = k(); S.stored = null;
    S.seat = { address: K.at, slot: 5n, at: Date.now(), seat: { wallet: S.wallet, seq: 1n, asked: false, portfolio: k(), keys: [{ place: 0, key: K.trader, end: 1n << 40n }] }, account: { positions: [{ side: "long", size: 5n * U, notional: 5n * U }] } };
    const ctx = { dep: { risk: { program: K.program }, orderServers: ["ws://a", "ws://b", "ws://c"] }, conn: { getSlot: async () => 1000, getSignatureStatus: async () => ({ value: { slot: 1 } }) }, lean: {} } as never;
    const r = renderHook(() => useSeat(ctx, { riskCfg: K.cfg, bySeat: true, seat: undefined } as never, async () => {}), { wrapper: ({ children }) => <SWRConfig value={{ provider: () => new Map() }}>{children}</SWRConfig> });
    await waitFor(() => { expect(r.result.current.view).toBeTruthy(); expect(r.result.current.knows).toBe(true); });
    S.stored = { publicKey: K.trader, kept: true, sign: async () => new Uint8Array(64) }; // the other tab made it; both share IndexedDB
    for (let i = 0; i < 3; i++) await act(async () => { await r.result.current.close(U, 100); });
    expect(S.orders.length).toBeGreaterThan(0);
  });
});

describe("a press before the market's own accounts are read", () => {
  it("reads them and goes on; it does not ask a connected wallet to connect", async () => {
    S.wallet = k(); S.stored = { publicKey: K.trader, kept: true, sign: async () => new Uint8Array(64) }; S.orders.length = 0; S.slowPool = 1; // the page's own read hangs
    const seat = S.seat = { address: K.at, slot: 5n, at: Date.now(), seat: { wallet: S.wallet, seq: 1n, asked: false, portfolio: k(), keys: [{ place: 0, key: K.trader, end: 1n << 40n }] }, account: { positions: [{ side: "long", size: 5n * U, notional: 5n * U }] } };
    const ctx = { dep: { risk: { program: K.program }, orderServers: ["ws://a", "ws://b", "ws://c"] }, conn: { getSlot: async () => 1000, getSignatureStatus: async () => ({ value: { slot: 1 } }) }, lean: {} } as never, after = async () => {}, cfg = k();
    const r = renderHook(() => useSeat(ctx, { riskCfg: cfg, bySeat: true, seat } as never, after), { wrapper: ({ children }) => <SWRConfig value={{ provider: () => new Map() }}>{children}</SWRConfig> });
    await waitFor(() => { expect(r.result.current.view).toBeTruthy(); expect(r.result.current.knows).toBe(true); });
    await act(async () => { await r.result.current.close(U, 100); });
    expect(r.result.current.status?.text).toBe("stand-in"); expect(S.orders).toHaveLength(1);
  });
});

describe("finishing a launch after a reload", () => {
  it("opens with the spread and the money the creator chose, or says all of it", () => {
    S.wallet = k(); S.unfinished = [{ record: "R", market: "M", mint: "T", symbol: "PUMPY", unsure: false, chose: { spreadBps: 250n, lpAmount: 60n * U, bufAmount: 70n * U }, buffered: false }];
    render(<LaunchTokenPanel ctx={{} as never} usdcBalance={5_000n * U} />); const line = screen.getByTestId("launch-unfinished-R").textContent;
    fireEvent.click(screen.getByTestId("launch-finish"));
    expect(line).toMatch(/Finishing puts 60 USDC into your vault and 70 USDC into the insurance fund, with a spread of 2.5%/); expect(S.launched[0]![0]).toEqual({ spreadBps: 250n, lpAmount: 60n * U, bufAmount: 70n * U });
  });
});

import { readTokenLaunch } from "@/lib/engine/addons/token-launch/state";
import { companions } from "@percolator/lean";
vi.mock("@percolator/lean", async (o) => { const m = (await o()) as Record<string, any>; return { ...m, parseMarket: () => ({ status: 2, maxOi: 1n }), /** the wallet's stakes, as the chain has them */ discoverReceipts: async () => S.stakes.map((shares) => ({ data: { shares, pool: K.at } })), parseInsPool: () => ({ market: K.market }), companions: { ...m.companions, launcher: { ...m.companions.launcher, parseMarketRecord: () => ({ creator: S.wallet, oracleClass: m.companions.launcher.ORACLE_CLASS.feedRelay, market: K.market, adapterCfg: K.at }) } } }; });
describe("a market that ended after its price and loss buffer were set", () => {
  it.each([[[7n], true], [[], false], [[0n], false]])("says whether the creator's money is in it: the chain is asked for the stake (%s: %s)", async (stakes, has) => {
    S.wallet = k(); S.stakes = stakes; const relay = k(), launcher = k(), acc = (owner: unknown) => ({ owner, data: Buffer.alloc(400, 1) });
    const ctx = { dep: { launcher: { program: launcher, cfg: k() }, feedRelay: relay }, lean: { deployment: { programs: { insuranceModule: k() } } }, conn: { getAccountInfo: async () => acc(launcher), getMultipleAccountsInfo: async () => [acc(K.program), acc(relay)] } } as never;
    const st = await readTokenLaunch(ctx, S.wallet as never, k());
    expect(companions).toBeTruthy(); expect(st).toMatchObject({ stage: "closed", buffered: has });
  });
});
