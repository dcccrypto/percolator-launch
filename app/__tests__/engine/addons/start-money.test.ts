// @vitest-environment node
/** The money a creator starts with stays in while the market is open: where the amount comes from, what is free above it, and that nothing is guessed. The press on real programs: start-money.it.test.ts */
import { afterEach, describe, expect, it, vi } from "vitest";
import { STATUS } from "@percolator/lean";
import { firstDeposit, freeOf, readStart } from "@/lib/engine/addons/views/start-money";

const U = 1_000_000n, A = "vault", W = "creator", row = (slot: number, amount: bigint | string, o: object = {}) => ({ kind: "collateral_deposit", actor: W, subject: A, amount: `${amount}`, slot, ix_index: 8, ...o });
const answer = (...events: unknown[]) => ({ events });
afterEach(() => { vi.unstubAllGlobals(); });

describe("the amount: the first deposit in the recorded history of the vault's account", () => {
  it("the oldest one, whatever order they come in; what was added later is not part of it", () => {
    expect(firstDeposit(answer(row(30, 5n * U), row(20, 700n * U), row(10, 530n * U)), A, W)).toBe(530n * U); expect(firstDeposit(answer(row(10, 530n * U), row(30, 5n * U)), A, W)).toBe(530n * U);
    expect(firstDeposit(answer(row(10, 5n * U, { ix_index: 9 }), row(10, 530n * U)), A, W)).toBe(530n * U);
  });
  it.each([["no rows", answer()], ["no list", { error: "x" }], ["nothing", null], ["another account's rows only", answer(row(9, 5n, { subject: "other" }))], ["a stranger's rows only", answer(row(9, 5n, { actor: "stranger" }))], ["another kind", answer(row(10, 1n, { kind: "collateral_withdraw" }))],
    ["no amount", answer(row(10, "abc"))], ["a negative amount", answer(row(10, "-5"))], ["no slot", answer(row(10, 1n, { slot: null }))], ["a full list, whose first row may be cut off", answer(...Array.from({ length: 1000 }, (_, i) => row(5000 - i, U)))]])("%s: it does not say", (_, x) => expect(firstDeposit(x, A, W)).toBeNull());
  it("only the creator's own count: dust from a stranger, or the market's fees, before or after is not the start", () => { expect(firstDeposit(answer(row(30, 1n, { actor: "stranger" }), row(10, 530n * U), row(9, 1n, { actor: "launcher" }), row(8, 7n, { subject: "other" })), A, W)).toBe(530n * U); });
  it("a vault that strangers filled with a thousand deposits: the creator's own list is asked, and says it; full as well, it stays unread", async () => {
    const dust = Array.from({ length: 1000 }, (_, i) => row(5000 - i, 1n, { actor: "stranger" })); let own = [row(40, 9n * U, { subject: "seat" }), row(10, 530n * U)];
    const f = vi.fn(async (u: string) => ({ ok: true, json: async () => answer(...(new URL(u).searchParams.get("actor") === W ? own : dust)) })); vi.stubGlobal("fetch", f);
    expect(await readStart(A, W, "https://full.example")).toBe(530n * U); expect(f).toHaveBeenCalledTimes(2); own = Array.from({ length: 1000 }, (_, i) => row(5000 - i, U)); expect(await readStart(A, W, "https://full2.example")).toBeNull();
  });
  it("asks the history for this account's deposits, once; a failure is no answer and is asked again", async () => {
    const f = vi.fn(async (_: string) => ({ ok: true, json: async () => answer(row(10, 530n * U)) })); vi.stubGlobal("fetch", async () => { throw new Error("down"); });
    expect(await readStart(A, W, "https://i.example")).toBeNull(); vi.stubGlobal("fetch", async () => ({ ok: false })); expect(await readStart(A, W, "https://i.example")).toBeNull(); vi.stubGlobal("fetch", f);
    expect(await readStart(A, W, "https://i.example")).toBe(530n * U); expect(await readStart(A, W, "https://i.example")).toBe(530n * U); expect(f).toHaveBeenCalledTimes(1);
    const u = new URL(f.mock.calls[0]![0]); expect([u.pathname, u.searchParams.get("actor"), u.searchParams.get("kind")]).toEqual(["/lean/events", A, "collateral_deposit"]); expect(await readStart(A, W, null)).toBeNull();
  });
});

describe("what is free", () => {
  const st = (capital: bigint, o: { status?: number | null; unpriced?: boolean; lockedMm?: bigint } = {}) => ({ status: o.status === undefined ? STATUS.ACTIVE : o.status, unpriced: o.unpriced, book: { capital: capital * U, lockedMm: (o.lockedMm ?? 0n) * U } as never });
  it.each([["above the start", 1_300n, 1_000n, 300n], ["exactly the start", 1_000n, 1_000n, 0n], ["below the start", 700n, 1_000n, 0n], ["not read", 1_300n, null, 0n]] as const)("open, %s", (_, has, start, free) => expect(freeOf(st(has), start === null ? null : start * U)).toBe(free * U));
  it("what is held for open positions counts as there, and is never offered itself", () => { expect(freeOf(st(900n, { lockedMm: 300n }), 1_000n * U)).toBe(200n * U); expect(freeOf(st(100n, { lockedMm: 1_300n }), 1_000n * U)).toBe(100n * U); });
  it.each([["winding down", { status: STATUS.WINDDOWN }], ["settled", { status: STATUS.RESOLVED }], ["closed", { status: null }], ["no price for a day", { unpriced: true }]])("%s: all of it, also below the start and with nothing read", (_, o) => { expect(freeOf(st(700n, o), 1_000n * U)).toBe(700n * U); expect(freeOf(st(700n, o), null)).toBe(700n * U); });
  it("no account: nothing", () => expect(freeOf({ ...st(1n), book: null }, 0n)).toBe(0n));
});
it("the page does not promise that an empty insurance fund ends a market: the programs leave it open, and nobody can end it while it has a price", async () => {
  const { START_BACK } = await import("@/lib/engine/addons/views/start-money"); expect(START_BACK).toContain("You cannot end a market that has a price."); expect(START_BACK).not.toMatch(/insurance/);
});
