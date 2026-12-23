// @vitest-environment happy-dom
/**
 * ui-polish-1223: a new wallet with $200 started on the market-room default size (31 SOL, $1,800) with an enabled Long button; the program then refused it
 * ("above the market's current leverage limit", 1025). The start size now fits the wallet's collateral and an opening order above what the collateral can
 * open is flagged (advice only, the button stays on) before the press.
 */
import { describe, it, expect, vi, afterEach } from "vitest";
import { render, screen, cleanup, fireEvent } from "@testing-library/react";
import { Keypair, PublicKey } from "@solana/web3.js";
import { tradingStateOf, RX_DEPOSIT } from "@/lib/engine/addons/views/enable";
import { fundingView, PREM_ZERO } from "@/lib/engine/addons/views/funding";
import type { MarketItem } from "@/lib/engine/addons/views/read";
import type { RelayCfg } from "@/lib/engine/addons/views/types";
import { maxOrderQty } from "@/lib/engine/addons/views/limits";
import { defaultOrderSize, fitDefaultToWallet } from "@/lib/engine/addons/views/quote";
import { formatUnits, parseUnits } from "@/lib/engine/units";
import { foreignMarketLabel } from "@/lib/engine/lean";
import { fixtureLimits } from "./addons/limits-fixture";

const U = 1_000_000n;
const me = Keypair.generate().publicKey;
const addr = new PublicKey("11111111111111111111111111111112");
const fm = { markPrice: 100n * U, lastOracleSlot: 1000n, maxMoveBps: 5n, fundingCfg: 100n << 16n | 100n << 32n, oiLong: 0n, oiShort: 0n, rawBasisLong: 0n, rawBasisShort: 0n, maxStaleness: 600n, premiumRaw: PREM_ZERO };
const relay = { mode: 1, version: 3, fundCarry: 0n, carrySign: 0, halt: 0, multBps: 10_000n, minFundDt: 0n, cumFundE6: 0n, crankCount: 0n, lastPushSlot: 0n } as unknown as RelayCfg;
const ready = tradingStateOf({ cfg: { rxLong: Keypair.generate().publicKey, rxShort: Keypair.generate().publicKey, lpAuth: me }, lpEquity: 1000n * U, rx: { long: RX_DEPOSIT, short: RX_DEPOSIT } });
const base: MarketItem = {
  address: addr, label: "M", markPrice: 100n * U, funding: fundingView(relay, fm, 1040n), relayCfg: PublicKey.default, limits: null, limitsInput: fixtureLimits,
  riskCfg: PublicKey.default, position: null, nowSlot: 1040n, creator: me, trading: ready, margins: { imBps: 1000n, mmBps: 500n, tradeFeeBps: 10n }, asset: "SOL",
};
const state: { item: MarketItem; equity: bigint; legs: { marketId: string }[]; actionError: string | null; trade: ReturnType<typeof vi.fn> } = { item: base, equity: 0n, legs: [], actionError: null, trade: vi.fn(() => Promise.resolve()) };

vi.mock("next/navigation", () => ({ useParams: () => ({ slab: addr.toBase58() }), useRouter: () => ({ push: () => {} }), usePathname: () => "/trade" }));
vi.mock("@/hooks/useWalletCompat", () => ({ useWalletCompat: () => ({ publicKey: me, connected: true }), useConnectionCompat: () => ({ connection: null }) }));
vi.mock("@/components/lean/app/LeanAppProvider", () => ({
  useLeanApp: () => ({ adapter: {}, info: { quoteDecimals: 6 }, error: null, connection: {}, addons: { loaded: true, caps: {}, ctx: null, error: null } }),
  useLeanMarkets: () => ({ items: [state.item], busy: null, status: null, actionError: state.actionError, loaded: true, addonsError: null, error: null, trade: state.trade, closePosition: vi.fn() }),
  useLeanAccount: () => ({ actions: { busy: null }, wallet: me, quoteDecimals: 6, vault: null, account: state.equity > 0n ? { equity: state.equity, healthState: null, positions: state.legs } : null }),
}));
vi.mock("@/components/lean/app/shared", async (orig) => {
  const real = await orig<typeof import("@/components/lean/app/shared")>();
  const Stub = (id: string) => () => <div data-testid={id} />;
  return { ...real, HistoryTable: Stub("stub-history"), LiquidationsTable: Stub("stub-liq"), PositionsTable: Stub("stub-positions"), AccountPanel: Stub("stub-account") };
});
import LeanTrade from "@/components/lean/app/pages/LeanTrade";
afterEach(() => { cleanup(); state.legs = []; state.actionError = null; state.trade = vi.fn(() => Promise.resolve()); });

const maxFor = (equity: bigint) => maxOrderQty(fixtureLimits, { buys: true, equity });
// a collateral that opens clearly less than the market-room default
const smallEquity = (() => { const def = parseUnits(defaultOrderSize(fixtureLimits), 6)!; for (const e of [1n * U, 5n * U, 10n * U, 20n * U, 50n * U, 100n * U, 200n * U]) { const m = maxFor(e); if (m > 0n && m < def) return e; } throw new Error("fixture: no equity below the default size"); })();

describe("fitDefaultToWallet", () => {
  it("keeps the default when it fits or when the wallet's max is unknown / zero; else half of max at 2 significant digits", () => {
    expect(fitDefaultToWallet("31", 40n * U)).toBe("31");
    expect(fitDefaultToWallet("31", null)).toBe("31");
    expect(fitDefaultToWallet("31", 0n)).toBe("31");
    expect(fitDefaultToWallet("31", 10_194_100n)).toBe("5"); // half = 5,097,050 -> 5,000,000 (2 significant digits)
    expect(parseUnits(fitDefaultToWallet("31", 10_194_100n), 6)! <= 10_194_100n / 2n).toBe(true);
    expect(fitDefaultToWallet("31", 3n)).toBe("0.000001"); // tiny max: half, rounded down
    expect(fitDefaultToWallet("31", 1n)).toBe("0.000001"); // half would be 0: max itself, never above it
  });
});

describe("/trade ticket for a wallet with collateral", () => {
  it("starts on a size that fits the collateral and the Long button is on", () => {
    state.item = base; state.equity = smallEquity;
    render(<LeanTrade market={addr.toBase58()} />);
    const q = parseUnits((screen.getByTestId("lean-size-input") as HTMLInputElement).value, 6)!;
    expect(q).toBeGreaterThan(0n);
    expect(q <= maxFor(smallEquity)).toBe(true);
    expect(screen.queryByTestId("lean-ticket-over-max")).toBeNull();
    expect(screen.getByTestId("lean-open-submit")).toBeEnabled();
  });
  it("a typed opening size above the collateral's max is flagged (advice only: the button stays on, so a close is never held back); a size within it clears the line", () => {
    state.item = base; state.equity = smallEquity;
    render(<LeanTrade market={addr.toBase58()} />);
    const input = screen.getByTestId("lean-size-input");
    const over = formatUnits(maxFor(smallEquity) * 3n, 6, 6);
    fireEvent.change(input, { target: { value: over } });
    expect(screen.getByTestId("lean-ticket-over-max").textContent).toContain("more than your collateral can open");
    expect(screen.getByTestId("lean-open-submit")).toBeEnabled();
    fireEvent.change(input, { target: { value: formatUnits(maxFor(smallEquity) / 2n, 6, 6) } });
    expect(screen.queryByTestId("lean-ticket-over-max")).toBeNull();
    expect(screen.getByTestId("lean-open-submit")).toBeEnabled();
  });
  it("a wallet that already holds a position here keeps the old behaviour (max is a flat wallet's): no fit, no hold-back", () => {
    state.item = { ...base, position: { side: "long", notional: 5n * U } }; state.equity = smallEquity;
    render(<LeanTrade market={addr.toBase58()} />);
    expect((screen.getByTestId("lean-size-input") as HTMLInputElement).value).toBe(defaultOrderSize(fixtureLimits));
    fireEvent.change(screen.getByTestId("lean-size-input"), { target: { value: formatUnits(maxFor(smallEquity) * 3n, 6, 6) } });
    expect(screen.queryByTestId("lean-ticket-over-max")).toBeNull();
  });
  it("no collateral yet: the default is unchanged and no over-max line", () => {
    state.item = base; state.equity = 0n;
    render(<LeanTrade market={addr.toBase58()} />);
    expect((screen.getByTestId("lean-size-input") as HTMLInputElement).value).toBe(defaultOrderSize(fixtureLimits));
    expect(screen.queryByTestId("lean-ticket-over-max")).toBeNull();
  });
  it("the market read still says flat but the account read shows a leg here: it may be a close, so no fit and no hold-back", () => {
    state.item = base; state.equity = smallEquity; state.legs = [{ marketId: base.label }];
    render(<LeanTrade market={addr.toBase58()} />);
    expect((screen.getByTestId("lean-size-input") as HTMLInputElement).value).toBe(defaultOrderSize(fixtureLimits));
    fireEvent.change(screen.getByTestId("lean-size-input"), { target: { value: formatUnits(maxFor(smallEquity) * 3n, 6, 6) } });
    expect(screen.queryByTestId("lean-ticket-over-max")).toBeNull();
    expect(screen.getByTestId("lean-open-submit")).toBeEnabled();
  });
  it("an account leg labelled by the market address (foreignMarketLabel) counts as a leg here too", () => {
    state.item = base; state.equity = smallEquity; state.legs = [{ marketId: foreignMarketLabel(addr) }];
    render(<LeanTrade market={addr.toBase58()} />);
    expect((screen.getByTestId("lean-size-input") as HTMLInputElement).value).toBe(defaultOrderSize(fixtureLimits));
  });
  it("a leg on another market does not turn the fit off", () => {
    state.item = base; state.equity = smallEquity; state.legs = [{ marketId: "someone-else" }];
    render(<LeanTrade market={addr.toBase58()} />);
    expect((screen.getByTestId("lean-size-input") as HTMLInputElement).value).not.toBe(defaultOrderSize(fixtureLimits));
  });
  it("the wallet read failed (walletUnknown): no fit, no line", () => {
    state.item = { ...base, walletUnknown: true } as MarketItem; state.equity = smallEquity;
    render(<LeanTrade market={addr.toBase58()} />);
    expect((screen.getByTestId("lean-size-input") as HTMLInputElement).value).toBe(defaultOrderSize(fixtureLimits));
    fireEvent.change(screen.getByTestId("lean-size-input"), { target: { value: formatUnits(maxFor(smallEquity) * 1000n, 6, 6) } });
    expect(screen.queryByTestId("lean-ticket-over-max")).toBeNull();
  });
  it("the taker already has a signed position in the limits read (the market read has no position yet): no fit, no line", () => {
    state.item = { ...base, limitsInput: { ...fixtureLimits, taker: { signed: -3n * U, recSigned: -3n * U } } } as MarketItem; state.equity = smallEquity;
    render(<LeanTrade market={addr.toBase58()} />);
    expect((screen.getByTestId("lean-size-input") as HTMLInputElement).value).toBe(defaultOrderSize(state.item.limitsInput));
    fireEvent.change(screen.getByTestId("lean-size-input"), { target: { value: formatUnits(maxFor(smallEquity) * 1000n, 6, 6) } });
    expect(screen.queryByTestId("lean-ticket-over-max")).toBeNull();
  });
  it("exactly the max shows no line; one unit more shows it; the button is on either way (a close sized above max must send)", () => {
    state.item = base; state.equity = smallEquity;
    render(<LeanTrade market={addr.toBase58()} />);
    const input = screen.getByTestId("lean-size-input");
    const m = maxFor(smallEquity);
    fireEvent.change(input, { target: { value: formatUnits(m, 6, 6) } });
    expect(screen.queryByTestId("lean-ticket-over-max")).toBeNull();
    expect(screen.getByTestId("lean-open-submit")).toBeEnabled();
    fireEvent.change(input, { target: { value: formatUnits(m + 1n, 6, 6) } });
    expect(screen.getByTestId("lean-ticket-over-max")).toBeTruthy();
    expect(screen.getByTestId("lean-open-submit")).toBeEnabled();
    fireEvent.click(screen.getByTestId("lean-side-short"));
    expect(screen.getByTestId("lean-open-submit")).toBeEnabled();
  });
});

describe("after an order was sent from this ticket", () => {
  it("both reads may still say flat, so the next order may be a close: the start size is the market default again, no line; an error brings the fit back", async () => {
    state.item = base; state.equity = smallEquity;
    const { rerender } = render(<LeanTrade market={addr.toBase58()} />);
    const input = () => screen.getByTestId("lean-size-input") as HTMLInputElement;
    const fitted = input().value;
    expect(fitted).not.toBe(defaultOrderSize(fixtureLimits));
    fireEvent.click(screen.getByTestId("lean-open-submit"));
    expect(state.trade).toHaveBeenCalledTimes(1);
    await Promise.resolve();
    expect(input().value).toBe(defaultOrderSize(fixtureLimits));
    expect(screen.queryByTestId("lean-ticket-over-max")).toBeNull();
    state.actionError = "wallet rejected";
    rerender(<LeanTrade market={addr.toBase58()} />);
    expect(input().value).toBe(fitted);
  });
});
