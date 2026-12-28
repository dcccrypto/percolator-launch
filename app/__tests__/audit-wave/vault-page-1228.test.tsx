// @vitest-environment happy-dom
/**
 * The vault owner's page makes no claim about what the vault won or lost against traders, and names no holders: both were sums over the trade rows, and the record of a market's trades is not always whole
 * (councils app10 and app11: a line with a wrong amount). Everything else on the page comes from the chain or from the vault's own deposits and withdrawals, and is as before
 */
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { act, cleanup, render, screen } from "@testing-library/react";
import { Keypair } from "@solana/web3.js";
import { SWRConfig } from "swr";

const U = 1_000_000n, HOUR = 3_600_000;
const h = vi.hoisted(() => ({ wallet: null as unknown, items: [] as unknown[], trades: [] as unknown[], events: [] as unknown[], asked: [] as string[], id: "" }));
vi.mock("next/navigation", () => ({ useParams: () => ({ market: h.id }), useRouter: () => ({ push: () => {}, prefetch: () => {} }), usePathname: () => "/x" }));
vi.mock("@/hooks/useWalletCompat", () => ({ useWalletCompat: () => ({ publicKey: h.wallet, connected: true }), useConnectionCompat: () => ({ connection: null }) }));
vi.mock("@/hooks/lean/useLeanIndexer", async (o) => {
  const real = await o<typeof import("@/hooks/lean/useLeanIndexer")>();
  return { ...real, useIndexerTrades: () => { h.asked.push("trades"); return { rows: real.tradeRowsOf({ trades: h.trades }), error: null, enabled: true }; }, useIndexerEvents: (f: { actor?: string | null }) => ({ rows: f.actor ? h.events : [], error: null, enabled: true }) };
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
/** `open`: units long that the chain says traders hold; the vault holds $10,000, its owner put $9,000 in */
const show = async (status: number, open: bigint, trades: () => object[]) => {
  const at = Keypair.generate().publicKey, me = Keypair.generate().publicKey, lp = Keypair.generate().publicKey; h.id = at.toBase58(); h.wallet = me; h.trades = trades();
  h.events = [{ kind: "collateral_deposit", subject: lp.toBase58(), amount: `${9_000n * U}`, signature: "d", slab_address: null, actor: me.toBase58(), detail: {} }];
  const limitsInput = { ...fixtureLimits, cfg: { ...fixtureLimits.cfg, lpAuth: me, lpPortfolio: lp, rcLong: open }, lpSigned: -open, market: { ...fixtureLimits.market, status, oiLong: open, oiShort: open } };
  h.items = [{ address: at, label: "AAA", asset: "AAA", markPrice: 100n * U, unitExp: 0, funding: { kind: "none" }, relayCfg: null, limits: null, limitsInput, riskCfg: Keypair.generate().publicKey, lpAuth: me, position: null, nowSlot: 1n, status, baseListed: true, halted: false }];
  render(<SWRConfig value={{ provider: () => new Map() }}><LeanCreatorMarket /></SWRConfig>); await screen.findByTestId("creator-result"); await act(async () => { await new Promise((r) => setTimeout(r, 120)); });
};
const text = (id: string) => screen.getByTestId(id).textContent;
beforeEach(() => {
  Object.assign(h, { asked: [] }); vi.stubEnv("NEXT_PUBLIC_LEAN_INDEXER_URL", "https://indexer.test");
  vi.stubGlobal("fetch", async (u: string) => { h.asked.push(String(u)); return new Response(JSON.stringify(String(u).includes("/lean/candles") ? { candles: [4, 2, 1].map((x) => ({ t: Date.now() - x * HOUR, c: "90000000" })) } : {}), { status: 200 }); });
});
afterEach(() => { cleanup(); vi.unstubAllEnvs(); vi.unstubAllGlobals(); });
/** A buys 10 at 100, B sells 10 at 100; closed against each other at 90: one row, the buyer's; A sells 10 at 90; the market ends and A's short is cleared without a row: the line said 0 where it was -100 */
const life = () => [row("A", "short", 90, 3), row("B", "long", 90, 4), row("B", "short", 100, 5), row("A", "long", 100, 5)];

it.each([["a market that runs, with an open position", 0, 10n * U, () => [row("A", "long", 100, 5)]], ["one that has ended, with a clear that has no row", 1, 0n, life], ["one without any trade", 0, 0n, () => []]] as const)("%s: no line, no list of holders, no caption, no empty box and no word about them", async (_n, status, open, trades) => {
  await show(status, open, trades as () => object[]); const all = screen.getByTestId("creator-page").textContent!;
  expect(all).not.toMatch(/against traders|who holds|their profit|not known|not complete/i); for (const id of ["pool-chart", "pool-holder", "pool-line-unknown", "pool-holders-unknown"]) expect(screen.queryByTestId(id)).toBeNull();
  expect(h.asked.filter((x) => /trades|candles/.test(x))).toEqual([]); // nothing on this page reads the trades
  const last = screen.getByTestId("creator-result").lastElementChild!.lastElementChild!; expect(last.textContent).toMatch(/Fees to you/); // the card ends with its figures
});
it("the other figures are as before: the vault, what was put in and taken out, its result, both sides, a price move", async () => {
  await show(0, 10n * U, () => [row("A", "long", 100, 5)]);
  expect([text("creator-result-worth"), text("creator-result-put"), text("creator-result-taken")].join()).toMatch(/^\$10,000\.00,.*\$9,000\.00,.*\$0\.00$/);
  expect([text("creator-long"), text("creator-short")].join()).toMatch(/\$1,000\.00,.*\$0\.00$/); expect([text("pool-risk-up"), text("pool-risk-down")]).toEqual(["$100.00", "$100.00"]); expect(text("creator-pool")).toMatch(/^Vault\$10,000\.00/);
});
it("nobody holds a position: that is said from the chain, not from the trades", async () => { await show(0, 0n, () => [row("A", "long", 100, 5)]); expect(text("creator-against")).toMatch(/Nobody holds a position now\./); });
