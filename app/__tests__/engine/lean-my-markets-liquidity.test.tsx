// @vitest-environment happy-dom
/**
 * ui-lp-exit-min-1222, the page and the panel: one row for the market's liquidity (one account) with its real balance, an amount box, "Full balance" only types the number, one Withdraw button, no search /
 * re-test / auto-fold; ended markets that still hold liquidity are always listed; closed markets are reachable; the answer of a press stays until dismissed,
 * also after the market has left the list.
 */
import { describe, it, expect, vi, afterEach, beforeEach } from "vitest";
import { render, screen, cleanup, fireEvent, waitFor } from "@testing-library/react";
import { Keypair, PublicKey } from "@solana/web3.js";
import { tradingStateOf } from "@/lib/engine/addons/views/enable";
import { fundingView, PREM_ZERO } from "@/lib/engine/addons/views/funding";
import type { MarketItem, ClosedMarket } from "@/lib/engine/addons/views/read";
import type { RelayCfg } from "@/lib/engine/addons/views/types";
import type { LpResult } from "@/hooks/lean/addons/useMarketLimits";
import { fixtureLimits } from "./addons/limits-fixture";

const U = 1_000_000n;
const me = Keypair.generate().publicKey;
const state: { items: MarketItem[]; closed: ClosedMarket[]; results: LpResult[]; busy: string | null } = { items: [], closed: [], results: [], busy: null };
const withdraw = vi.fn(async (..._a: unknown[]) => {}), dismiss = vi.fn(), endMarket = vi.fn(async (..._a: unknown[]) => {}), settleOthers = vi.fn(async (..._a: unknown[]) => {}), more: { of: object } = { of: {} }, MKT = Keypair.generate().publicKey, DEX = Keypair.generate().publicKey;
const book = { capital: 0n, lockedMm: 0n, pendingPnl: 0n };
const stState = { locked: false, status: 0, statusName: "Active" };
vi.mock("next/navigation", () => ({ useParams: () => ({}), useRouter: () => ({ push: () => {} }), usePathname: () => "/my-markets" }));
vi.mock("@/hooks/useWalletCompat", () => ({ useWalletCompat: () => ({ publicKey: me, connected: true }), useConnectionCompat: () => ({ connection: null }) }));
vi.mock("@/lib/engine/addons/views/read", async (orig) => ({ ...(await orig<typeof import("@/lib/engine/addons/views/read")>()), closedMarketsOf: () => state.closed }));
vi.mock("@/lib/engine/addons/views/lp-withdraw", async (orig) => ({
  ...(await orig<typeof import("@/lib/engine/addons/views/lp-withdraw")>()),
  readLiquidity: async () => ({ ...stState, recordsOpen: stState.locked ? 1n : 0n, cfg: { dex: DEX }, market: MKT, book: { address: PublicKey.default, positions: 0, markets: [], ...book }, destExists: true, destBalance: 0n, ...more.of }),
}));
vi.mock("@/components/lean/app/LeanAppProvider", () => ({
  useLeanApp: () => ({ adapter: {}, info: { quoteDecimals: 6 }, error: null, connection: {}, addons: { loaded: true, caps: {}, ctx: {}, error: null } }),
  useLeanMarkets: () => ({ items: state.items, lpWithdraw: withdraw, endMarket, settleOthers, lpResults: state.results, pressCount: 0, dismissLpResult: dismiss, busy: state.busy, status: state.busy ? "Checking the withdrawal with the network…" : null, actionError: null, loaded: true, addonsError: null, error: null }),
  useLeanAccount: () => ({ actions: { busy: null }, wallet: me, quoteDecimals: 6, vault: null }),
}));
const begun = vi.hoisted(() => ({ with: 0n as bigint | null }));
vi.mock("@/lib/engine/addons/views/start-money", async (o) => ({ ...(await o<object>()), readStart: async () => begun.with })); // what the vault was opened with: start-money.test.ts
import LeanMyMarkets from "@/components/lean/app/pages/LeanMyMarkets";

const fm = { markPrice: 100n * U, lastOracleSlot: 1000n, maxMoveBps: 5n, fundingCfg: 100n << 16n | 100n << 32n, oiLong: 0n, oiShort: 0n, rawBasisLong: 0n, rawBasisShort: 0n, maxStaleness: 600n, premiumRaw: PREM_ZERO };
const relay = { mode: 1, version: 3, fundCarry: 0n, carrySign: 0, halt: 0, multBps: 10_000n, minFundDt: 0n, cumFundE6: 0n, crankCount: 0n, lastPushSlot: 0n } as unknown as RelayCfg;
const tr = (lp: bigint) => tradingStateOf({ cfg: { lpAuth: me }, lpEquity: lp });
const cfgKey = () => Keypair.generate().publicKey;
const item = (trading: MarketItem["trading"], o: Partial<MarketItem> = {}): MarketItem => ({
  address: Keypair.generate().publicKey, label: "M", markPrice: 100n * U, funding: fundingView(relay, fm, 1040n), relayCfg: PublicKey.default, limits: null, limitsInput: fixtureLimits,
  riskCfg: cfgKey(), position: null, nowSlot: 300n, creator: me, trading, margins: { imBps: 1000n, mmBps: 500n, tradeFeeBps: 10n }, ...o,
});
const ENDED = 2; // marketGroup(): status != active -> "ended"
beforeEach(() => { more.of = {}; endMarket.mockClear(); settleOthers.mockClear(); state.items = []; state.closed = []; state.results = []; state.busy = null; withdraw.mockClear(); dismiss.mockClear(); Object.assign(book, { capital: 1000n * U, lockedMm: 0n, pendingPnl: 0n }); Object.assign(stState, { locked: false, status: 0, statusName: "Active" }); });
afterEach(cleanup);

describe("the panel: one row, real balance, Full balance only types, one Withdraw", () => {
  it("one row with its real balance; no Check, no 'Most I can take out', no source picker", async () => {
    state.items = [item(tr(1000n * U))];
    render(<LeanMyMarkets />);
    await waitFor(() => expect(screen.getAllByTestId(/^lpw-row-/).length).toBe(1));
    expect(screen.getAllByTestId(/^lpw-row-/).map((r) => r.getAttribute("data-capital"))).toEqual(["1000000000"]);
    const text = document.body.textContent!;
    expect(text).not.toMatch(/Most I can take out|Check\b|That is everything|may accept a little more|[Ss]ettlement/);
    expect(document.querySelector("select")).toBeNull();
    expect(screen.getAllByRole("button").filter((b) => /^Withdraw$/.test(b.textContent!)).length).toBe(1);
  });
  it("Full balance fills the exact number and sends nothing; Withdraw sends exactly the typed amount", async () => {
    book.capital = 5n * U;
    const it = item(tr(5n * U));
    state.items = [it];
    render(<LeanMyMarkets />);
    const id = (await screen.findAllByTestId(/^lpw-full-/))[0].getAttribute("data-testid")!.replace("lpw-full-", "");
    fireEvent.click(screen.getByTestId(`lpw-full-${id}`));
    expect((screen.getByTestId(`lpw-amount-${id}`) as HTMLInputElement).value).toBe("5.000000");
    expect(withdraw).not.toHaveBeenCalled();
    fireEvent.change(screen.getByTestId(`lpw-amount-${id}`), { target: { value: "4.998999" } });
    fireEvent.click(screen.getByTestId(`lpw-submit-${id}`));
    expect(withdraw).toHaveBeenCalledTimes(1);
    expect(withdraw.mock.calls[0][0]).toEqual({ cfgAddress: it.riskCfg, amount: 4_998_999n });
  });
  it("the Withdraw button is off for an empty or invalid amount, and every button waits while a press is running (status shown)", async () => {
    state.items = [item(tr(1000n * U))];
    const { rerender } = render(<LeanMyMarkets />);
    const id = (await screen.findAllByTestId(/^lpw-submit-/))[0].getAttribute("data-testid")!.replace("lpw-submit-", "");
    expect((screen.getByTestId(`lpw-submit-${id}`) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(screen.getByTestId(`lpw-amount-${id}`), { target: { value: "abc" } });
    expect((screen.getByTestId(`lpw-submit-${id}`) as HTMLButtonElement).disabled).toBe(true);
    expect(document.body.textContent).toMatch(/up to 6 decimals/);
    fireEvent.change(screen.getByTestId(`lpw-amount-${id}`), { target: { value: "1" } });
    expect((screen.getByTestId(`lpw-submit-${id}`) as HTMLButtonElement).disabled).toBe(false);
    state.busy = "withdraw liquidity"; rerender(<LeanMyMarkets />);
    for (const b of ["submit", "full"]) expect((screen.getByTestId(`lpw-${b}-${id}`) as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByTestId(`lpw-status-${id}`).textContent).toMatch(/Checking the withdrawal/);
  });
  it("the lock is explained beside the button: held back with no time limit", async () => {
    state.items = [item(tr(1000n * U))];
    stState.locked = true;
    render(<LeanMyMarkets />);
    const lock = (await screen.findAllByTestId(/^lpw-lock-/))[0];
    expect(lock.getAttribute("data-locked")).toBe("1"); expect(lock.textContent).toMatch(/Held back.*no time limit/);
  });
  it("a market that cannot be found: the row says a press is tested first, not that it will be refused", async () => {
    Object.assign(stState, { status: null, statusName: "not found" });
    state.items = [item(tr(1000n * U))];
    render(<LeanMyMarkets />);
    const t = (await screen.findAllByTestId(/^lpw-lock-/))[0].textContent!;
    expect(t).toMatch(/A press tests the withdrawal first and says what the network answers/); expect(t).not.toMatch(/refused|take a little less/);
  });
  it("a market without a price that keeps the liquidity in (fa-1, review of 26 Dec): the End button beside its warning, after a day; until then how long it is", async () => {
    const it0 = item(tr(1000n * U)); state.items = [it0]; Object.assign(stState, { locked: true }); more.of = { end: 90_000n };
    const r = render(<LeanMyMarkets />), wait = await screen.findByTestId(/^lpw-no-price-/); expect(wait.textContent).toMatch(/no price, so nobody can close.*you can end the market in about [\d.]+ h.*everybody in it then leaves at its last price/); expect(screen.queryByTestId(/^lpw-end-/)).toBeNull(); r.unmount(); cleanup();
    state.items = [item(tr(1000n * U))]; more.of = { end: 0n }; render(<LeanMyMarkets />); const b = await screen.findByTestId(/^lpw-end-/); expect(b.textContent).toBe("End the market"); expect(screen.getByTestId(/^lpw-no-price-/).textContent).toMatch(/more than a day.*everybody in it then leaves at its last price/);
    expect(endMarket).not.toHaveBeenCalled(); fireEvent.click(b); expect(endMarket).toHaveBeenCalledTimes(1); expect(endMarket.mock.calls[0]![0]).toEqual((state.items[0] as { riskCfg: PublicKey }).riskCfg); expect(withdraw).not.toHaveBeenCalled();
  });
  it("a market with a price has no such button, and neither one waits beside another press", async () => {
    state.items = [item(tr(1000n * U))]; const r = render(<LeanMyMarkets />); await screen.findByTestId(/^lpw-submit-/); expect(screen.queryByTestId(/^lpw-end-/)).toBeNull(); expect(screen.queryByTestId(/^lpw-settle-/)).toBeNull(); r.unmount(); cleanup();
    state.busy = "x"; state.items = [item(tr(1000n * U))]; more.of = { end: 0n }; render(<LeanMyMarkets />); expect(((await screen.findByTestId(/^lpw-end-/)) as HTMLButtonElement).disabled).toBe(true);
  });
  it("finished positions that still hold the liquidity (fa-3): said, with a button that settles them, and no withdrawal beside it", async () => {
    const it0 = item(tr(1000n * U)); state.items = [it0]; Object.assign(stState, { locked: true }); more.of = { by: null, settles: 5, left: 3 }; render(<LeanMyMarkets />);
    const b = await screen.findByTestId(/^lpw-settle-/); expect(screen.getByTestId(/^lpw-lock-/).textContent).toMatch(/Nobody has a position here any more, but 8 finished ones are still on the books/); fireEvent.click(b); expect(settleOthers.mock.calls[0]![0]).toEqual(it0.riskCfg);
  });
  it("while others must be settled first there is no withdrawal beside it, whatever is typed", async () => {
    state.items = [item(tr(1000n * U))]; book.capital = 50n * U; Object.assign(stState, { status: 1, statusName: "WindDown" }); more.of = { by: null, settles: 5, left: 7 }; render(<LeanMyMarkets />);
    await screen.findByTestId(/^lpw-settle-/); expect(screen.getByTestId(/^lpw-lock-/).textContent).toMatch(/cover for 12 positions that others left open\. Settle them first, up to 10 at a time/);
    fireEvent.change(screen.getByTestId(/^lpw-amount-/), { target: { value: "10" } }); expect((screen.getByTestId(/^lpw-submit-/) as HTMLButtonElement).disabled).toBe(true);
  });
  it("not everybody could be read: that is said, the end is not offered, and what is free can still be asked for", async () => {
    state.items = [item(tr(1000n * U))]; book.capital = 50n * U; Object.assign(stState, { locked: true }); more.of = { by: "unread", settles: 0, left: 0 }; render(<LeanMyMarkets />);
    expect((await screen.findByTestId(/^lpw-lock-/)).textContent).toMatch(/could be read, so it is not known yet what is free/); expect(screen.queryByTestId(/^lpw-end-/)).toBeNull(); expect(screen.queryByTestId(/^lpw-settle-/)).toBeNull();
    fireEvent.change(screen.getByTestId(/^lpw-amount-/), { target: { value: "10" } }); expect((screen.getByTestId(/^lpw-submit-/) as HTMLButtonElement).disabled).toBe(false);
  });
  it("nothing is locked, but the market owes the liquidity a gain that only its end pays: said as that", async () => {
    state.items = [item(tr(1000n * U))]; book.capital = 50n * U; more.of = { by: "end", settles: 0, left: 0, end: 0n }; render(<LeanMyMarkets />);
    expect((await screen.findByTestId(/^lpw-no-price-/)).textContent).toMatch(/still owes your vault a gain/); expect(screen.getByTestId(/^lpw-end-/)).toBeTruthy();
  });
  it("a gain that the losers could not cover (fa-4): how much of it is missing", async () => {
    state.items = [item(tr(1000n * U))]; more.of = { cut: 36_600_000n, left: 0 }; render(<LeanMyMarkets />); expect((await screen.findByTestId(/^lpw-cut-/)).textContent).toMatch(/\$36\.60 less than you had won: others lost more than they had/);
  });
  it("a market listed only because this wallet can withdraw from it (not its verified creator) gets no Enable box; its creator does", async () => {
    const lpOnly = item(tr(0n), { creator: null, lpAuth: me });
    state.items = [lpOnly];
    const { unmount } = render(<LeanMyMarkets />);
    expect(await screen.findByTestId(`lean-my-market-${lpOnly.address.toBase58()}`)).toBeTruthy(); // listed
    expect(document.querySelector('[data-testid^="enable-"]')).toBeNull(); // not even the 'only the creator can enable' note
    unmount(); cleanup();
    state.items = [item(tr(0n), { lpAuth: me })]; // creator = me
    render(<LeanMyMarkets />);
    expect(await screen.findByTestId(/^enable-form-/)).toBeTruthy();
  });
  it("booked profit on the LP account is named as not part of the balance", async () => {
    book.pendingPnl = 200n * U;
    state.items = [item(tr(1000n * U))];
    render(<LeanMyMarkets />);
    expect((await screen.findAllByTestId(/^lpw-pending-/))[0].textContent).toMatch(/not part of the balance/);
  });
});

describe("the list: ended markets with liquidity left are always listed; no auto-fold", () => {
  it("ended with liquidity left: listed with its panel, not behind the toggle", async () => {
    const it = item(tr(1n), { status: ENDED });
    state.items = [it];
    render(<LeanMyMarkets />);
    expect(screen.getByTestId(`lean-my-market-${it.address.toBase58()}`)).toBeTruthy();
    await waitFor(() => expect(screen.getAllByTestId(/^lpw-row-/).length).toBe(1));
    expect(screen.queryByTestId("lean-my-markets-ended-toggle")).toBeNull();
  });
  it("ended with no liquidity left stays behind the toggle (closed, the user decides); the toggle is never opened by the page", () => {
    const it = item(tr(0n), { status: ENDED });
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
    const a = item(tr(1000n * U)), b = item(tr(0n), { riskCfg: null });
    state.items = [a, b];
    render(<LeanMyMarkets />);
    await waitFor(() => expect(screen.getAllByTestId(/^lpw-row-/).length).toBe(1));
    expect(screen.getAllByTestId(/^lpw-[0-9a-zA-Z]{6}$/).length).toBe(1);
  });
});

describe("a closed market is reachable and named", () => {
  const closed = (o: Partial<ClosedMarket> = {}): ClosedMarket => ({ market: Keypair.generate().publicKey, creator: me, riskCfg: cfgKey(), lpAuth: me, holds: true, ...o });
  it("its cfg still holds the wallet's money: the card says 'not found on the network' (not 'removed') and shows the liquidity row", async () => {
    stState.status = null as never; stState.statusName = "not found";
    const c = closed(); state.closed = [c];
    render(<LeanMyMarkets />);
    expect(screen.getByTestId(`lean-my-closed-${c.market.toBase58()}`).textContent).toMatch(/not found on the network/);
    expect(document.body.textContent).not.toMatch(/closed and removed/);
    expect(screen.queryByTestId("lean-my-markets-empty")).toBeNull(); // "You have not launched a market yet" would be false
    await waitFor(() => expect(screen.getAllByTestId(/^lpw-row-/).length).toBe(1));
  });
  it("another wallet's closed market is not shown; a closed market with nothing left (no cfg, or an empty account) is folded with the other empty ended markets, named, no panel", () => {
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
  const sent = (cfg: string, id = 1): LpResult => ({ id, cfg, market: "", amount: 1000n * U, at: 1, outcome: { kind: "sent", signature: "S".repeat(64), amount: 1000n * U, cfgAddress: PublicKey.default, market: PublicKey.default, at: 1 } });
  it("an ended market emptied by this very withdrawal leaves the list (everything is 0 now): the line is still on the page, and Dismiss clears it", () => {
    const gone = cfgKey();
    state.items = [item(tr(0n), { status: ENDED })]; // the liquidity is 0 now: folded
    state.results = [sent(gone.toBase58())];
    render(<LeanMyMarkets />);
    const line = screen.getByTestId("lpw-result-1");
    expect(line.getAttribute("data-kind")).toBe("sent"); expect(line.textContent).toMatch(/Withdrawn: Older market: 1000 USDC · View/); expect(line.querySelector("a")!.getAttribute("href")).toMatch(/explorer\.solana\.com\/tx\//);
    fireEvent.click(screen.getByTestId("lpw-dismiss-1"));
    expect(dismiss).toHaveBeenCalledWith(1);
  });
  it("an open market that was just emptied is named as its card is, not by an address of the program", () => {
    const it = item(tr(0n)); state.items = [it]; state.results = [sent(it.riskCfg!.toBase58())];
    render(<LeanMyMarkets />);
    const said = screen.getByTestId("lpw-result-1").textContent!; expect(said).toMatch(/^Withdrawn: .+: 1000 USDC/); expect(said).not.toMatch(/^Withdrawn: Market /);
  });
  it("shown inside the market's own panel while the market is listed (once, not twice)", async () => {
    const it = item(tr(1000n * U));
    state.items = [it]; state.results = [{ ...sent(it.riskCfg!.toBase58(), 7), outcome: { kind: "refused", code: 1036, text: "held back (1036)" } }];
    render(<LeanMyMarkets />);
    await waitFor(() => expect(screen.getAllByTestId(/^lpw-row-/).length).toBe(1));
    expect(screen.getAllByTestId("lpw-result-7").length).toBe(1);
    expect(screen.getByTestId("lpw-result-7").textContent).toMatch(/held back \(1036\)/);
  });
});
