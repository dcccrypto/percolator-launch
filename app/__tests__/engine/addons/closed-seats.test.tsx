/** Money in a market that is on no list any more: found, named, and taken out with one press. */
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { SWRConfig } from "swr";
import { Keypair } from "@solana/web3.js";

const h = vi.hoisted(() => ({ left: 5n, refuse: null as string | null, seats: [] as unknown[], scan: null as unknown[] | null, accounts: new Map<string, unknown>(), sent: [] as unknown[], slot: 7, priced: 0n, stays: false, lists: false, short: false, stuck: false, owed: false }));
vi.mock("@percolator/lean", async (orig) => { const o = await orig<{ simulateRefresh: (...a: unknown[]) => unknown; companions: { poolOrders: object } }>(); return { ...o, simulateRefresh: (...a: unknown[]) => (h.owed ? { ok: false } : o.simulateRefresh(...a)), companions: { ...o.companions, poolOrders: { ...o.companions.poolOrders, findSeats: async () => { if (h.lists) throw new Error("busy"); return h.scan ?? h.seats; }, readSeat: async (_c: unknown, p: unknown) => h.seats.find((x) => (x as { pool: unknown }).pool === p) ?? null } } }; });
vi.mock("@/lib/engine/addons/seat/free", async (o) => { const x = await o<{ freeOf: (...a: unknown[]) => unknown }>(); return { ...x, freeOf: (...a: unknown[]) => (h.owed ? 7_000_000n : x.freeOf(...a)) }; });
vi.mock("@/lib/engine/addons/held", async (o) => ({ ...(await o<object>()), gainStuck: async () => h.stuck }));
vi.mock("@/lib/engine/addons/views/read", async (o) => ({ ...(await o<object>()), listPartial: () => h.short }));
vi.mock("@/hooks/useWalletCompat", () => ({ useWalletCompat: () => ({}) }));
vi.mock("@/lib/engine/addons/seat/plans", () => {
  const p = (label: string) => async (a: { pool: unknown }) => { h.sent.push(label === "take" || label === "part" ? a.pool : label); return { label, instructions: [], signers: [], ...(label === "take" ? { amount: 42_000_000n, closes: true } : {}) }; };
  return { onPyth: async () => false, planLeave: p("take"), planOf: Object.fromEntries(["close", "again", "all", "finish", "cancel", "clear", "end", "take", "part"].map((x) => [x, p(x)])) };
});
vi.mock("@/lib/engine/addons/seat/read", async (orig) => ({ ...(await orig<object>()), seatAfter: async () => ({ held: h.stays ? h.left : 0n, asked: h.stays && h.left < 5n }), readSeatView: async () => ({ account: { positions: h.owed ? [] : [{ side: "long", size: 5n }] } }) }));
vi.mock("@/lib/engine/addons/context", async (orig) => ({ ...(await orig<object>()), runPlan: async (_d: unknown, _l: string, plan: () => Promise<unknown>) => { const done = {  plan: await plan(), signature: "S" }; if (h.refuse) throw new Error(h.refuse); return done; } }));
import { ClosedSeats } from "@/components/lean/addons/ClosedSeats";

const key = () => Keypair.generate().publicKey, wallet = key(), U = 1_000_000n;
/** nothing but seats: pools and buffers have their own rows */
const conn = { getSlot: async () => h.slot, getProgramAccounts: async () => { if (h.lists) throw new Error("busy"); return []; }, getMultipleAccountsInfo: async (k: unknown[]) => k.map(() => null) };
/** the account as the chain has it; `open`: with a position */
const lean = { client: { snapshot: async ([k]: { toBase58(): string }[]) => { const a = h.accounts.get(k!.toBase58()); if (a instanceof Error) throw a; const x = a as { owner: unknown; status?: number; market: string }; return { slot: 7n, markets: new Map(x.status === undefined ? [] : [[x.market, { status: x.status, lastOracleSlot: h.priced, maxStaleness: 4_500n }]]), portfolio: () => ({ owner: x.owner, legs: h.owed ? [{ rawBasis: 0n, posPnl: 5n }] : [] }) }; } }, accountOf: (k: { toBase58(): string }) => h.accounts.get(k.toBase58()) };
const dex = key(), ctx = { conn, dep: { risk: { program: key() } }, lean: { ...lean, deployment: { dex, quoteMint: key(), programs: { percolator: key(), insuranceModule: key() } } } } as never;
type Row = { asked: boolean; forced: boolean; askSlot: bigint; readonly ownSlot: bigint; askQty: bigint; portfolio: { toBase58(): string }; pool: { market: { toBase58(): string }; dex: unknown } };
const add = (worth: bigint | Error, positions = 0, status = 0) => { const s = { address: key(), rcfg: key(), portfolio: key(), pool: { market: key(), dex }, asked: false, forced: false, askSlot: 0n, get ownSlot() { return this.askSlot; }, askQty: 0n }; h.seats.push(s); h.accounts.set(s.portfolio.toBase58(), worth instanceof Error ? worth : { owner: s.address, equity: worth * U, market: s.pool.market.toBase58(), ...(positions ? { status } : {}), positions: Array(positions).fill({ side: "long", notional: 40n * U, size: 5n, closeSize: 1n }) }); return s; };
const patch = (s: Row, o: object) => h.accounts.set(s.portfolio.toBase58(), { ...(h.accounts.get(s.portfolio.toBase58()) as object), ...o });
const show = (items: unknown[] | null) => render(<SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}><ClosedSeats ctx={ctx} wallet={wallet} items={items as never} /></SWRConfig>);
beforeEach(() => { h.seats = []; h.scan = null; h.accounts.clear(); h.sent = []; h.refuse = null; h.slot = 7; h.priced = 0n; h.stays = false; h.lists = false; h.short = false; h.stuck = false; h.owed = false; }); afterEach(cleanup);

it("shows only what no market on the page holds, and takes it out", async () => {
  const listed = add(5n), gone = add(42n); show([{ riskCfg: listed.rcfg }, { riskCfg: null }]);
  await waitFor(() => expect(screen.getAllByTestId("closed-seat")).toHaveLength(1));
  expect(screen.getByTestId("closed-seat-worth").textContent).toBe("$42.00"); fireEvent.click(screen.getByTestId("closed-seat-take"));
  await waitFor(() => expect(screen.getByTestId("closed-seats-said").textContent).toBe("$42.00 went to your wallet.")); expect(h.sent).toEqual([gone.pool]);
});
it("nothing before the markets are read, nothing when all is listed", async () => {
  const s = add(5n), a = show(null); await new Promise((r) => setTimeout(r, 30)); expect(a.container.textContent).toBe(""); cleanup();
  const b = show([{ riskCfg: s.rcfg }]); await new Promise((r) => setTimeout(r, 30)); expect(b.container.textContent).toBe("");
});
it("one that cannot be read is said, and does not hide the others", async () => {
  add(new Error("x")); add(7n, 1); show([]); await waitFor(() => expect(screen.getByTestId("closed-seats-unread").textContent).toMatch(/^One account/)); expect(screen.getByTestId("closed-seat-take").textContent).toBe("Send what is free to wallet");
});

it("a position there is closed first: asked, waited for, finished by the wallet when nobody does it, and asked again when that ran out; then sent to the wallet", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  try {
    const s = add(7n, 1), said = () => screen.getByTestId("closed-seats-said").textContent, later = async (slots: number) => { h.slot += slots; h.priced = BigInt(h.slot); await vi.advanceTimersByTimeAsync(4_000); };
    show([]); await waitFor(() => expect(screen.getByTestId("closed-seat-position").textContent).toBe("long $40.00"));
    fireEvent.click(screen.getByTestId("closed-seat-close")); await waitFor(() => expect(h.sent).toEqual(["close"])); s.asked = true; s.askSlot = 7n;
    await later(12); expect((screen.getByTestId("closed-seat-closing") as HTMLButtonElement).disabled).toBe(true); for (const none of ["close", "take", "cancel", "finish"]) expect(screen.queryByTestId(`closed-seat-${none}`)).toBeNull();
    await later(55); h.refuse = "finish the close: risk.notYet (1052)"; fireEvent.click(screen.getByTestId("closed-seat-finish")); await vi.advanceTimersByTimeAsync(10); expect(said()).toBe("Not yet. Wait a few seconds and try again. Nothing happened."); h.refuse = null;
    // the program can end the ask without a fill: that is not called closed
    h.stays = true; fireEvent.click(screen.getByTestId("closed-seat-finish")); await vi.advanceTimersByTimeAsync(10); expect(said()).toMatch(/without a fill.*past your limit.*position is unchanged/);
    // and one that went in part is said as that
    h.left = 1n; fireEvent.click(screen.getByTestId("closed-seat-finish")); await vi.advanceTimersByTimeAsync(10); expect(said()).toMatch(/^A part of your position is closed.*still asked for/); h.stays = false; h.left = 5n;
    await later(20); expect(screen.getByTestId("closed-seat-cancel")).toBeTruthy(); expect(screen.queryByTestId("closed-seat-close")).toBeNull();
    await later(80); expect(screen.queryByTestId("closed-seat-end")).toBeNull(); fireEvent.click(screen.getByTestId("closed-seat-close")); await vi.advanceTimersByTimeAsync(10); expect(h.sent).toEqual(["close", "finish", "finish", "finish", "again"]);
    patch(s, { positions: [], status: undefined }); s.asked = false;
    await later(1); await vi.advanceTimersByTimeAsync(30_000); expect(screen.queryByTestId("closed-seat-close")).toBeNull(); expect(screen.getByTestId("closed-seat-take").textContent).toBe("Send to wallet");
    fireEvent.click(screen.getByTestId("closed-seat-take")); await vi.advanceTimersByTimeAsync(10); expect(h.sent.at(-1)).toBe(s.pool);
  } finally { vi.useRealTimers(); }
});
it("a close that was asked and then filled by others is said to be closed: the line about the next price goes", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  try {
    const s = add(7n, 1), said = () => screen.getByTestId("closed-seats-said").textContent; show([]);
    fireEvent.click(await screen.findByTestId("closed-seat-close")); await waitFor(() => expect(said()).toMatch(/^Your close is asked/)); s.asked = true; s.askSlot = 7n;
    await vi.advanceTimersByTimeAsync(4_000); expect(said()).toMatch(/^Your close is asked/);
    patch(s, { positions: [] }); s.asked = false; s.askSlot = 0n; await vi.advanceTimersByTimeAsync(4_000); await waitFor(() => expect(said()).toBe("Closed.")); expect(screen.getByTestId("closed-seat-take")).toBeTruthy();
  } finally { vi.useRealTimers(); }
});
it("a close whose price was past the limit is said, and the limit stands beside the button (aw9-app-money-1226)", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  try {
    const s = add(7n, 1), said = () => screen.getByTestId("closed-seats-said").textContent; show([]);
    const close = await screen.findByTestId("closed-seat-close"); expect(screen.getByTestId("closed-seat-limit").textContent).toMatch(/10% past the market's price or the token's price now, whichever is worse for you/); fireEvent.click(close); await waitFor(() => expect(said()).toMatch(/^Your close is asked/)); s.asked = true; s.askSlot = 7n;
    await vi.advanceTimersByTimeAsync(4_000); s.asked = false; s.askSlot = 0n; await vi.advanceTimersByTimeAsync(4_000); await waitFor(() => expect(said()).toMatch(/past your limit, or it was cancelled in another window/));
  } finally { vi.useRealTimers(); }
});
it("a position that was cut down to nothing is cleared, not closed", async () => {
  const s = add(7n, 1); patch(s, { positions: [{ side: "long", notional: 0n, closeSize: 0n }] });
  show([]); fireEvent.click(await screen.findByTestId("closed-seat-clear")); await waitFor(() => expect(h.sent).toEqual(["clear"])); expect(screen.queryByTestId("closed-seat-close")).toBeNull();
});
it("the pool closes the position: all of it can be asked for", async () => {
  const s = add(7n, 1); s.asked = true; s.forced = true; s.askSlot = 5n; show([]); fireEvent.click(await screen.findByTestId("closed-seat-all")); await waitFor(() => expect(h.sent).toEqual(["all"]));
});
it("a market that has ended: the way out goes through Core, no close is asked", async () => {
  add(7n, 1, 1); show([]); fireEvent.click(await screen.findByTestId("closed-seat-clear")); await waitFor(() => expect(h.sent).toEqual(["clear"])); expect(screen.queryByTestId("closed-seat-close")).toBeNull();
});
it("no price for longer than Core allows, and a close asked in vain: the market can be ended, and it says what that is", async () => {
  const s = add(7n, 1); s.asked = true; s.askSlot = 5_000n; h.slot = 5_200; show([]); expect(await screen.findByTestId("closed-seat-end")).toBeTruthy(); expect(screen.getByTestId("closed-seat-why").textContent).toMatch(/everybody in it then leaves at its last price/);
  fireEvent.click(screen.getByTestId("closed-seat-end")); await waitFor(() => expect(h.sent).toEqual(["end"]));
});
it("the page's list came back short (fa-5, review of 26 Dec): others may still trade there, so the market is not ended before a day without a price, and it says when", async () => {
  const s = add(7n, 1); s.asked = true; s.askSlot = 5_000n; h.slot = 5_200; h.short = true; show([]);
  await waitFor(() => expect(screen.getByTestId("closed-seat-why").textContent).toMatch(/no price/)); expect(screen.getByTestId("closed-seat-why").textContent).toMatch(/you can end the market in about [\d.]+ h/); expect(screen.queryByTestId("closed-seat-end")).toBeNull(); expect(screen.getByTestId("closed-seat-close")).toBeTruthy();
});
it("the list was short at first and whole at the next look: the seat is read again by the new rule", async () => {
  const s = add(7n, 1); s.asked = true; s.askSlot = 5_000n; h.slot = 5_200; h.short = true; const page = (items: unknown[]) => <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}><ClosedSeats ctx={ctx} wallet={wallet} items={items as never} /></SWRConfig>, r = render(page([]));
  await waitFor(() => expect(screen.getByTestId("closed-seat-why")).toBeTruthy()); expect(screen.queryByTestId("closed-seat-end")).toBeNull(); h.short = false; r.rerender(page([])); expect(await screen.findByTestId("closed-seat-end")).toBeTruthy();
});
it("a gain that only the end can pay (fa-2): the button says what it does to the market, and the line says why", async () => {
  const s = add(7n), of = h.accounts.get(s.portfolio.toBase58()) as object; h.stuck = true; h.priced = -5_000n; h.accounts.set(s.portfolio.toBase58(), { ...of, status: 0, capital: 7n * U }); h.owed = true; show([]);
  const b = await screen.findByTestId("closed-seat-end"); expect(b.textContent).toBe("End the market"); expect(screen.getByTestId("closed-seat-why").textContent).toMatch(/still owes you a gain.*You can end the market: everybody in it then leaves at its last price/); expect(screen.getByTestId("closed-seat-take").textContent).toBe("Send to wallet");
  fireEvent.click(b); await waitFor(() => expect(h.sent).toEqual(["end"])); await waitFor(() => expect(screen.getByTestId("closed-seats-said").textContent).toBe("The market has ended. Now send your money to your wallet.")); cleanup();
});

it("money that could not be looked for is said, never shown as none", async () => {
  h.lists = true; show([]); expect((await screen.findByTestId("closed-seats-unread")).textContent).toBe("One account of yours could not be read. Trying again.");
});
it("the list of seats may be an old copy: what a press did is shown from the seat itself, and a seat that is gone is not shown", async () => {
  const s = add(7n, 1), gone = add(3n); h.scan = [{ ...s }, { ...gone }]; h.seats = [s];
  s.asked = true; s.askSlot = 7n; h.priced = 7n; show([]);
  await waitFor(() => expect(screen.getByTestId("closed-seat-closing")).toBeTruthy()); expect(screen.queryByTestId("closed-seat-close")).toBeNull(); expect(screen.getAllByTestId("closed-seat")).toHaveLength(1);
});
