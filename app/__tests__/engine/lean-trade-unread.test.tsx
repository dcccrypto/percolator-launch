// @vitest-environment happy-dom
/** /trade/<market> when the list was only partly read: it says so, instead of telling a creator (or a visitor with a shared link) that the market does not exist. */
import { describe, it, expect, vi, afterEach } from "vitest";
import { render, screen, cleanup } from "@testing-library/react";
import { PublicKey } from "@solana/web3.js";

const s = vi.hoisted(() => ({ incomplete: false, unchecked: null as string | null }));
vi.mock("next/navigation", () => ({ useParams: () => ({}), useRouter: () => ({ push: () => {} }), usePathname: () => "/trade" }));
vi.mock("@/hooks/useWalletCompat", () => ({ useWalletCompat: () => ({ publicKey: null, connected: false }), useConnectionCompat: () => ({ connection: null }) }));
vi.mock("@/lib/engine/addons/views/read", async (orig) => ({ ...(await orig<typeof import("@/lib/engine/addons/views/read")>()), listIncomplete: () => s.incomplete, feedUnchecked: (_: unknown, m: string) => s.unchecked === m }));
vi.mock("@/components/lean/app/LeanAppProvider", async (orig) => ({
  ...(await orig<typeof import("@/components/lean/app/LeanAppProvider")>()),
  useLeanApp: () => ({ adapter: {}, info: { quoteDecimals: 6 }, error: null, connection: {}, addons: { loaded: true, caps: {}, ctx: null, error: null } }),
  useLeanMarkets: () => ({ items: [], busy: null, status: null, actionError: null, loaded: true, addonsError: null, error: null }),
  useLeanAccount: () => ({ actions: { busy: null }, wallet: null, quoteDecimals: 6, vault: null, account: null }),
}));
import LeanTrade from "@/components/lean/app/pages/LeanTrade";
const market = new PublicKey(new Uint8Array(32).fill(7)).toBase58();
afterEach(() => { cleanup(); s.incomplete = false; s.unchecked = null; });

describe("a market that is not in the list", () => {
  it("part of the list could not be read: says so and does not claim the market is missing", () => {
    s.incomplete = true;
    render(<LeanTrade market={market} />);
    expect(screen.getByTestId("lean-trade-unread").textContent).toMatch(/could not be loaded right now/);
    expect(screen.queryByTestId("lean-trade-not-found")).toBeNull();
  });
  it("the feed list could not be read and this market may be a user token's: says so, not 'not found'", () => {
    s.unchecked = market;
    render(<LeanTrade market={market} />);
    expect(screen.getByTestId("lean-trade-unread")).toBeTruthy();
    expect(screen.queryByTestId("lean-trade-not-found")).toBeNull();
  });
  it("the whole list was read: not found", () => {
    render(<LeanTrade market={market} />);
    expect(screen.getByTestId("lean-trade-not-found")).toBeTruthy();
    expect(screen.queryByTestId("lean-trade-unread")).toBeNull();
  });
});
