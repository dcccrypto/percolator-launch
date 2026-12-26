/** With a wallet the list from the page file may lack the wallet's own markets: empty then is "still loading", never "no markets yet". */
import { describe, it, expect, vi, afterEach } from "vitest";
import { render, screen, cleanup } from "@testing-library/react";
import { Keypair } from "@solana/web3.js";

const key = Keypair.generate().publicKey;
const state: { items: unknown[] | undefined; early: unknown[] | undefined } = { items: undefined, early: [] };
vi.mock("next/navigation", () => ({ useParams: () => ({}), useRouter: () => ({ push: () => {} }), usePathname: () => "/markets" }));
vi.mock("@/hooks/useWalletCompat", () => ({ useWalletCompat: () => ({ publicKey: key, connected: true }), useConnectionCompat: () => ({ connection: null }) }));
vi.mock("@/components/lean/app/LeanAppProvider", async (orig) => ({
  ...(await orig<object>()),
  useLeanApp: () => ({ adapter: {}, info: { quoteDecimals: 6 }, error: null, connection: {}, addons: { loaded: true, caps: {}, ctx: null, error: null } }),
  useLeanMarkets: () => ({ items: state.items, early: state.early, busy: null, status: null, actionError: null, loaded: true, addonsError: null, error: null }),
  useLeanAccount: () => ({ actions: { busy: null }, wallet: key, quoteDecimals: 6, vault: null, account: null }),
  useLeanAppFaucet: () => ({ enabled: false, checked: true, busy: false, msg: null, claim: async () => {} }),
}));
import LeanMarkets from "@/components/lean/app/pages/LeanMarkets";
afterEach(cleanup);

describe("the list page with a wallet", () => {
  it("says loading while only the page file's empty list is there, and says empty once the live list is", () => {
    const { rerender } = render(<LeanMarkets />);
    expect(screen.queryByTestId("lean-markets-empty")).toBeNull();
    expect(screen.getByTestId("lean-markets-loading")).toBeTruthy();
    state.items = []; state.early = undefined;
    rerender(<LeanMarkets />);
    expect(screen.getByTestId("lean-markets-empty")).toBeTruthy();
  });
});
