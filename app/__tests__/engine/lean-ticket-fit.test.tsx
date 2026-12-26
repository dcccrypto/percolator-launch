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

import { equityForOpening } from "@/lib/engine/addons/views/quote";
import { formatUnits, parseUnits } from "@/lib/engine/units";
import { fixtureLimits } from "./addons/limits-fixture";
import { tokenQtyText } from "@/lib/engine/per-token";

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
  useLeanAppFaucet: () => ({ enabled: false, checked: true, busy: false, msg: null, claim: async () => {} }),
  useLeanApp: () => ({ adapter: {}, info: { quoteDecimals: 6 }, error: null, connection: {}, addons: { loaded: true, caps: {}, ctx: null, error: null } }),
  useLeanMarkets: () => ({ items: [state.item], busy: null, status: null, actionError: state.actionError, loaded: true, addonsError: null, error: null, trade: state.trade, closePart: vi.fn(), partBusy: () => false, closePosition: vi.fn() }), closePart: async () => {}, partBusy: () => false,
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
const smallEquity = 20n * U;

const input = () => screen.getByTestId("lean-size-input") as HTMLInputElement;

describe("/trade ticket size", () => {
  it("starts empty with the button off, on both sides, with and without collateral: one press never opens a size nobody chose", () => {
    for (const eq of [smallEquity, 0n, -5n * U]) {
      state.item = base; state.equity = eq; const { unmount } = render(<LeanTrade market={addr.toBase58()} />);
      for (const side of ["lean-side-long", "lean-side-short"]) { fireEvent.click(screen.getByTestId(side)); expect(input().value).toBe(""); expect(screen.getByTestId("lean-open-submit")).toBeDisabled(); }
      if (eq <= 0n) expect(screen.getByTestId("lean-ticket").textContent).not.toContain("up to ");
      unmount();
    }
  });
  it("a typed size is kept, also above max, and the button stays on (nothing is held back)", () => {
    state.item = base; state.equity = smallEquity; render(<LeanTrade market={addr.toBase58()} />);
    const over = formatUnits(maxFor(smallEquity) * 3n, 6, 6); fireEvent.change(input(), { target: { value: over } });
    expect(input().value).toBe(over); expect(screen.getByTestId("lean-open-submit")).toBeEnabled();
  });
  it("the quick sizes follow the side's own max; Long sends exactly what the box shows", () => {
    state.item = base; state.equity = smallEquity; state.maxBySide = { buy: 8n * U, sell: 2n * U }; render(<LeanTrade market={addr.toBase58()} />);
    fireEvent.click(screen.getByTestId("lean-side-short")); fireEvent.click(screen.getByTestId("lean-size-pct-50")); expect(parseUnits(input().value, 6)).toBe(1n * U);
    fireEvent.click(screen.getByTestId("lean-side-long")); fireEvent.click(screen.getByTestId("lean-size-pct-50")); expect(parseUnits(input().value, 6)).toBe(4n * U);
    fireEvent.click(screen.getByTestId("lean-open-submit")); expect(state.trade).toHaveBeenCalledTimes(1); expect((state.trade.mock.calls[0] as unknown[]).slice(1, 3)).toEqual([true, 4n * U]);
  });
  it("a holder's max is computed WITH the held position (the reducing side has more room than a flat wallet)", () => {
    const withTaker = { ...fixtureLimits, taker: { signed: 3n * U, recSigned: 3n * U } }, holderMax = maxOrderQty(withTaker, { buys: false, equity: smallEquity });
    expect(holderMax).not.toBe(maxOrderQty(fixtureLimits, { buys: false, equity: smallEquity })); // the row is only meaningful when they differ
    state.item = { ...base, position: { side: "long", notional: 5n * U }, limitsInput: withTaker } as MarketItem; state.equity = smallEquity; render(<LeanTrade market={addr.toBase58()} />);
    fireEvent.click(screen.getByTestId("lean-side-short")); fireEvent.click(screen.getByTestId("lean-size-max")); expect(parseUnits(input().value, 6)).toBe(holderMax);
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
  it("a wallet with a position in another market sees the max of its FREE equity, and the 50% button stays inside it", () => {
    const equity = 50n * U, im = 40n * U; // $40 of margin held elsewhere
    const full = maxFor(equity), free = maxFor(equity - im);
    expect(free < full).toBe(true);
    state.item = base; state.equity = equity; state.im = im;
    render(<LeanTrade market={addr.toBase58()} />);
    expect(screen.getByTestId("lean-ticket").textContent).toContain(`up to ${tokenQtyText(free, 1n)} SOL`);
    fireEvent.click(screen.getByTestId("lean-size-pct-50"));
    expect(parseUnits(input().value, 6)! <= free).toBe(true);
    expect(parseUnits(input().value, 6)! > 0n).toBe(true);
  });
  it("a wallet that already holds a position in THIS market keeps the max of its full equity (as before)", () => {
    const equity = 50n * U, im = 40n * U;
    state.item = { ...base, position: { side: "long", notional: 5n * U } }; state.equity = equity; state.im = im;
    render(<LeanTrade market={addr.toBase58()} />);
    expect(screen.getByTestId("lean-ticket").textContent).toContain(`up to ${tokenQtyText(maxFor(equity), 1n)} SOL`);
  });
  it("an unpaid gain on another position is not counted: the max follows the settled collateral", () => {
    const eq = 90n * U, settled = 50n * U, im = 40n * U;
    state.item = base; state.equity = eq; state.capital = 30n * U; state.locked = 20n * U; state.im = im; // settled = capital + locked margin = 50
    render(<LeanTrade market={addr.toBase58()} />);
    expect(screen.getByTestId("lean-ticket").textContent).toContain(`up to ${tokenQtyText(maxFor(settled - im), 1n)} SOL`);
    expect(maxFor(settled - im) < maxFor(eq - im)).toBe(true);
  });
  it("free collateral used up elsewhere: a line says so, no max is shown, and a typed size leaves the button on", () => {
    state.item = base; state.equity = 50n * U; state.im = 50n * U; render(<LeanTrade market={addr.toBase58()} />);
    expect(screen.getByTestId("lean-ticket-no-free").textContent).toContain("in use by other positions"); expect(screen.getByTestId("lean-ticket").textContent).not.toContain("up to ");
    fireEvent.change(input(), { target: { value: "0.1" } }); expect(screen.getByTestId("lean-open-submit")).toBeEnabled();
  });
  it("capital alone is not the settled figure: locked margin counts (capital 10 + locked 40, margin elsewhere 40, equity 50)", () => {
    state.item = base; state.equity = 50n * U; state.capital = 10n * U; state.locked = 40n * U; state.im = 40n * U;
    render(<LeanTrade market={addr.toBase58()} />);
    expect(screen.getByTestId("lean-ticket").textContent).toContain(`up to ${tokenQtyText(maxFor(10n * U), 1n)} SOL`);
  });
});
