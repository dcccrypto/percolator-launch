/**
 * AUDIT premainnet-audit M-6 (MEDIUM): the launch form's "Open interest cap (USDC)" is encoded as raw 6-decimal base units.
 * Core compares oi (base-asset POS_SCALE units) with maxOi (Kernels.lean:975-978) and derives the market notional as maxOi * price / POS_SCALE
 * (SimpleOps.lean:108). So typing 10,000 USDC on a $100,000 feed makes a market whose cap is 10,000 BTC = $1,000,000,000.
 * Expected: the encoded cap's notional at the starting price equals what the form says (10,000 USDC). Actual: price x 10,000. FAILS on 65785b45.
 */
import { describe, it, expect, vi, afterEach } from "vitest";
import React from "react";
import { cleanup, fireEvent, render } from "@testing-library/react";
import { Keypair } from "@solana/web3.js";

const launch = vi.fn(async () => null);
const feedKey = Keypair.generate().publicKey;
const L = {
  markets: [], feeds: [{ label: "BTC / USD", symbol: "BTC", feed: feedKey, feedType: 0, feedId: Buffer.alloc(32, 1), shard: 0 }],
  cfg: { minTradeFeeBps: 0n, protocolBps: 1000n, bufferBps: 1000n, lpBps: 1000n }, gate: null,
  marks: { BTC: 100_000_000_000n }, publishTimes: { BTC: Math.floor(Date.now() / 1000) },
  refresh: async () => {}, error: null, busy: false, status: null, pending: null, last: null, waiting: null, cancelWait: () => {}, watchFeed: () => {}, launch, resume: async () => null,
};
vi.mock("@/hooks/lean/addons/useLauncher", () => ({ useLauncher: () => L }));
vi.mock("@/hooks/useWalletCompat", () => ({ useWalletCompat: () => ({ publicKey: Keypair.generate().publicKey }) }));
vi.mock("@/components/lean/addons/LauncherMarketsTable", () => ({ LauncherMarketsTable: () => null }));

afterEach(cleanup);

describe("CreateMarketPanel: the OI cap in USDC", () => {
  it("encodes a cap whose notional at the starting price is the USDC the form shows", async () => {
    const { CreateMarketPanel } = await import("@/components/lean/addons/CreateMarketPanel");
    const ctx = { dep: { feedRelay: null } } as never;
    const r = render(<CreateMarketPanel ctx={ctx} />);
    fireEvent.change(r.getByTestId("launcher-oi"), { target: { value: "10000" } }); // "Open interest cap (USDC)"
    const btn = r.getByTestId("launcher-submit") as HTMLButtonElement;
    expect(r.queryByTestId("launcher-problems")?.textContent ?? "").toBe("");
    fireEvent.click(btn);
    expect(launch).toHaveBeenCalledTimes(1);
    const inp = (launch.mock.calls[0] as unknown as [{ maxOi: bigint; feedPrice: bigint }])[0];
    const notionalUsdcAtoms = (inp.maxOi * inp.feedPrice) / 1_000_000n; // Core: initNot = ceil(maxOi * feedPrice / POS_SCALE)
    expect(notionalUsdcAtoms).toBe(10_000n * 1_000_000n);               // FAILS: 1e15 atoms = 1,000,000,000 USDC
  }, 30_000); // loads the whole panel: 4 s alone, more on a busy machine
});

describe("maxOiFromNotional", () => {
  it("converts USDC atoms to base units at the price, rounded down; undefined without a usable price", async () => {
    const { maxOiFromNotional } = await import("@/lib/engine/addons/launcher");
    expect(maxOiFromNotional(10_000_000_000n, 100_000_000_000n)).toBe(100_000n); // $10,000 at $100,000 = 0.1 unit
    expect(maxOiFromNotional(10_000_000_000n, 3_000_000n)).toBe(3_333_333_333n); // floor: notional stays <= the typed cap
    expect((3_333_333_333n * 3_000_000n) / 1_000_000n).toBeLessThanOrEqual(10_000_000_000n);
    expect(maxOiFromNotional(1n, 100_000_000_000n)).toBe(0n);                    // rejected by validateLaunch ("must be above zero")
    expect(maxOiFromNotional(null, 1n)).toBeUndefined(); expect(maxOiFromNotional(1n, 0n)).toBeUndefined(); expect(maxOiFromNotional(1n, undefined)).toBeUndefined();
  });
});

describe("review notes: Core MAX_OI and the BetaGate figure", () => {
  it("a cap derived from a very low price that exceeds Core MAX_OI is refused before the wallet prompt", async () => {
    const { validateLaunch, maxOiFromNotional } = await import("@/lib/engine/addons/launcher/plans");
    const maxOi = maxOiFromNotional(10_000_000_000n, 100n); // $10,000 at $0.0001
    expect(maxOi! > 10_000_000_000_000n).toBe(true);
    const errs = validateLaunch({ feed: {} as never, feedPrice: 100n, maxOi, maxStaleness: 600n, imBps: 1000n, mmBps: 500n, maxMoveBps: 50n, tradeFeeBps: 10n, liqFeeBps: 50n }, { minTradeFeeBps: 0n });
    expect(errs.join(" ")).toMatch(/above what the market can hold/);
  });
});
