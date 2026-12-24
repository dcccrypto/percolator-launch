// @vitest-environment happy-dom
/**
 * qa-devnet2-1224 B1 + B2: a declined order put the size box back on the start size (0.001 BTC typed, 0.036 in the box a moment later) and a declined partial
 * withdrawal emptied its box, which makes the button "Withdraw all". The next press then did something much bigger than what the person had typed.
 * Real hooks, only the sending flows are stubbed: a typed amount stays until its action went through.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, cleanup, fireEvent, waitFor } from "@testing-library/react";
import { Keypair, PublicKey } from "@solana/web3.js";
import { tradingStateOf, RX_DEPOSIT } from "@/lib/engine/addons/views/enable";
import { fundingView, PREM_ZERO } from "@/lib/engine/addons/views/funding";
import type { MarketItem } from "@/lib/engine/addons/views/read";
import type { RelayCfg } from "@/lib/engine/addons/views/types";
import { fixtureLimits } from "./addons/limits-fixture";

const U = 1_000_000n, me = Keypair.generate().publicKey, addr = new PublicKey("11111111111111111111111111111112");
const fm = { markPrice: 100n * U, lastOracleSlot: 1000n, maxMoveBps: 5n, fundingCfg: 100n << 16n | 100n << 32n, oiLong: 0n, oiShort: 0n, rawBasisLong: 0n, rawBasisShort: 0n, maxStaleness: 600n, premiumRaw: PREM_ZERO };
const relay = { mode: 1, version: 3, fundCarry: 0n, carrySign: 0, halt: 0, multBps: 10_000n, minFundDt: 0n, cumFundE6: 0n, crankCount: 0n, lastPushSlot: 0n } as unknown as RelayCfg;
const item: MarketItem = {
  address: addr, label: "M", markPrice: 100n * U, funding: fundingView(relay, fm, 1040n), relayCfg: PublicKey.default, limits: null, limitsInput: fixtureLimits,
  riskCfg: PublicKey.default, position: null, nowSlot: 1040n, creator: me, margins: { imBps: 1000n, mmBps: 500n, tradeFeeBps: 10n }, asset: "SOL",
  trading: tradingStateOf({ cfg: { rxLong: Keypair.generate().publicKey, rxShort: Keypair.generate().publicKey, lpAuth: me }, lpEquity: 1000n * U, rx: { long: RX_DEPOSIT, short: RX_DEPOSIT } }),
};
/** the wallet window was closed; or the send came back unknown */
const DECLINED = () => Promise.reject(Object.assign(new Error("User rejected the request."), { name: "WalletSignTransactionError" }));
const h = vi.hoisted(() => ({ flow: vi.fn(), me: null as unknown as PublicKey }));
h.me = me;
vi.mock("next/navigation", () => ({ useParams: () => ({}), useRouter: () => ({ push: () => {} }), usePathname: () => "/trade" }));
vi.mock("@/hooks/useWalletCompat", () => { let w: object | null = null; return { useWalletCompat: () => (w ??= { publicKey: h.me, connected: true, signTransaction: async (t: unknown) => t }), useConnectionCompat: () => ({ connection: null }) }; });
vi.mock("@/lib/engine/addons/views/rc", async (orig) => ({ ...(await orig<object>()), rcTradeFlow: (_: unknown, a: unknown) => h.flow("trade", a) }));
vi.mock("@/lib/engine/flows", async (orig) => ({ ...(await orig<object>()), withdrawFlow: (_: unknown, a: unknown) => h.flow("withdraw", a), depositFlow: (_: unknown, a: unknown) => h.flow("deposit", a) }));
vi.mock("@/lib/engine/addons/views/read", async (orig) => ({ ...(await orig<object>()), readMarketItems: async () => [], visibleItems: () => [] }));
vi.mock("@/components/lean/app/LeanAppProvider", async () => {
  const U = 1_000_000n, adapter = { describeError: () => "" } as never, ctx = {} as never, conn = {} as never, refresh = async () => {};
  const { useLeanActions } = await vi.importActual<typeof import("@/hooks/lean/useLeanEngine")>("@/hooks/lean/useLeanEngine");
  const { useMarketLimits } = await vi.importActual<typeof import("@/hooks/lean/addons/useMarketLimits")>("@/hooks/lean/addons/useMarketLimits");
  const account = { equity: 500n * U, healthState: null, positions: [], totalInitialMargin: 0n, totalMaintenanceMargin: 0n, capital: 500n * U, lockedMargin: 0n };
  return {
    useLeanApp: () => ({ adapter: {}, info: { quoteDecimals: 6 }, error: null, connection: {}, addons: { loaded: true, caps: {}, ctx: null, error: null } }),
    useLeanMarkets: () => ({ ...useMarketLimits(ctx, h.me), items: [item], loaded: true, addonsError: null, error: null }),
    useLeanAccount: () => ({ actions: useLeanActions(adapter, conn, refresh), wallet: h.me, quoteDecimals: 6, vault: null, tokenBalance: 5000n * U, refresh, account }),
    useLeanAppFaucet: () => ({ enabled: false, busy: false, msg: null, claim: async () => {} }),
  };
});
vi.mock("@/components/lean/app/shared", async (orig) => {
  const Stub = (id: string) => () => <div data-testid={id} />;
  return { ...(await orig<object>()), HistoryTable: Stub("stub-history"), LiquidationsTable: Stub("stub-liq"), PositionsTable: Stub("stub-positions") };
});
import LeanTrade from "@/components/lean/app/pages/LeanTrade";
import { AccountPanel } from "@/components/lean/app/shared";

const box = (id: string) => screen.getAllByTestId(id)[0] as HTMLInputElement;
const press = async (id: string, times: number) => { await waitFor(() => expect(box(id)).toBeEnabled()); fireEvent.click(box(id)); await waitFor(() => expect(h.flow).toHaveBeenCalledTimes(times)); await waitFor(() => expect(box(id)).toBeEnabled()); };
beforeEach(() => { h.flow.mockReset(); });
afterEach(cleanup);

describe("a typed amount stays until its action went through", () => {
  it("order: declined = the typed size stays, and the second press sends that size; sent = back to the start size", async () => {
    render(<LeanTrade market={addr.toBase58()} />);
    const start = box("lean-size-input").value;
    fireEvent.change(box("lean-size-input"), { target: { value: "0.001" } });
    h.flow.mockImplementation(DECLINED);
    await press("lean-open-submit", 1);
    expect(box("lean-size-input").value).toBe("0.001");
    h.flow.mockResolvedValue({ signature: "s" });
    await press("lean-open-submit", 2);
    expect(h.flow.mock.calls.map((c) => (c[1] as { qty: bigint }).qty)).toEqual([1_000n, 1_000n]);
    await waitFor(() => expect(box("lean-size-input").value).toBe(start));
  });
  it("withdrawal: declined = the amount stays and the button never turns into Withdraw all; sent = empty again", async () => {
    render(<AccountPanel />);
    fireEvent.change(box("lean-withdraw-input"), { target: { value: "10" } });
    h.flow.mockImplementation(DECLINED);
    await press("lean-withdraw-submit", 1);
    expect(box("lean-withdraw-input").value).toBe("10");
    expect(box("lean-withdraw-submit")).toHaveTextContent(/^Withdraw$/);
    h.flow.mockResolvedValue({ signature: "s" });
    await press("lean-withdraw-submit", 2);
    expect(h.flow.mock.calls).toEqual([["withdraw", 10n * U], ["withdraw", 10n * U]]);
    await waitFor(() => expect(box("lean-withdraw-input").value).toBe(""));
  });
  it("an order above what the collateral can open: said before the press; the button stays on (an order that closes a position the page has not seen yet must go through)", () => {
    render(<LeanTrade market={addr.toBase58()} />);
    fireEvent.click(box("lean-size-max"));
    expect(screen.queryByTestId("lean-ticket-too-big")).toBeNull(); // the max itself is fine
    const max = Number(box("lean-size-input").value);
    fireEvent.change(box("lean-size-input"), { target: { value: (max * 1.005).toFixed(6) } });
    expect(screen.queryByTestId("lean-ticket-too-big")).toBeNull(); // within the slack
    fireEvent.change(box("lean-size-input"), { target: { value: (max * 1.5).toFixed(6) } });
    expect(screen.getByTestId("lean-ticket-too-big").textContent).toMatch(/^The most you can open now is about [\d.]+ SOL\.$/);
    expect(box("lean-open-submit")).toBeEnabled();
  });
  it("withdrawal above what the account holds: said before the press; Withdraw all stays", () => {
    render(<AccountPanel />);
    fireEvent.change(box("lean-withdraw-input"), { target: { value: "999999" } });
    expect(screen.getByTestId("lean-withdraw-over").textContent).toBe("You can withdraw up to $500.00.");
    expect(box("lean-withdraw-submit")).toBeDisabled();
    fireEvent.change(box("lean-withdraw-input"), { target: { value: "500" } });
    expect(box("lean-withdraw-submit")).toBeEnabled();
    fireEvent.change(box("lean-withdraw-input"), { target: { value: "" } });
    expect(box("lean-withdraw-submit")).toHaveTextContent("Withdraw all");
    expect(box("lean-withdraw-submit")).toBeEnabled();
  });
  it("deposit above the wallet's balance: said before the press, and the button is off", () => {
    render(<AccountPanel />);
    fireEvent.change(box("lean-deposit-input"), { target: { value: "999999999" } });
    expect(screen.getByTestId("lean-deposit-short").textContent).toMatch(/^You only have \$[\d,.]+ in your wallet\.$/);
    expect(box("lean-deposit-submit")).toBeDisabled();
    fireEvent.change(box("lean-deposit-input"), { target: { value: "25" } });
    expect(screen.queryByTestId("lean-deposit-short")).toBeNull();
    expect(box("lean-deposit-submit")).toBeEnabled();
  });
  it("deposit: declined = the amount stays; sent = empty again", async () => {
    render(<AccountPanel />);
    fireEvent.change(box("lean-deposit-input"), { target: { value: "25" } });
    h.flow.mockImplementation(DECLINED);
    await press("lean-deposit-submit", 1);
    expect(box("lean-deposit-input").value).toBe("25");
    h.flow.mockResolvedValue({ signature: "s" });
    fireEvent.click(box("lean-deposit-submit"));
    await waitFor(() => expect(box("lean-deposit-input").value).toBe(""));
  });
});
