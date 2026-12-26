// @vitest-environment happy-dom
/** /markets: a token stands there once, with its deepest market; the others open under it. A market of your own or with your position is never hidden. */
import { describe, it, expect, vi, afterEach } from "vitest";
import { render, screen, cleanup, fireEvent } from "@testing-library/react";
import { Keypair, PublicKey } from "@solana/web3.js";
import type { MarketItem } from "@/lib/engine/addons/views/read";
import { foldSameToken } from "@/lib/engine/addons/views/same-token";
import { fixtureLimits } from "./addons/limits-fixture";

const me = vi.hoisted(() => ({ key: null as unknown })), U = 1_000_000n;
me.key = Keypair.generate().publicKey;
const K = (n: number) => new PublicKey(new Uint8Array(32).fill(n)), at = (n: number) => K(n).toBase58();
const mk = (n: number, mint: string | undefined, money: bigint, o: object = {}): MarketItem => ({ address: K(n), label: `M${n}`, asset: "FART", mint, markPrice: U, funding: { kind: "none", rule: "" }, relayCfg: null, limits: null,
  limitsInput: { ...fixtureLimits, lpEquity: money * U }, riskCfg: K(n), position: null, creator: K(99), margins: { imBps: 1000n, mmBps: 500n, tradeFeeBps: 10n }, ...o } as unknown as MarketItem);
const held = { position: { side: "long", notional: U } };
const state: { items: MarketItem[] } = { items: [] };
vi.mock("next/navigation", () => ({ useParams: () => ({}), useRouter: () => ({ push: () => {} }), usePathname: () => "/markets" }));
vi.mock("@/hooks/useWalletCompat", () => ({ useWalletCompat: () => ({ publicKey: me.key, connected: true }), useConnectionCompat: () => ({ connection: null }) }));
vi.mock("@/components/lean/app/LeanAppProvider", async (orig) => ({
  ...(await orig<object>()),
  useLeanApp: () => ({ adapter: {}, info: { quoteDecimals: 6 }, error: null, connection: {}, addons: { loaded: true, caps: {}, ctx: null, error: null } }),
  useLeanMarkets: () => ({ items: state.items, busy: null, status: null, actionError: null, loaded: true, addonsError: null, error: null }),
  useLeanAccount: () => ({ actions: { busy: null }, wallet: me.key, quoteDecimals: 6, vault: null, account: null }),
  useLeanAppFaucet: () => ({ enabled: false, checked: true, busy: false, msg: null, claim: async () => {} }),
}));
import LeanMarkets from "@/components/lean/app/pages/LeanMarkets";
afterEach(cleanup);
/** the markets on the page, top to bottom */
const ids = () => [...document.querySelectorAll('[data-testid="lean-markets-table"] a[href^="/trade/"]')].map((a) => a.getAttribute("href")!.split("/").pop()!).filter((x, i, l) => l.indexOf(x) === i);

describe("one token, one line", () => {
  it("the deepest first, by the mint and not by the name; kinds and own markets stay apart", () => {
    const rows = foldSameToken([mk(1, "A", 10n), mk(3, "B", 1n), mk(2, "A", 500n), mk(6, undefined, 9n), mk(4, "A", 70n), mk(5, "A", 5n, held), mk(7, undefined, 9n), mk(8, "A", 900n, { status: 1 })], (x) => !!x.position, (x) => (x.status ? "ended" : "live"));
    expect(rows.map((r) => [r.it.label, r.more.map((x) => x.label)])).toEqual([["M2", ["M4", "M1"]], ["M3", []], ["M6", []], ["M5", []], ["M7", []], ["M8", []]]);
  });
  it("on the page the others open under it; one that I hold a position in or made stands by itself", () => {
    state.items = [mk(1, "A", 10n), mk(2, "A", 500n), mk(3, "A", 70n), mk(4, "A", 5n, held), mk(5, "A", 6n, { creator: me.key })];
    render(<LeanMarkets />);
    expect([...ids()].sort()).toEqual([at(2), at(4), at(5)].sort());
    expect(screen.getByTestId("lean-markets-more").textContent).toBe("Show 2 more markets on this token, with less liquidity");
    fireEvent.click(screen.getByTestId("lean-markets-more")); expect(ids()).toHaveLength(5); expect(ids().indexOf(at(3))).toBe(ids().indexOf(at(2)) + 1);
    fireEvent.click(screen.getByTestId("lean-markets-more")); expect(ids()).toHaveLength(3);
  });
  it("a search by address still finds a folded one", () => {
    state.items = [mk(1, "A", 10n), mk(2, "A", 500n)]; render(<LeanMarkets />);
    fireEvent.change(screen.getByTestId("lean-markets-search"), { target: { value: at(1) } });
    expect(ids()).toEqual([at(1)]); expect(screen.queryByTestId("lean-markets-more")).toBeNull();
  });
});
