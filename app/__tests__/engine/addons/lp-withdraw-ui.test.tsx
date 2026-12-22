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
  books: [{ src: 0, address: wallet, capital: 1000n * U, lockedMm: 0n, openLegs: 0 }, { src: 1, address: wallet, capital: 5n * U, lockedMm: 0n, openLegs: 0 }, { src: 2, address: wallet, capital: 5n * U, lockedMm: 0n, openLegs: 0 }], ...o,
});
const m = vi.hoisted(() => ({ read: vi.fn(), check: vi.fn(), max: vi.fn(), parsed: vi.fn(), propose: vi.fn(), bal: vi.fn(async () => 7n * 1_000_000n) }));
vi.mock("@/lib/engine/addons/views/lp-withdraw", async (orig) => ({ ...(await orig<typeof import("@/lib/engine/addons/views/lp-withdraw")>()), readLiquidity: m.read, checkWithdraw: m.check, findMaxWithdraw: m.max, readParsedBooks: m.parsed, proposeMax: m.propose, readDestBalance: m.bal }));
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
    m.max.mockResolvedValue({ best: { ok: true, amount: 640n * U, receives: 640n * U, unitsConsumed: 1 }, last: null, sims: 4 });
    mount();
    fireEvent.click(screen.getByTestId(`lpw-toggle-${id}`));
    await waitFor(() => screen.getByTestId(`lpw-max-${id}`));
    fireEvent.click(screen.getByTestId(`lpw-max-${id}`));
    await waitFor(() => screen.getByTestId(`lpw-sim-${id}`));
    expect((screen.getByTestId(`lpw-amount-${id}`) as HTMLInputElement).value).toBe("640");
    expect(screen.getByTestId(`lpw-note-${id}`).textContent).toMatch(/most the network accepted/);
    expect(screen.getByTestId(`lpw-submit-${id}`)).toBeEnabled();
  });
  it("no risk cfg: nothing is shown", () => {
    render(<LiquidityWithdrawPanel ctx={ctx} item={{ address: market, riskCfg: null } as unknown as MarketItem} wallet={wallet} busy={false} onWithdraw={vi.fn() as never} />);
    expect(screen.queryByTestId(`lpw-${id}`)).toBeNull();
  });
});
