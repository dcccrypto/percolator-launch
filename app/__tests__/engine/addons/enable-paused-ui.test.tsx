// @vitest-environment happy-dom
/** ui-lp-withdraw-1222: while the app cannot take liquidity back out, "Enable trading" offers no deposit: the creator sees one honest line, no form, no button; the flow refuses before any read or prompt. */
import { describe, it, expect, vi } from "vitest";
import { render, screen, cleanup } from "@testing-library/react";
import { Keypair, PublicKey } from "@solana/web3.js";

vi.mock("@/hooks/useWalletCompat", () => ({ useWalletCompat: () => ({ publicKey: null }), useConnectionCompat: () => ({ connection: null }) }));

// the pause is OFF in the app now; these tests run with it switched on, as before the withdraw flow shipped (and as it can be again in one line)
vi.mock("@/lib/engine/addons/views/enable", async (orig) => ({ ...(await orig<typeof import("@/lib/engine/addons/views/enable")>()), LP_DEPOSIT_PAUSED: true }));
import { MarketLimitsList } from "@/components/lean/addons/MarketLimitsPanel";
import { fundingView, PREM_ZERO } from "@/lib/engine/addons/views/funding";
import type { MarketItem } from "@/lib/engine/addons/views/read";
import type { RelayCfg } from "@/lib/engine/addons/views/types";
import { tradingStateOf, enableTradingFlow, LP_DEPOSIT_PAUSED, LP_DEPOSIT_PAUSED_LINE } from "@/lib/engine/addons/views/enable";
import type { AddonFlowDeps } from "@/lib/engine/addons/context";
import { fixtureLimits } from "./limits-fixture";

const U = 1_000_000n;
const creator = Keypair.generate().publicKey, addr = new PublicKey("11111111111111111111111111111112"), id = "111111";
const fm = { markPrice: 100n * U, lastOracleSlot: 1000n, maxMoveBps: 5n, fundingCfg: 100n << 16n | 100n << 32n, oiLong: 0n, oiShort: 0n, rawBasisLong: 0n, rawBasisShort: 0n, maxStaleness: 600n, premiumRaw: PREM_ZERO };
const relay = { mode: 1, version: 3, fundCarry: 0n, carrySign: 0, halt: 0, multBps: 10_000n, minFundDt: 0n, cumFundE6: 0n, crankCount: 0n, lastPushSlot: 0n } as unknown as RelayCfg;
const item = (): MarketItem => ({
  address: addr, label: "Market 1111…1112", markPrice: 100n * U, funding: fundingView(relay, fm, 1040n), relayCfg: PublicKey.default, limits: null, limitsInput: fixtureLimits,
  riskCfg: null, position: null, nowSlot: 300n, creator, trading: tradingStateOf({ cfg: null, lpEquity: 0n, rx: null }), margins: { imBps: 1000n, mmBps: 500n, tradeFeeBps: 10n },
});
const noop = async () => {};
const data = (extra: Record<string, unknown> = {}) => ({ items: [item()], error: null, status: null, actionError: null, busy: null, updateFunding: noop, updateLimits: noop, trade: noop, closePosition: noop, ...extra });

describe("adding liquidity is paused until the app can withdraw it", () => {
  it("the line says what is true for people who already deposited", () => {
    expect(LP_DEPOSIT_PAUSED).toBe(true); // the mock above
    expect(LP_DEPOSIT_PAUSED_LINE).toMatch(/already added stays on chain under the market's LP authority/);
    expect(LP_DEPOSIT_PAUSED_LINE).toMatch(/this app cannot withdraw it for them yet/);
  });
  it("the creator sees the line and no liquidity field, no submit button", () => {
    const enableTrading = vi.fn(async () => {});
    render(<MarketLimitsList connected wallet={creator} data={data({ enableTrading })} />);
    expect(screen.getByTestId(`enable-paused-${id}`).textContent).toBe(LP_DEPOSIT_PAUSED_LINE);
    expect(screen.queryByTestId(`enable-lp-${id}`)).toBeNull();
    expect(screen.queryByTestId(`enable-submit-${id}`)).toBeNull();
    expect(enableTrading).not.toHaveBeenCalled();
    cleanup();
  });
  it("another wallet gets the creator-only line, not the paused one", () => {
    render(<MarketLimitsList connected wallet={Keypair.generate().publicKey} data={data()} />);
    expect(screen.getByTestId(`enable-creator-only-${id}`)).toBeTruthy();
    expect(screen.queryByTestId(`enable-paused-${id}`)).toBeNull();
    cleanup();
  });
  it("the flow itself refuses before reading the chain or asking for a signature", async () => {
    const read = vi.fn(), sender = vi.fn();
    const d = { ctx: {}, wallet: { publicKey: creator }, sender } as unknown as AddonFlowDeps;
    await expect(enableTradingFlow(d, { market: addr, creator, lpAmount: 1000n * U }, { read: read as never, paused: true })).rejects.toThrow(/paused/);
    expect(read).not.toHaveBeenCalled(); expect(sender).not.toHaveBeenCalled();
  });
});

describe("trade block reason while paused", () => {
  it("says opening is paused for every unfinished stage; with the flag off it says the market is not open yet; ready is never blocked", async () => {
    const { tradeBlockReason } = await import("@/lib/engine/addons/views/enable");
    const t = tradingStateOf({ cfg: null, lpEquity: 0n, rx: null });
    expect(tradeBlockReason(t, true)).toMatch(/opening new markets is paused for now/);
    expect(tradeBlockReason(t)).toMatch(/not open for trading yet/);
    const ready = tradingStateOf({ cfg: { rxLong: Keypair.generate().publicKey, rxShort: Keypair.generate().publicKey, lpAuth: creator }, lpEquity: 1_000_000n, rx: { long: 1_000_000n, short: 1_000_000n } });
    expect(tradeBlockReason(ready, true)).toBeNull();
  });
});
