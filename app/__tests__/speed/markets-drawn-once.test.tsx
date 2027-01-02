// @vitest-environment happy-dom
/** /markets is drawn once, in its order: the rows of the first picture stay until what was traded is answered */
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { act, cleanup, render, renderHook, screen } from "@testing-library/react";
import { PublicKey } from "@solana/web3.js";
import { SWRConfig } from "swr";

const s = vi.hoisted(() => ({ markets: {} as Record<string, unknown>, day: null as unknown, stats: null as Promise<unknown> | null }));
vi.mock("next/navigation", () => ({ useParams: () => ({}), useRouter: () => ({ push: () => {} }), usePathname: () => "/markets" }));
vi.mock("@/hooks/useWalletCompat", () => ({ useWalletCompat: () => ({ publicKey: null, connected: false }), useConnectionCompat: () => ({ connection: null }) }));
vi.mock("@/components/lean/app/pages/portfolio/names", () => ({ useNamed: () => () => ({ name: "X", mint: null, per: 1n }) }));
vi.mock("@/components/lean/app/LeanAppProvider", async (o) => ({ ...(await o<object>()),
  useLeanApp: () => ({ adapter: {}, info: { quoteDecimals: 6 }, error: null, connection: {}, addons: { loaded: true, caps: {}, ctx: null, error: null } }),
  useLeanMarkets: () => ({ refresh: async () => {}, busy: null, status: null, actionError: null, loaded: true, addonsError: null, error: null, ...s.markets }),
  useLeanAccount: () => ({ wallet: null, quoteDecimals: 6 }) }));
import LeanMarkets from "@/components/lean/app/pages/LeanMarkets";
import { useIndexStats } from "@/hooks/lean/useIndexStats";
import { bootScript } from "@/lib/engine/snapshot";

const key = (n: number) => new PublicKey(new Uint8Array(32).fill(n)), A = key(7), B = key(8);
const market = (address: PublicKey, asset: string) => ({ address, label: asset, asset, displaySymbol: asset, markPrice: 1_000_000n, funding: { kind: "none", rule: "" }, relayCfg: null, limits: null, limitsInput: null, riskCfg: null, position: null, nowSlot: 0n, trading: { stage: "ready", lpEquity: 0n, lpAuth: null }, oracle: { dtSlots: 1n, maxStalenessSlots: 1000n } });
const json = (j: unknown) => new Response(JSON.stringify(j), { headers: { "content-type": "application/json" } });
const picture = (painted: boolean) => { const a = document.createElement("a"); a.id = "first"; a.setAttribute("data-early-row", ""); if (painted) a.setAttribute("data-painted", ""); document.body.append(a); };
const Fresh = ({ children }: { children: React.ReactNode }) => <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>{children}</SWRConfig>;
const open = async () => { render(<Fresh><LeanMarkets /></Fresh>); await act(async () => { await vi.advanceTimersByTimeAsync(10); }); };
const rows = () => screen.queryAllByTestId("lean-market-row").map((r) => r.textContent ?? ""), frame = () => screen.queryByTestId("lean-early-rows");
let answer: (j: unknown) => void;
beforeEach(() => {
  vi.useFakeTimers(); s.markets = { items: [market(A, "AAA"), market(B, "BBB")] }; const coming = new Promise<unknown>((r) => { answer = r; });
  vi.stubGlobal("fetch", vi.fn(async (u: string) => (String(u).includes("index-stats") ? json(await coming) : json({ markets: {} }))));
});
afterEach(() => { cleanup(); vi.useRealTimers(); vi.unstubAllGlobals(); document.body.innerHTML = ""; });

it("the first rows stay until the traded volume is answered, and the first list drawn is in its order", async () => {
  picture(true); await open(); expect(frame()).toBeTruthy(); expect(rows()).toEqual([]);
  await act(async () => { answer({ volume: { [A.toBase58()]: 1, [B.toBase58()]: 900 } }); await vi.advanceTimersByTimeAsync(10); });
  expect(frame()).toBeNull(); expect(rows()[0]).toContain("BBB"); expect(rows()[1]).toContain("AAA");
});
it("no answer: the list stands after three seconds all the same", async () => {
  picture(true); await open(); await act(async () => { await vi.advanceTimersByTimeAsync(2_900); }); expect(rows()).toEqual([]);
  await act(async () => { await vi.advanceTimersByTimeAsync(200); }); expect(rows()).toHaveLength(2);
});
it("where no first rows with prices stand (the page was come to from another one) nothing waits", async () => { picture(false); await open(); expect(rows()).toHaveLength(2); });
it("our own day's figures alone do not answer what was traded", async () => {
  const r = renderHook(() => useIndexStats(), { wrapper: Fresh }); await act(async () => { await vi.advanceTimersByTimeAsync(10); });
  expect([r.result.current.pending, r.result.current.volumePending]).toEqual([false, true]); await act(async () => { answer({}); await vi.advanceTimersByTimeAsync(10); }); expect(r.result.current.volumePending).toBe(false);
});
it("what was traded is asked for by the <head> script, once, and the list takes that answer; an answer that failed is asked for again", async () => {
  const stats = () => (fetch as unknown as ReturnType<typeof vi.fn>).mock.calls.filter((c) => String(c[0]).includes("index-stats")).length, boot = (path: string) => { window.history.replaceState(null, "", path); new Function(bootScript(undefined))(); };
  boot("/"); expect(stats()).toBe(0); boot("/markets"); expect(stats()).toBe(1); answer({ volume: { [B.toBase58()]: 900 } }); await vi.advanceTimersByTimeAsync(50);
  picture(true); await open(); expect(stats()).toBe(1); expect(rows()[0]).toContain("BBB"); cleanup();
  const ok = fetch; vi.stubGlobal("fetch", vi.fn(async () => { throw new Error("down"); })); boot("/markets"); await vi.advanceTimersByTimeAsync(50); vi.stubGlobal("fetch", ok); await open(); expect(stats()).toBe(2); expect(rows()[0]).toContain("BBB");
  window.history.replaceState(null, "", "/"); delete (window as unknown as Record<string, unknown>).__LEAN_BOOT__;
});
it("an early answer that hangs is asked for anew after two seconds, and not waited for longer", async () => {
  const stats = () => (fetch as unknown as ReturnType<typeof vi.fn>).mock.calls.filter((c) => String(c[0]).includes("index-stats")).length; answer({ volume: { [B.toBase58()]: 900 } });
  (window as unknown as Record<string, unknown>).__LEAN_BOOT__ = { t0: Date.now(), stats: new Promise(() => {}) }; picture(true); await open(); expect(stats()).toBe(0);
  await act(async () => { await vi.advanceTimersByTimeAsync(2_100); }); expect(stats()).toBe(1); expect(rows()[0]).toContain("BBB"); delete (window as unknown as Record<string, unknown>).__LEAN_BOOT__;
});
it("an early answer that is only late is still taken when it comes before the new one, also when the new one fails", async () => {
  const stats = () => (fetch as unknown as ReturnType<typeof vi.fn>).mock.calls.filter((c) => String(c[0]).includes("index-stats")).length, was = fetch;
  for (const anew of [() => new Promise<Response>(() => {}), async () => { throw new Error("down"); }]) {
    vi.stubGlobal("fetch", vi.fn((u: string) => (String(u).includes("index-stats") ? anew() : (was as (x: string) => Promise<Response>)(u)))); let give: (v: unknown) => void = () => {};
    (window as unknown as Record<string, unknown>).__LEAN_BOOT__ = { t0: Date.now(), stats: new Promise((r) => { give = r; }) }; picture(true); await open(); await act(async () => { await vi.advanceTimersByTimeAsync(2_500); }); expect(stats()).toBe(1);
    give({ volume: { [B.toBase58()]: 900 } }); await act(async () => { await vi.advanceTimersByTimeAsync(50); }); expect(rows()[0]).toContain("BBB"); cleanup();
  }
  delete (window as unknown as Record<string, unknown>).__LEAN_BOOT__;
});
