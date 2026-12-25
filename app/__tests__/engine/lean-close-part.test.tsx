// @vitest-environment happy-dom
/** The 25 % / 50 % close buttons: each press takes that part of what is held at the press, and none can be pressed on a position the page has not read again since the last one. */
import { __forgetTypedForTest, UNCLEAR_MS } from "@/hooks/lean/useTypedAmount";
import { describe, it, expect, vi, afterEach, beforeEach } from "vitest";
import { act, render, screen, cleanup, fireEvent } from "@testing-library/react";
import { Keypair, PublicKey } from "@solana/web3.js";
import { SWRConfig } from "swr";
import { tradingStateOf, RX_DEPOSIT } from "@/lib/engine/addons/views/enable";
import { fundingView, PREM_ZERO } from "@/lib/engine/addons/views/funding";
import type { RelayCfg } from "@/lib/engine/addons/views/types";
import { fixtureLimits } from "./addons/limits-fixture";

const U = 1_000_000n, addr = new PublicKey("11111111111111111111111111111112");
const h = vi.hoisted(() => ({ sent: [] as { buys: boolean; qty: bigint; reduceOnly?: boolean }[], chain: 0n, slow: false, unclear: false, declined: false, me: null as unknown, read: (() => []) as () => unknown[] }));
h.me = Keypair.generate().publicKey;
const at = (signed: bigint) => ({ ...fixtureLimits, taker: { signed, recSigned: signed } });
const relay = { mode: 1, version: 3, fundCarry: 0n, carrySign: 0, halt: 0, multBps: 10_000n, minFundDt: 0n, cumFundE6: 0n, crankCount: 0n, lastPushSlot: 0n } as unknown as RelayCfg;
const fm = { markPrice: 100n * U, lastOracleSlot: 1000n, maxMoveBps: 5n, fundingCfg: (100n << 16n) | (100n << 32n), oiLong: 0n, oiShort: 0n, rawBasisLong: 0n, rawBasisShort: 0n, maxStaleness: 600n, premiumRaw: PREM_ZERO };
h.read = () => [{
  address: addr, label: "SOL", asset: "SOL", markPrice: 100n * U, funding: fundingView(relay, fm, 1040n), relayCfg: null, limits: null, limitsInput: at(h.chain), riskCfg: PublicKey.default, nowSlot: 1040n,
  position: h.chain === 0n ? null : { side: h.chain > 0n ? "long" : "short", notional: (h.chain < 0n ? -h.chain : h.chain) * 100n }, creator: h.me, margins: { imBps: 1000n, mmBps: 500n, tradeFeeBps: 10n }, trading: tradingStateOf({ cfg: { rxLong: Keypair.generate().publicKey, rxShort: Keypair.generate().publicKey, lpAuth: h.me }, lpEquity: 5000n * U, rx: { long: RX_DEPOSIT, short: RX_DEPOSIT } } as never),
}];

vi.mock("@/components/lean/app/trade/LeanChart", () => ({ LeanChart: () => null }));
vi.mock("@/hooks/lean/useIndexStats", async (orig) => ({ ...(await orig<object>()), useIndexStats: () => ({ forMarket: () => null, volumeOf: () => null }) }));
vi.mock("next/navigation", () => ({ useParams: () => ({}), useRouter: () => ({ push: () => {} }), usePathname: () => "/trade" }));
vi.mock("@/hooks/useWalletCompat", () => { const w = { signTransaction: async (t: unknown) => t }; return { useWalletCompat: () => Object.assign(w, { publicKey: h.me, connected: true }), useConnectionCompat: () => ({ connection: null }) }; });
// the list read: after the first press it takes long (a busy RPC reading every market), so the page keeps showing the position of the last read
vi.mock("@/lib/engine/addons/views/read", async (orig) => ({ ...(await orig<object>()), readMarketItems: () => (h.slow ? new Promise(() => {}) : Promise.resolve(h.read())), visibleItems: (x: unknown[]) => x }));
vi.mock("@/lib/engine/addons/views/rc", async (orig) => {
  const real = await orig<typeof import("@/lib/engine/addons/views/rc")>();
  return { ...real, rcTradeFlow: (d: never, a: never) => real.rcTradeFlow(d, a, {
    read: (async () => ({ marketAddress: addr, input: at(h.chain) })) as never,
    plan: (async (_: unknown, p: { buys: boolean; qty: bigint; reduceOnly?: boolean }) => { h.sent.push({ buys: p.buys, qty: p.qty, reduceOnly: p.reduceOnly }); return { label: "order", instructions: [], signers: [] }; }) as never,
  }) };
});
// the send: the program applies the reduce-only order (cut to what is left); `unclear` = it lands but the confirmation times out
vi.mock("@/lib/engine/addons/context", async (orig) => ({ ...(await orig<object>()), runPlan: async (_d: unknown, _l: string, plan: () => Promise<unknown>) => {
  await plan(); if (h.declined) throw new Error("User rejected the request."); const o = h.sent.at(-1)!, left = h.chain < 0n ? -h.chain : h.chain, cut = o.qty < left ? o.qty : left;
  h.chain += o.buys ? cut : -cut;
  if (h.unclear) throw new Error("Confirmation timeout (30s) — tx may still land. Check explorer: sig");
  return { signature: "sig" };
} }));
vi.mock("@/components/lean/app/LeanAppProvider", async () => {
  const React = await vi.importActual<typeof import("react")>("react");
  const U = 1_000_000n, { useMarketLimits } = await vi.importActual<typeof import("@/hooks/lean/addons/useMarketLimits")>("@/hooks/lean/addons/useMarketLimits");
  const ctx = { conn: {}, dep: {}, lean: { deployment: { programs: {} }, accountHint: () => null, findAccount: async () => ({ address: addr }), isTransientError: () => false, explainError: () => "x" } } as never;
  const Ctx = React.createContext<unknown>(null);
  return {
    TestProvider: ({ children }: { children: React.ReactNode }) => { const m = useMarketLimits(ctx, h.me as PublicKey); return React.createElement(Ctx.Provider, { value: { ...m, loaded: true, addonsError: null } }, children); },
    useLeanApp: () => ({ adapter: {}, info: { quoteDecimals: 6 }, error: null, connection: {}, addons: { loaded: true, caps: {}, ctx, error: null } }),
    useLeanMarkets: () => React.useContext(Ctx),
    useLeanAccount: () => ({ actions: { busy: null, status: null, error: null, deposit: async () => {}, withdraw: async () => {} }, wallet: h.me, quoteDecimals: 6, tokenBalance: 5000n * U, refresh: async () => {},
      account: { equity: 500n * U, capital: 500n * U, lockedMargin: 0n, totalInitialMargin: 0n, totalMaintenanceMargin: 0n, positions: [], healthState: null } }),
    useLeanAppFaucet: () => ({ enabled: false, busy: false, msg: null, claim: async () => {} }),
  };
});
vi.mock("@/components/lean/app/shared", async (orig) => { const Stub = (id: string) => () => <div data-testid={id} />; return { ...(await orig<object>()), HistoryTable: Stub("a"), LiquidationsTable: Stub("b"), PositionsTable: Stub("c") }; });
import LeanTrade from "@/components/lean/app/pages/LeanTrade";
import * as P from "@/components/lean/app/LeanAppProvider";
const TestProvider = (P as unknown as { TestProvider: React.FC<{ children: React.ReactNode }> }).TestProvider;

beforeEach(() => { h.chain = 10n * U; h.sent = []; h.slow = false; h.unclear = false; h.declined = false; });
afterEach(() => { vi.useRealTimers(); cleanup(); __forgetTypedForTest(); });
const settled = () => act(async () => { await new Promise((r) => setTimeout(r, 60)); });
const btn = (id: string) => screen.queryByTestId(id) as HTMLButtonElement;
const open = async () => { render(<SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}><TestProvider><LeanTrade market={addr.toBase58()} /></TestProvider></SWRConfig>); await settled(); };

const press = async (p: 25 | 50) => { fireEvent.click(btn(`lean-close-${p}`)); await settled(); };
const off = () => [btn("lean-close-25").disabled, btn("lean-close-50").disabled, btn("lean-close-position").disabled];
const sold = () => h.sent.map((o) => { expect([o.buys, o.reduceOnly]).toEqual([false, true]); return Number(o.qty) / 1e6; });

describe("long 10, 50 % pressed twice", () => {
  it("it went through, the page has not read the position again: the second press sends nothing; closing everything stays possible", async () => {
    await open(); h.slow = true; await press(50); expect(screen.getByTestId("lean-trade-status").textContent).toContain("Closed 50 % of the position"); expect(off()).toEqual([true, true, false]); await press(50); expect(sold()).toEqual([5]);
  });
  it("once the page shows 5, half of that goes", async () => { await open(); await press(50); expect(off()).toEqual([false, false, false]); await press(50); expect(sold()).toEqual([5, 2.5]); expect(h.chain).toBe(2_500_000n); });
  it("it may still land: off until it cannot any more, then half of what is really left", async () => {
    await open(); h.slow = true; h.unclear = true; vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    fireEvent.click(btn("lean-close-50")); await act(async () => { await vi.advanceTimersByTimeAsync(60); }); h.unclear = false;
    await act(async () => { await vi.advanceTimersByTimeAsync(UNCLEAR_MS - 200); }); expect(off()).toEqual([true, true, false]);
    await act(async () => { await vi.advanceTimersByTimeAsync(400); }); expect(off()).toEqual([false, false, false]);
    // the page still shows 10: the first press says the position is another one, the next takes half of what is left
    fireEvent.click(btn("lean-close-50")); await act(async () => { await vi.advanceTimersByTimeAsync(60); }); expect(sold()).toEqual([5]); expect(screen.getByTestId("lean-trade-status").textContent).toContain("it is smaller now");
    fireEvent.click(btn("lean-close-50")); await act(async () => { await vi.advanceTimersByTimeAsync(60); }); expect(sold()).toEqual([5, 2.5]); vi.useRealTimers();
  });
  it("declined: on again at once, and the next press takes the same half", async () => { await open(); h.slow = true; h.declined = true; await press(50); h.declined = false; expect(off()).toEqual([false, false, false]); await press(50); expect(sold()).toEqual([5, 5]); expect(h.chain).toBe(5_000_000n); });
});
it("the page shows 10, but 4 are left (closed in another tab): nothing goes, it says so; pressed again, 25 % is 1", async () => { await open(); h.chain = 4n * U; h.slow = true; await press(25); expect(sold()).toEqual([]); expect(screen.getByTestId("lean-trade-status").textContent).toContain("it is smaller now"); await press(25); expect(sold()).toEqual([1]); });
