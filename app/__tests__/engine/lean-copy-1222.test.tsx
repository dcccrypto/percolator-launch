// @vitest-environment happy-dom
/** ui-lp-withdraw-1222 copy fixes (display only): the vault says an open withdrawal request does not expire; the direct stake panel no longer says it is first-loss protected. */
import { describe, it, expect, vi, afterEach } from "vitest";
import { render, screen, cleanup } from "@testing-library/react";
import { Keypair } from "@solana/web3.js";

const me = Keypair.generate().publicKey;
vi.mock("next/navigation", () => ({ useParams: () => ({}), useRouter: () => ({ push: () => {} }), usePathname: () => "/earn" }));
vi.mock("@/components/lean/app/LeanAppProvider", () => ({
  useLeanApp: () => ({ adapter: {}, info: { quoteDecimals: 6 }, error: null, connection: {}, addons: { loaded: true, caps: { earnTranches: false, bufferTranche: false, longTailVaultListed: false }, ctx: null, error: null } }),
  useLeanMarkets: () => ({ items: [], busy: null, status: null, actionError: null, loaded: true, addonsError: null, error: null }),
  useLeanAccount: () => ({ actions: { busy: null, status: null, error: null }, wallet: me, quoteDecimals: 6, vault: { nav: 1_000_000n, sharePriceE6: 1_000_000n, withdrawDelaySlots: 150n, receipt: null } }),
}));
import LeanEarn from "@/components/lean/app/pages/LeanEarn";
afterEach(cleanup);

describe("copy fixes", () => {
  it("/earn vault: an open withdrawal request does not expire", () => {
    render(<LeanEarn />);
    expect(screen.getByTestId("lean-earn-vault-request-note").textContent).toMatch(/does not expire: you can complete it any time after the wait/);
  });
});
