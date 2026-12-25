// @vitest-environment happy-dom
/** On an old price the last price and its age stand at every Close button before it is pressed (order ticket, positions table, limits list), over the real useMarketLimits; nothing offers to end the market. */
import { it, expect, vi, afterEach, beforeEach, describe } from "vitest";
import { createContext, useContext } from "react";
import { act, render, screen, cleanup, fireEvent, within } from "@testing-library/react";
import { Keypair, PublicKey } from "@solana/web3.js";
import { SWRConfig } from "swr";
import { tradingStateOf, RX_DEPOSIT } from "@/lib/engine/addons/views/enable";
import { fixtureLimits } from "./addons/limits-fixture";

const h = vi.hoisted(() => ({ calls: [] as unknown[], me: null as unknown, items: [] as unknown[], Ctx: null as unknown, slab: "" }));
const k = () => Keypair.generate().publicKey, U = 1_000_000n, cfg = k(), A = k(); h.me = k(); h.slab = A.toBase58();
const ready = tradingStateOf({ cfg: { rxLong: k(), rxShort: k(), lpAuth: k() }, lpEquity: 1000n * U, rx: { long: RX_DEPOSIT, short: RX_DEPOSIT } });
const item = (dtSlots: bigint, o: object = {}) => ({ address: A, label: "SOL", asset: "SOL", markPrice: 100n * U, funding: { kind: "none", rule: "" }, relayCfg: null, limits: null, riskCfg: cfg, position: { side: "long", notional: U }, nowSlot: 1n, creator: k(), trading: ready, status: 0,
  oracle: { dtSlots, maxStalenessSlots: 1_500n }, limitsInput: { ...fixtureLimits, taker: { signed: U, recSigned: U } }, margins: { imBps: 1000n, mmBps: 500n, tradeFeeBps: 10n, minMm: 1n, markPrice: 100n * U }, ...o });
vi.mock("next/link", () => ({ default: ({ children, href, ...p }: { children: React.ReactNode; href: string }) => <a href={href} {...p}>{children}</a> }));
vi.mock("next/navigation", () => ({ useParams: () => ({ slab: h.slab }), useRouter: () => ({ push: () => {} }), usePathname: () => "/trade" }));
vi.mock("@/hooks/useWalletCompat", () => ({ useWalletCompat: () => ({ publicKey: h.me, connected: true, signTransaction: async (t: unknown) => t }), useConnectionCompat: () => ({ connection: null }) }));
vi.mock("@/lib/engine/addons/views/read", async (o) => ({ ...(await o<object>()), readMarketItems: async () => h.items, visibleItems: (x: unknown[]) => x }));
vi.mock("@/lib/engine/addons/views/rc", async (o) => ({ ...(await o<object>()), closeRcPositionFlow: async (_d: unknown, a: { told?: boolean }) => { h.calls.push(a.told); return { signature: "s" }; } }));
vi.mock("@/components/lean/app/LeanAppProvider", async (o) => ({ ...(await o<object>()), useLeanMarkets: () => useContext(h.Ctx as React.Context<never>), useLeanApp: () => ({ adapter: {}, info: { quoteDecimals: 6 }, error: null, connection: {}, addons: { loaded: true, caps: {}, ctx: null, error: null } }),
  useLeanAccount: () => ({ wallet: h.me, account: { address: h.me, equity: 100n * U, capital: 100n * U, lockedMargin: 0n, positions: [] }, tokenBalance: 0n, vault: null, actions: { busy: null, status: null, error: null }, refresh: async () => {}, quoteDecimals: 6 }), useLeanAppFaucet: () => ({ enabled: false }) }));
vi.mock("@/hooks/lean/useLeanIndexer", async (o) => ({ ...(await o<object>()), useIndexerEvents: () => ({ rows: [], error: null }), useIndexerTrades: () => ({ rows: [], error: null }) }));
h.Ctx = createContext(null);
import { useMarketLimits } from "@/hooks/lean/addons/useMarketLimits";
import { PositionsTable } from "@/components/lean/app/shared";
import { MarketLimitsList } from "@/components/lean/addons/MarketLimitsPanel";
import LeanTrade from "@/components/lean/app/pages/LeanTrade";

type Page = "ticket" | "table" | "list";
const App = ({ page }: { page: Page }) => {
  const m = useMarketLimits({} as never, h.me as PublicKey), C = h.Ctx as React.Context<unknown>;
  return <C.Provider value={{ ...m, loaded: true, addonsError: null, nameOf: () => "SOL-PERP" }}>{page === "ticket" ? <LeanTrade /> : page === "table" ? <PositionsTable /> : <MarketLimitsList data={m} connected wallet={h.me as PublicKey} />}</C.Provider>;
};
const settle = () => act(async () => { await new Promise((r) => setTimeout(r, 40)); });
const show = async (page: Page, ...items: unknown[]) => { h.items = items; const r = render(<SWRConfig value={{ provider: () => new Map() }}><App page={page} /></SWRConfig>); await settle(); return r.container; };
const PLACE = { ticket: "lean-ticket", table: "lean-positions", list: "limits-panel" };
const button = (page: Page) => within(screen.getByTestId(PLACE[page])).getAllByRole("button", { name: /^close/i })[0]!;
const LINE = "The last price, $100, is 33 min old. A close is based on it, unless a newer one lands first.";
beforeEach(() => { vi.stubGlobal("fetch", async () => new Response("{}", { status: 503 })); h.calls = []; });
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe.each<Page>(["ticket", "table", "list"])("Close on the %s", (page) => {
  it("old price: price and age are there before the press, no promise about closing, no word about ending the market; the press sends", async () => {
    const c = await show(page, item(5_000n)), text = screen.getByTestId(PLACE[page]).textContent!; expect(text).toContain(LINE);
    expect(c.textContent).not.toMatch(/wind-down|end (this|the) market|still close|close your whole position|at any time|closing (still|usually)/i);
    await act(async () => { fireEvent.click(button(page)); }); await settle(); expect(h.calls).toEqual([true]);
  });
  it("live price, or an age that is not known: no such line, and the flow hears that nothing was said", async () => {
    for (const it of [item(1_500n), item(0n, { oracle: undefined })]) { h.calls = []; await show(page, it); expect(screen.getByTestId(PLACE[page]).textContent).not.toContain("The last price"); await act(async () => { fireEvent.click(button(page)); }); await settle(); expect(h.calls).toEqual([false]); cleanup(); }
  });
});
