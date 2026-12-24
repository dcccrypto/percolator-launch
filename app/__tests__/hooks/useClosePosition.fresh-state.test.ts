import { act, renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { PublicKey } from "@solana/web3.js";
import { modeFixtures } from "../helpers/v22-fixtures";
import { readFileSync } from "node:fs";
import { join } from "node:path";

// M-3: a v17/v18 close reads the market fresh for the ADL-effective quantity (real v18 bytes).
// Captured market of the ACTIVE mode: the v2.1 ANSEM bytes flag off, the v2.2 (VERSION 19) one-slot market flag on (helpers/v22-fixtures.ts).
const MARKET_BYTES = Buffer.from(modeFixtures().market);

const mocks = vi.hoisted(() => ({
  trade: vi.fn(),
  fetchSlab: vi.fn(),
  parseAccount: vi.fn(),
  isV17Account: vi.fn(),
  parsePortfolioV17: vi.fn(),
  getProgramAccounts: vi.fn(),
  getLivePriceSnapshot: vi.fn(),
  invalidatePortfolio: vi.fn(),
}));

vi.mock("@/hooks/useWalletCompat", () => ({
  useConnectionCompat: vi.fn(),
  useWalletCompat: vi.fn(),
}));

vi.mock("@/hooks/useTrade", () => ({
  useTrade: vi.fn(),
  // Fire-and-forget prewarm called at the top of the v17 verification path —
  // a plain no-op here (the real one only warms caches).
  prewarmTradeSubmission: vi.fn(),
}));

vi.mock("@/hooks/useUserAccount", () => ({
  useUserAccount: vi.fn(),
}));

vi.mock("@/components/providers/SlabProvider", () => ({
  useSlabState: vi.fn(),
}));

vi.mock("@/lib/priceStore/priceStore", () => ({
  getLivePriceSnapshot: mocks.getLivePriceSnapshot,
}));

vi.mock("@/lib/mock-mode", () => ({
  isMockMode: () => false,
}));

vi.mock("@/lib/mock-trade-data", () => ({
  isMockSlab: () => false,
}));

vi.mock("@/lib/lpPortfolio", () => ({ isLpPortfolio: () => false }));

vi.mock("@/lib/portfolio-invalidation", () => ({
  invalidatePortfolio: mocks.invalidatePortfolio,
}));

vi.mock("@/lib/errorMessages", () => ({
  UserFacingError: class UserFacingError extends Error {},
  userFacingMessage: () => null,
  humanizeError: (message: string) => message,
  withTransientRetry: async (
    operation: () => Promise<unknown>,
  ) => operation(),
}));

vi.mock("@/lib/v22/layout", async (orig) => ({
  ...(await orig<typeof import("@/lib/v22/layout")>()),
  isWrapperAccount: mocks.isV17Account,
  parsePortfolio: mocks.parsePortfolioV17,
}));
vi.mock("@percolatorct/sdk", () => ({
  AccountKind: {
    LP: "LP",
  },
  isV17Account: mocks.isV17Account,
  parsePortfolioV17: mocks.parsePortfolioV17,
  fetchSlab: mocks.fetchSlab,
  parseAccount: mocks.parseAccount,
}));

import {
  useConnectionCompat,
  useWalletCompat,
} from "@/hooks/useWalletCompat";
import { useTrade } from "@/hooks/useTrade";
import { useUserAccount } from "@/hooks/useUserAccount";
import { useSlabState } from "@/components/providers/SlabProvider";
import { useClosePosition } from "@/hooks/useClosePosition";
import { __setUnknownLotExpForTest } from "@/lib/v22/lot-registry";
import { decodeMarketEngineView } from "@/lib/limits/decode";
import { seedLotExp0 } from "../helpers/v22-fixtures";

seedLotExp0();

describe("useClosePosition fresh-state verification", () => {
  const slabAddress =
    "11111111111111111111111111111111";

  const walletPublicKey = new PublicKey(
    "7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU",
  );

  const programId = new PublicKey(
    "5BZWY6XWPxuWFxs2nPCLLsVaKRWZVnzZh3FkJDLJBkJf",
  );

  beforeEach(() => {
    vi.clearAllMocks();
    __setUnknownLotExpForTest(0);

    mocks.trade.mockResolvedValue("mock-signature");
    mocks.isV17Account.mockReturnValue(false);
    mocks.getLivePriceSnapshot.mockReturnValue({
      priceE6: 100_000_000n,
    });

    vi.mocked(useConnectionCompat).mockReturnValue({
      connection: {
        getProgramAccounts: mocks.getProgramAccounts,
        getAccountInfo: async () => ({ data: MARKET_BYTES }),
      },
    } as ReturnType<typeof useConnectionCompat>);

    vi.mocked(useWalletCompat).mockReturnValue({
      publicKey: walletPublicKey,
      connected: true,
    } as ReturnType<typeof useWalletCompat>);

    vi.mocked(useTrade).mockReturnValue({
      trade: mocks.trade,
    } as unknown as ReturnType<typeof useTrade>);

    // Cached UI state reports a long position of +10.
    vi.mocked(useUserAccount).mockReturnValue({
      idx: 7,
      account: {
        positionSize: 10n,
      },
    } as ReturnType<typeof useUserAccount>);

    vi.mocked(useSlabState).mockReturnValue({
      accounts: [
        {
          idx: 3,
          account: {
            kind: "LP",
          },
        },
      ],
      raw: Buffer.from([1]),
      programId,
    } as unknown as ReturnType<typeof useSlabState>);
  });

  it("control: uses the fresh v12 position when verification succeeds", async () => {
    mocks.fetchSlab.mockResolvedValue(Buffer.alloc(1));
    mocks.parseAccount.mockReturnValue({
      positionSize: 2n,
    });

    const { result } = renderHook(() =>
      useClosePosition(slabAddress),
    );

    await act(async () => {
      await result.current.closePosition(100);
    });

    expect(mocks.trade).toHaveBeenCalledWith({
      lpIdx: 3,
      userIdx: 7,
      size: -2n,
      exit: true,
    });
  });

  it("control: uses the fresh v17 position when verification succeeds", async () => {
    mocks.isV17Account.mockReturnValue(true);
    mocks.getProgramAccounts.mockResolvedValue([
      {
        pubkey: walletPublicKey,
        account: {
          data: Buffer.alloc(1),
        },
      },
    ]);

    mocks.parsePortfolioV17.mockReturnValue({
      owner: walletPublicKey,
      legs: [
        {
          active: true,
          side: 0,
          aBasis: 1_000_000_000_000_000n,
          epochSnap: 0n,
          basisPosQ: 2n,
        },
      ],
    });

    const { result } = renderHook(() =>
      useClosePosition(slabAddress),
    );

    await act(async () => {
      await result.current.closePosition(100);
    });

    expect(mocks.getProgramAccounts).toHaveBeenCalled();
    // The close's slippage limit is built from the fresh market's effective_price (a
    // sell: effective x 0.95), never the feed.
    const effectiveE6 = decodeMarketEngineView(new Uint8Array(MARKET_BYTES))!.effectivePriceE6;
    expect(mocks.trade).toHaveBeenCalledWith({
      lpIdx: 3,
      userIdx: 7,
      size: -2n,
      exit: true,
      sizes: undefined,
      limitPriceE6: (effectiveE6 * 9_500n) / 10_000n,
    });
  });

  it("blocks close when the v12 fresh-position read fails", async () => {
    mocks.fetchSlab.mockRejectedValue(
      new Error("RPC fresh-state read failed"),
    );

    const { result } = renderHook(() =>
      useClosePosition(slabAddress),
    );

    await act(async () => {
      await expect(
        result.current.closePosition(100),
      ).rejects.toThrow(/verify current on-chain position/i);
    });

    expect(mocks.trade).not.toHaveBeenCalled();
  });

  it("blocks close when the v17 fresh-position read fails", async () => {
    mocks.isV17Account.mockReturnValue(true);
    mocks.getProgramAccounts.mockRejectedValue(
      new Error("RPC getProgramAccounts failed"),
    );

    const { result } = renderHook(() =>
      useClosePosition(slabAddress),
    );

    await act(async () => {
      await expect(
        result.current.closePosition(100),
      ).rejects.toThrow(/verify current on-chain position/i);
    });

    expect(mocks.getProgramAccounts).toHaveBeenCalled();
    expect(mocks.trade).not.toHaveBeenCalled();
  });

  it("notifies the portfolio bus after a successful close (site-wide PositionsBar)", async () => {
    // Successful v12 close — the site-wide PositionsBar reads its own
    // usePortfolio instance and would otherwise wait out the 30s poll before
    // dropping the just-closed position from the header strip.
    mocks.fetchSlab.mockResolvedValue(Buffer.alloc(1));
    mocks.parseAccount.mockReturnValue({ positionSize: 2n });

    const { result } = renderHook(() => useClosePosition(slabAddress));

    await act(async () => {
      await result.current.closePosition(100);
    });

    expect(mocks.trade).toHaveBeenCalled();
    expect(mocks.invalidatePortfolio).toHaveBeenCalledTimes(1);
  });

  it("does NOT notify the portfolio bus when the close is blocked (nothing changed on chain)", async () => {
    // Fresh-read fails -> the close is blocked before `trade()`, so nothing
    // changed on chain and the bus must not fire a needless expensive scan.
    mocks.fetchSlab.mockRejectedValue(new Error("RPC fresh-state read failed"));

    const { result } = renderHook(() => useClosePosition(slabAddress));

    await act(async () => {
      await expect(result.current.closePosition(100)).rejects.toThrow();
    });

    expect(mocks.trade).not.toHaveBeenCalled();
    expect(mocks.invalidatePortfolio).not.toHaveBeenCalled();
  });

});
