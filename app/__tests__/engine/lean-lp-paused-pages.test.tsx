// @vitest-environment happy-dom
/** ui-lp-withdraw-1222: the pause line reaches the pages a depositor or a visitor reads: /my-markets (only when a market already holds liquidity), /earn market liquidity. */
import { describe, it, expect, vi, afterEach } from "vitest";
import { render, screen, cleanup } from "@testing-library/react";
import { Keypair, PublicKey } from "@solana/web3.js";
import { tradingStateOf, RX_DEPOSIT, LP_DEPOSIT_PAUSED_LINE } from "@/lib/engine/addons/views/enable";
import { fundingView, PREM_ZERO } from "@/lib/engine/addons/views/funding";
import type { MarketItem } from "@/lib/engine/addons/views/read";
import type { RelayCfg } from "@/lib/engine/addons/views/types";
import { fixtureLimits } from "./addons/limits-fixture";

const U = 1_000_000n;
const me = Keypair.generate().publicKey;
const state: { items: MarketItem[] } = { items: [] };
const ctxState: { ctx: object | null } = { ctx: null };
vi.mock("@/components/lean/addons/LiquidityWithdrawPanel", () => ({ LiquidityWithdrawPanel: ({ item }: { item: { address: { toBase58(): string } } }) => <div data-testid={`lpw-stub-${item.address.toBase58()}`} /> }));
vi.mock("@/lib/engine/addons/views/enable", async (orig) => ({ ...(await orig<typeof import("@/lib/engine/addons/views/enable")>()), LP_DEPOSIT_PAUSED: true }));
const closedState: { list: { market: PublicKey; creator: PublicKey | null }[] } = { list: [] };
vi.mock("@/lib/engine/addons/views/read", async (orig) => ({ ...(await orig<typeof import("@/lib/engine/addons/views/read")>()), closedMarketsOf: () => closedState.list }));
vi.mock("next/navigation", () => ({ useParams: () => ({}), useRouter: () => ({ push: () => {} }), usePathname: () => "/my-markets" }));
vi.mock("@/hooks/useWalletCompat", () => ({ useWalletCompat: () => ({ publicKey: me, connected: true }), useConnectionCompat: () => ({ connection: null }) }));
vi.mock("@/components/lean/app/LeanAppProvider", () => ({
  useLeanApp: () => ({ adapter: {}, info: { quoteDecimals: 6 }, error: null, connection: {}, addons: { loaded: true, caps: { earnTranches: false, bufferTranche: false, longTailVaultListed: false }, ctx: ctxState.ctx, error: null } }),
  useLeanMarkets: () => ({ items: state.items, lpWithdraw: ctxState.ctx ? async () => null : undefined, busy: null, status: null, actionError: null, loaded: true, addonsError: null, error: null }),
  useLeanAccount: () => ({ actions: { busy: null }, wallet: me, quoteDecimals: 6, vault: null }),
}));

import LeanMyMarkets from "@/components/lean/app/pages/LeanMyMarkets";
import LeanEarn from "@/components/lean/app/pages/LeanEarn";

const fm = { markPrice: 100n * U, lastOracleSlot: 1000n, maxMoveBps: 5n, fundingCfg: 100n << 16n | 100n << 32n, oiLong: 0n, oiShort: 0n, rawBasisLong: 0n, rawBasisShort: 0n, maxStaleness: 600n, premiumRaw: PREM_ZERO };
const relay = { mode: 1, version: 3, fundCarry: 0n, carrySign: 0, halt: 0, multBps: 10_000n, minFundDt: 0n, cumFundE6: 0n, crankCount: 0n, lastPushSlot: 0n } as unknown as RelayCfg;
const ready = tradingStateOf({ cfg: { rxLong: Keypair.generate().publicKey, rxShort: Keypair.generate().publicKey, lpAuth: me }, lpEquity: 1000n * U, rx: { long: RX_DEPOSIT, short: RX_DEPOSIT } });
const unset = tradingStateOf({ cfg: null, lpEquity: 0n, rx: null });
const item = (trading: MarketItem["trading"]): MarketItem => ({
  address: new PublicKey("11111111111111111111111111111112"), label: "M", markPrice: 100n * U, funding: fundingView(relay, fm, 1040n), relayCfg: PublicKey.default, limits: null, limitsInput: fixtureLimits,
  riskCfg: null, position: null, nowSlot: 300n, creator: me, trading, margins: { imBps: 1000n, mmBps: 500n, tradeFeeBps: 10n },
});
afterEach(() => { cleanup(); closedState.list = []; ctxState.ctx = null; });

describe("pause line on the pages", () => {
  it("/my-markets: shown when a market of this wallet already holds liquidity", () => {
    state.items = [item(ready)];
    render(<LeanMyMarkets />);
    expect(screen.getByTestId("lean-my-markets-liquidity-paused").textContent).toContain(LP_DEPOSIT_PAUSED_LINE);
  });
  it("/my-markets: not duplicated for a market with nothing deposited (its own box carries the line)", () => {
    state.items = [item(unset)];
    render(<LeanMyMarkets />);
    expect(screen.queryByTestId("lean-my-markets-liquidity-paused")).toBeNull();
    expect(screen.getAllByTestId(/^enable-paused-/).length).toBe(1);
  });
  it("/earn: the market liquidity section carries the line", () => {
    state.items = [];
    render(<LeanEarn />);
    expect(screen.getByTestId("lean-earn-liquidity-paused").textContent).toBe(LP_DEPOSIT_PAUSED_LINE);
  });
  it("/my-markets: a market of this wallet that was closed is named, so the page does not say 'not launched a market yet' (council r3 F2); another creator's closed market is not", () => {
    state.items = [];
    closedState.list = [{ market: Keypair.generate().publicKey, creator: me }, { market: Keypair.generate().publicKey, creator: Keypair.generate().publicKey }];
    render(<LeanMyMarkets />);
    const n = screen.getByTestId("lean-my-markets-closed").textContent!;
    expect(n).toMatch(/closed and removed from the network/); expect(n).toMatch(/this app does not offer it yet/);
    expect(n).not.toMatch(/markets you launched have been closed/); // only the one of this wallet
    expect(screen.queryByTestId("lean-my-markets-empty")).toBeNull();
  });
  it("/my-markets: with no closed market the notice is absent and the empty state shows", () => {
    state.items = [];
    render(<LeanMyMarkets />);
    expect(screen.queryByTestId("lean-my-markets-closed")).toBeNull();
    expect(screen.getByTestId("lean-my-markets-empty")).toBeTruthy();
  });
  it("/my-markets: an ended (resolved) market that still holds this wallet's liquidity is shown open with its withdraw panel; one with nothing in it stays folded (round 4)", () => {
    const ended = (t: MarketItem["trading"]): MarketItem => ({ ...item(t), status: 2, riskCfg: { address: Keypair.generate().publicKey } as never });
    ctxState.ctx = {};
    state.items = [ended(ready)];
    render(<LeanMyMarkets />);
    expect(screen.getByTestId("lean-my-markets-ended-toggle").getAttribute("aria-expanded")).toBe("true");
    expect(screen.getByTestId(`lean-my-market-${state.items[0].address.toBase58()}`)).toBeTruthy();
    expect(screen.getByTestId(`lpw-stub-${state.items[0].address.toBase58()}`)).toBeTruthy();
    cleanup();
    state.items = [ended(unset)];
    render(<LeanMyMarkets />);
    expect(screen.getByTestId("lean-my-markets-ended-toggle").getAttribute("aria-expanded")).toBe("false");
  });
});
