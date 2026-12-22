// @vitest-environment happy-dom
/**
 * ui-lp-exit-min-1222, the page and the panel: one row per account with its real balance, an amount box, "Full balance" only types the number, one Withdraw button, no search /
 * re-test / auto-fold; ended markets with money in ANY of the three accounts are always listed; closed markets are reachable; the answer of a press stays until dismissed,
 * also after the market has left the list.
 */
import { describe, it, expect, vi, afterEach, beforeEach } from "vitest";
import { render, screen, cleanup, fireEvent, waitFor } from "@testing-library/react";
import { Keypair, PublicKey } from "@solana/web3.js";
import { tradingStateOf, RX_DEPOSIT } from "@/lib/engine/addons/views/enable";
import { fundingView, PREM_ZERO } from "@/lib/engine/addons/views/funding";
import type { MarketItem, ClosedMarket } from "@/lib/engine/addons/views/read";
import type { RelayCfg } from "@/lib/engine/addons/views/types";
import type { LpResult } from "@/hooks/lean/addons/useMarketLimits";
import { fixtureLimits } from "./addons/limits-fixture";

const U = 1_000_000n;
const me = Keypair.generate().publicKey;
const state: { items: MarketItem[]; closed: ClosedMarket[]; results: LpResult[]; busy: string | null } = { items: [], closed: [], results: [], busy: null };
const withdraw = vi.fn(async (..._a: unknown[]) => {}), dismiss = vi.fn();
const books = { value: [] as { src: 0 | 1 | 2; capital: bigint; lockedMm?: bigint; pendingPnl?: bigint }[] };
const stState = { locked: false, status: 0, statusName: "Active", stays: { long: 1001n, short: 1001n } as { long: bigint; short: bigint } | null };
vi.mock("next/navigation", () => ({ useParams: () => ({}), useRouter: () => ({ push: () => {} }), usePathname: () => "/my-markets" }));
vi.mock("@/hooks/useWalletCompat", () => ({ useWalletCompat: () => ({ publicKey: me, connected: true }), useConnectionCompat: () => ({ connection: null }) }));
vi.mock("@/lib/engine/addons/views/read", async (orig) => ({ ...(await orig<typeof import("@/lib/engine/addons/views/read")>()), closedMarketsOf: () => state.closed }));
vi.mock("@/lib/engine/addons/views/lp-withdraw", async (orig) => ({
  ...(await orig<typeof import("@/lib/engine/addons/views/lp-withdraw")>()),
  readLiquidity: async () => ({ ...stState, recordsOpen: stState.locked ? 1n : 0n, cfg: { rxHeldL: 0n, rxHeldS: 0n }, books: books.value.map((b) => ({ address: PublicKey.default, lockedMm: 0n, positions: 0, pendingPnl: 0n, legMarkets: [], ...b })), destExists: true, destBalance: 0n }),
}));
vi.mock("@/components/lean/app/LeanAppProvider", () => ({
  useLeanApp: () => ({ adapter: {}, info: { quoteDecimals: 6 }, error: null, connection: {}, addons: { loaded: true, caps: { earnTranches: false, bufferTranche: false, longTailVaultListed: false }, ctx: {}, error: null } }),
  useLeanMarkets: () => ({ items: state.items, lpWithdraw: withdraw, lpResults: state.results, pressCount: 0, dismissLpResult: dismiss, busy: state.busy, status: state.busy ? "Checking the withdrawal with the network…" : null, actionError: null, loaded: true, addonsError: null, error: null }),
  useLeanAccount: () => ({ actions: { busy: null }, wallet: me, quoteDecimals: 6, vault: null }),
}));
import LeanMyMarkets from "@/components/lean/app/pages/LeanMyMarkets";

const fm = { markPrice: 100n * U, lastOracleSlot: 1000n, maxMoveBps: 5n, fundingCfg: 100n << 16n | 100n << 32n, oiLong: 0n, oiShort: 0n, rawBasisLong: 0n, rawBasisShort: 0n, maxStaleness: 600n, premiumRaw: PREM_ZERO };
const relay = { mode: 1, version: 3, fundCarry: 0n, carrySign: 0, halt: 0, multBps: 10_000n, minFundDt: 0n, cumFundE6: 0n, crankCount: 0n, lastPushSlot: 0n } as unknown as RelayCfg;
const tr = (lp: bigint, rl: bigint, rs: bigint) => tradingStateOf({ cfg: { rxLong: Keypair.generate().publicKey, rxShort: Keypair.generate().publicKey, lpAuth: me }, lpEquity: lp, rx: { long: rl, short: rs } });
const cfgKey = () => Keypair.generate().publicKey;
const item = (trading: MarketItem["trading"], o: Partial<MarketItem> = {}): MarketItem => ({
  address: Keypair.generate().publicKey, label: "M", markPrice: 100n * U, funding: fundingView(relay, fm, 1040n), relayCfg: PublicKey.default, limits: null, limitsInput: fixtureLimits,
  riskCfg: cfgKey(), position: null, nowSlot: 300n, creator: me, trading, margins: { imBps: 1000n, mmBps: 500n, tradeFeeBps: 10n }, ...o,
});
const ENDED = 2; // marketGroup(): status != active -> "ended"
beforeEach(() => { state.items = []; state.closed = []; state.results = []; state.busy = null; withdraw.mockClear(); dismiss.mockClear(); books.value = [{ src: 0, capital: 1000n * U }, { src: 1, capital: 5n * U }, { src: 2, capital: 5n * U }]; Object.assign(stState, { locked: false, status: 0, statusName: "Active", stays: { long: 1001n, short: 1001n } }); });
afterEach(cleanup);

describe("the panel: one row per account, real balance, Full balance only types, one Withdraw", () => {
  it("three rows with their real balances; no Check, no 'Most I can take out', no source picker", async () => {
    state.items = [item(tr(1000n * U, 5n * U, 5n * U))];
    render(<LeanMyMarkets />);
    await waitFor(() => expect(screen.getAllByTestId(/^lpw-row-/).length).toBe(3));
    expect(screen.getAllByTestId(/^lpw-row-/).map((r) => r.getAttribute("data-capital"))).toEqual(["1000000000", "5000000", "5000000"]);
    const text = document.body.textContent!;
    expect(text).not.toMatch(/Most I can take out|Check\b|That is everything|may accept a little more/);
    expect(document.querySelector("select")).toBeNull();
    expect(screen.getAllByRole("button").filter((b) => /^Withdraw$/.test(b.textContent!)).length).toBe(3);
  });
  it("Full balance fills the exact number and sends nothing; Withdraw sends exactly the typed amount for that account", async () => {
    state.items = [item(tr(1000n * U, 5n * U, 5n * U))];
    render(<LeanMyMarkets />);
    const id = (await screen.findAllByTestId(/^lpw-full-1-/))[0].getAttribute("data-testid")!.replace("lpw-full-1-", "");
    fireEvent.click(screen.getByTestId(`lpw-full-1-${id}`));
    expect((screen.getByTestId(`lpw-amount-1-${id}`) as HTMLInputElement).value).toBe("5.000000");
    expect(withdraw).not.toHaveBeenCalled();
    fireEvent.change(screen.getByTestId(`lpw-amount-1-${id}`), { target: { value: "4.998999" } });
    fireEvent.click(screen.getByTestId(`lpw-submit-1-${id}`));
    expect(withdraw).toHaveBeenCalledTimes(1);
    expect(withdraw.mock.calls[0][0]).toMatchObject({ src: 1, amount: 4_998_999n });
  });
  it("the Withdraw button is off for an empty or invalid amount, and every button waits while a press is running (status shown)", async () => {
    state.items = [item(tr(1000n * U, 5n * U, 5n * U))];
    const { rerender } = render(<LeanMyMarkets />);
    const id = (await screen.findAllByTestId(/^lpw-submit-0-/))[0].getAttribute("data-testid")!.replace("lpw-submit-0-", "");
    expect((screen.getByTestId(`lpw-submit-0-${id}`) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(screen.getByTestId(`lpw-amount-0-${id}`), { target: { value: "abc" } });
    expect((screen.getByTestId(`lpw-submit-0-${id}`) as HTMLButtonElement).disabled).toBe(true);
    expect(document.body.textContent).toMatch(/up to 6 decimals/);
    fireEvent.change(screen.getByTestId(`lpw-amount-0-${id}`), { target: { value: "1" } });
    expect((screen.getByTestId(`lpw-submit-0-${id}`) as HTMLButtonElement).disabled).toBe(false);
    state.busy = "withdraw liquidity"; rerender(<LeanMyMarkets />);
    expect((screen.getByTestId(`lpw-submit-0-${id}`) as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByTestId(`lpw-status-${id}`).textContent).toMatch(/Checking the withdrawal/);
  });
  it("the lock is explained beside the button: market liquidity row says held back / not; a settlement row says what always stays", async () => {
    state.items = [item(tr(1000n * U, 5n * U, 5n * U))];
    stState.locked = true;
    render(<LeanMyMarkets />);
    const lock0 = (await screen.findAllByTestId(/^lpw-lock-0-/))[0];
    expect(lock0.getAttribute("data-locked")).toBe("1"); expect(lock0.textContent).toMatch(/Held back.*no time limit/);
    expect(screen.getAllByTestId(/^lpw-lock-1-/)[0].textContent).toMatch(/always keeps at least 0\.001001 USDC/);
  });
  it("a settlement account holding no more than it keeps: says nothing more can leave, not 'take a little less'", async () => {
    books.value = [{ src: 0, capital: 1000n * U }, { src: 1, capital: 1001n }, { src: 2, capital: 5n * U }];
    state.items = [item(tr(1000n * U, 1001n, 5n * U))];
    render(<LeanMyMarkets />);
    const t = (await screen.findAllByTestId(/^lpw-lock-1-/))[0].textContent!;
    expect(t).toMatch(/holds no more than the 0\.001001 USDC it keeps/); expect(t).toMatch(/nothing more can leave/); expect(t).not.toMatch(/take a little less/);
  });
  it("a settlement account with positions or margin held: no 'always keeps at least' figure (the network decides)", async () => {
    books.value = [{ src: 0, capital: 1000n * U }, { src: 1, capital: 5n * U, positions: 1 }, { src: 2, capital: 5n * U, lockedMm: 3n * U }];
    state.items = [item(tr(1000n * U, 5n * U, 5n * U))];
    render(<LeanMyMarkets />);
    for (const n of [1, 2]) { const t = (await screen.findAllByTestId(new RegExp(`^lpw-lock-${n}-`)))[0].textContent!; expect(t).toMatch(/may keep an amount back/); expect(t).not.toMatch(/always keeps at least/); expect(t).toMatch(/test run shows it/); }
  });
  it("a market that cannot be found: the settlement rows say the test run decides, not 'the full balance is refused'", async () => {
    Object.assign(stState, { status: null, statusName: "not found", stays: null });
    state.items = [item(tr(1000n * U, 5n * U, 5n * U))];
    render(<LeanMyMarkets />);
    const t = (await screen.findAllByTestId(/^lpw-lock-1-/))[0].textContent!;
    expect(t).toMatch(/cannot be found on the network/); expect(t).toMatch(/test run shows it/); expect(t).not.toMatch(/refused|take a little less/);
  });
  it("a market listed only because this wallet can withdraw from it (not its verified creator) gets no Enable box; its creator does", async () => {
    const lpOnly = item(tr(0n, 0n, 0n), { creator: null, lpAuth: me });
    state.items = [lpOnly];
    const { unmount } = render(<LeanMyMarkets />);
    expect(await screen.findByTestId(`lean-my-market-${lpOnly.address.toBase58()}`)).toBeTruthy(); // listed
    expect(document.querySelector('[data-testid^="enable-"]')).toBeNull(); // not even the 'only the creator can enable' note
    unmount(); cleanup();
    state.items = [item(tr(0n, 0n, 0n), { lpAuth: me })]; // creator = me
    render(<LeanMyMarkets />);
    expect(await screen.findByTestId(/^enable-form-/)).toBeTruthy();
  });
  it("booked profit on the LP account is named as not part of the balance", async () => {
    books.value = [{ src: 0, capital: 1000n * U, pendingPnl: 200n * U }];
    state.items = [item(tr(1000n * U, 5n * U, 5n * U))];
    render(<LeanMyMarkets />);
    expect((await screen.findAllByTestId(/^lpw-pending-0-/))[0].textContent).toMatch(/not part of the balance/);
  });
});

describe("the list: ended markets with money in any account are always listed; no auto-fold", () => {
  it.each([["LP only", tr(1000n * U, 0n, 0n)], ["settlement long only", tr(0n, 5n * U, 0n)], ["settlement short only", tr(0n, 0n, 5n * U)], ["all three", tr(1n, 1n, 1n)]])("ended, %s: listed with its panel, not behind the toggle", async (_n, t) => {
    const it = item(t, { status: ENDED });
    state.items = [it];
    render(<LeanMyMarkets />);
    expect(screen.getByTestId(`lean-my-market-${it.address.toBase58()}`)).toBeTruthy();
    await waitFor(() => expect(screen.getAllByTestId(/^lpw-row-/).length).toBe(3));
    expect(screen.queryByTestId("lean-my-markets-ended-toggle")).toBeNull();
  });
  it("ended with nothing in any account stays behind the toggle (closed, the user decides); the toggle is never opened by the page", () => {
    const it = item(tr(0n, 0n, 0n), { status: ENDED });
    state.items = [it];
    render(<LeanMyMarkets />);
    expect(screen.queryByTestId(`lean-my-market-${it.address.toBase58()}`)).toBeNull();
    expect(screen.getByTestId("lean-my-markets-ended-toggle").getAttribute("aria-expanded")).toBe("false");
  });
  it("an ended market whose accounts could not be read (trading unknown) is listed, not hidden", () => {
    const it = item(undefined, { status: ENDED });
    state.items = [it];
    render(<LeanMyMarkets />);
    expect(screen.getByTestId(`lean-my-market-${it.address.toBase58()}`)).toBeTruthy();
  });
  it("an active market that holds money shows its panel; one with no money does not", async () => {
    const a = item(tr(1000n * U, 5n * U, 5n * U)), b = item(tr(0n, 0n, 0n), { riskCfg: null });
    state.items = [a, b];
    render(<LeanMyMarkets />);
    await waitFor(() => expect(screen.getAllByTestId(/^lpw-row-/).length).toBe(3));
    expect(screen.getAllByTestId(/^lpw-[0-9a-zA-Z]{6}$/).length).toBe(1);
  });
});

describe("a closed market is reachable and named", () => {
  const closed = (o: Partial<ClosedMarket> = {}): ClosedMarket => ({ market: Keypair.generate().publicKey, creator: me, riskCfg: cfgKey(), lpAuth: me, holds: true, ...o });
  it("its cfg still holds the wallet's money: the card says 'not found on the network' (not 'removed') and shows the three rows", async () => {
    stState.status = null as never; stState.statusName = "not found"; stState.stays = null;
    const c = closed(); state.closed = [c];
    render(<LeanMyMarkets />);
    expect(screen.getByTestId(`lean-my-closed-${c.market.toBase58()}`).textContent).toMatch(/not found on the network/);
    expect(document.body.textContent).not.toMatch(/closed and removed/);
    expect(screen.queryByTestId("lean-my-markets-empty")).toBeNull(); // "You have not launched a market yet" would be false
    await waitFor(() => expect(screen.getAllByTestId(/^lpw-row-/).length).toBe(3));
  });
  it("another wallet's closed market is not shown; a closed market with nothing left (no cfg, or empty accounts) is folded with the other empty ended markets, named, no panel", () => {
    const other = closed({ creator: Keypair.generate().publicKey, lpAuth: Keypair.generate().publicKey }), e1 = closed({ riskCfg: null, lpAuth: null, holds: false }), e2 = closed({ holds: false });
    state.closed = [other, e1, e2];
    render(<LeanMyMarkets />);
    expect(screen.queryByTestId(`lean-my-closed-${other.market.toBase58()}`)).toBeNull(); // not this wallet's
    expect(screen.queryByTestId(`lean-my-closed-${e2.market.toBase58()}`)).toBeNull(); // nothing left: not a card
    expect(screen.queryAllByTestId(/^lpw-row-/).length).toBe(0);
    const toggle = screen.getByTestId("lean-my-markets-ended-toggle");
    expect(toggle.textContent).toMatch(/ended markets \(2\)/); expect(toggle.getAttribute("aria-expanded")).toBe("false");
    fireEvent.click(toggle);
    expect(screen.getByTestId(`lean-my-closed-empty-${e1.market.toBase58()}`).textContent).toMatch(/nothing is left in its accounts/);
    expect(screen.queryByTestId("lean-my-markets-empty")).toBeNull();
  });
});

describe("the answer of a press stays until dismissed, also when the market is no longer listed", () => {
  const sent = (cfg: string, id = 1): LpResult => ({ id, cfg, market: "", src: 0, amount: 1000n * U, at: 1, outcome: { kind: "sent", signature: "S".repeat(64), amount: 1000n * U, src: 0, cfgAddress: PublicKey.default, market: PublicKey.default, at: 1 } });
  it("an ended market emptied by this very withdrawal leaves the list (everything is 0 now): the line is still on the page, and Dismiss clears it", () => {
    const gone = cfgKey();
    state.items = [item(tr(0n, 0n, 0n), { status: ENDED })]; // all three accounts 0 now: folded
    state.results = [sent(gone.toBase58())];
    render(<LeanMyMarkets />);
    const line = screen.getByTestId("lpw-result-1");
    expect(line.getAttribute("data-kind")).toBe("sent"); expect(line.textContent).toMatch(/Withdrawn: .*Market liquidity, 1000 USDC/);
    fireEvent.click(screen.getByTestId("lpw-dismiss-1"));
    expect(dismiss).toHaveBeenCalledWith(1);
  });
  it("shown inside the market's own panel while the market is listed (once, not twice)", async () => {
    const it = item(tr(1000n * U, 5n * U, 5n * U));
    state.items = [it]; state.results = [{ ...sent(it.riskCfg!.toBase58(), 7), outcome: { kind: "refused", code: 1036, text: "held back (1036)" } }];
    render(<LeanMyMarkets />);
    await waitFor(() => expect(screen.getAllByTestId(/^lpw-row-/).length).toBe(3));
    expect(screen.getAllByTestId("lpw-result-7").length).toBe(1);
    expect(screen.getByTestId("lpw-result-7").textContent).toMatch(/held back \(1036\)/);
  });
});
