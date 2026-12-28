// @vitest-environment happy-dom
/** The vault owner's page itself: when it draws "Against traders" and names who holds what, and when it says that this is not known. Council app11: in an ended market it drew 0 where the truth was -100 */
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { Keypair } from "@solana/web3.js";
import { SWRConfig } from "swr";

const U = 1_000_000n, HOUR = 3_600_000;
const h = vi.hoisted(() => ({ wallet: null as unknown, items: [] as unknown[], trades: [] as unknown[], told: [] as unknown[] | undefined, down: "", id: "" }));
vi.mock("next/navigation", () => ({ useParams: () => ({ market: h.id }), useRouter: () => ({ push: () => {}, prefetch: () => {} }), usePathname: () => "/x" }));
vi.mock("@/hooks/useWalletCompat", () => ({ useWalletCompat: () => ({ publicKey: h.wallet, connected: true }), useConnectionCompat: () => ({ connection: null }) }));
vi.mock("@/hooks/lean/useLeanIndexer", async (o) => {
  const real = await o<typeof import("@/hooks/lean/useLeanIndexer")>(), down = (x: string) => (h.down === x ? "down" : null);
  return { ...real, useIndexerTrades: () => ({ rows: real.tradeRowsOf({ trades: h.trades }), error: down("trades"), enabled: true }), useIndexerEvents: (f: { kind?: string; market?: string }) => ({ rows: f.kind === "unresolved_fill" ? h.told?.filter((e) => !f.market || (e as { slab_address: string | null }).slab_address === f.market) : [], error: f.kind === "unresolved_fill" ? down("events") : null, enabled: true }) };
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
  vi.stubGlobal("fetch", async (u: string) => new Response(JSON.stringify(String(u).includes("/lean/candles") ? { candles: [4, 2, 1].map((x) => ({ t: Date.now() - x * HOUR, c: "90000000" })) } : {}), { status: 200 }));
});
afterEach(() => { cleanup(); vi.unstubAllEnvs(); vi.unstubAllGlobals(); });
/** A buys 10 at 100, B sells 10 at 100; both closed against each other at 90 (one row, the buyer's); A sells 10 at 90; then A's short is taken away in the ended market, without a row */
const life = () => [row("A", "short", 90, 3), row("B", "long", 90, 4), row("B", "short", 100, 5), row("A", "long", 100, 5)];

it("a market that has ended, or is ending: no line, the sentence", async () => {
  for (const status of [1, 2, 3]) { const draw = show(status); h.trades = life(); draw(); await sentence(); expect(screen.queryByText("Against traders")).toBeNull(); cleanup(); }
});
it("control: a market that runs, every trade there: the line, and who holds what", async () => {
  const draw = show(0, 10n * U); h.trades = [row("A", "long", 100, 5)]; draw(); await line(); expect(screen.queryByTestId("pool-line-unknown")).toBeNull(); expect(screen.queryByTestId("pool-holders-unknown")).toBeNull(); expect(screen.getByTestId("creator-against").textContent).toMatch(/\$1,000\.00.*\$100/);
});
it.each(["events", "trades"])("the list of %s answered once and does not any more: no line, no holders, the sentence", async (down) => {
  const draw = show(0, 10n * U); h.trades = [row("A", "long", 100, 5)]; h.down = down; draw(); await sentence(); expect(screen.queryByText("Against traders")).toBeNull(); expect(screen.getByTestId("pool-holders-unknown")).toBeTruthy();
});
it("a close is told of that has no row, there or in a market that is not named: no line, no holders, the sentence for both", async () => {
  for (const at of ["here", null]) {
    const draw = show(0, 10n * U); h.trades = [row("A", "long", 100, 5)]; h.told = [{ kind: "unresolved_fill", slab_address: at && h.id }]; draw(); await sentence();
    expect(screen.queryByText("Against traders")).toBeNull(); expect(screen.getByTestId("pool-holders-unknown").textContent).toMatch(/not known/); cleanup();
  }
});
it("the events are still on their way: neither a figure nor the sentence", async () => {
  const draw = show(0, 10n * U); h.trades = [row("A", "long", 100, 5)]; h.told = undefined; draw(); await screen.findByTestId("creator-result"); await new Promise((r) => setTimeout(r, 50));
  for (const id of ["pool-line-unknown", "pool-holders-unknown"]) expect(screen.queryByTestId(id)).toBeNull(); expect(screen.queryByText("Against traders")).toBeNull();
});
