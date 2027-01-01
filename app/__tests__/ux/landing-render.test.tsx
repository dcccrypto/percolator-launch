/** Council ux1209-4038 r2 F: the landing first screen, rendered (not grepped): one primary action into a market, devnet line on devnet only. */
import { describe, it, expect, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";

const net = { v: "devnet" };
vi.mock("@/lib/config", async (orig) => ({ ...(await orig<typeof import("@/lib/config")>()), getNetwork: () => net.v }));
vi.mock("@/components/landing/LiveMarketRail", () => ({ LiveMarketRail: () => null }));
vi.mock("@/components/landing/TrendingTokensRail", () => ({ TrendingTokensRail: () => null }));
vi.mock("@/components/ui/ScrollReveal", () => ({ ScrollReveal: ({ children }: { children: React.ReactNode }) => <>{children}</> }));

import Home from "@/app/RustPage";

describe("landing first screen (rendered)", () => {
  it("devnet: one primary link to /trade, labelled with free test funds, and the devnet line", () => {
    net.v = "devnet";
    const { container } = render(<Home />);
    const primary = screen.getAllByRole("link").filter((a) => /start trading/i.test(a.textContent ?? ""));
    expect(primary).toHaveLength(1);
    expect(primary[0]!.getAttribute("href")).toBe("/trade");
    expect(primary[0]!.textContent).toMatch(/free test funds/);
    expect(screen.getByTestId("landing-devnet-line").textContent).toMatch(/Nothing here is real money/);
    expect(container.textContent).toMatch(/\/\/ solana devnet/i);
    expect(container.textContent).not.toMatch(/60s|60 seconds|about a minute/);
  });
  it("council r3 R2-I: the opened 'Why it's different' cards promise no launch time", () => {
    net.v = "devnet";
    const { container } = render(<Home />);
    fireEvent.click(screen.getByRole("button", { name: /Why it's different/i }));
    expect(container.textContent).toMatch(/Launch a market yourself/);
    expect(container.textContent).not.toMatch(/about a minute|60s|60 seconds/);
  });
  it("mainnet: no devnet line, no 'free test funds', no devnet eyebrow", () => {
    net.v = "mainnet";
    const { container } = render(<Home />);
    expect(screen.queryByTestId("landing-devnet-line")).toBeNull();
    expect(container.textContent).not.toMatch(/free test funds|solana devnet/i);
  });
});
