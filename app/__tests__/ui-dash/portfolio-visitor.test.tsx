// @vitest-environment happy-dom
/** app-list-0102: a visitor's /portfolio asks nothing of the chain, so its box does not wait for the app to be set up (there the market list comes after the app's scripts) */
import React from "react";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({ wallet: null as string | null, error: null as string | null }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: () => {}, replace: () => {} }), usePathname: () => "/portfolio", useParams: () => ({}) }));
vi.mock("@/hooks/lean/addons/usePortfolio", () => ({ usePortfolio: () => ({ app: { adapter: null, error: h.error }, account: { wallet: h.wallet ? { toBase58: () => h.wallet } : null }, positions: {}, left: {} }) }));
vi.mock("@/hooks/lean/useLeanIndexer", () => ({ useIndexerTrades: () => ({ rows: null, error: null, enabled: false }) }));
vi.mock("@/components/lean/app/LeanAppProvider", () => ({ useLeanAccount: () => ({ wallet: null }), useLeanAppFaucet: () => ({}) }));
vi.mock("@/components/wallet/ConnectButton", () => ({ ConnectButton: () => <button>Connect wallet</button> }));
import LeanPortfolio from "@/components/lean/app/pages/LeanPortfolio";

const said = () => document.body.textContent ?? "";
beforeEach(() => { h.wallet = null; h.error = null; document.documentElement.setAttribute("data-no-wallet", ""); });
afterEach(() => { cleanup(); document.documentElement.removeAttribute("data-no-wallet"); });

describe("/portfolio while the app is still being set up", () => {
  it("a browser that remembers no wallet is told to connect at once", () => {
    render(<LeanPortfolio />);
    expect(screen.getByTestId("lean-portfolio-connect").textContent).toContain("Connect a wallet to see your portfolio.");
  });
  it("one that remembers a wallet is not told to connect", () => {
    document.documentElement.removeAttribute("data-no-wallet");
    render(<LeanPortfolio />);
    expect(screen.queryByTestId("lean-portfolio-connect")).toBeNull();
    expect(said()).not.toContain("Connect a wallet");
  });
  it("with a wallet connected nobody is told to connect, whatever the mark from the start says", () => {
    h.wallet = "W";
    render(<LeanPortfolio />);
    expect(screen.queryByTestId("lean-portfolio-connect")).toBeNull();
    expect(said()).not.toContain("Connect a wallet");
  });
  it("an app that could not be set up still says so", () => {
    h.error = "boom";
    render(<LeanPortfolio />);
    expect(screen.getByTestId("lean-unavailable")).toBeTruthy();
    expect(screen.queryByTestId("lean-portfolio-connect")).toBeNull();
  });
});
