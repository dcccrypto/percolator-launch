// @vitest-environment happy-dom
/**
 * ui-polish-1223: a new wallet with $200 started on the market-room default size (31 SOL, $1,800) with an enabled Long button; the program then refused it
 * ("above the market's current leverage limit", 1025). The start size now fits the wallet's collateral (about half of what it can open when the market
 * default is more). It is a start value only: a typed size is never changed and no button is disabled.
 */
import { __forgetTypedForTest } from "@/hooks/lean/useTypedAmount";
import { describe, it, expect, vi, afterEach } from "vitest";
import { render, screen, cleanup, fireEvent } from "@testing-library/react";
import { Keypair, PublicKey } from "@solana/web3.js";
import { tradingStateOf, RX_DEPOSIT } from "@/lib/engine/addons/views/enable";
import { fundingView, PREM_ZERO } from "@/lib/engine/addons/views/funding";
import type { MarketItem } from "@/lib/engine/addons/views/read";
import type { RelayCfg } from "@/lib/engine/addons/views/types";
import { maxOrderQty } from "@/lib/engine/addons/views/limits";

import { defaultOrderSize, fitDefaultToWallet, equityForOpening } from "@/lib/engine/addons/views/quote";
import { formatUnits, parseUnits } from "@/lib/engine/units";
import { fixtureLimits } from "./addons/limits-fixture";
import { qty } from "@/components/lean/app/ui";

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
const state: { item: MarketItem; equity: bigint; legs: { marketId: string }[]; actionError: string | null; im: bigint; capital: bigint | null; locked: bigint; trade: ReturnType<typeof vi.fn>; maxBySide: { buy: bigint; sell: bigint } | null } = { item: base, equity: 0n, legs: [], actionError: null, im: 0n, capital: null, locked: 0n, trade: vi.fn(() => Promise.resolve()), maxBySide: null };

vi.mock("next/navigation", () => ({ useParams: () => ({ slab: addr.toBase58() }), useRouter: () => ({ push: () => {} }), usePathname: () => "/trade" }));
vi.mock("@/hooks/useWalletCompat", () => ({ useWalletCompat: () => ({ publicKey: me, connected: true }), useConnectionCompat: () => ({ connection: null }) }));
vi.mock("@/components/lean/app/LeanAppProvider", () => ({
  useLeanApp: () => ({ adapter: {}, info: { quoteDecimals: 6 }, error: null, connection: {}, addons: { loaded: true, caps: {}, ctx: null, error: null } }),
  useLeanMarkets: () => ({ items: [state.item], busy: null, status: null, actionError: state.actionError, loaded: true, addonsError: null, error: null, trade: state.trade, closePosition: vi.fn() }),
  useLeanAccount: () => ({ actions: { busy: null }, wallet: me, quoteDecimals: 6, vault: null, account: state.equity !== 0n ? { equity: state.equity, healthState: null, positions: state.legs, totalInitialMargin: state.im, capital: state.capital ?? state.equity - state.locked, lockedMargin: state.locked } : null }),
}));
vi.mock("@/components/lean/app/shared", async (orig) => {
  const real = await orig<typeof import("@/components/lean/app/shared")>();
  const Stub = (id: string) => () => <div data-testid={id} />;
  return { ...real, HistoryTable: Stub("stub-history"), LiquidationsTable: Stub("stub-liq"), PositionsTable: Stub("stub-positions"), AccountPanel: Stub("stub-account") };
});
vi.mock("@/lib/engine/addons/views/limits", async (orig) => {
  const real = await orig<typeof import("@/lib/engine/addons/views/limits")>();
  return { ...real, maxOrderQty: (i: Parameters<typeof real.maxOrderQty>[0], o: Parameters<typeof real.maxOrderQty>[1]) => (state.maxBySide && o.equity < 10n ** 29n ? (o.buys ? state.maxBySide.buy : state.maxBySide.sell) : real.maxOrderQty(i, o)) };
});
import LeanTrade from "@/components/lean/app/pages/LeanTrade";
afterEach(() => { cleanup(); __forgetTypedForTest(); state.legs = []; state.actionError = null; state.im = 0n; state.capital = null; state.locked = 0n; state.maxBySide = null; });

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

const input = () => screen.getByTestId("lean-size-input") as HTMLInputElement;

describe("/trade ticket start size", () => {
  it("a wallet with collateral starts on a size that fits it and the Long button is on", () => {
    state.item = base; state.equity = smallEquity;
    render(<LeanTrade market={addr.toBase58()} />);
    const q = parseUnits(input().value, 6)!;
    expect(q).toBeGreaterThan(0n);
    expect(q <= maxFor(smallEquity)).toBe(true);
    expect(screen.getByTestId("lean-open-submit")).toBeEnabled();
  });
  it("never larger than the old default; a typed size is kept, also above max, and the button stays on (nothing is held back)", () => {
    state.item = base; state.equity = smallEquity;
    render(<LeanTrade market={addr.toBase58()} />);
    expect(parseUnits(input().value, 6)! <= parseUnits(defaultOrderSize(fixtureLimits), 6)!).toBe(true);
    const over = formatUnits(maxFor(smallEquity) * 3n, 6, 6);
    fireEvent.change(input(), { target: { value: over } });
    expect(input().value).toBe(over);
    expect(screen.getByTestId("lean-open-submit")).toBeEnabled();
  });
  it("no collateral yet: the default is unchanged", () => {
    state.item = base; state.equity = 0n;
    render(<LeanTrade market={addr.toBase58()} />);
    expect(input().value).toBe(defaultOrderSize(fixtureLimits));
  });
  it("a collateral big enough for the default keeps the default", () => {
    state.item = base; state.equity = 1_000_000n * U;
    render(<LeanTrade market={addr.toBase58()} />);
    expect(input().value).toBe(defaultOrderSize(fixtureLimits));
  });
  it("no usable equity (no account read, or a negative one): the start size is the market default and no max line is shown", () => {
    for (const eq of [0n, -5n * U]) {
      state.item = base; state.equity = eq; state.maxBySide = { buy: 8n * U, sell: 2n * U }; // a max that would fit if it were asked for: with no equity it must not be
      const { unmount } = render(<LeanTrade market={addr.toBase58()} />);
      expect(input().value).toBe(defaultOrderSize(fixtureLimits));
      expect(screen.queryByText(/max ≈/)).toBeNull();
      unmount();
    }
  });
  it("a wallet holding a position here (market read and limits read) is fitted the same way: the start size follows max, whatever the holder state", () => {
    state.item = { ...base, position: { side: "long", notional: 5n * U }, limitsInput: { ...fixtureLimits, taker: { signed: 3n * U, recSigned: 3n * U } } } as MarketItem;
    state.equity = smallEquity; state.maxBySide = { buy: 8n * U, sell: 2n * U };
    render(<LeanTrade market={addr.toBase58()} />);
    expect(input().value).toBe(fitDefaultToWallet(defaultOrderSize(state.item.limitsInput), 8n * U));
    expect(input().value).not.toBe(defaultOrderSize(state.item.limitsInput));
  });
  it("the start size follows the side's own max (Long and Short)", () => {
    state.item = base; state.equity = smallEquity; state.maxBySide = { buy: 8n * U, sell: 2n * U };
    render(<LeanTrade market={addr.toBase58()} />);
    expect(input().value).toBe(fitDefaultToWallet(defaultOrderSize(fixtureLimits), 8n * U));
    fireEvent.click(screen.getByTestId("lean-side-short"));
    expect(input().value).toBe(fitDefaultToWallet(defaultOrderSize(fixtureLimits), 2n * U));
    expect(input().value).not.toBe(fitDefaultToWallet(defaultOrderSize(fixtureLimits), 8n * U));
  });
});

describe("the order sent and the holder's max (real maxOrderQty)", () => {
  it("pressing Long sends exactly the size in the box (the fitted one), not the market default", () => {
    state.item = base; state.equity = smallEquity;
    render(<LeanTrade market={addr.toBase58()} />);
    const shown = parseUnits(input().value, 6)!;
    expect(shown).not.toBe(parseUnits(defaultOrderSize(fixtureLimits), 6)!);
    fireEvent.click(screen.getByTestId("lean-open-submit"));
    expect(state.trade).toHaveBeenCalledTimes(1);
    const args = state.trade.mock.calls[0] as unknown[];
    expect(args[1]).toBe(true);
    expect(args[2]).toBe(shown);
  });
  it("a holder's start size comes from max computed WITH the held position (the reducing side has more room than a flat wallet)", () => {
    const withTaker = { ...fixtureLimits, taker: { signed: 3n * U, recSigned: 3n * U } };
    const holderMax = maxOrderQty(withTaker, { buys: false, equity: smallEquity });
    const flatMax = maxOrderQty(fixtureLimits, { buys: false, equity: smallEquity });
    expect(holderMax).not.toBe(flatMax); // the row is only meaningful when they differ
    state.item = { ...base, position: { side: "long", notional: 5n * U }, limitsInput: withTaker } as MarketItem; state.equity = smallEquity;
    render(<LeanTrade market={addr.toBase58()} />);
    fireEvent.click(screen.getByTestId("lean-side-short"));
    expect(input().value).toBe(fitDefaultToWallet(defaultOrderSize(withTaker), holderMax));
    expect(input().value).not.toBe(fitDefaultToWallet(defaultOrderSize(withTaker), flatMax));
  });
});

describe("margin already held in other markets", () => {
  it("equityForOpening: less the other markets' initial margin, never below 0; settled caps the equity; a holder here and a wallet with no other margin keep the equity", () => {
    expect(equityForOpening(500n * U, null, 0n, false)).toBe(500n * U);
    expect(equityForOpening(500n * U, 500n * U, 270n * U, false)).toBe(230n * U);
    expect(equityForOpening(500n * U, 500n * U, 500n * U, false)).toBe(0n);
    expect(equityForOpening(500n * U, 500n * U, 900n * U, false)).toBe(0n);
    expect(equityForOpening(500n * U, 500n * U, 270n * U, true)).toBe(500n * U);
    expect(equityForOpening(545n * U, 500n * U, 450n * U, false)).toBe(50n * U); // an unpaid gain (equity 545, settled 500) is not usable
    expect(equityForOpening(545n * U, 500n * U, 0n, false)).toBe(500n * U);
    expect(equityForOpening(450n * U, 500n * U, 100n * U, false)).toBe(350n * U); // a loss lowers it (equity below settled)
  });
  it("a wallet with a position in another market sees the max of its FREE equity, and the 50% button and the start size stay inside it", () => {
    const equity = 50n * U, im = 40n * U; // $40 of margin held elsewhere
    const full = maxFor(equity), free = maxFor(equity - im);
    expect(free < full).toBe(true);
    state.item = base; state.equity = equity; state.im = im;
    const { container } = render(<LeanTrade market={addr.toBase58()} />);
    expect(container.textContent).toContain(`max ≈ ${qty(free)}`);
    fireEvent.click(screen.getByTestId("lean-size-pct-50"));
    expect(parseUnits(input().value, 6)! <= free).toBe(true);
    expect(parseUnits(input().value, 6)! > 0n).toBe(true);
  });
  it("a wallet that already holds a position in THIS market keeps the max of its full equity (as before)", () => {
    const equity = 50n * U, im = 40n * U;
    state.item = { ...base, position: { side: "long", notional: 5n * U } }; state.equity = equity; state.im = im;
    const { container } = render(<LeanTrade market={addr.toBase58()} />);
    expect(container.textContent).toContain(`max ≈ ${qty(maxFor(equity))}`);
  });
  it("an unpaid gain on another position is not counted: the max follows the settled collateral", () => {
    const eq = 90n * U, settled = 50n * U, im = 40n * U;
    state.item = base; state.equity = eq; state.capital = 30n * U; state.locked = 20n * U; state.im = im; // settled = capital + locked margin = 50
    const { container } = render(<LeanTrade market={addr.toBase58()} />);
    expect(container.textContent).toContain(`max ≈ ${qty(maxFor(settled - im))}`);
    expect(maxFor(settled - im) < maxFor(eq - im)).toBe(true);
  });
  it("free collateral used up elsewhere: a line says so, the button stays on, and the start size is what the full equity gave before (never larger)", () => {
    const eq = 50n * U;
    state.item = base; state.equity = eq; state.im = 50n * U;
    const { container } = render(<LeanTrade market={addr.toBase58()} />);
    expect(screen.getByTestId("lean-ticket-no-free").textContent).toContain("in use by other positions");
    expect(screen.getByTestId("lean-open-submit")).toBeEnabled();
    expect(container.textContent).not.toContain("max ≈");
    expect(input().value).toBe(fitDefaultToWallet(defaultOrderSize(fixtureLimits), maxFor(eq)));
    expect(parseUnits(input().value, 6)! <= parseUnits(defaultOrderSize(fixtureLimits), 6)!).toBe(true);
  });
  it("the start size on a wallet with margin elsewhere is inside the free max (reads the box before any button)", () => {
    state.item = base; state.equity = 50n * U; state.im = 40n * U;
    render(<LeanTrade market={addr.toBase58()} />);
    expect(parseUnits(input().value, 6)! <= maxFor(10n * U)).toBe(true);
    expect(screen.queryByTestId("lean-ticket-no-free")).toBeNull();
  });
  it("free equity above 0 but too small to open anything: the start size is never larger than before (the old size, from the full equity)", () => {
    const eq = smallEquity, im = eq - 500_000n; // $0.5 free, below the fixture's minimum margin
    expect(maxFor(eq - im) ?? 0n).toBe(0n);
    const old = fitDefaultToWallet(defaultOrderSize(fixtureLimits), maxFor(eq));
    expect(old).not.toBe(defaultOrderSize(fixtureLimits)); // the row is only meaningful when the old size is below the market default
    state.item = base; state.equity = eq; state.im = im;
    render(<LeanTrade market={addr.toBase58()} />);
    expect(input().value).toBe(old);
  });
  it("equity from an unpaid gain only (settled 0), no margin elsewhere: the start size is the old size, not the market default", () => {
    const old = fitDefaultToWallet(defaultOrderSize(fixtureLimits), maxFor(smallEquity));
    expect(old).not.toBe(defaultOrderSize(fixtureLimits));
    state.item = base; state.equity = smallEquity; state.capital = 0n; state.locked = 0n;
    render(<LeanTrade market={addr.toBase58()} />);
    expect(input().value).toBe(old);
  });
  it("capital alone is not the settled figure: locked margin counts (capital 10 + locked 40, margin elsewhere 40, equity 50)", () => {
    state.item = base; state.equity = 50n * U; state.capital = 10n * U; state.locked = 40n * U; state.im = 40n * U;
    const { container } = render(<LeanTrade market={addr.toBase58()} />);
    expect(container.textContent).toContain(`max ≈ ${qty(maxFor(10n * U))}`);
  });
});
