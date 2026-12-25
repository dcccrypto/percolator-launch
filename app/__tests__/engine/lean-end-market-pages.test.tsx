// @vitest-environment happy-dom
/**
 * The question about ending a market, on the three REAL places that can close a position (order ticket, positions table, limits list), over one real useMarketLimits as the app
 * mounts it; only the send flows are stand-ins. It must be reachable on each, never without its words, always name the market, and be held by whatever holds Close.
 */
import { it, expect, vi, afterEach, beforeEach, describe } from "vitest";
import { createContext, useContext } from "react";
import { act, render, screen, cleanup, fireEvent, within } from "@testing-library/react";
import { Keypair, PublicKey } from "@solana/web3.js";
import { SWRConfig } from "swr";
import { tradingStateOf, RX_DEPOSIT } from "@/lib/engine/addons/views/enable";
import { fixtureLimits } from "./addons/limits-fixture";

const h = vi.hoisted(() => ({ calls: [] as unknown[], me: null as unknown, acctBusy: null as string | null, items: [] as unknown[], updateFailed: false, old: null as unknown, refused: false, yes: null as unknown, hang: false, n: 0, gap: false, Ctx: null as unknown }));
const k = () => Keypair.generate().publicKey, U = 1_000_000n, cfg = k(), A = k();
h.me = k();
const ready = tradingStateOf({ cfg: { rxLong: k(), rxShort: k(), lpAuth: k() }, lpEquity: 1000n * U, rx: { long: RX_DEPOSIT, short: RX_DEPOSIT } });
const item = (held: boolean) => ({ address: A, label: "SOL", asset: "SOL", markPrice: 100n * U, funding: { kind: "none", rule: "" }, relayCfg: null, limits: null, riskCfg: cfg, position: held ? { side: "long", notional: U } : null, nowSlot: 1n, creator: k(), trading: ready, status: 0,
  limitsInput: { ...fixtureLimits, taker: held ? { signed: U, recSigned: U } : { signed: 0n, recSigned: 0n } }, margins: { imBps: 1000n, mmBps: 500n, tradeFeeBps: 10n, minMm: 1n, markPrice: 100n * U } });
vi.mock("next/link", () => ({ default: ({ children, href }: { children: React.ReactNode; href: string }) => <a href={href}>{children}</a> }));
vi.mock("next/navigation", () => ({ useParams: () => ({}), useRouter: () => ({ push: () => {} }), usePathname: () => "/trade" }));
vi.mock("@/hooks/useWalletCompat", () => ({ useWalletCompat: () => ({ publicKey: h.me, connected: true, signTransaction: async (t: unknown) => t }), useConnectionCompat: () => ({ connection: null }) }));
vi.mock("@/lib/engine/addons/views/read", async (o) => ({ ...(await o<object>()), readMarketItems: async () => { if (h.hang && h.n++) await new Promise(() => {}); return h.items; }, visibleItems: (x: unknown[]) => x, listPartial: () => h.gap }));
vi.mock("@/lib/engine/addons/views/lp-withdraw", async (o) => ({ ...(await o<object>()), withdrawPress: async () => ({ kind: "refused", code: null, text: "Choose an amount above zero." }) }));
vi.mock("@/lib/engine/addons/views/rc", async (o) => {
  const real = await o<typeof import("@/lib/engine/addons/views/rc")>();
  return { ...real, closeRcPositionFlow: async (d: { onStatus?: (t: string) => void }, a: { endMarket?: boolean; oldPrice?: unknown }) => { h.calls.push(a.oldPrice ?? a.endMarket); h.yes = a; d.onStatus?.("Updating the price…"); if (h.old && !a.oldPrice) throw new OldPriceError(h.old as OldPrice); if (!a.endMarket && !a.oldPrice) throw new real.EndsMarketError(h.updateFailed, h.refused); return { signature: "s" }; } };
});
vi.mock("@/components/lean/app/LeanAppProvider", async (o) => ({ ...(await o<object>()), useLeanMarkets: () => useContext(h.Ctx as React.Context<never>), useLeanApp: () => ({ adapter: {}, info: { quoteDecimals: 6 }, error: null, connection: {}, addons: { loaded: true, caps: {}, ctx: null, error: null } }),
  useLeanAccount: () => ({ wallet: h.me, account: { address: h.me, equity: 100n * U, capital: 100n * U, lockedMargin: 0n, positions: [] }, tokenBalance: 0n, vault: null, actions: { busy: h.acctBusy, status: null, error: null }, refresh: async () => {}, quoteDecimals: 6 }), useLeanAppFaucet: () => ({ enabled: false }) }));
vi.mock("@/hooks/lean/useLeanIndexer", async (o) => ({ ...(await o<object>()), useIndexerEvents: () => ({ rows: [], error: null }), useIndexerTrades: () => ({ rows: [], error: null }) }));
h.Ctx = createContext(null);
import { useMarketLimits } from "@/hooks/lean/addons/useMarketLimits";
import { OldPriceError, type OldPrice } from "@/lib/engine/addons/views/old-price";
import { PositionsTable } from "@/components/lean/app/shared";
import { MarketLimitsList } from "@/components/lean/addons/MarketLimitsPanel";
import LeanTrade from "@/components/lean/app/pages/LeanTrade";

type Page = "ticket" | "table" | "list";
const App = ({ page }: { page: Page }) => {
  const m = useMarketLimits({} as never, h.me as PublicKey), C = h.Ctx as React.Context<unknown>;
  return (
    <C.Provider value={{ ...m, loaded: true, addonsError: null, nameOf: () => "SOL-PERP" }}>
      <button data-testid="wd" onClick={() => void m.lpWithdraw({ cfgAddress: cfg, src: 0 as never, amount: 0n })} /><button data-testid="reread" onClick={() => void m.refresh()} />
      <div data-testid="page">{page === "ticket" ? <LeanTrade /> : page === "table" ? <PositionsTable /> : <MarketLimitsList data={m} connected wallet={h.me as PublicKey} />}</div>
      {page === "list" && <button data-testid="list-close" onClick={() => void m.closePosition(cfg)} />}
    </C.Provider>
  );
};
const ui = (page: Page) => <SWRConfig value={{ provider: () => new Map() }}><App page={page} /></SWRConfig>;
const settle = () => act(async () => { await new Promise((r) => setTimeout(r, 40)); });
const click = async (id: string) => { await act(async () => { fireEvent.click(screen.getAllByTestId(id)[0]!); }); await settle(); };
const ends = () => screen.queryAllByTestId("lean-end-market") as HTMLButtonElement[], words = () => (screen.getByTestId("page").textContent!.match(/trading on it then stops for everyone, for good/g) ?? []).length;
/** the place itself: the trade page also carries the table */
const PLACE: Record<Page, string> = { ticket: "lean-ticket", table: "lean-positions", list: "limits-panel" };
const CLOSE: Record<Page, string> = { ticket: "lean-close-position", table: "lean-position-close", list: "list-close" };
const start = async (page: Page) => { const r = render(ui(page)); await settle(); await click(CLOSE[page]); return r; };
beforeEach(() => { vi.stubGlobal("fetch", async () => new Response("{}", { status: 503 })); h.calls = []; h.hang = h.gap = false; h.n = 0; h.acctBusy = null; h.updateFailed = false; h.old = null; h.refused = false; h.items = [item(true)]; });
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe.each<Page>(["ticket", "table", "list"])("a close that would end the market, pressed on the %s", (page) => {
  it("asks there, in words, by name; yes sends it", async () => {
    await start(page);
    expect(within(screen.getByTestId(PLACE[page])).getAllByTestId("lean-end-market")).toHaveLength(1); expect(words()).toBe(ends().length); for (const b of ends()) expect(b.textContent).toBe("End SOL-PERP and close");
    await click("lean-end-market"); expect(h.calls).toEqual([undefined, true]); expect(ends()).toEqual([]);
  });
  it("is gone after another press, also a refused liquidity withdrawal", async () => {
    await start(page); await click("wd"); expect(ends()).toEqual([]); expect(words()).toBe(0);
  });
});
/** the pool takes the position, or a part of it, at the last price (percolator-launch#4138) */
const old = (o: object = {}) => ({ mark: 100n * U, ageSlots: 5_000n, long: true, held: 5n * U, takes: 5n * U, spreadBps: 0n, ...o });
describe.each<Page>(["ticket", "table", "list"])("a close on an old price that the pool takes, pressed on the %s", (page) => {
  const asked = () => within(screen.getByTestId(PLACE[page])).getByTestId("lean-old-price-ask").textContent;
  it("says the price, its age and the worst price; yes sends exactly that, and nobody is asked about the market", async () => {
    h.old = old(); await start(page);
    expect(asked()).toBe("SOL-PERP: The last price, $100, is 33 min old. You can close at $100 now, or wait for a new one. Worst price $99.Close at $100"); expect(ends()).toEqual([]);
    h.calls = []; await click("lean-close-old-price"); expect(h.calls).toEqual([{ mark: 100n * U }]); expect(screen.queryByTestId("lean-old-price-ask")).toBeNull();
  });
  it("a position the pool did not open pays its spread: the price shown has it", async () => {
    h.old = old({ spreadBps: 20n }); await start(page); expect(asked()).toBe("SOL-PERP: The last price, $100, is 33 min old. You can close at $99.8 now, or wait for a new one. Worst price $98.8.Close at $99.8");
  });
  it("offers the part the pool takes; a short pays at most the worst price", async () => {
    h.old = old({ takes: 3n * U, long: false }); await start(page);
    expect(asked()).toBe("SOL-PERP: The last price, $100, is 33 min old. The pool can take 3.00 of your 5.00 at $100 now. Worst price $101.Close 3.00 at $100"); expect(ends()).toEqual([]);
    h.calls = []; await click("lean-close-old-price"); expect(h.calls).toEqual([{ mark: 100n * U, qty: 3n * U }]);
  });
});
describe("the question", () => {
  it("about an old price goes when a read shows a new one, and is held while the account has a wallet window open", async () => {
    h.old = old(); const r = await start("table"); h.acctBusy = "withdraw"; r.rerender(ui("table")); await settle(); expect((screen.getByTestId("lean-close-old-price") as HTMLButtonElement).disabled).toBe(true);
    await now(0n); expect(screen.queryByTestId("lean-old-price-ask")).toBeNull(); expect(over()).toBe("SOL-PERP: The price is back. Press Close again.");
  });
  it.each<Page>(["ticket", "table"])("is held on the %s while the account has a wallet window open, as Close is", async (page) => {
    const r = await start(page); expect(ends()[0]!.disabled).toBe(false); h.acctBusy = "withdraw"; r.rerender(ui(page)); await settle();
    expect(ends().length).toBeGreaterThan(0); for (const b of ends()) expect(b.disabled).toBe(true); expect((screen.getAllByTestId(CLOSE[page])[0] as HTMLButtonElement).disabled).toBe(true);
  });
  it.each([true, false])("the yes says whether the chain had refused the pool's close (%s), or it would be asked for ever", async (refused) => {
    h.refused = refused; await start("table"); await click("lean-end-market"); expect(h.yes).toMatchObject({ endMarket: true, refused });
  });
  it("names the market also when the list does not show the position any more", async () => {
    await start("table"); h.items = [item(false)]; await click("reread"); expect(ends().map((b) => b.textContent)).toEqual(["End SOL-PERP and close"]); expect(words()).toBe(1);
  });
  it("says to press Close once more when the price update failed, and only then", async () => {
    await start("table"); expect(screen.getByTestId("lean-end-ask").textContent).not.toMatch(/did not go through/);
    h.updateFailed = true; await click("lean-position-close"); expect(screen.getByTestId("lean-end-ask").textContent).toMatch(/The price update did not go through, so press Close once more first\. There is no fresh price/); expect(ends()).toHaveLength(1);
  });
  /** what the list read says about the market now: how old its price is, whether it is open, whether the position is there */
  const now = async (age: bigint, more: object = {}) => { h.items = [{ ...item(true), oracle: { dtSlots: age, maxStalenessSlots: 1_500n }, ...more }]; await click("reread"); };
  const over = () => { const t = [...new Set(screen.queryAllByTestId("lean-end-over").map((x) => x.textContent))]; return t.length ? t.join("|") : null; };
  it.each<[Page, string]>([["ticket", "1500"], ["table", "0"]])("goes on the %s when a read shows the price back, and says so; an old price keeps it", async (page, age) => {
    await start(page); await now(1_501n); expect(words()).toBeGreaterThan(0); expect(over()).toBeNull();
    await now(BigInt(age)); expect(ends()).toEqual([]); expect(words()).toBe(0); expect(over()).toBe("SOL-PERP: The price is back. Press Close again.");
    await now(1_501n); expect(ends().length).toBeGreaterThan(0); expect(over()).toBeNull();
  });
  it("goes when somebody else has ended the market", async () => {
    await start("table"); await now(9_999n, { status: 1 }); expect(ends()).toEqual([]); expect(over()).toBe("SOL-PERP: This market has ended. Press Close again.");
  });
  it("leaves nothing behind once the price is back and the position is gone", async () => {
    await start("table"); await now(0n, { position: null }); expect(ends()).toEqual([]); expect(over()).toBeNull(); expect(words()).toBe(0);
  });
  it("goes with a market that a full list does not have any more; a list with a gap says nothing about it", async () => {
    await start("table"); h.gap = true; h.items = []; await click("reread"); expect(ends()).toHaveLength(1);
    h.gap = false; h.items = [{ ...item(false), address: k(), riskCfg: k() }]; await click("reread"); expect(ends()).toEqual([]); expect(over()).toBeNull();
  });
  it("is not judged by a list read from before the press", async () => {
    h.items = [{ ...item(true), oracle: { dtSlots: 1_499n, maxStalenessSlots: 1_500n } }]; h.hang = true; await start("table"); h.hang = false;
    expect(ends()).toHaveLength(1); expect(over()).toBeNull();
  });
  it("does not advise another press of Close where the price feed is halted: no update can go through there", async () => {
    h.updateFailed = true; h.items = [{ ...item(true), halted: true }]; await start("table"); expect(ends()).toHaveLength(1); expect(screen.getByTestId("lean-end-ask").textContent).not.toMatch(/press Close once more/);
  });
  it("leaves no other line behind: the progress text of the refused close is gone", async () => {
    await start("table"); expect(screen.queryByTestId("lean-trade-status")?.textContent ?? "").toBe("");
  });
});
