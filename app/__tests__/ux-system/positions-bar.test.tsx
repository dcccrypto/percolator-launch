// @vitest-environment happy-dom
/** F41: the open positions in one line under the header, on every page but the trade page; nothing without any, and its room is there before they are read when this browser knows of some. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render, screen } from "@testing-library/react";
import { Keypair, PublicKey } from "@solana/web3.js";

const U = 1_000_000n;
const h = vi.hoisted(() => ({ path: "/markets", wallet: null as unknown, rows: undefined as unknown[] | undefined, items: [] as unknown[], unread: false }));
vi.mock("next/navigation", () => ({ usePathname: () => h.path }));
vi.mock("next/dynamic", async () => { const { default: Bar } = await vi.importActual<{ default: () => JSX.Element }>("@/components/lean/app/PositionsBar"); return { default: (load: () => unknown) => (/PositionsBar/.test(String(load)) ? Bar : () => null) }; });
vi.mock("@/components/lean/app/LeanAppProvider", () => ({ useLeanApp: () => ({ addons: { ctx: null } }), useLeanAccount: () => ({ wallet: h.wallet, tokenBalance: null }) }));
vi.mock("@/components/lean/app/shared", async (o) => ({ ...(await o<object>()), usePositions: () => ({ rows: h.rows, markets: { items: h.items }, account: { wallet: h.wallet } }), walletUnread: () => h.unread }));
vi.mock("@/hooks/lean/addons/useMarketNames", () => ({ useOldNames: () => () => undefined }));
import { Shell } from "@/components/lean/shell/Shell";
import { WALLET_MS } from "@/components/lean/shell/PositionsRoom";
import { bootScript } from "@/lib/engine/snapshot";

const row = (label: string, o: object = {}) => { const address = Keypair.generate().publicKey, item = { address, label, asset: label, markPrice: U, unitExp: -6 }; return { key: address.toBase58(), item, name: label, side: "long", notional: 50n * U, pnl: 0n, since: { pnl: 2n * U, bps: 100n }, health: { status: "ok" }, ...o }; };
const have = (...rows: ReturnType<typeof row>[]) => { h.rows = rows; h.items = rows.map((r) => r.item); };
const show = () => render(<Shell><p>page</p></Shell>), kept = () => document.documentElement.hasAttribute("data-held"), chips = () => screen.getAllByTestId("positions-bar-chip");
beforeEach(() => { vi.stubGlobal("fetch", vi.fn(async () => { throw new Error("no network"); })); h.path = "/markets"; h.wallet = Keypair.generate().publicKey; h.rows = undefined; h.items = []; h.unread = false; localStorage.clear(); document.documentElement.removeAttribute("data-held"); });
afterEach(() => { cleanup(); vi.useRealTimers(); vi.unstubAllGlobals(); });

describe("the open positions under the header", () => {
  it.each(["/", "/markets", "/portfolio", "/create", "/faucet", "/analytics", "/developers"])("are on %s: market, side, profit, no word while nothing is wrong, and a press goes there", (path) => {
    h.path = path; const r = row("PENGU", { side: "short", since: { pnl: -2_140_000n, bps: -175n } }); have(r); show();
    const c = chips()[0]!; expect(c.getAttribute("href")).toBe(`/trade/${r.key}`); expect(c.textContent).toBe("PENGUShort-$2.14");
  });
  it("are not on the trade page, which shows them itself", () => { h.path = "/trade/abc"; have(row("RAY")); show(); expect(screen.queryByTestId("positions-room")).toBeNull(); });
  it("nothing without a wallet, and nothing without a position", () => { h.wallet = null; show(); expect(screen.queryByTestId("positions-bar")).toBeNull(); cleanup(); h.wallet = PublicKey.default; have(); show(); expect(screen.getByTestId("positions-room").textContent).toBe(""); expect(kept()).toBe(false); });
  it("what is in danger stands first and says so, then the largest; a price that moves changes no place", () => {
    const a = row("AAA", { notional: 10n * U }), b = row("BBB", { notional: 90n * U }), c = row("CCC", { notional: 5n * U, health: { status: "near" } }); have(a, b, c); const v = show();
    const names = () => chips().map((x) => x.textContent!.slice(0, 3)); expect(names()).toEqual(["CCC", "BBB", "AAA"]); expect(chips()[0]!.textContent).toMatch(/liquidation/i);
    have({ ...a, notional: 500n * U }, b, { ...c, health: { status: "ok" } }); v.rerender(<Shell><p>page</p></Shell>); expect(names()).toEqual(["CCC", "BBB", "AAA"]);
    have(b, c, a); v.rerender(<Shell><p>page</p></Shell>); expect(names()).toEqual(["CCC", "BBB", "AAA"]); // a new read lists them in another order
    have(a, c); v.rerender(<Shell><p>page</p></Shell>); have(a, b, c); v.rerender(<Shell><p>page</p></Shell>); expect(names()).toEqual(["CCC", "BBB", "AAA"]); // missing from one read and back
    // another wallet in the same markets has its own places: its danger stands first
    h.wallet = new PublicKey(new Uint8Array(32).fill(7)); have(a, { ...b, health: { status: "near" } } as PositionRow, { ...c, health: { status: "ok" } } as PositionRow); v.rerender(<Shell><p>page</p></Shell>); expect(names()).toEqual(["BBB", "AAA", "CCC"]); h.wallet = PublicKey.default;
  });
  it("says once that funding is not in the profits, and a live price past the liquidation is a danger here too", () => {
    have(row("AAA", { live: { state: "live", px: 55n * U, at: 0 }, health: { status: "ok", side: "long", liqPrice: 60n * U, liquidatable: false } }), row("BBB")); show(); expect(chips()[0]!.textContent).toBe("AAALong+$2.00Price past liquidation"); expect(screen.getAllByTestId("positions-bar-before-funding")).toHaveLength(1); expect(screen.getByTestId("positions-bar-before-funding").compareDocumentPosition(chips()[0]!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy(); cleanup(); // before what scrolls out of sight
    have(row("AAA", { parts: { funding: 1n } })); show(); expect(screen.queryByTestId("positions-bar-before-funding")).toBeNull();
  });
  it("a profit that is not known is a dash, and no sum is made of it", () => { have(row("AAA"), row("BBB", { since: null, pnl: null })); show(); expect(chips()[1]!.textContent + chips()[0]!.textContent).toContain("–"); expect(screen.getByTestId("positions-bar-all").textContent).toBe("Your positions2 open"); });
});
describe("its room", () => {
  const boot = () => { const s = document.createElement("script"); s.textContent = bootScript(undefined); new Function(s.textContent)(); };
  it("is kept from the first picture on when there were positions the last time, and while they are read; it goes when there are none", () => {
    have(row("RAY")); show(); expect(kept()).toBe(true); cleanup(); document.documentElement.removeAttribute("data-held");
    boot(); expect(kept()).toBe(true); h.rows = undefined; const v = show(); expect(kept()).toBe(true); expect(screen.getByTestId("positions-bar-waits")).toBeTruthy();
    have(); h.unread = true; v.rerender(<Shell><p>page</p></Shell>); expect(kept()).toBe(true); // a list that is short of a market says nothing about none
    h.unread = false; h.rows = []; v.rerender(<Shell><p>page</p></Shell>); expect(kept()).toBe(false); boot(); expect(kept()).toBe(false);
  });
  it("goes when no wallet comes back", () => { vi.useFakeTimers(); localStorage.setItem("lean-held", "1"); boot(); h.wallet = null; show(); expect(kept()).toBe(true); act(() => { vi.advanceTimersByTime(WALLET_MS + 10); }); expect(kept()).toBe(false); });
});
