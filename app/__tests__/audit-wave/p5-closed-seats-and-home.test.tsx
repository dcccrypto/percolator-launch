/**
 * Deterministic repro + control for:
 * - Finding #12: ClosedSeats wallet switch leaks Wallet A's "Withdrawn to your wallet." onto Wallet B
 * - Finding #13: Home page (/) in Lean long-tail mode claims majors-only (BTC, SOL, ETH) and falsely claims creator can still change leverage limit, market size, and extra fee
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import { Keypair, PublicKey } from "@solana/web3.js";
import { SWRConfig } from "swr";

const mocks = vi.hoisted(() => ({
  wallet: null as PublicKey | null,
  readLeft: vi.fn(),
  poolsElsewhere: vi.fn(),
  runPlan: vi.fn(),
  leanEngine: true,
}));

vi.mock("next/link", () => ({ default: ({ href, children, ...p }: any) => <a href={href} {...p}>{children}</a> }));
vi.mock("next/image", () => ({ default: (p: any) => <img alt={p.alt ?? ""} src={p.src} /> }));
vi.mock("@/hooks/useWalletCompat", () => ({
  useWalletCompat: () => ({
    publicKey: mocks.wallet,
    connected: !!mocks.wallet,
    signTransaction: vi.fn(),
  }),
}));
vi.mock("@/lib/engine/addons/my-money", () => ({
  readLeft: (...a: any[]) => mocks.readLeft(...a),
  poolsElsewhere: (...a: any[]) => mocks.poolsElsewhere(...a),
  readElsewhere: vi.fn(),
}));
vi.mock("@/lib/engine/addons/context", () => ({
  runPlan: (...a: any[]) => mocks.runPlan(...a),
}));
vi.mock("@/lib/engine/addons/seat/plans", () => ({
  planOf: { take: vi.fn(async () => ({ label: "withdraw", instructions: [], signers: [] })) },
}));
vi.mock("@/lib/engine/addons/seat/read", () => ({ seatAfter: vi.fn(async () => ({ held: 0n, asked: false })) }));
vi.mock("@/lib/engine/addons/in-dex", () => ({ inDexOf: (c: any) => c }));
vi.mock("@/lib/engine/config", () => ({ isLeanEngine: () => mocks.leanEngine }));
vi.mock("@/lib/config", () => ({ getNetwork: () => "devnet" }));
vi.mock("@/components/landing/LiveMarketRail", () => ({ LiveMarketRail: () => <div data-testid="live-rail" /> }));
vi.mock("@/components/landing/TrendingTokensRail", () => ({ TrendingTokensRail: () => <div data-testid="trend-rail" /> }));
vi.mock("@/components/lean/app/pages", () => ({ LeanHomeMarkets: () => <div data-testid="lean-home-markets" /> }));
vi.mock("@/components/ui/ScrollReveal", () => ({ ScrollReveal: ({ children }: any) => <div>{children}</div> }));

import { ClosedSeats } from "@/components/lean/addons/ClosedSeats";
import Home from "@/app/page";

describe("Finding #12: ClosedSeats wallet switch leaks Wallet A status onto Wallet B", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("CONTROL + REPRO: Wallet A withdraws -> switching to Wallet B (no unlisted seats) leaks Wallet A's panel and 'Withdrawn to your wallet.'", async () => {
    const walletA = Keypair.generate().publicKey;
    const walletB = Keypair.generate().publicKey;
    const market = Keypair.generate().publicKey;
    const seatAddr = Keypair.generate().publicKey;
    const dex = Keypair.generate().publicKey;
    const ctx = { dep: { risk: { program: Keypair.generate().publicKey } } } as any;

    mocks.wallet = walletA;
    mocks.poolsElsewhere.mockResolvedValue([]);
    mocks.readLeft.mockImplementation(async (_c: any, w: PublicKey) => {
      if (w.equals(walletA)) {
        return {
          left: [{ address: seatAddr, pool: { market, dex }, worth: 250_000_000n, position: null, steps: ["take"], wait: null }],
          unread: 0,
        };
      }
      return { left: [], unread: 0 };
    });
    mocks.runPlan.mockResolvedValue({ plan: { label: "withdraw" }, signature: "sig-wallet-a" });

    const { rerender } = render(
      <SWRConfig value={{ provider: () => new Map() }}>
        <ClosedSeats ctx={ctx} wallet={walletA} items={[]} />
      </SWRConfig>
    );

    const btn = await screen.findByTestId("closed-seat-take");
    fireEvent.click(btn);
    // CONTROL: Wallet A sees its own withdrawal confirmation
    await waitFor(() => expect(screen.getByTestId("closed-seats-said")).toHaveTextContent("Withdrawn to your wallet."));

    // REPRO: Switch to Wallet B (which has 0 unlisted seats and 0 pools elsewhere)
    mocks.wallet = walletB;
    rerender(
      <SWRConfig value={{ provider: () => new Map() }}>
        <ClosedSeats ctx={ctx} wallet={walletB} items={[]} />
      </SWRConfig>
    );

    await waitFor(() => expect(screen.queryByTestId("closed-seat")).toBeNull());
    expect(screen.queryByTestId("closed-seats-said")).toBeNull();
    expect(screen.queryByText("Withdrawn to your wallet.")).toBeNull();
  });
});

describe("Finding #13: Home page (/) in Lean long-tail mode contradicts any-token launch & immutable dials", () => {
  it("CONTROL (classic) vs REPRO (lean longtail): Lean home claims BTC/SOL/ETH-only and falsely claims creator can still change leverage limit/size/extra fee", () => {
    // CONTROL: classic mode says any Solana token and does NOT make the false mutable-dials claim
    mocks.leanEngine = false;
    const { unmount } = render(<Home />);
    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent("Trade Solana tokens with leverage;");
    fireEvent.click(screen.getByRole("button", { name: /Why it's different/i }));
    expect(document.body.textContent).toContain("Open a leveraged market for any Solana token");
    expect(document.body.textContent).not.toContain("Its creator can still change the leverage limit");
    unmount();

    mocks.leanEngine = true;
    render(<Home />);
    expect(screen.getByText("Why it's different")).toBeTruthy(); // its text is in the page also while shut
    const said = document.body.textContent ?? "";
    expect(said).toContain("Margins fixed at launch");
    expect(said).not.toMatch(/the majors|BTC, SOL|SOL or ETH/);
    expect(said).not.toContain("creator can still change the leverage limit");
  });
});
