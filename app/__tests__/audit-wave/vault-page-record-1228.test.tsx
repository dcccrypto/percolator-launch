// @vitest-environment happy-dom
/** The vault owner's page itself: when it draws "Against traders" and names who holds what, and when it says that this is not known. Council app11: in an ended market it drew 0 where the truth was -100 */
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import { Keypair } from "@solana/web3.js";
import { SWRConfig } from "swr";

const U = 1_000_000n, HOUR = 3_600_000;
const h = vi.hoisted(() => ({ wallet: null as unknown, items: [] as unknown[], trades: [] as unknown[] | undefined, told: [] as { kind: string; slab_address: string | null }[] | null, down: "", id: "" }));
vi.mock("next/navigation", () => ({ useParams: () => ({ market: h.id }), useRouter: () => ({ push: () => {}, prefetch: () => {} }), usePathname: () => "/x" }));
vi.mock("@/hooks/useWalletCompat", () => ({ useWalletCompat: () => ({ publicKey: h.wallet, connected: true }), useConnectionCompat: () => ({ connection: null }) }));
vi.mock("@/hooks/lean/useLeanIndexer", async (o) => {
  const real = await o<typeof import("@/hooks/lean/useLeanIndexer")>();
  return { ...real, useIndexerTrades: () => ({ rows: h.trades && real.tradeRowsOf({ trades: h.trades }), error: h.down === "trades" ? "down" : null, enabled: true }), useIndexerEvents: () => ({ rows: [], error: null, enabled: true }) };
});
vi.mock("@/hooks/lean/addons/useMarketNames", async (o) => ({ ...(await o<object>()), useOldNames: () => () => undefined }));
vi.mock("@/components/lean/app/LeanAppProvider", async (o) => ({
  ...(await o<object>()),
  useLeanApp: () => ({ adapter: {}, info: { quoteDecimals: 6 }, error: null, connection: {}, addons: { loaded: true, caps: {}, ctx: null, error: null } }),
  useLeanMarkets: () => ({ items: h.items, busy: null, status: null, actionError: null, loaded: true, addonsError: null, error: null, lpResults: [], pressCount: 0 }),
  useLeanAccount: () => ({ actions: { busy: null }, wallet: h.wallet, quoteDecimals: 6, vault: null, account: null }),
}));
import LeanCreatorMarket from "@/components/lean/app/pages/LeanCreatorMarket";
import { fixtureLimits } from "../engine/addons/limits-fixture";

let n = 0;
const row = (trader: string, side: string, price: number, hours: number) => ({ slab_address: h.id, trader, side, size: "10000000", price, fee: 0, tx_signature: `s${++n}`, leg_index: 0, is_liquidation: false, created_at: new Date(Date.now() - hours * HOUR).toISOString(), kind: "trade" });
/** `open`: units long that the chain says traders hold */
const show = (status: number, open = 0n) => {
  const at = Keypair.generate().publicKey, me = Keypair.generate().publicKey; h.id = at.toBase58(); h.wallet = me;
  const limitsInput = { ...fixtureLimits, cfg: { ...fixtureLimits.cfg, lpAuth: me, lpPortfolio: Keypair.generate().publicKey, rcLong: open }, lpSigned: -open, market: { ...fixtureLimits.market, status, oiLong: open, oiShort: open } };
  h.items = [{ address: at, label: "AAA", asset: "AAA", markPrice: 100n * U, unitExp: 0, funding: { kind: "none" }, relayCfg: null, limits: null, limitsInput, riskCfg: Keypair.generate().publicKey, lpAuth: me, position: null, nowSlot: 1n, status, baseListed: true, halted: false }];
  return () => render(<SWRConfig value={{ provider: () => new Map() }}><LeanCreatorMarket /></SWRConfig>);
};
const line = () => waitFor(() => expect(screen.getByText("Against traders")).toBeTruthy()), sentence = () => waitFor(() => expect(screen.getByTestId("pool-line-unknown").textContent).toMatch(/not known/));
beforeEach(() => {
  Object.assign(h, { trades: [], told: [], down: "" }); vi.stubEnv("NEXT_PUBLIC_LEAN_INDEXER_URL", "https://indexer.test");
  /** as percolator-indexer serves them: `kind` and `market` narrow the list */
  vi.stubGlobal("fetch", async (at: string) => {
    const u = new URL(String(at), "https://app.test"), q = u.searchParams, say = (x: object, status = 200) => new Response(JSON.stringify(x), { status });
    if (u.pathname === "/lean/candles") return say({ candles: [4, 2, 1].map((x) => ({ t: Date.now() - x * HOUR, c: "90000000" })) });
    if (u.pathname !== "/lean/events") return say({});
    if (h.down === q.get("kind")) return say({}, 503);
    return h.told ? say({ events: h.told.filter((e) => e.kind === q.get("kind") && (!q.get("market") || e.slab_address === q.get("market"))) }) : new Promise<Response>(() => {}); // null: still on its way
  });
});
afterEach(() => { cleanup(); vi.useRealTimers(); vi.unstubAllEnvs(); vi.unstubAllGlobals(); });
/** what is there after everything that comes has come */
const nothing = async () => { await screen.findByTestId("creator-result"); await act(async () => { await new Promise((r) => setTimeout(r, 80)); }); for (const id of ["pool-line-unknown", "pool-holders-unknown"]) expect(screen.queryByTestId(id)).toBeNull(); expect(screen.queryByText("Against traders")).toBeNull(); };
const unknown = async (holders = true) => { await sentence(); expect(screen.queryByText("Against traders")).toBeNull(); expect(!!screen.queryByTestId("pool-holders-unknown")).toBe(holders); };
const cleared = (market: string | null = h.id) => ({ kind: "dead_leg_cleared", slab_address: market }), noRow = (market: string | null = h.id) => ({ kind: "unresolved_fill", slab_address: market });
/** A buys 10 at 100, B sells 10 at 100; both closed against each other at 90: one row, the buyer's; A sells 10 at 90 */
const life = () => [row("A", "short", 90, 3), row("B", "long", 90, 4), row("B", "short", 100, 5), row("A", "long", 100, 5)];

it("then the market ends and A's short is taken away, without a row and only told of as cleared: the rows add up to 0, as the chain does, and the line would say 0 where it is -100", async () => {
  const draw = show(1); h.trades = life(); h.told = [cleared()]; draw(); await unknown(false);
});
it("control: a market that has ended where everybody closed for themselves keeps its line; what was cleared in another market takes nothing away", async () => {
  const draw = show(1); h.trades = [row("A", "short", 90, 3), row("A", "long", 100, 5)]; h.told = [cleared("another"), noRow("another")]; draw(); await line(); expect(screen.queryByTestId("pool-line-unknown")).toBeNull();
});
it("control: a market that runs, every trade there: the line, and who holds what", async () => {
  const draw = show(0, 10n * U); h.trades = [row("A", "long", 100, 5)]; draw(); await line(); for (const id of ["pool-line-unknown", "pool-holders-unknown"]) expect(screen.queryByTestId(id)).toBeNull(); expect(screen.getByTestId("creator-against").textContent).toMatch(/\$1,000\.00.*\$100/);
});
it("a close is told of that has no row, there or in a market that is not named: no line, no holders, the sentence for both", async () => {
  for (const at of ["here", null]) { const draw = show(0, 10n * U); h.trades = [row("A", "long", 100, 5)]; h.told = [noRow(at && h.id)]; draw(); await unknown(); cleanup(); }
});
it.each([["unresolved_fill"], ["dead_leg_cleared"], ["trades"]])("the list of %s could never be read: the sentence", async (down) => {
  const draw = show(0, 10n * U); h.trades = down === "trades" ? undefined : [row("A", "long", 100, 5)]; h.down = down; draw(); await unknown();
});
it("trades that were read once and do not come any more: the sentence", async () => { const draw = show(0, 10n * U); h.trades = [row("A", "long", 100, 5)]; h.down = "trades"; draw(); await unknown(); });
it("the events are still on their way, or the trades: neither a figure nor the sentence", async () => {
  let draw = show(0, 10n * U); h.trades = [row("A", "long", 100, 5)]; h.told = null; draw(); await nothing(); cleanup();
  draw = show(0, 10n * U); h.trades = undefined; h.told = []; draw(); await nothing();
});
it.each(["unresolved_fill", "dead_leg_cleared"])("while the page is open: the list of %s does not answer any more, then it does, then it tells of a close: each is on the page within 16 s", async (kind) => {
  vi.useFakeTimers({ shouldAdvanceTime: true }); const wait = () => act(async () => { await vi.advanceTimersByTimeAsync(16_000); });
  const draw = show(0, 10n * U); h.trades = [row("A", "long", 100, 5)]; draw(); await line();
  h.down = kind; await wait(); await unknown(); await wait(); await unknown(); h.down = ""; await wait(); await line(); expect(screen.queryByTestId("pool-line-unknown")).toBeNull();
  h.told = [{ kind, slab_address: h.id }]; await wait(); await unknown();
});
