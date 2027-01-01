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
const h = vi.hoisted(() => ({ wallet: null as unknown, items: [] as unknown[], trades: [] as unknown[], events: [] as unknown[], market: [] as unknown[], earned: null as unknown, asked: [] as string[], id: "" }));
vi.mock("next/navigation", () => ({ useParams: () => ({ market: h.id }), useRouter: () => ({ push: () => {}, prefetch: () => {} }), usePathname: () => "/x" }));
vi.mock("@/hooks/useWalletCompat", () => ({ useWalletCompat: () => ({ publicKey: h.wallet, connected: true }), useConnectionCompat: () => ({ connection: null }) }));
vi.mock("@/hooks/lean/useLeanIndexer", async (o) => {
  const real = await o<typeof import("@/hooks/lean/useLeanIndexer")>();
  return { ...real, useIndexerTrades: () => { h.asked.push("trades"); return { rows: real.tradeRowsOf({ trades: h.trades }), error: null, enabled: true }; }, useIndexerEvents: (f: { actor?: string | null }) => ({ rows: f.actor ? h.events : h.market, error: null, enabled: true }) };
});
vi.mock("@/components/lean/addons/CreatorEarnings", async (o) => ({ ...(await o<object>()), useEarnings: () => ({ data: h.earned ? new Map([[h.id, h.earned]]) : undefined, error: null, mutate: () => {} }) }));
vi.mock("@/hooks/lean/addons/useMarketNames", async (o) => ({ ...(await o<object>()), useOldNames: () => () => undefined }));
vi.mock("@/components/lean/app/LeanAppProvider", async (o) => ({
  ...(await o<object>()),
  useLeanApp: () => ({ adapter: {}, info: { quoteDecimals: 6 }, error: null, connection: {}, addons: { loaded: true, caps: {}, ctx: null, error: null } }),
  useLeanMarkets: () => ({ items: h.items, busy: null, status: null, actionError: null, loaded: true, addonsError: null, error: null, lpResults: [], pressCount: 0, enableTrading: () => {} }),
  useLeanAccount: () => ({ actions: { busy: null }, wallet: h.wallet, quoteDecimals: 6, vault: null, account: null }),
}));
import LeanCreatorMarket, { Result } from "@/components/lean/app/pages/LeanCreatorMarket";
import { fixtureLimits } from "../engine/addons/limits-fixture";

let n = 0;
const row = (trader: string, side: string, price: number, hours: number) => ({ slab_address: h.id, trader, side, size: "10000000", price, fee: 0, tx_signature: `s${++n}`, leg_index: 0, is_liquidation: false, created_at: new Date(Date.now() - hours * HOUR).toISOString(), kind: "trade" });
/** `open`: units long that the chain says traders hold; the vault holds $10,000, its owner put $9,000 in */
const show = async (status: number, open: bigint, trades: () => object[], /** more of the market */ more: (me: unknown) => object = () => ({})) => {
  const at = Keypair.generate().publicKey, me = Keypair.generate().publicKey, lp = Keypair.generate().publicKey; h.id = at.toBase58(); h.wallet = me; h.trades = trades();
  h.events = [{ kind: "collateral_deposit", subject: lp.toBase58(), amount: `${9_000n * U}`, signature: "d", slab_address: null, actor: me.toBase58(), detail: {} }];
  const limitsInput = { ...fixtureLimits, cfg: { ...fixtureLimits.cfg, lpAuth: me, lpPortfolio: lp, rcLong: open }, lpSigned: -open, market: { ...fixtureLimits.market, status, oiLong: open, oiShort: open } };
  h.items = [{ address: at, label: "AAA", asset: "AAA", markPrice: 100n * U, unitExp: 0, funding: { kind: "none" }, relayCfg: null, limits: null, limitsInput, riskCfg: Keypair.generate().publicKey, lpAuth: me, position: null, nowSlot: 1n, status, baseListed: true, halted: false, ...more(me) }];
  render(<SWRConfig value={{ provider: () => new Map() }}><LeanCreatorMarket /></SWRConfig>); await screen.findByTestId("creator-result"); await act(async () => { await new Promise((r) => setTimeout(r, 120)); });
};
const text = (id: string) => screen.getByTestId(id).textContent;
beforeEach(() => {
  Object.assign(h, { asked: [], market: [], earned: null }); vi.stubEnv("NEXT_PUBLIC_LEAN_INDEXER_URL", "https://indexer.test");
  vi.stubGlobal("fetch", async (u: string) => { h.asked.push(String(u)); return new Response(JSON.stringify(String(u).includes("/lean/candles") ? { candles: [4, 2, 1].map((x) => ({ t: Date.now() - x * HOUR, c: "90000000" })) } : {}), { status: 200 }); });
});
afterEach(() => { cleanup(); vi.unstubAllEnvs(); vi.unstubAllGlobals(); });
/** A buys 10 at 100, B sells 10 at 100; closed against each other at 90: one row, the buyer's; A sells 10 at 90; the market ends and A's short is cleared without a row: the line said 0 where it was -100 */
const life = () => [row("A", "short", 90, 3), row("B", "long", 90, 4), row("B", "short", 100, 5), row("A", "long", 100, 5)];

it.each([["a market that runs, with an open position", 0, 10n * U, () => [row("A", "long", 100, 5)]], ["one that has ended, with a clear that has no row", 1, 0n, life], ["one without any trade", 0, 0n, () => []]] as const)("%s: no line, no list of holders, no caption, no empty box and no word about them", async (_n, status, open, trades) => {
  await show(status, open, trades as () => object[]); const all = screen.getByTestId("creator-page").textContent!;
  expect(all).not.toMatch(/against traders|who holds|their profit|not known|not complete/i); for (const id of ["pool-chart", "pool-holder", "pool-line-unknown", "pool-holders-unknown"]) expect(screen.queryByTestId(id)).toBeNull();
  expect(h.asked.filter((x) => /trades|candles/.test(x))).toEqual([]); // nothing on this page reads the trades
  const last = screen.getByTestId("creator-result").lastElementChild!.lastElementChild!; expect(last.textContent).toMatch(/Taken out/); // the card ends with its figures
});
it("the other figures are as before: the vault, what was put in and taken out, its result, both sides, a price move", async () => {
  await show(0, 10n * U, () => [row("A", "long", 100, 5)]);
  expect([text("creator-result-worth"), text("creator-result-put"), text("creator-result-taken")].join()).toMatch(/^\$10,000\.00,.*\$9,000\.00,.*\$0\.00$/);
  expect([text("creator-long"), text("creator-short")].join()).toMatch(/\$1,000\.00,.*\$0\.00$/); expect([text("pool-risk-up"), text("pool-risk-down")]).toEqual(["$100.00", "$100.00"]); expect(text("creator-pool")).toMatch(/^Vault\$10,000\.00/);
});
it("an ended market with trades still open: its last price stands, so nothing is said of what a move of it would do", async () => {
  await show(1, 10n * U, () => []); expect(screen.queryByTestId("pool-risk")).toBeNull(); expect(screen.queryByTestId("creator-result-moves")).toBeNull(); expect(text("creator-long")).toMatch(/1,000\.00/); cleanup();
  await show(0, 10n * U, () => []); expect(screen.getByTestId("pool-risk")).toBeTruthy(); expect(text("creator-result-moves")).toBe("Changes with the price while $1,000.00 of trades are open.");
});
it("an emptied vault: the box that opens the market again, and once its closing date has come only that it has closed", async () => {
  for (const [now, box] of [[4n, true], [5n, false]] as const) {
    await show(0, 0n, () => [], (me) => ({ creator: me, trading: { stage: "no-liquidity", lpEquity: 0n, lpAuth: me }, lock: { end: 5n, now } })); const said = text("creator-stage")!;
    expect([/open the market again/.test(said), said.includes("This market has closed, and its vault is empty")]).toEqual([box, !box]); cleanup();
  }
});
it("nobody holds a position: that is said from the chain, not from the trades", async () => { await show(0, 0n, () => [row("A", "long", 100, 5)]); expect(text("creator-against")).toMatch(/Nobody holds a position now\./); });

/** figures that need the chain: given to the card as the page gives them */
it("Vault result, Net and Fees to you are the sums of their parts; one that is not known is a dash, one that is read a \"…\", never $0.00", () => {
  const lp = Keypair.generate().publicKey.toBase58(), move = (kind: string, usd: bigint) => ({ kind, subject: lp, amount: `${usd * U}`, signature: kind, detail: {} }); h.events = [move("collateral_withdraw", 500n), move("collateral_deposit", 9_000n)];
  const says = (worth: bigint | null | undefined, fees: bigint | null | undefined) => { render(<Result sent={[]} pool={10_000n * U} worth={worth} lpPortfolio={lp} launcher={null} fees={fees} waits={3n * U} />); const t = ["creator-result-pool", "creator-result-fees", "creator-result-net"].map((id) => text(id)!.match(/([+−-]?\$[\d,.]+|–|…)$/)![1]); cleanup(); return t; };
  expect(says(10_000n * U, 12n * U)).toEqual(["+$1,500.00", "$12.00", "$1,515.00"]); expect(says(8_000n * U, 12n * U)[0]).toMatch(/^[−-]\$500\.00$/); expect(says(null, null)).toEqual(["–", "–", "–"]); expect(says(undefined, undefined)).toEqual(["…", "…", "…"]);
});
it("Spread and size cost: what the fills say, and a dash when one of them cannot be told", async () => {
  // 10 bought at $100.20 with this market's spread of 0.2 %: $2 of it is the vault's (pool-book.test.ts has the rule itself)
  const fill = (d: object = {}) => ({ kind: "fill", subject: "p", amount: `${10n * U}`, detail: { taker_buys: true, fill_qty: `${10n * U}`, exec_price_e6: "100200000", evt_gate: { w_after: `${10n * U}`, n_cap: `${1_000n * U}`, rc_long: `${10n * U}`, rc_short: "0" }, ...d } }), born = { kind: "market_created", subject: null, amount: null };
  const earn = () => { h.earned = { market: Keypair.generate().publicKey, get creator() { return h.wallet; }, claimable: 2n * U, claimed: 5n * U, intoLiquidity: 0n, liquidityWaits: 0n, liquidityBps: 0n, shareBps: 1_000n }; };
  earn(); h.market = [fill(), born]; await show(0, 10n * U, () => []); expect(text("creator-paid-in")).toMatch(/\$2\.00$/); cleanup();
  earn(); h.market = [fill({ fill_qty: null }), born]; await show(0, 10n * U, () => []); expect(text("creator-paid-in")).toMatch(/–$/);
});
