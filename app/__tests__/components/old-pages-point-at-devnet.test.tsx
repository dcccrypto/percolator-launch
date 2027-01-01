/** Where the earlier devnet app took test money or launched a market, the page says where devnet is. */
import { afterEach, describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";

const autoFund = vi.hoisted(() => vi.fn(() => ({ funding: false, result: null, error: null })));
vi.mock("@/hooks/useAutoFund", () => ({ useAutoFund: autoFund }));
vi.mock("@/components/providers/PrivyProviderClient", () => ({ default: ({ children }: { children: React.ReactNode }) => <>{children}</> }));
vi.mock("@/hooks/useDevnetFaucet", () => ({ useDevnetFaucet: () => ({ shouldShow: true, dismiss: () => {} }) }));
vi.mock("@/components/create/CreateMarketWizard", () => ({ CreateMarketWizard: () => <div data-testid="wizard" /> }));
vi.mock("@/hooks/useWalletCompat", () => ({ useWalletCompat: () => ({ connected: true }) }));
vi.mock("next/navigation", () => ({ useSearchParams: () => new URLSearchParams() }));
vi.mock("@/components/ui/ScrollReveal", () => ({ ScrollReveal: ({ children }: { children: React.ReactNode }) => <>{children}</> }));

import { DevnetFaucetModal } from "@/components/devnet/DevnetFaucetModal";
import CreatePage from "@/app/create/page";
import { WalletProvider } from "@/components/providers/WalletProvider";

afterEach(() => vi.unstubAllEnvs());

describe("pages of the earlier devnet app", () => {
  it("the wallet setup of every page asks for no test money by itself", () => {
    vi.stubEnv("NEXT_PUBLIC_PRIVY_APP_ID", "clabcdefghijklmnopqrstuvw");
    render(<WalletProvider>page</WalletProvider>);
    expect(screen.getByText("page")).toBeTruthy();
    expect(autoFund).not.toHaveBeenCalled();
  });

  it("the faucet window offers no test money and links devnet", () => {
    render(<DevnetFaucetModal />);
    expect(screen.getByRole("link", { name: "Open devnet" }).getAttribute("href")).toBe("https://devnet.percolator.trade");
    expect(screen.queryByText(/airdrop|fund my account/i)).toBeNull();
  });

  it("/create on a devnet build links the devnet launch page and shows no wizard", () => {
    vi.stubEnv("NEXT_PUBLIC_DEFAULT_NETWORK", "devnet");
    render(<CreatePage />);
    expect(screen.getByRole("link", { name: "Launch on devnet" }).getAttribute("href")).toBe("https://devnet.percolator.trade/create");
    expect(screen.queryByTestId("wizard")).toBeNull();
  });

  it("/create on the mainnet build keeps the wizard", () => {
    vi.stubEnv("NEXT_PUBLIC_DEFAULT_NETWORK", "mainnet");
    render(<CreatePage />);
    expect(screen.getByTestId("wizard")).toBeTruthy();
  });
});
