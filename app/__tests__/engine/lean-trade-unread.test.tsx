// @vitest-environment happy-dom
/** /trade/<market> when the list was only partly read: it says so, instead of telling a creator (or a visitor with a shared link) that the market does not exist. */
import { describe, it, expect, vi, afterEach } from "vitest";
import { act, render, screen, cleanup } from "@testing-library/react";
import { PublicKey } from "@solana/web3.js";
import { SWRConfig } from "swr";

const s = vi.hoisted(() => ({ incomplete: false, unchecked: null as string | null, reads: 0, items: [] as unknown[], ctx: null as unknown, me: null as unknown, status: 0 }));
vi.mock("@percolator/lean", async (o) => ({ ...(await o<object>()), parseMarket: () => ({ dex: { equals: () => true }, status: s.status }) }));
vi.mock("@/hooks/lean/addons/useSeat", () => ({ useSeat: () => ({ view: null, lane: {} }) }));
vi.mock("@/components/lean/app/pages/portfolio/names", () => ({ useNamed: () => () => ({ name: "FAKE", mint: null, per: 1n }) }));
vi.mock("next/navigation", () => ({ useParams: () => ({}), useRouter: () => ({ push: () => {} }), usePathname: () => "/trade" }));
vi.mock("@/hooks/useWalletCompat", () => ({ useWalletCompat: () => ({ publicKey: s.me, connected: !!s.me }), useConnectionCompat: () => ({ connection: null }) }));
vi.mock("@/lib/engine/addons/views/read", async (orig) => ({ ...(await orig<typeof import("@/lib/engine/addons/views/read")>()), listIncomplete: () => s.incomplete, feedUnchecked: (_: unknown, m: string) => s.unchecked === m }));
vi.mock("@/components/lean/app/LeanAppProvider", async (orig) => ({
  ...(await orig<typeof import("@/components/lean/app/LeanAppProvider")>()),
  useLeanApp: () => ({ adapter: {}, info: { quoteDecimals: 6 }, error: null, connection: {}, addons: { loaded: true, caps: {}, ctx: s.ctx, error: null } }),
  useLeanMarkets: () => ({ refresh: async () => { s.reads++; }, items: s.items, busy: null, status: null, actionError: null, loaded: true, addonsError: null, error: null }),
  useLeanAccount: () => ({ actions: { busy: null }, wallet: null, quoteDecimals: 6, vault: null, account: null }),
}));
vi.mock("@/components/lean/app/trade/LeanChart", () => ({ LeanChart: () => null })); // the page stands around a market that is looked for too: no canvas here
import LeanTrade, { LOOK_EVERY_MS, LOOK_TRIES } from "@/components/lean/app/pages/LeanTrade";
import { keepPending } from "@/lib/engine/addons/token-launch/state";
import { browserLaunchStore } from "@/lib/engine/addons/launcher/store";
const market = new PublicKey(new Uint8Array(32).fill(7)).toBase58();
afterEach(() => { cleanup(); vi.useRealTimers(); s.incomplete = false; s.unchecked = null; s.reads = 0; s.items = []; s.ctx = null; s.me = null; s.status = 0; window.localStorage.clear(); });

describe("a market that is not in the list", () => {
  it("part of the list could not be read: says so and does not claim the market is missing", () => {
    s.incomplete = true;
    render(<LeanTrade market={market} />);
    expect(screen.getByTestId("lean-trade-unread").textContent).toMatch(/could not be loaded right now/);
    expect(screen.queryByTestId("lean-trade-not-found")).toBeNull();
  });
  it("the feed list could not be read and this market may be a user token's: says so, not 'not found'", () => {
    s.unchecked = market;
    render(<LeanTrade market={market} />);
    expect(screen.getByTestId("lean-trade-unread")).toBeTruthy();
    expect(screen.queryByTestId("lean-trade-not-found")).toBeNull();
  });
  it("the whole list was read: a new market is looked for every 3 seconds, and only then it is not found", async () => {
    vi.useFakeTimers();
    render(<LeanTrade market={market} />);
    expect(screen.getByTestId("lean-trade-looking")).toBeTruthy();
    await act(async () => { await vi.advanceTimersByTimeAsync(LOOK_EVERY_MS); });
    expect(s.reads).toBe(1);
    await act(async () => { await vi.advanceTimersByTimeAsync(LOOK_EVERY_MS * (LOOK_TRIES - 1)); });
    expect(s.reads).toBe(LOOK_TRIES);
    expect(screen.getByTestId("lean-trade-not-found")).toBeTruthy();
    expect(screen.queryByTestId("lean-trade-unread")).toBeNull();
    await act(async () => { await vi.advanceTimersByTimeAsync(120_000); });
    expect(s.reads).toBe(LOOK_TRIES);
  });
  it("a market launched a moment ago is in the list before its pool is: it is looked for until the pool is there", async () => {
    vi.useFakeTimers(); const key = new PublicKey(market), at = (stage: string) => [{ address: key, label: "NEW", asset: null, markPrice: 1n, funding: { kind: "none", rule: "" }, relayCfg: null, limits: null, limitsInput: null, riskCfg: null, position: null, nowSlot: 0n, trading: { stage, lpEquity: 0n, lpAuth: null } }];
    s.items = at("no-risk"); const r = render(<LeanTrade market={market} />); await act(async () => { await vi.advanceTimersByTimeAsync(LOOK_EVERY_MS); }); expect(s.reads).toBe(1);
    s.items = at("ready"); r.rerender(<LeanTrade market={market} key="x" />); await act(async () => { await vi.advanceTimersByTimeAsync(LOOK_EVERY_MS * 4); }); expect(s.reads).toBe(1);
  });
  it("leaving the page ends the search", async () => {
    vi.useFakeTimers();
    const r = render(<LeanTrade market={market} />);
    r.unmount();
    await vi.advanceTimersByTimeAsync(LOOK_EVERY_MS * 3);
    expect(s.reads).toBe(0);
  });
});

const links = () => [...screen.getByTestId("lean-trade-looking").querySelectorAll("a")].map((a) => a.getAttribute("href"));
describe("what stands at an address that no list has (first update, 30 Dec)", () => {
  const own = { equals: () => true }, cfg = new PublicKey(new Uint8Array(32).fill(9)), at = async (ms: number) => { await act(async () => { await vi.advanceTimersByTimeAsync(ms); }); };
  const on = (getAccountInfo: () => Promise<unknown>) => { vi.useFakeTimers(); s.ctx = { conn: { getAccountInfo }, lean: { deployment: { programs: { percolator: own }, dex: own } }, dep: { launcher: { cfg } } }; return render(<SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}><LeanTrade market={market} /></SWRConfig>); };
  it("the network does not answer: neither 'new' nor 'no market', however long", async () => {
    on(async () => { throw new Error("503"); }); for (const ms of [100, 31_000, 600_000]) { await at(ms); expect(screen.getByTestId("lean-trade-unread").textContent).toMatch(/could not be loaded right now/); expect(screen.queryByTestId("lean-trade-not-found")).toBeNull(); expect(screen.queryByTestId("lean-trade-looking")).toBeNull(); }
  });
  it("it answers again: what is there is said", async () => {
    let up = false; on(async () => { if (!up) throw new Error("503"); return null; }); await at(100); expect(screen.getByTestId("lean-trade-unread")).toBeTruthy(); up = true; await at(120_000); expect(screen.getByTestId("lean-trade-not-found")).toBeTruthy();
  });
  it("a market that no list ever carries is not 'on its way' for ever", async () => {
    on(async () => ({ owner: own, data: new Uint8Array(8) })); await at(100); expect(screen.getByTestId("lean-trade-looking").textContent).toMatch(/within a few seconds/);
    await at(31_000); expect(screen.getByTestId("lean-trade-looking").textContent).toMatch(/may never have been opened/); expect(screen.getByTestId("lean-trade-looking").textContent).not.toMatch(/on their way/);
    expect(screen.getByTestId("lean-trade-looking").textContent).toMatch(/If you launched it, finish it in the browser that began the launch, or find your stake on your portfolio\./); expect(links()).toEqual(["/portfolio#markets"]);
  });
  it("in the browser that began the launch it links to where that is finished", async () => {
    const me = new PublicKey(new Uint8Array(32).fill(5)); s.me = me; keepPending(browserLaunchStore(), cfg, me, { record: market, market, mint: market, symbol: "TROLL", relay: Array<number>(32).fill(7), at: 1, until: null });
    on(async () => ({ owner: own, data: new Uint8Array(8) })); await at(100); await at(31_000); expect(screen.getByTestId("lean-trade-looking").textContent).toMatch(/If you launched it, finish it or find your stake on your portfolio\./); expect(links()).toEqual(["/create", "/portfolio#markets"]);
  });
  it("one that has ended says so at once, and links to the stake alone, also in the browser that began it", async () => {
    const me = new PublicKey(new Uint8Array(32).fill(5)); s.me = me; keepPending(browserLaunchStore(), cfg, me, { record: market, market, mint: market, symbol: "TROLL", relay: Array<number>(32).fill(7), at: 1, until: null });
    for (const status of [1, 2, 3]) { s.status = status; on(async () => ({ owner: own, data: new Uint8Array(8) })); for (const ms of [100, 31_000]) { await at(ms); expect(screen.getByTestId("lean-trade-looking").textContent).toBe("This market has ended: nobody can trade here. If you launched it, your stake is on your portfolio."); expect(links()).toEqual(["/portfolio#markets"]); } cleanup(); vi.useRealTimers(); }
  });
});
