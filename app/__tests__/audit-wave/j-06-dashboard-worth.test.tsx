// @vitest-environment happy-dom
/** aw2-app-journey-1225-06: a seat that owes more than it has is worth nothing, on the dashboard as on the portfolio and the market's page. */
import { describe, it, expect, vi, afterEach } from "vitest";
import { render, screen, cleanup } from "@testing-library/react";
import { Keypair, PublicKey } from "@solana/web3.js";
import { AccountStats } from "@/components/lean/app/pages/LeanPortfolioParts";
import { SeatsPanel } from "@/components/lean/addons/SeatsPanel";

const U = 1_000_000n;
const addr = new PublicKey("11111111111111111111111111111112");
const me = Keypair.generate().publicKey;

const h = vi.hoisted(() => ({ livePx: 50n * 1_000_000n }));

// Long 10 units @ mark $100 with $100 equity -> live price crashes to $50 (-$500 move => raw equity -$400!)
const corePos = {
  marketAddress: addr.toBase58(),
  marketId: "TEST",
  side: "long" as const,
  size: 10n * U,
  notional: 1000n * U,
  entryPrice: 100n * U,
  markPrice: 100n * U,
  unrealizedPnl: 0n,
  closeSize: 10n * U,
  health: null,
};

const item = {
  address: addr,
  label: "TEST",
  asset: "TEST",
  markPrice: 100n * U,
  position: { side: "long" as const, notional: 1000n * U },
  bySeat: true as const,
  seat: {
    address: Keypair.generate().publicKey,
    account: {
      equity: 100n * U,
      capital: 50n * U,
      lockedMargin: 50n * U,
      positions: [corePos],
    },
  },
};

vi.mock("@/hooks/lean/addons/useLivePrice", async (orig) => ({
  ...(await orig<object>()),
  useLivePrices: () => () => ({ px: h.livePx, state: "live" as const }),
}));

vi.mock("@/components/lean/app/LeanAppProvider", () => ({
  useLeanAccount: () => ({ wallet: me, tokenBalance: 0n, account: null }),
  useLeanMarkets: () => ({ items: [item] }),
}));

vi.mock("@/components/lean/app/shared", async (orig) => ({
  ...(await orig<object>()),
  usePositions: () => ({
    account: { account: null },
    markets: { items: [item] },
    rows: [{
      key: addr.toBase58(),
      item,
      core: corePos,
      live: { px: h.livePx, state: "live" as const },
      pnl: -500n * U,
      since: { pnl: -500n * U },
      parts: null,
    }],
  }),
}));

afterEach(() => cleanup());

describe("the worth of a seat that is under water", () => {
  it("at a live price past its end: $0.00 in both places", () => {
    h.livePx = 50n * U;
    render(<><SeatsPanel /><AccountStats all /></>);
    expect(screen.getByTestId("seats-total").textContent).toBe("$0.00");
    expect(screen.getByTestId("lean-summary-equity").textContent).toBe("$0.00");
  });

  it("above that: the same figure in both places", () => {
    h.livePx = 95n * U;
    render(<><SeatsPanel /><AccountStats all /></>);
    expect(screen.getByTestId("seats-total").textContent).toBe("$50.00");
    expect(screen.getByTestId("lean-summary-equity").textContent).toBe("$50.00");
  });
});
