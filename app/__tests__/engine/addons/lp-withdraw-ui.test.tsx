// @vitest-environment happy-dom
/** the "Your liquidity" panel: reads only when opened; shows what the SIMULATION says (not the typed amount), the lock in words, refusals, and sends only a checked amount. */
import { describe, it, expect, vi, afterEach } from "vitest";
import { render, screen, cleanup, fireEvent, waitFor } from "@testing-library/react";
import { Keypair, PublicKey } from "@solana/web3.js";
import { SWRConfig } from "swr";
import type { AddonsContext } from "@/lib/engine/addons/context";
import type { MarketItem } from "@/lib/engine/addons/views/read";

const U = 1_000_000n;
const wallet = Keypair.generate().publicKey, market = Keypair.generate().publicKey, cfgAddr = Keypair.generate().publicKey;
const state = (o: Record<string, unknown> = {}) => ({
  market, cfgAddress: cfgAddr, lpAuth: wallet, status: 0, statusName: "Active", recordsOpen: 0n, locked: false, staleRecords: false, destToken: wallet, destExists: true, destBalance: 5n * U, cfg: { rcLong: 0n, rcShort: 0n },
  books: [{ src: 0, address: wallet, capital: 1000n * U, lockedMm: 0n, openLegs: 0, positions: 0, pendingPnl: 0n }, { src: 1, address: wallet, capital: 5n * U, lockedMm: 0n, openLegs: 0, positions: 0, pendingPnl: 0n }, { src: 2, address: wallet, capital: 5n * U, lockedMm: 0n, openLegs: 0, positions: 0, pendingPnl: 0n }], ...o,
});
const m = vi.hoisted(() => ({ read: vi.fn(), check: vi.fn(), max: vi.fn(), parsed: vi.fn(), propose: vi.fn(), bal: vi.fn(async () => 7n * 1_000_000n) }));
vi.mock("@/lib/engine/addons/views/lp-withdraw", async (orig) => ({ ...(await orig<typeof import("@/lib/engine/addons/views/lp-withdraw")>()), readLiquidity: m.read, checkWithdraw: m.check, findMaxWithdraw: m.max, readParsedBooks: m.parsed, proposeMax: m.propose, readDestBalance: m.bal }));
import { LiquidityUnavailable, MARKET_CLOSED } from "@/lib/engine/addons/views/lp-withdraw";
import { LiquidityWithdrawPanel } from "@/components/lean/addons/LiquidityWithdrawPanel";

const item = { address: market, riskCfg: cfgAddr } as unknown as MarketItem;
const ctx = {} as AddonsContext;
const id = market.toBase58().slice(0, 6);
const mount = (onWithdraw = vi.fn(async () => null)) => render(<SWRConfig value={{ provider: () => new Map() }}><LiquidityWithdrawPanel ctx={ctx} item={item} wallet={wallet} busy={false} onWithdraw={onWithdraw as never} /></SWRConfig>);
afterEach(() => { cleanup(); vi.clearAllMocks(); });

describe("Your liquidity panel", () => {
  it("reads nothing until it is opened", () => {
    m.read.mockResolvedValue(state());
    mount();
    expect(m.read).not.toHaveBeenCalled();
    expect(screen.queryByTestId(`lpw-books-${id}`)).toBeNull();
  });
  it("opened: the three balances and the lock text; locked = said in plain words with no time limit", async () => {
    m.read.mockResolvedValue(state({ locked: true, recordsOpen: 20n }));
    mount();
    fireEvent.click(screen.getByTestId(`lpw-toggle-${id}`));
    await waitFor(() => screen.getByTestId(`lpw-books-${id}`));
    expect(screen.getByTestId(`lpw-book-0-${id}`).textContent).toContain("1000 USDC");
    expect(screen.getByTestId(`lpw-book-1-${id}`).textContent).toContain("5 USDC");
    const lock = screen.getByTestId(`lpw-lock-${id}`);
    expect(lock.getAttribute("data-locked")).toBe("1");
    expect(lock.textContent).toMatch(/no time limit/i);
  });
  it("Check shows what the simulation says the wallet receives (not the typed amount); Withdraw stays off until a check of that exact amount passed", async () => {
    m.read.mockResolvedValue(state());
    m.check.mockResolvedValue({ ok: true, amount: 100n * U, receives: 99_999_999n, unitsConsumed: 1 });
    const onWithdraw = vi.fn(async () => ({ signature: "s", sent: 100n * U, received: 99_999_999n, before: 5n * U, after: 104_999_999n }));
    mount(onWithdraw);
    fireEvent.click(screen.getByTestId(`lpw-toggle-${id}`));
    await waitFor(() => screen.getByTestId(`lpw-amount-${id}`));
    fireEvent.change(screen.getByTestId(`lpw-amount-${id}`), { target: { value: "100" } });
    expect(screen.getByTestId(`lpw-submit-${id}`)).toBeDisabled();
    fireEvent.click(screen.getByTestId(`lpw-check-${id}`));
    await waitFor(() => screen.getByTestId(`lpw-sim-${id}`));
    expect(screen.getByTestId(`lpw-sim-${id}`).getAttribute("data-receives")).toBe("99999999");
    expect(screen.getByTestId(`lpw-sim-${id}`).textContent).toContain("99.999999 USDC");
    expect(m.check.mock.calls[0][1]).toMatchObject({ owner: wallet, cfgAddress: cfgAddr, src: 0, amount: 100n * U, destBefore: 7n * U });
    // changing the amount drops the check: the button is off again
    fireEvent.change(screen.getByTestId(`lpw-amount-${id}`), { target: { value: "101" } });
    expect(screen.getByTestId(`lpw-submit-${id}`)).toBeDisabled();
    fireEvent.change(screen.getByTestId(`lpw-amount-${id}`), { target: { value: "100" } });
    fireEvent.click(screen.getByTestId(`lpw-check-${id}`));
    await waitFor(() => expect(screen.getByTestId(`lpw-submit-${id}`)).toBeEnabled());
    fireEvent.click(screen.getByTestId(`lpw-submit-${id}`));
    await waitFor(() => screen.getByTestId(`lpw-done-${id}`));
    expect(onWithdraw).toHaveBeenCalledWith({ cfgAddress: cfgAddr, src: 0, amount: 100n * U });
    expect(screen.getByTestId(`lpw-done-${id}`).getAttribute("data-received")).toBe("99999999");
  });
  it("a refusal is shown in its own words with its code, and Withdraw stays off", async () => {
    m.read.mockResolvedValue(state({ locked: true }));
    m.check.mockResolvedValue({ ok: false, amount: 1n * U, code: 1036, text: "Traders still hold open positions on this active market (1036)", rpcFailed: false });
    mount();
    fireEvent.click(screen.getByTestId(`lpw-toggle-${id}`));
    await waitFor(() => screen.getByTestId(`lpw-amount-${id}`));
    fireEvent.change(screen.getByTestId(`lpw-amount-${id}`), { target: { value: "1" } });
    fireEvent.click(screen.getByTestId(`lpw-check-${id}`));
    await waitFor(() => screen.getByTestId(`lpw-refusal-${id}`));
    expect(screen.getByTestId(`lpw-refusal-${id}`).textContent).toContain("(1036)");
    expect(screen.getByTestId(`lpw-submit-${id}`)).toBeDisabled();
  });
  it("Most I can take out fills the amount from the highest simulated figure", async () => {
    m.read.mockResolvedValue(state());
    m.parsed.mockResolvedValue({}); m.propose.mockReturnValue(900n * U);
    m.max.mockResolvedValue({ best: { ok: true, amount: 640n * U, receives: 640n * U, unitsConsumed: 1 }, last: null, sims: 4, exact: true });
    mount();
    fireEvent.click(screen.getByTestId(`lpw-toggle-${id}`));
    await waitFor(() => screen.getByTestId(`lpw-max-${id}`));
    fireEvent.click(screen.getByTestId(`lpw-max-${id}`));
    await waitFor(() => screen.getByTestId(`lpw-sim-${id}`));
    expect((screen.getByTestId(`lpw-amount-${id}`) as HTMLInputElement).value).toBe("640");
    expect(screen.getByTestId(`lpw-note-${id}`).textContent).toMatch(/most the network accepts right now/);
    expect(screen.getByTestId(`lpw-submit-${id}`)).toBeEnabled();
  });
  it("no risk cfg: nothing is shown", () => {
    render(<LiquidityWithdrawPanel ctx={ctx} item={{ address: market, riskCfg: null } as unknown as MarketItem} wallet={wallet} busy={false} onWithdraw={vi.fn() as never} />);
    expect(screen.queryByTestId(`lpw-${id}`)).toBeNull();
  });
  const open = async () => { fireEvent.click(screen.getByTestId(`lpw-toggle-${id}`)); await waitFor(() => screen.getByTestId(`lpw-amount-${id}`)); };
  it("F2: switching the source while a check is running voids it: a late answer never turns Withdraw on for another account", async () => {
    m.read.mockResolvedValue(state());
    let release!: (v: unknown) => void;
    m.check.mockImplementation(() => new Promise((r) => { release = r; }));
    mount();
    await open();
    fireEvent.change(screen.getByTestId(`lpw-amount-${id}`), { target: { value: "4" } });
    fireEvent.click(screen.getByTestId(`lpw-check-${id}`));
    // the select and the amount are locked while the network answers
    await waitFor(() => expect(screen.getByTestId(`lpw-src-${id}`)).toBeDisabled());
    expect(screen.getByTestId(`lpw-amount-${id}`)).toBeDisabled();
    release({ ok: true, amount: 4n * U, receives: 4n * U, unitsConsumed: 1 });
    await waitFor(() => screen.getByTestId(`lpw-sim-${id}`));
    // a check made for source 0 does not enable Withdraw for source 1
    fireEvent.change(screen.getByTestId(`lpw-src-${id}`), { target: { value: "1" } });
    expect(screen.getByTestId(`lpw-submit-${id}`)).toBeDisabled();
    expect(screen.queryByTestId(`lpw-sim-${id}`)).toBeNull();
  });
  it("F2: an answer that arrives after the source was changed (check in flight) is dropped", async () => {
    m.read.mockResolvedValue(state());
    let release!: (v: unknown) => void;
    m.check.mockImplementation(() => new Promise((r) => { release = r; }));
    mount();
    await open();
    fireEvent.change(screen.getByTestId(`lpw-amount-${id}`), { target: { value: "4" } });
    fireEvent.click(screen.getByTestId(`lpw-check-${id}`));
    await waitFor(() => expect(screen.getByTestId(`lpw-src-${id}`)).toBeDisabled());
    // force the change anyway (as a test would): the answer must not apply
    fireEvent.change(screen.getByTestId(`lpw-amount-${id}`), { target: { value: "5" } });
    release({ ok: true, amount: 4n * U, receives: 4n * U, unitsConsumed: 1 });
    await Promise.resolve(); await Promise.resolve();
    expect(screen.getByTestId(`lpw-submit-${id}`)).toBeDisabled();
    expect(screen.queryByTestId(`lpw-sim-${id}`)).toBeNull();
  });
  it("F3: 'everything' is said only when the account has no open legs; otherwise the figure is called the whole balance shown", async () => {
    const whole = { best: { ok: true, amount: 1000n * U, receives: 1000n * U, unitsConsumed: 1 }, last: null, sims: 1, exact: true };
    m.parsed.mockResolvedValue({}); m.propose.mockReturnValue(1000n * U); m.max.mockResolvedValue(whole);
    m.read.mockResolvedValue(state());
    mount(); await open();
    fireEvent.click(screen.getByTestId(`lpw-max-${id}`));
    await waitFor(() => screen.getByTestId(`lpw-note-${id}`));
    expect(screen.getByTestId(`lpw-note-${id}`).textContent).toBe("That is everything in this account.");
    cleanup();
    const s2 = state(); (s2.books[0] as { positions: number }).positions = 1;
    m.read.mockResolvedValue(s2);
    mount(); await open();
    fireEvent.click(screen.getByTestId(`lpw-max-${id}`));
    await waitFor(() => screen.getByTestId(`lpw-note-${id}`));
    expect(screen.getByTestId(`lpw-note-${id}`).textContent).toMatch(/whole balance shown.*positions or booked profit that settle separately/);
    expect(screen.getByTestId(`lpw-note-${id}`).textContent).not.toMatch(/everything/);
  });
  it("F4: a search that did not close in says 'closest I found', not that the market's limit holds the rest; no amount found says so", async () => {
    m.read.mockResolvedValue(state()); m.parsed.mockResolvedValue({}); m.propose.mockReturnValue(1000n * U);
    m.max.mockResolvedValue({ best: { ok: true, amount: 500n * U, receives: 500n * U, unitsConsumed: 1 }, last: null, sims: 8, exact: false });
    mount(); await open();
    fireEvent.click(screen.getByTestId(`lpw-max-${id}`));
    await waitFor(() => screen.getByTestId(`lpw-note-${id}`));
    expect(screen.getByTestId(`lpw-note-${id}`).textContent).toMatch(/closest I found in 8 test runs.*may accept a little more/);
    expect(screen.getByTestId(`lpw-note-${id}`).textContent).not.toMatch(/market's own limit/);
    cleanup();
    m.max.mockResolvedValue({ best: null, last: { ok: false, amount: 15n * U, code: 1029, text: "keeps part (1029)", rpcFailed: false }, sims: 8, exact: false });
    mount(); await open();
    fireEvent.click(screen.getByTestId(`lpw-max-${id}`));
    await waitFor(() => screen.getByTestId(`lpw-note-${id}`));
    expect(screen.getByTestId(`lpw-note-${id}`).textContent).toMatch(/No amount was accepted in 8 test runs/);
  });
  it("F6: after a withdrawal the check is gone (no second press), and a lagging balance read says Sent, never 'received 0'", async () => {
    m.read.mockResolvedValue(state());
    m.check.mockResolvedValue({ ok: true, amount: 100n * U, receives: 100n * U, unitsConsumed: 1 });
    const onWithdraw = vi.fn(async () => ({ signature: "s", sent: 100n * U, received: null, before: 5n * U, after: null }));
    mount(onWithdraw); await open();
    fireEvent.change(screen.getByTestId(`lpw-amount-${id}`), { target: { value: "100" } });
    fireEvent.click(screen.getByTestId(`lpw-check-${id}`));
    await waitFor(() => screen.getByTestId(`lpw-sim-${id}`));
    fireEvent.click(screen.getByTestId(`lpw-submit-${id}`));
    await waitFor(() => screen.getByTestId(`lpw-done-${id}`));
    expect(screen.getByTestId(`lpw-done-${id}`).textContent).toMatch(/Sent: the network accepted the withdrawal of 100 USDC.*before trying again/);
    expect(screen.getByTestId(`lpw-done-${id}`).textContent).not.toMatch(/received 0/);
    expect(screen.getByTestId(`lpw-submit-${id}`)).toBeDisabled();
    expect(onWithdraw).toHaveBeenCalledTimes(1);
  });
  it("F5: a closed market is said as it is (no 'try again')", async () => {
    m.read.mockRejectedValue(new LiquidityUnavailable(MARKET_CLOSED));
    mount();
    fireEvent.click(screen.getByTestId(`lpw-toggle-${id}`));
    await waitFor(() => screen.getByTestId(`lpw-error-${id}`));
    expect(screen.getByTestId(`lpw-error-${id}`).textContent).toContain("has been closed");
    expect(screen.getByTestId(`lpw-error-${id}`).textContent).not.toMatch(/Try again/);
  });
  it("F6: when the send fails or the read after it throws (onWithdraw gives nothing back), Withdraw is off until a fresh check: no second press by accident", async () => {
    m.read.mockResolvedValue(state());
    m.check.mockResolvedValue({ ok: true, amount: 100n * U, receives: 100n * U, unitsConsumed: 1 });
    const onWithdraw = vi.fn(async () => null);
    mount(onWithdraw); await open();
    fireEvent.change(screen.getByTestId(`lpw-amount-${id}`), { target: { value: "100" } });
    fireEvent.click(screen.getByTestId(`lpw-check-${id}`));
    await waitFor(() => screen.getByTestId(`lpw-sim-${id}`));
    fireEvent.click(screen.getByTestId(`lpw-submit-${id}`));
    await waitFor(() => expect(onWithdraw).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(screen.getByTestId(`lpw-submit-${id}`)).toBeDisabled());
    expect(screen.queryByTestId(`lpw-sim-${id}`)).toBeNull();
    expect((screen.getByTestId(`lpw-amount-${id}`) as HTMLInputElement).value).toBe("100"); // the amount stays; only the check is void
  });
  it("F3 (council r1, advisor): a FLAT leg that carries booked profit is not an 'open position'; the profit is shown, not claimed away, and the whole balance is not called everything", async () => {
    const s3 = state(); Object.assign(s3.books[0] as object, { openLegs: 1, positions: 0, pendingPnl: 200n * U });
    m.read.mockResolvedValue(s3); m.parsed.mockResolvedValue({}); m.propose.mockReturnValue(1000n * U);
    m.max.mockResolvedValue({ best: { ok: true, amount: 1000n * U, receives: 1000n * U, unitsConsumed: 1 }, last: null, sims: 1, exact: true });
    mount(); await open();
    expect(screen.getByTestId(`lpw-pending-0-${id}`).textContent).toMatch(/booked profit not yet paid into this account: 200 USDC/);
    fireEvent.click(screen.getByTestId(`lpw-max-${id}`));
    await waitFor(() => screen.getByTestId(`lpw-note-${id}`));
    const t = screen.getByTestId(`lpw-note-${id}`).textContent!;
    expect(t).not.toMatch(/everything/); expect(t).not.toMatch(/open positions/); expect(t).toMatch(/booked profit/);
  });
  it("r2-F1: when Most is refused (nothing in the amount box) its reason is shown, whatever the amount box holds", async () => {
    m.read.mockResolvedValue(state({ locked: true, recordsOpen: 20n })); m.parsed.mockResolvedValue({}); m.propose.mockReturnValue(1000n * U);
    m.max.mockResolvedValue({ best: null, last: { ok: false, amount: 1000n * U, code: 1036, text: "Traders still hold open positions (1036)", rpcFailed: false }, sims: 1, exact: false });
    mount(); await open();
    expect((screen.getByTestId(`lpw-amount-${id}`) as HTMLInputElement).value).toBe("");
    fireEvent.click(screen.getByTestId(`lpw-max-${id}`));
    await waitFor(() => screen.getByTestId(`lpw-refusal-${id}`));
    expect(screen.getByTestId(`lpw-refusal-${id}`).textContent).toContain("(1036)");
    expect(screen.queryByTestId(`lpw-note-${id}`)).toBeNull(); // no 'No amount was accepted': a lock is not an amount problem
    expect(screen.getByTestId(`lpw-submit-${id}`)).toBeDisabled();
    cleanup();
    m.max.mockResolvedValue({ best: null, last: { ok: false, amount: 1000n * U, code: null, text: "Your wallet needs a little SOL", rpcFailed: false }, sims: 1, exact: false });
    mount(); await open();
    fireEvent.click(screen.getByTestId(`lpw-max-${id}`));
    await waitFor(() => screen.getByTestId(`lpw-refusal-${id}`));
    expect(screen.getByTestId(`lpw-refusal-${id}`).textContent).toMatch(/little SOL/);
    expect(screen.queryByTestId(`lpw-note-${id}`)).toBeNull();
  });
  it("r2-F3: Most is judged on a fresh read: the balance and the lock line are the current ones, not those from when the panel was opened", async () => {
    const first = state(); const now = state({ locked: false }); (now.books[0] as { capital: bigint }).capital = 1200n * U;
    m.read.mockResolvedValueOnce(first).mockResolvedValue(now); m.parsed.mockResolvedValue({}); m.propose.mockReturnValue(1200n * U);
    m.max.mockResolvedValue({ best: { ok: true, amount: 1200n * U, receives: 1200n * U, unitsConsumed: 1 }, last: null, sims: 1, exact: true });
    mount(); await open();
    expect(screen.getByTestId(`lpw-book-0-${id}`).textContent).toContain("1000 USDC");
    fireEvent.click(screen.getByTestId(`lpw-max-${id}`));
    await waitFor(() => screen.getByTestId(`lpw-note-${id}`));
    expect(m.propose.mock.calls[0][1].books[0].capital).toBe(1200n * U); // proposeMax saw the fresh state
    expect(screen.getByTestId(`lpw-note-${id}`).textContent).toBe("That is everything in this account.");
    await waitFor(() => expect(screen.getByTestId(`lpw-book-0-${id}`).textContent).toContain("1200 USDC")); // and the list shows it
  });
  it("r2-F5: a received figure that is not the amount sent is not announced as the withdrawal's payout", async () => {
    m.read.mockResolvedValue(state());
    m.check.mockResolvedValue({ ok: true, amount: 51n, receives: 51n, unitsConsumed: 1 });
    const onWithdraw = vi.fn(async () => ({ signature: "s", sent: 51n, received: 101n, before: 100n, after: 201n }));
    mount(onWithdraw); await open();
    fireEvent.change(screen.getByTestId(`lpw-amount-${id}`), { target: { value: "0.000051" } });
    fireEvent.click(screen.getByTestId(`lpw-check-${id}`));
    await waitFor(() => screen.getByTestId(`lpw-sim-${id}`));
    fireEvent.click(screen.getByTestId(`lpw-submit-${id}`));
    await waitFor(() => screen.getByTestId(`lpw-done-${id}`));
    expect(screen.getByTestId(`lpw-done-${id}`).textContent).toMatch(/not the same change/);
    expect(screen.getByTestId(`lpw-done-${id}`).textContent).not.toMatch(/your wallet received/);
  });
  it("pre-council P6: source and amount are locked while a withdrawal is being sent (busy), so a result line cannot land under another source", async () => {
    m.read.mockResolvedValue(state());
    render(<SWRConfig value={{ provider: () => new Map() }}><LiquidityWithdrawPanel ctx={ctx} item={item} wallet={wallet} busy={true} onWithdraw={vi.fn() as never} /></SWRConfig>);
    fireEvent.click(screen.getByTestId(`lpw-toggle-${id}`));
    await waitFor(() => screen.getByTestId(`lpw-amount-${id}`));
    expect(screen.getByTestId(`lpw-src-${id}`)).toBeDisabled();
    expect(screen.getByTestId(`lpw-amount-${id}`)).toBeDisabled();
  });
});
