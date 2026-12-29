// @vitest-environment happy-dom
/** launch#4241, found and written by 0x-SquidSol: the finished page of wallet A after wallet B has launched another token on the same page. */
import { it, expect, vi, beforeEach, afterEach } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { Keypair } from "@solana/web3.js";
const h = vi.hoisted(() => ({ wallet: {} as object, flow: vi.fn() }));
vi.mock("@/hooks/useWalletCompat", () => ({ useWalletCompat: () => h.wallet }));
vi.mock("@/lib/engine/addons/views/enable", async (o) => ({ ...(await o<object>()), readEnableChain: async () => { throw new Error("not read"); } }));
vi.mock("@/components/wallet/ConnectButton", () => ({ ConnectButton: () => <button>Connect</button> }));
vi.mock("@/lib/engine/addons/launcher/earnings", async (o) => ({ ...(await o<object>()), readSplit: async () => { throw new Error("not read"); } }));
vi.mock("@/lib/engine/addons/token-launch", async (o) => ({ ...(await o<object>()), launchTokenFlow: (...a: unknown[]) => h.flow(...a), unfinishedHere: async () => [] }));
import { SWRConfig } from "swr";
import { LaunchTokenPanel } from "@/components/lean/addons/LaunchTokenPanel";
import { U } from "@/lib/engine/addons/token-launch";
import { FINISH_AGAIN } from "@/lib/engine/addons/token-launch/flow";
import { resetFeedCache } from "@/lib/feeds/client";
const key = () => Keypair.generate().publicKey, A = key(), B = key(), good = key().toBase58(), other = key().toBase58(), feed = key().toBase58(), ctx = { conn: {}, dep: { launcher: {}, pushFeed: {} } } as never;
const token = (mint: string, symbol: string) => ({ mint, symbol, name: `${symbol} coin`, icon: null, decimals: 5, priceUsd: 0.000023, liquidityUsd: 80_000, holders: 1_234, topHoldersPct: 31.4, pools: ["Raydium SOL"], ageHours: 100, check: { status: "ok", tier: "thin", flags: [], reasons: [] } });
const json = (x: object) => new Response(JSON.stringify(x), { status: 200 });
const api = vi.fn(async (url: string, init?: RequestInit) => {
  if (url.startsWith("/api/lean/tokens")) return json({ results: [token(good, "BONK"), token(other, "WIF")] });
  if (init?.method === "POST") { const mint = (JSON.parse(init.body as string) as { mint: string }).mint; return json({ status: "exists", feed, mint, symbol: "X", displaySymbol: "X", unitExp: -12, tier: "thin", flags: [], oiCapUsd: 5_000, spreadBps: 200, priceUsd: 0.000023 }); }
  return json({ program: "p", set: "s", feeds: [] });
});
const tick = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
const as = (k: typeof A) => ({ publicKey: k, signTransaction: async (t: unknown) => t, signAllTransactions: async (t: unknown) => t });
beforeEach(() => { vi.useFakeTimers(); resetFeedCache(); h.flow.mockReset(); h.wallet = as(A); vi.stubGlobal("fetch", api); });
afterEach(() => { cleanup(); vi.useRealTimers(); vi.unstubAllGlobals(); });
const pick = async (mint: string) => { fireEvent.change(screen.getByTestId("token-search"), { target: { value: "tok" } }); await tick(400); fireEvent.click(screen.getByTestId(`token-pick-${mint}`)); await tick(50); };
const ui = (unopened?: Parameters<typeof LaunchTokenPanel>[0]["unopened"]) => <SWRConfig value={{ provider: () => new Map() }}><LaunchTokenPanel ctx={ctx} usdcBalance={5_000n * U} unopened={unopened} /></SWRConfig>;

for (const withB of [false, true]) it(`A launched BONK; B ${withB ? "launched WIF" : "only looked"}; back to A`, async () => {
  const market = key().toBase58(); h.flow.mockResolvedValueOnce({ market, record: key().toBase58(), state: {}, signatures: [] }).mockRejectedValueOnce(new Error("User rejected the request."));
  const r = render(ui()); await tick(1); await pick(good); fireEvent.click(screen.getByTestId("launch-submit")); await tick(50);
  const was = screen.getByTestId("launch-done").textContent!;
  h.wallet = as(B); r.rerender(ui()); await tick(50); expect(screen.queryByTestId("launch-done")).toBeNull();
  if (withB) { fireEvent.click(screen.getByTestId("launch-change")); await tick(50); await pick(other); fireEvent.click(screen.getByTestId("launch-submit")); await tick(50); }
  h.wallet = as(A); r.rerender(ui()); await tick(50);
  const done = screen.getByTestId("launch-done");
  const now = done.textContent!; console.log(`${withB ? "B launched WIF" : "B only looked"}: "${was.slice(0, 24)}" then "${now.slice(0, 24)}"; the market behind it is A's: ${done.getAttribute("data-market") === market}`);
  expect(done.getAttribute("data-market")).toBe(market); expect(now).toBe(was); expect(screen.getByTestId("done-mint").textContent).toContain(good.slice(0, 4));
});

it("A pressed Finish launch, B launches another token on the same page: A's second press is still its yes, and what runs for A is still a finish", async () => {
  const half = [{ record: key().toBase58(), market: key().toBase58(), mint: good, symbol: "BONK" }], finish = () => fireEvent.click(screen.getByTestId("launch-finish")), another = () => (h.flow.mock.calls.at(-1)![1] as { another?: boolean }).another;
  h.flow.mockRejectedValueOnce(new Error(FINISH_AGAIN()[0]!)).mockRejectedValueOnce(new Error("User rejected the request.")).mockReturnValueOnce(new Promise(() => {})).mockRejectedValueOnce(new Error("User rejected the request."));
  const r = render(ui(half)); await tick(1); finish(); await tick(50); expect(another()).toBeUndefined();
  const launchesB = async () => { h.wallet = as(B); r.rerender(ui()); await tick(50); if (!screen.queryByTestId("launch-submit")) await pick(other); fireEvent.click(screen.getByTestId("launch-submit")); await tick(50); h.wallet = as(A); r.rerender(ui(half)); await tick(50); };
  await launchesB(); finish(); await tick(50); expect(another()).toBe(true); expect(h.flow).toHaveBeenCalledTimes(3);
  await launchesB(); expect(h.flow).toHaveBeenCalledTimes(4); expect(screen.getByTestId("launch-finishing").textContent).toMatch(/^Finishing BONK: /);
});

it("A's launch of BONK still runs, B picks WIF, back to A: the page names what runs, not what B picked; then BONK is finished", async () => {
  let end: (x: object) => void = () => {}; h.flow.mockImplementationOnce((d: { onStage: (s: string) => void }) => { d.onStage("open"); return new Promise((ok) => { end = ok; }); });
  const r = render(ui()), panel = () => screen.getByTestId("launch-panel").textContent!; await tick(1); await pick(good); fireEvent.click(screen.getByTestId("launch-submit")); await tick(50);
  expect(screen.getByTestId("launch-token").textContent).toContain("BONK"); expect(screen.queryByTestId("launch-finishing")).toBeNull();
  h.wallet = as(B); r.rerender(ui()); await tick(50); fireEvent.click(screen.getByTestId("launch-change")); await tick(50); await pick(other); expect(panel()).toContain("WIF");
  h.wallet = as(A); r.rerender(ui()); await tick(50); expect(screen.getByTestId("launch-finishing").textContent).toBe("Launching BONK."); expect(panel()).not.toContain("WIF"); expect(screen.getAllByTestId("launch-steps")).toHaveLength(1);
  end({ market: key().toBase58(), record: key().toBase58(), state: {}, signatures: [] }); await tick(50); expect(screen.getByTestId("launch-done").textContent).toContain("BONK");
});
