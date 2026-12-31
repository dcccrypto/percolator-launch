// @vitest-environment happy-dom
/**
 * What the creator started a market with stays in its insurance fund while the market runs, as this site shows it: on the pages and in the box that asks for money.
 * The amounts are the fund's: a receipt of $300 of which $200 came in at the launch.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { SWRConfig } from "swr";
import { Keypair, PublicKey } from "@solana/web3.js";
import { tradingStateOf } from "@/lib/engine/addons/views/enable";
import { fundingView, PREM_ZERO } from "@/lib/engine/addons/views/funding";
import type { MarketItem } from "@/lib/engine/addons/views/read";
import type { RelayCfg } from "@/lib/engine/addons/views/types";
import { fixtureLimits } from "./limits-fixture";

const h = vi.hoisted(() => ({ stakes: [] as unknown[], asked: [] as unknown[], events: [] as unknown[] | null, items: [] as unknown[], now: null as unknown, short: false, closed: [] as unknown[] }));
const U = 1_000_000n, me = Keypair.generate().publicKey, key = () => Keypair.generate().publicKey, market = key(), M = market.toBase58(), W = me.toBase58();
vi.mock("@percolator/lean", async (orig) => ({ ...(await orig<object>()), readStake: async () => ({ stake: h.now ?? h.stakes[0] }), poolRequestIxs: async (_c: unknown, _k: unknown, a: { shares?: bigint }) => { h.asked.push(a.shares ?? "all"); return []; } }));
vi.mock("@/lib/engine/addons/my-money", () => ({ readBuffers: async () => h.stakes }));
vi.mock("@/lib/engine/indexer-url", () => ({ indexerUrl: () => "https://history.test" }));
vi.mock("next/navigation", () => ({ useParams: () => ({ market: M }), useRouter: () => ({ push: () => {} }), usePathname: () => "/stake" }));
vi.mock("@/hooks/useWalletCompat", () => ({ useWalletCompat: () => ({ publicKey: me, connected: true }), useConnectionCompat: () => ({ connection: null }) }));
vi.mock("@/lib/engine/addons/context", async (orig) => ({ ...(await orig<object>()), runPlan: async (_d: unknown, _l: string, plan: () => Promise<unknown>) => { await plan(); return { signature: "s" }; } }));
vi.mock("@/lib/engine/addons/buffer", async (orig) => ({ ...(await orig<object>()), readBuffer: async () => ({ money: 200_000_000n, closed: false, withdrawDelaySlots: 150n, cooldownSlots: 0n }) }));
vi.mock("@/lib/engine/addons/views/stake", async (orig) => ({ ...(await orig<object>()), readFunds: async () => ({ funds: [{ market: new (await import("@solana/web3.js")).PublicKey(M), money: 200_000_000n, shut: null, shareBps: null, payer: null, withdrawDelaySlots: 150n, cooldownSlots: 0n }], unread: 0 }) }));
vi.mock("@/lib/engine/addons/views/read", async (orig) => ({ ...(await orig<object>()), listIncomplete: () => h.short, closedMarketsOf: () => h.closed }));
vi.mock("@/lib/engine/addons/views/lp-withdraw", async (orig) => ({ ...(await orig<object>()), readLiquidity: async () => null }));
vi.mock("@/components/lean/app/pages/portfolio/names", () => ({ useNamed: () => () => ({ name: "M", mint: null, listed: true, per: 1n }) }));
vi.mock("@/components/wallet/ConnectButton", () => ({ ConnectButton: () => null }));
vi.mock("@/components/lean/app/LeanAppProvider", () => ({
  useLeanApp: () => ({ adapter: {}, info: { quoteDecimals: 6 }, error: null, connection: {}, addons: { loaded: true, caps: {}, ctx: { conn: {}, dep: {}, lean: { deployment: { programs: { percolator: me, insuranceModule: me }, dex: me } } }, error: null } }),
  useLeanMarkets: () => ({ items: h.items, lpResults: [], pressCount: 0, busy: null, status: null, actionError: null, loaded: true, addonsError: null, error: null }),
  useLeanAccount: () => ({ actions: { busy: null }, wallet: me, quoteDecimals: 6, vault: null, tokenBalance: 0n }),
}));
import { BufferPanel } from "@/components/lean/addons/BufferPanel";
import LeanMyMarkets from "@/components/lean/app/pages/LeanMyMarkets";
import LeanStake from "@/components/lean/app/pages/LeanStake";
import LeanCreatorMarket from "@/components/lean/app/pages/LeanCreatorMarket";
import { MarketInfo } from "@/components/lean/app/trade/MarketInfo";
import OwnerNotices from "@/components/lean/app/OwnerNotices";
import { __forgetTypedForTest } from "@/hooks/lean/useTypedAmount";
import { planBufferAsk } from "@/lib/engine/addons/buffer";

const ctx = { conn: {}, dep: {}, lean: { deployment: { programs: { percolator: key(), insuranceModule: key() }, dex: key() } } } as never;
const stake = (dollars: bigint, money = dollars) => { const shares = dollars * U - 1_000n; return { address: key(), receipt: { shares }, pool: { market, withdrawDelaySlots: 150n, cooldownSlots: 0n, slot: 1_000n, cash: money * U, money: money * U, pool: { totalShares: dollars * U } }, worth: (shares * money) / dollars, cooldownUntil: 0n, request: null }; };
const paid = (amount: bigint, slot: number) => ({ kind: "buffer_deposit", amount: `${amount}`, slot, ix_index: 0, actor: W, slab_address: M });
const fm = { markPrice: 100n * U, lastOracleSlot: 1000n, maxMoveBps: 5n, fundingCfg: 100n << 16n | 100n << 32n, maxOi: 1_000_000n, oiLong: 5n, oiShort: 5n, rawBasisLong: 5n, rawBasisShort: 5n, activeLegs: 2n, maxStaleness: 600n, premiumRaw: PREM_ZERO };
const relay = { mode: 1, version: 3, fundCarry: 0n, carrySign: 0, halt: 0, multBps: 10_000n, minFundDt: 0n, cumFundE6: 0n, crankCount: 0n, lastPushSlot: 0n } as unknown as RelayCfg;
const running = (o: Partial<MarketItem> = {}): MarketItem => ({
  address: market, label: "M", markPrice: 100n * U, funding: fundingView(relay, fm, 1040n), relayCfg: PublicKey.default, limits: null, limitsInput: fixtureLimits, coreState: fm as never, status: 0,
  riskCfg: key(), position: null, nowSlot: 300n, creator: me, launchedBy: me, record: null, trading: tradingStateOf({ cfg: { lpAuth: me }, lpEquity: 1_000n * U }), margins: { imBps: 1000n, mmBps: 500n, tradeFeeBps: 10n }, ...o,
});
const page = (el: React.ReactElement) => render(<SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>{el}</SWRConfig>);
/** `own` is what the pages say of the wallet's market; a panel that knows no such thing offers everything */
const panel = (own: unknown = "runs") => page(<BufferPanel {...({ ctx, wallet: me, market, own } as never as React.ComponentProps<typeof BufferPanel>)} />);
beforeEach(() => {
  h.stakes = []; h.asked = []; h.events = []; h.items = []; h.now = null; h.short = false; h.closed = []; __forgetTypedForTest();
  vi.stubGlobal("fetch", async (u: string) => (String(u).includes("buffer_deposit") ? (h.events ? new Response(JSON.stringify({ events: h.events })) : new Response("", { status: 500 })) : new Response(JSON.stringify({ events: [] }))));
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });
const settled = () => new Promise((r) => setTimeout(r, 40));
const box = (v: string) => fireEvent.change(screen.getByTestId("buffer-out-amount"), { target: { value: v } }), go = () => screen.getByTestId("buffer-out-submit") as HTMLButtonElement;

describe("what a creator sees of their own stake", () => {
  it("the starting stake: no Withdraw; what the site does and whose rule it is stand under the figure; nothing is called locked", async () => {
    h.stakes = [stake(200n)]; h.events = [paid(200n * U, 5)]; panel();
    await waitFor(() => expect(screen.getByTestId("buffer-row").textContent).toContain("$199.99 stays in while the market runs. A rule of this site for now."));
    await settled(); expect(screen.queryByTestId("buffer-ask")).toBeNull(); expect(document.body.innerHTML).not.toMatch(/locked/i);
  });
  it("with more on top, the box gives at most what is above the starting stake, and asks for no more shares than that", async () => {
    h.stakes = [stake(300n)]; h.events = [paid(200n * U, 5), paid(100n * U, 9)]; panel();
    await waitFor(() => expect(screen.getByTestId("buffer-row").textContent).toContain("stays in"));
    fireEvent.click(await screen.findByTestId("buffer-ask")); expect(screen.getByTestId("buffer-out-box").textContent).toContain("$100.00 of it can be withdrawn");
    box("101"); expect(go().disabled).toBe(true); expect(screen.getByTestId("buffer-out-problem").textContent).toContain("You can withdraw up to $100.00.");
    fireEvent.click(screen.getByTestId("buffer-out-max")); expect((screen.getByTestId("buffer-out-amount") as HTMLInputElement).value).toBe("100"); fireEvent.click(go());
    await waitFor(() => expect(h.asked).toEqual([100n * U]));
  });
  it("the box asks for no share of the starting stake when a loss was paid after the page was drawn, and the deposit box says what of new money comes back", async () => {
    h.stakes = [stake(300n)]; h.now = stake(300n, 299n); h.events = [paid(200n * U, 5)]; panel();
    await waitFor(() => expect(screen.getByTestId("buffer-row").textContent).toContain("stays in"));
    fireEvent.click(screen.getByTestId("buffer-deposit")); expect(screen.getByTestId("buffer-in-box").textContent).toContain("You can ask to withdraw what you add on top of the stake you started with; it pays");
    fireEvent.click(screen.getByTestId("buffer-ask")); fireEvent.click(screen.getByTestId("buffer-out-max")); fireEvent.click(go()); await waitFor(() => expect(h.asked).toEqual([100n * U]));
  });
  it("with two receipts, which one holds the starting stake does not turn on the order in which they were read", async () => {
    h.events = [paid(200n * U, 5)]; const two = [stake(200n), stake(50n)], seen: string[][] = [];
    for (const order of [two, [...two].reverse()]) { h.stakes = order; panel(); await waitFor(() => expect(screen.getAllByTestId("buffer-stays")[0]!.textContent).toContain("stays in while")); seen.push(screen.getAllByTestId("buffer-row").map((r) => r.textContent ?? "")); cleanup(); }
    expect(seen[1]).toEqual(seen[0]);
  });
  it("a loss paid between the page and the press never takes shares of the starting stake", async () => {
    const s = stake(300n); h.stakes = [s]; h.now = stake(300n, 299n); // the same receipt, a dollar lost
    await planBufferAsk(ctx, { receipt: s.address, owner: me, amount: 100n * U, shown: s.worth, had: s.receipt.shares, keep: 200n * U - 1_000n } as never);
    expect(h.asked).toEqual([100n * U]); // not the 100.33 million shares that $100 would take now
  });
});

describe("the pages that show a stake", () => {
  it("My markets: the card of the creator's running market offers no Withdraw on the starting stake", async () => {
    h.stakes = [stake(200n)]; h.events = [paid(200n * U, 5)]; h.items = [running()]; page(<LeanMyMarkets />);
    await screen.findByTestId("buffer-row"); await settled(); expect(screen.queryByTestId("buffer-ask")).toBeNull();
  });
  it("Stake: nor does 'Your stakes', also for a market the app took off its lists", async () => {
    h.stakes = [stake(200n)]; h.events = [paid(200n * U, 5)]; h.items = [running({ creator: null, unlisted: true })]; page(<LeanStake />);
    await screen.findByTestId("buffer-row"); await settled(); expect(screen.queryByTestId("buffer-ask")).toBeNull();
  });
  it("Stake: nor the box that a fund's row opens", async () => {
    h.stakes = [stake(200n)]; h.events = [paid(200n * U, 5)]; h.items = [running()]; page(<LeanStake />);
    fireEvent.click((await screen.findAllByTestId("fund-open"))[0]!); await waitFor(() => expect(screen.getAllByTestId("buffer-stays")).toHaveLength(2)); await settled(); expect(screen.queryByTestId("buffer-ask")).toBeNull();
  });
  it("My markets: nor the list of stakes under the cards, where a market that the app took off its lists stands", async () => {
    h.stakes = [stake(200n)]; h.events = [paid(200n * U, 5)]; h.items = [running({ creator: null, unlisted: true, trading: tradingStateOf({ cfg: { lpAuth: key() }, lpEquity: 1_000n * U }) })]; page(<LeanMyMarkets />);
    await screen.findByTestId("buffer-stakes"); await waitFor(() => expect(screen.getByTestId("buffer-stays").textContent).toContain("stays in while")); await settled(); expect(screen.queryByTestId("buffer-ask")).toBeNull();
  });
  it("a market missing from a list that came back short is not taken for somebody else's; one that is gone offers everything", async () => {
    h.stakes = [stake(200n)]; h.events = [paid(200n * U, 5)]; h.short = true; page(<LeanStake />);
    await waitFor(() => expect(screen.getByTestId("buffer-stays").textContent).toBe("Reading the market. Nothing is offered until then.")); expect(screen.queryByTestId("buffer-ask")).toBeNull(); cleanup();
    h.closed = [{ market: new PublicKey(M), creator: me, riskCfg: null, lpAuth: null, holds: false }]; page(<LeanStake />); await screen.findByTestId("buffer-ask"); expect(screen.queryByTestId("buffer-stays")).toBeNull();
  });
  it("Stake: somebody else's market, and an ended and settled one, offer the whole stake", async () => {
    h.stakes = [stake(200n)]; h.events = [paid(200n * U, 5)]; h.items = [running({ creator: key(), launchedBy: key() })]; page(<LeanStake />);
    await screen.findByTestId("buffer-ask"); cleanup();
    h.items = [running({ status: 2 })]; page(<LeanStake />); await screen.findByTestId("buffer-ask");
  });
  const stays = async () => { await waitFor(() => expect(screen.getByTestId("buffer-stays").textContent).toContain("$199.99 stays in while the market runs.")); await settled(); expect(screen.queryByTestId("buffer-ask")).toBeNull(); };
  it("the creator page of the market", async () => { h.stakes = [stake(200n)]; h.events = [paid(200n * U, 5)]; h.items = [running()]; page(<LeanCreatorMarket />); await stays(); });
  it("the trade page's insurance fund, once opened", async () => {
    h.stakes = [stake(200n)]; h.events = [paid(200n * U, 5)]; const it0 = running({ record: key() }); h.items = [it0];
    page(<MarketInfo it={it0} m={{ items: h.items, busy: null, status: null, enableTrading: () => {} } as never} />);
    const d = screen.getByTestId("buffer-add") as HTMLDetailsElement; d.open = true; fireEvent(d, new Event("toggle")); await stays();
  });
  it("the header says nothing 'can be withdrawn' for a request this site does not offer", async () => {
    const all = { ...stake(200n), request: { shares: 200n * U - 1_000n, most: 200n * U, unlockSlot: 900n } };
    h.stakes = [all]; h.items = [running()]; page(<OwnerNotices />); await settled(); await settled(); expect(screen.queryByTestId("owner-notices-button")).toBeNull(); cleanup();
    h.items = [running({ status: 2 })]; page(<OwnerNotices />); fireEvent.click(await screen.findByTestId("owner-notices-button")); expect(document.body.textContent).toContain("Your stake in M's insurance fund can be withdrawn");
  });
});
