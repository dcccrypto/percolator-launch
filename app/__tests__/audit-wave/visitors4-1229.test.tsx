// @vitest-environment happy-dom
/** launch#4256, round 3: rules that had no row. The two creator's pages hand the word of the press to the box, the trade page asks for the name of a market that is on no list, and Export says why it is off. */
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { Keypair, PublicKey } from "@solana/web3.js";
import { SWRConfig } from "swr";

const h = vi.hoisted(() => ({ me: null as any, id: "", ctx: null as any, markets: {} as any, names: vi.fn(), trades: [] as any[], said: [] as string[] }));
vi.mock("next/navigation", () => ({ useParams: () => ({ market: h.id }), useRouter: () => ({ push() {}, replace() {}, prefetch() {} }), usePathname: () => "/x", useSearchParams: () => new URLSearchParams() }));
vi.mock("@/hooks/useWalletCompat", () => ({ useWalletCompat: () => ({ publicKey: h.me, connected: !!h.me, signTransaction: async (t: unknown) => t }), useConnectionCompat: () => ({ connection: null }) }));
vi.mock("@/lib/engine/addons/views/market-names", async (o) => ({ ...(await o<object>()), namesOf: (...a: unknown[]) => h.names(...a) }));
vi.mock("@/hooks/lean/useLeanIndexer", async (o) => ({ ...(await o<object>()), useIndexerTrades: () => ({ rows: h.trades, error: null, enabled: true }), useIndexerEvents: () => ({ rows: [], error: null, enabled: true }) }));
vi.mock("@/components/lean/app/trade/LeanChart", async () => (await import("../engine/helpers/trade-page")).chart());
vi.mock("@/hooks/lean/useIndexStats", async (o) => (await import("../engine/helpers/trade-page")).indexStats(o as never));
vi.mock("@/hooks/lean/addons/useSeat", async (o) => (await import("../engine/helpers/trade-page")).seat(o as never));
vi.mock("@/components/lean/app/shared", async (o) => (await import("../engine/helpers/trade-page")).shared(o as never));
vi.mock("@/components/lean/app/LeanAppProvider", async (o) => ({ ...(await o<object>()),
  useLeanApp: () => ({ adapter: {}, info: { quoteDecimals: 6 }, error: null, connection: {}, addons: { loaded: true, caps: {}, ctx: h.ctx, error: null } }),
  useLeanMarkets: () => ({ items: [], busy: null, status: null, actionError: null, loaded: true, addonsError: null, error: null, lpResults: [], pressCount: 0, refresh: async () => {}, enableTrading: async () => {}, ...h.markets }),
  useLeanAccount: () => ({ actions: { busy: null }, wallet: h.me, quoteDecimals: 6, vault: null, account: null, tokenBalance: 5_000_000_000n, refresh: async () => {} }),
  useLeanAppFaucet: () => ({ enabled: false, busy: false, msg: null, claim: async () => {} }) }));
import LeanCreatorMarket from "@/components/lean/app/pages/LeanCreatorMarket";
import LeanMyMarkets from "@/components/lean/app/pages/LeanMyMarkets";
import LeanTrade from "@/components/lean/app/pages/LeanTrade";
import { History } from "@/components/lean/app/pages/portfolio/History";
import { Toaster, __clearToastsForTest } from "@/components/lean/kit/toast";
import { __forgetTypedForTest } from "@/hooks/lean/useTypedAmount";
import { tradingStateOf } from "@/lib/engine/addons/views/enable";
import { visibleItems } from "@/lib/engine/addons/views/read";
import { fixtureLimits } from "../engine/addons/limits-fixture";

const U = 1_000_000n, key = () => Keypair.generate().publicKey, calm = () => act(async () => { await new Promise((r) => setTimeout(r, 30)); });
const page = (x: React.ReactNode) => <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>{x}</SWRConfig>;
const market = (o: object = {}) => ({ address: key(), label: "RAY", asset: "RAY", markPrice: 100n * U, unitExp: -6, funding: { kind: "none" }, relayCfg: null, limits: null, limitsInput: fixtureLimits, riskCfg: key(), position: null, nowSlot: 300n, status: 0, baseListed: true, halted: false, creator: h.me,
  trading: tradingStateOf({ cfg: { lpAuth: h.me }, lpEquity: 0n }), margins: { imBps: 1000n, mmBps: 500n, tradeFeeBps: 10n, minMm: 1000n, markPrice: 100n * U }, ...o });
beforeEach(() => { h.me = key(); h.id = ""; h.ctx = { conn: { rpcEndpoint: "x" }, dep: {}, lean: { isTransientError: () => false } }; h.markets = {}; h.trades = []; h.names.mockReset().mockResolvedValue(new Map()); vi.stubGlobal("fetch", async () => new Response("{}", { status: 503 })); });
afterEach(() => { cleanup(); act(() => __clearToastsForTest()); __forgetTypedForTest(); vi.unstubAllGlobals(); vi.unstubAllEnvs(); });

it.each([["My markets", LeanMyMarkets], ["the creator's page", LeanCreatorMarket]] as const)("%s: the button of the opening names the wallet from the moment it is asked until it has answered, not before and not after", async (_n, Page) => {
  const it_ = market(), at = it_.address.toBase58(); h.id = at; h.markets = { items: [it_] }; const ui = () => page(<Page />), r = render(ui()); await calm();
  const amount = screen.getByTestId(/^enable-lp-/), button = () => screen.getByTestId(/^enable-submit-/) as HTMLButtonElement; fireEvent.change(amount, { target: { value: "1000" } }); expect(button().disabled).toBe(false); fireEvent.click(button());
  const says = (status: string | null) => { h.markets = { items: [it_], busy: "enable", status }; r.rerender(ui()); return /Confirm in wallet/.test(button().textContent!); };
  expect([says("Preparing…"), says("Approve in your wallet."), says("Approved. Sending…")]).toEqual([false, true, false]);
});
it("the trade page of a market that is on no list and has no name of its own: the name is asked for, coming until then, and the page has it", async () => {
  h.me = null; h.ctx.dep = { feedRelay: key(), risk: key() }; const it_ = market({ asset: null, label: "Market 7xKq…1a", unlisted: true, creator: key() }), at = it_.address.toBase58(), items = visibleItems([it_] as never, null); expect(items).toHaveLength(0); /* kept aside: only the page itself asks for it */ h.id = at; h.markets = { items };
  let answer!: (m: Map<string, unknown>) => void; h.names.mockImplementation(() => new Promise((y) => { answer = y; })); render(page(<LeanTrade market={at} />)); await calm();
  expect(h.names.mock.calls[0]?.[1]).toEqual([at]); const all = () => document.body.textContent!; expect(all()).toContain("Loading…"); expect(all()).not.toContain("Unnamed market");
  await act(async () => { answer(new Map([[at, { name: "Fartcoin", mint: "M", unitExp: -6 }]])); }); await waitFor(() => expect(all()).toContain("Fartcoin")); expect(all()).not.toContain("Unnamed market");
});
it("Export says why it is off while the markets are read, and which part is missing when a file cannot be written", async () => {
  const far = key().toBase58(); h.trades = [{ slab_address: far, side: "long", size: "10000000", price: 1, tx_signature: "s", leg_index: 0, created_at: new Date().toISOString(), is_liquidation: false }]; vi.stubEnv("NEXT_PUBLIC_LEAN_INDEXER_URL", "https://index.test"); h.ctx.dep = { feedRelay: key() }; h.names.mockRejectedValue(new Error("busy"));
  let trades = true; vi.stubGlobal("fetch", async () => (trades ? new Response(JSON.stringify({ trades: h.trades })) : new Response("{}", { status: 503 })));
  const ui = () => page(<><History trader="x" /><Toaster /></>), b = () => screen.getByTestId("history-export") as HTMLButtonElement; h.markets = { items: undefined }; const r = render(ui()); expect([b().disabled, b().textContent]).toEqual([true, "The markets are loading"]);
  h.markets = { items: [] }; r.rerender(ui()); expect([b().disabled, b().textContent]).toEqual([false, "Export CSV"]);
  const press = async () => { fireEvent.click(b()); await calm(); return document.body.textContent!; }; const sorry = "Your history could not be read. Try again.", missing = "The name of a market in it is still missing."; let said = await press(); expect(said).toContain(sorry); expect(said).toContain(missing);
  act(() => __clearToastsForTest()); trades = false; said = await press(); expect(said).toContain(sorry); expect(said).not.toContain(missing);
});
