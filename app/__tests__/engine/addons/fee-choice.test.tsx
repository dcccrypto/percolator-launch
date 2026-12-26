// @vitest-environment happy-dom
/** One fee split and no choice (decided 26 Dec): on the launch page, on the finished page, in what is sent; and the fees into the liquidity. What the programs do with it: second-cfg.it.test.ts */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { Keypair } from "@solana/web3.js";
import { SWRConfig } from "swr";
const h = vi.hoisted(() => ({ wallet: {} as object, flow: vi.fn(), unfinished: [] as unknown[], splits: null as object | null, chain: null as object | null, add: vi.fn() }));
vi.mock("@/hooks/useWalletCompat", () => ({ useWalletCompat: () => h.wallet }));
vi.mock("@/lib/engine/addons/views/enable", async (o) => ({ ...(await o<object>()), readEnableChain: async () => { if (!h.chain) throw new Error("not read"); return h.chain; } }));
vi.mock("@/components/wallet/ConnectButton", () => ({ ConnectButton: () => <button>Connect</button> }));
vi.mock("@/lib/engine/addons/token-launch", async (o) => ({ ...(await o<object>()), launchTokenFlow: (...a: unknown[]) => h.flow(...a), unfinishedHere: async () => h.unfinished }));
vi.mock("@/lib/engine/addons/launcher/earnings", async (o) => ({ ...(await o<object>()), readSplits: async () => h.splits }));
vi.mock("@/lib/engine/addons/launcher/reinvest", async (o) => ({ ...(await o<object>()), addFeesFlow: (...a: unknown[]) => h.add(...a) }));
import { LaunchTokenPanel } from "@/components/lean/addons/LaunchTokenPanel";
import { FeesToLiquidity } from "@/components/lean/addons/FeesToLiquidity";
import { rememberFeesTo, wantsLiquidity } from "@/lib/engine/addons/launcher/reinvest";
import type { Earnings } from "@/lib/engine/addons/launcher/earnings";
import { U } from "@/lib/engine/addons/token-launch";
import { __forgetTypedForTest } from "@/hooks/lean/useTypedAmount";
import { resetFeedCache } from "@/lib/feeds/client";

const key = () => Keypair.generate().publicKey, me = key(), mint = key().toBase58(), feed = key().toBase58(), cfg = key(), ctx = { conn: { getAccountInfo: async () => null }, dep: { launcher: { program: key(), cfg, cfgBuffer: key() }, pushFeed: {} } } as never;
const waits = { bufDelay: 4_500n, bufCooldown: 150n }, wallet = { protocolBps: 2_000n, bufferBps: 1_200n, ...waits }, buffer = { protocolBps: 2_000n, bufferBps: 8_000n, ...waits };
const token = { mint, symbol: "BONK", name: "BONK coin", icon: null, decimals: 5, priceUsd: 0.000023, liquidityUsd: 80_000, holders: 1_234, topHoldersPct: 31.4, pools: ["Raydium SOL"], ageHours: 100, check: { status: "ok", tier: "thin", flags: [], reasons: [] } };
const json = (x: object) => new Response(JSON.stringify(x), { status: 200 });
const api = async (url: string, init?: RequestInit) => (url.startsWith("/api/lean/tokens") ? json({ tokens: [token], results: [token] }) : init?.method === "POST" ? json({ status: "exists", feed, mint, symbol: "BONK", displaySymbol: "1MBONK", unitExp: -12, tier: "thin", oiCapUsd: 22_500, spreadBps: 150, flags: [], reasons: [] }) : json({ program: "p", set: "s", feeds: [] }));
const tick = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
const open = async () => { render(<SWRConfig value={{ provider: () => new Map() }}><LaunchTokenPanel ctx={ctx} usdcBalance={5_000n * U} mint={mint} /></SWRConfig>); await tick(600); expect(screen.getByTestId("launch-token")).toBeTruthy(); };
const text = (id: string) => screen.queryByTestId(id)?.textContent ?? null, sent = () => (h.flow.mock.calls[0]![1] as { choices: { feesTo?: string } }).choices;
beforeEach(() => { vi.useFakeTimers(); vi.stubGlobal("fetch", vi.fn(api)); resetFeedCache(); __forgetTypedForTest(); window.localStorage.clear(); window.history.replaceState(null, "", "/create"); h.flow.mockReset(); h.add.mockReset(); h.unfinished = []; h.chain = null; h.splits = { wallet, buffer }; h.wallet = { publicKey: me, signTransaction: async (t: unknown) => t, signAllTransactions: async (t: unknown) => t }; });
afterEach(() => { cleanup(); vi.useRealTimers(); vi.unstubAllGlobals(); });

describe("the launch page: one fee split", () => {
  for (const second of [false, true]) it(`no choice is shown and none is sent, ${second ? "also where a second config exists" : "without a second config"}; the finished page says the creator's part`, async () => {
    h.splits = { wallet, buffer: second ? buffer : null }; const market = key().toBase58(); let done!: (x: object) => void; h.flow.mockReturnValue(new Promise((r) => { done = r; })); await open();
    expect(document.querySelector('[data-testid^="fee-choice"], [data-testid="launch-rewards"]')).toBeNull(); expect(document.body.textContent).not.toMatch(/fees go to/i); expect(text("launch-split")).toBe("Fees: you 68%, buffer 12%, protocol 20%");
    fireEvent.click(screen.getByTestId("launch-submit")); await tick(10); expect("feesTo" in sent()).toBe(false);
    await act(async () => { done({ market, record: key().toBase58(), state: { stage: "ready" }, signatures: [] }); await vi.advanceTimersByTimeAsync(50); });
    expect(text("done-fee")).toContain("68% of it is yours, see My markets"); expect(wantsLiquidity(market)).toBe(false);
  });
  it("a launch that was begun under the second config is finished under it, and its pages say so", async () => {
    let done!: (x: object) => void; const choices = { spreadBps: "150", lpAmount: `${500n * U}`, bufAmount: `${200n * U}`, feesTo: "buffer" }, record = key().toBase58();
    h.unfinished = [{ launch: { record, market: key().toBase58(), mint, symbol: "BONK", relay: "x", at: 0, until: null, chose: choices }, state: { stage: "market" }, unsure: false }]; await open();
    expect(text(`launch-unfinished-${record}`)).toContain("Your share of the fees goes to its loss buffer."); h.flow.mockReturnValue(new Promise((r) => { done = r; })); fireEvent.click(screen.getByTestId("launch-finish")); await tick(10); expect(sent().feesTo).toBe("buffer");
    await act(async () => { done({ market: key().toBase58(), record, state: { stage: "ready" }, signatures: [] }); await vi.advanceTimersByTimeAsync(50); }); expect(text("done-fee")).toContain("80% of it goes to the loss buffer, none to you");
  });
});

describe("fees into the liquidity, on My markets", () => {
  const e = (claimable: bigint, claimed: bigint): Earnings => ({ market: key(), record: key(), creator: me, claimable, claimed, shareBps: 6_800n, bufferBps: 1_200n, buffered: 0n, bufferWaits: 0n });
  const state = (o: object = {}) => ({ stage: "ready", lpEquity: 1_000n * U, lpAuth: me, cfg: { lpAuth: me, lpPortfolio: key() }, walletBalance: 100n * U, ...o });
  const show = async (x: Earnings) => { render(<SWRConfig value={{ provider: () => new Map() }}><FeesToLiquidity ctx={ctx} wallet={me} e={x} after={async () => {}} /></SWRConfig>); await tick(10); };
  it("open at once where that was the choice at launch once, else one press away; the amount filled in is what waits, and what was paid is said", async () => {
    const x = e(500_000n, 3_250_000n), id = x.market.toBase58(); h.chain = state(); await show(x); expect(screen.queryByTestId(`fees-in-add-${id}`)).toBeNull(); fireEvent.click(screen.getByTestId(`fees-in-open-${id}`)); await tick(10);
    expect((screen.getByTestId(`fees-in-amount-${id}`) as HTMLInputElement).value).toBe("0.5"); expect(text(`fees-in-paid-${id}`)).toBe("Paid to your wallet so far: $3.25"); expect(text(`fees-in-${id}`)).toContain("all of it stays in"); cleanup(); rememberFeesTo(id, "liquidity"); await show(x); expect(screen.getByTestId(`fees-in-add-${id}`)).toBeTruthy();
  });
  it("one press sends the amount on screen once, and says what went in", async () => {
    const x = e(500_000n, 0n), id = x.market.toBase58(); rememberFeesTo(id, "liquidity"); h.chain = state(); h.add.mockImplementation(async (_d: unknown, a: { amount: bigint }) => ({ signature: "s", amount: a.amount })); await show(x);
    const b = screen.getByTestId(`fees-in-add-${id}`); fireEvent.click(b); fireEvent.click(b); await tick(50); expect(h.add).toHaveBeenCalledTimes(1); expect(h.add.mock.calls[0]![1]).toMatchObject({ market: x.market, record: x.record, amount: 500_000n }); expect(text(`fees-in-said-${id}`)).toBe("$0.50 is in your liquidity now."); await tick(2_000);
  });
  it("nothing to add, too much, a market that is over: words, and no press", async () => {
    const none = e(0n, 0n); rememberFeesTo(none.market.toBase58(), "liquidity"); h.chain = state(); await show(none); expect(text(`fees-in-none-${none.market.toBase58()}`)).toBe("Nothing waits in the market now."); expect((screen.getByTestId(`fees-in-add-${none.market.toBase58()}`) as HTMLButtonElement).disabled).toBe(true); cleanup();
    const x = e(U, 0n), id = x.market.toBase58(), off = () => (screen.getByTestId(`fees-in-add-${id}`) as HTMLButtonElement).disabled; rememberFeesTo(id, "liquidity"); await show(x); expect(off()).toBe(false); fireEvent.change(screen.getByTestId(`fees-in-amount-${id}`), { target: { value: "101.01" } }); await tick(1); expect(off()).toBe(true); expect(text(`fees-in-problem-${id}`)).toContain("Your wallet has 101"); cleanup(); __forgetTypedForTest();
    h.chain = state({ closed: true }); await show(x); expect(off()).toBe(true); expect(h.add).not.toHaveBeenCalled();
  });
  it("money of one's own goes in by typing it, up to what the wallet has with the fees", async () => {
    const x = e(0n, 10n * U), id = x.market.toBase58(); rememberFeesTo(id, "liquidity"); h.chain = state(); h.add.mockImplementation(async (_d: unknown, a: { amount: bigint }) => ({ signature: "s", amount: a.amount })); await show(x);
    fireEvent.change(screen.getByTestId(`fees-in-amount-${id}`), { target: { value: "10" } }); await tick(1); fireEvent.click(screen.getByTestId(`fees-in-add-${id}`)); await tick(50); expect(h.add.mock.calls[0]![1]).toMatchObject({ amount: 10n * U }); await tick(2_000);
  });
});
