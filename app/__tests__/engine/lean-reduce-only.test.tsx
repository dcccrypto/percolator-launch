// @vitest-environment happy-dom
/** An order pressed as a reduction (no price limit on the screen) can only reduce, whatever became of the position between the last read of the page and the press. */
import { __forgetTypedForTest } from "@/hooks/lean/useTypedAmount";
import { describe, it, expect, vi, afterEach } from "vitest";
import { act, render, screen, cleanup, fireEvent, waitFor } from "@testing-library/react";
import { Keypair, PublicKey } from "@solana/web3.js";
import { tradingStateOf, RX_DEPOSIT } from "@/lib/engine/addons/views/enable";
import { fundingView, PREM_ZERO } from "@/lib/engine/addons/views/funding";
import type { MarketItem } from "@/lib/engine/addons/views/read";
import type { RelayCfg } from "@/lib/engine/addons/views/types";
import { fixtureLimits } from "./addons/limits-fixture";

const U = 1_000_000n, addr = new PublicKey("11111111111111111111111111111112");
interface Sent { buys: boolean; qty: bigint; limitPx?: bigint; reduceOnly?: boolean }
const h = vi.hoisted(() => ({ sent: [] as unknown[], chain: 0n, item: null as unknown, me: null as unknown }));
h.me = Keypair.generate().publicKey;
const at = (signed: bigint) => ({ ...fixtureLimits, taker: { signed, recSigned: signed } });
const relay = { mode: 1, version: 3, fundCarry: 0n, carrySign: 0, halt: 0, multBps: 10_000n, minFundDt: 0n, cumFundE6: 0n, crankCount: 0n, lastPushSlot: 0n } as unknown as RelayCfg;
const fm = { markPrice: 100n * U, lastOracleSlot: 1000n, maxMoveBps: 5n, fundingCfg: (100n << 16n) | (100n << 32n), oiLong: 0n, oiShort: 0n, rawBasisLong: 0n, rawBasisShort: 0n, maxStaleness: 600n, premiumRaw: PREM_ZERO };
/** what the page shows: the position of its last read */
const shown = (signed: bigint): MarketItem => ({
  address: addr, label: "SOL", asset: "SOL", markPrice: 100n * U, funding: fundingView(relay, fm, 1040n), relayCfg: null, limits: null, limitsInput: at(signed), riskCfg: PublicKey.default, nowSlot: 1040n,
  position: signed === 0n ? null : { side: signed > 0n ? "long" : "short", notional: 100n * U }, creator: h.me, margins: { imBps: 1000n, mmBps: 500n, tradeFeeBps: 10n }, trading: tradingStateOf({ cfg: { rxLong: Keypair.generate().publicKey, rxShort: Keypair.generate().publicKey, lpAuth: h.me }, lpEquity: 5000n * U, rx: { long: RX_DEPOSIT, short: RX_DEPOSIT } } as never),
}) as never;

vi.mock("@/components/lean/app/trade/LeanChart", () => ({ LeanChart: () => null }));
vi.mock("@/hooks/lean/useIndexStats", async (orig) => ({ ...(await orig<object>()), useIndexStats: () => ({ forMarket: () => null, volumeOf: () => null }) }));
vi.mock("next/navigation", () => ({ useParams: () => ({}), useRouter: () => ({ push: () => {} }), usePathname: () => "/trade" }));
vi.mock("@/hooks/useWalletCompat", () => { const w = { signTransaction: async (t: unknown) => t }; return { useWalletCompat: () => Object.assign(w, { publicKey: h.me, connected: true }), useConnectionCompat: () => ({ connection: null }) }; });
vi.mock("@/lib/engine/addons/views/read", async (orig) => ({ ...(await orig<object>()), readMarketItems: async () => [], visibleItems: () => [] }));
// the real order flow, over a chain that holds `h.chain`
vi.mock("@/lib/engine/addons/views/rc", async (orig) => {
  const real = await orig<typeof import("@/lib/engine/addons/views/rc")>();
  return { ...real, rcTradeFlow: (d: never, a: never) => real.rcTradeFlow(d, a, {
    read: (async () => ({ marketAddress: addr, input: at(h.chain) })) as never,
    plan: (async (_: unknown, p: Sent) => { h.sent.push({ buys: p.buys, qty: p.qty, limitPx: p.limitPx, reduceOnly: p.reduceOnly }); return { label: "order", instructions: [], signers: [] }; }) as never,
  }) };
});
vi.mock("@/lib/engine/addons/context", async (orig) => ({ ...(await orig<object>()), runPlan: async (_d: unknown, _l: string, plan: () => Promise<unknown>) => { await plan(); return { signature: "sig" }; } }));
vi.mock("@/components/lean/app/LeanAppProvider", async () => {
  const U = 1_000_000n, { useMarketLimits } = await vi.importActual<typeof import("@/hooks/lean/addons/useMarketLimits")>("@/hooks/lean/addons/useMarketLimits");
  const ctx = { conn: {}, dep: {}, lean: { deployment: { programs: {} }, accountHint: () => null, findAccount: async () => ({ address: addr }), isTransientError: () => false, explainError: () => "x" } } as never;
  return {
    useLeanApp: () => ({ adapter: {}, info: { quoteDecimals: 6 }, error: null, connection: {}, addons: { loaded: true, caps: {}, ctx, error: null } }),
    useLeanMarkets: () => ({ ...useMarketLimits(ctx, h.me as PublicKey), items: [h.item], loaded: true, addonsError: null, error: null }),
    useLeanAccount: () => ({ actions: { busy: null, status: null, error: null, deposit: async () => {}, withdraw: async () => {} }, wallet: h.me, quoteDecimals: 6, tokenBalance: 5000n * U, refresh: async () => {},
      account: { equity: 500n * U, capital: 500n * U, lockedMargin: 0n, totalInitialMargin: 0n, totalMaintenanceMargin: 0n, positions: [], healthState: null } }),
    useLeanAppFaucet: () => ({ enabled: false, busy: false, msg: null, claim: async () => {} }),
  };
});
vi.mock("@/components/lean/app/shared", async (orig) => { const Stub = (id: string) => () => <div data-testid={id} />; return { ...(await orig<object>()), HistoryTable: Stub("a"), LiquidationsTable: Stub("b"), PositionsTable: Stub("c") }; });
import LeanTrade from "@/components/lean/app/pages/LeanTrade";
import { MarketLimitsCard } from "@/components/lean/addons/MarketLimitsPanel";
import { useLeanMarkets } from "@/components/lean/app/LeanAppProvider";
import { NOTHING_TO_REDUCE } from "@/lib/engine/addons/views/rc";

afterEach(() => { cleanup(); __forgetTypedForTest(); h.sent = []; });
const box = (id: string) => screen.getAllByTestId(id)[0] as HTMLInputElement;
const settled = () => act(async () => { await new Promise((r) => setTimeout(r, 30)); });
/** the page shows `page`, the chain holds `chain`, Short `size` is pressed; what the ticket showed as its limit */
const press = async (page: bigint, chain: bigint, size: string) => {
  h.item = shown(page); h.chain = chain; render(<LeanTrade market={addr.toBase58()} />); await settled();
  fireEvent.click(box("lean-side-short")); fireEvent.change(box("lean-size-input"), { target: { value: size } });
  const limit = screen.queryByTestId("lean-quote") !== null; await waitFor(() => expect(box("lean-open-submit")).toBeEnabled()); fireEvent.click(box("lean-open-submit")); await settled(); return limit;
};
const said = () => screen.getByTestId("lean-trade-status").textContent;

describe("/trade: Short 1 pressed while the page shows Long 1 (no limit on the screen)", () => {
  it("the position is still there: a reduce-only order", async () => { expect(await press(U, U, "1")).toBe(false); expect(h.sent).toEqual([{ buys: false, qty: U, limitPx: undefined, reduceOnly: true }]); });
  it("the position is gone (liquidated, closed in another tab): nothing is sent, the page says why and the size stays", async () => {
    expect(await press(U, 0n, "1")).toBe(false); expect(h.sent).toEqual([]); expect(said()).toContain(NOTHING_TO_REDUCE); expect([box("lean-size-input").value, box("lean-open-submit").textContent]).toEqual(["1", "Short 1 SOL"]);
  });
  it("the position is a short by now: nothing is sent", async () => { await press(U, -U, "1"); expect(h.sent).toEqual([]); });
  it("only 0.3 is left: the order stays reduce-only and carries no limit nobody has seen", async () => { await press(U, 300_000n, "1"); expect(h.sent).toEqual([{ buys: false, qty: U, limitPx: undefined, reduceOnly: true }]); });
});
describe("/trade: an order that opens shows its limit and is not reduce-only", () => {
  it.each([["flat", 0n, "1"], ["a flip, Short 2 of Long 1", U, "2"]] as const)("%s", async (_, held, size) => {
    expect(await press(held, held, size)).toBe(true); const [o] = h.sent as Sent[]; expect(h.sent).toHaveLength(1); expect([o.reduceOnly, o.limitPx! > 0n]).toEqual([false, true]);
  });
});
describe("/trade: a part of the position is closed", () => {
  const close = async (page: bigint, chain: bigint, p: number) => { h.item = shown(page); h.chain = chain; render(<LeanTrade market={addr.toBase58()} />); await settled(); fireEvent.click(box(`lean-close-${p}`)); await settled(); };
  it.each([[U, 25, false, U / 4n], [-U, 50, true, U / 2n], [1n, 25, false, 1n]] as const)("position %s, %i %%: an order of that part on the other side, which can only reduce", async (held, p, buys, qty) => { await close(held, held, p); expect(h.sent).toEqual([{ buys, qty, limitPx: undefined, reduceOnly: true }]); });
  it("the position is a short by now: nothing is sent", async () => { await close(U, -U, 50); expect(h.sent).toEqual([]); expect(said()).toBe(NOTHING_TO_REDUCE); });
});
it("the market card: Sell 1 pressed while it shows Long 1, the position is gone: nothing is sent", async () => {
  const Card = () => { const m = useLeanMarkets(); return <MarketLimitsCard item={h.item as MarketItem} busy={m.busy !== null} connected onTrade={(...x) => void m.trade(...x)} onClose={() => {}} />; };
  h.item = shown(U); h.chain = 0n; render(<Card />); const id = addr.toBase58().slice(0, 6); fireEvent.change(box(`trade-size-${id}`), { target: { value: "1" } }); fireEvent.click(box(`trade-sell-${id}`)); await settled(); expect(h.sent).toEqual([]);
  cleanup(); h.chain = U; render(<Card />); fireEvent.click(box(`trade-sell-${id}`)); await settled(); expect(h.sent).toEqual([{ buys: false, qty: U, limitPx: undefined, reduceOnly: true }]);
});
