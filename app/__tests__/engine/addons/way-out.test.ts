// @vitest-environment node
/** The table of way-out.ts: for every state of a seat, what gets the money out next. The walk on the real programs (way-out-walk.it.test.ts) shows that it is enough. */
import { describe, expect, it } from "vitest";
import { DROP_SLOTS, END_SLOTS, FINISH_SLOTS, askOver, stillClosing, waysOut, type Stand } from "@/lib/engine/addons/seat/way-out";
import { ALL, PUSH_LIFE } from "@/lib/engine/addons/seat/orders";

const at = (o: Partial<Omit<Stand, "seat">> & { age?: bigint; forced?: boolean; own?: bigint; late?: bigint } = {}): Stand => ({ seat: { asked: o.age !== undefined, forced: !!o.forced, askSlot: 1_000n, ownSlot: 1_000n + (o.late ?? 0n), askQty: o.own ?? (o.forced ? 0n : ALL) }, slot: 1_000n + (o.age ?? 0n), status: 0, dead: null, listed: false, position: { closeSize: 5n }, owed: false, ...o });
const steps = (o: Parameters<typeof at>[0]) => waysOut(at(o)).steps, L = PUSH_LIFE;

describe("a position", () => {
  it("open: a close, and what is free beside it", () => expect(steps({})).toEqual(["close", "part"]));
  it("a close asked: waited for, then finished by the wallet, or taken back, then asked again", () => {
    expect(waysOut(at({ age: FINISH_SLOTS - 1n }))).toEqual({ steps: [], wait: "fill" }); expect(waysOut(at({ age: FINISH_SLOTS }))).toEqual({ steps: ["finish"], wait: "fill" });
    expect(steps({ age: DROP_SLOTS + 1n })).toEqual(["finish", "cancel"]); expect(steps({ age: L })).toEqual(["finish", "cancel"]); expect(steps({ age: L + 1n })).toEqual(["again", "cancel"]);
  });
  it("one that the pool asked for: its owner cannot take it back before it ran out", () => { expect(steps({ age: L, forced: true })).toEqual(["all", "finish", "part"]); expect(steps({ age: L + 1n, forced: true })).toEqual(["again", "cancel", "part"]); });
  it("the pool closes it, and its owner has asked for nothing: all of it is offered at once, and what is free can go out meanwhile", () => { expect(waysOut(at({ age: 1n, forced: true }))).toEqual({ steps: ["all", "part"], wait: "fill" }); });
  it("the owner's wish beside the pool's close has a clock of its own: finished, taken back and run out by that, however old the pool's is", () => {
    const x = (age: bigint, own = ALL) => steps({ age, forced: true, own, late: 30n });
    for (const own of [ALL, 3n]) { expect(x(31n, own)).toEqual(["part"]); expect(x(30n + FINISH_SLOTS, own)).toEqual(["finish", "part"]); expect(x(30n + DROP_SLOTS + 1n, own)).toEqual(["finish", "cancel", "part"]); expect(x(L, own)).toEqual(["finish", "cancel", "part"]); /* the pool's time is over: the wish stands alone and holds the money (1042) */ expect(x(L + 1n, own)).toEqual(["finish", "cancel"]); expect(x(30n + L, own)).toEqual(["finish", "cancel"]); expect(x(31n + L, own)).toEqual(["again", "cancel", "part"]); }
  });
  it("the controller before c31 (2^63 - 1) takes no wish beside its own, and pays nothing out", () => { const own = (1n << 63n) - 1n; expect(steps({ age: 1n, forced: true, own })).toEqual([]); expect(steps({ age: L, forced: true, own })).toEqual(["finish"]); expect(steps({ age: L + 1n, forced: true, own })).toEqual(["again", "cancel"]); expect(steps({ position: null, age: L, forced: true, own })).toEqual([]); });
  it("a wish for a part, alone", () => expect(steps({ age: 1n, own: 3n })).toEqual([]));
  it("a market that ended, was closed, or left nothing of it: cleared, never an order", () => { for (const o of [{ status: 1 }, { status: 2 }, { status: null }, { position: { closeSize: 0n } }]) expect(steps(o)).toEqual(["clear", "part"]); expect(steps({ status: 1, age: 5n })).toEqual(["clear"]); });
  it("no price any more: ended only after a close was asked in vain; where others trade, only after a day", () => {
    expect(steps({ dead: 5_000n })).toEqual(["close"]); /* and nothing beside it: Core pays nothing out beside a position at an old price (106) */ expect(steps({ dead: 5_000n, age: L })).not.toContain("end"); expect(steps({ dead: 5_000n, age: L + 1n })).toEqual(["again", "end", "cancel"]);
    expect(steps({ dead: 5_000n, age: L + 1n, listed: true })).toEqual(["again", "cancel"]); expect(steps({ dead: END_SLOTS + 1n, age: L + 1n, listed: true })).toEqual(["again", "end", "cancel"]);
  });
  it("a row says \"Closing…\" while the wish can still fill, and \"Close\" again once it ran out", () => {
    const v = (slot: bigint, asked = true) => ({ slot, account: {}, seat: { asked, forced: false, askSlot: 1_000n, ownSlot: 1_000n, askQty: ALL } }) as unknown as Parameters<typeof stillClosing>[0];
    expect([stillClosing(v(1_010n)), stillClosing(v(1_150n)), stillClosing(v(1_151n)), stillClosing(v(1_010n, false)), stillClosing(null), stillClosing(undefined)]).toEqual([true, true, false, false, false, false]);
  });
  it("the chain's slot is not known: nothing is called over or ready", () => { expect(waysOut({ ...at({ age: 9n }), slot: null })).toEqual({ steps: [], wait: "fill" }); expect(askOver({ asked: true, forced: false, askSlot: 5n, ownSlot: 5n, askQty: ALL }, null)).toBe(false); });
});
describe("no position", () => {
  it("all of it", () => { for (const status of [0, 1, 2, null]) expect(waysOut(at({ position: null, status }))).toEqual({ steps: ["take"], wait: null }); });
  it("a close still asked: once it can be taken back", () => { expect(waysOut(at({ position: null, age: DROP_SLOTS }))).toEqual({ steps: [], wait: "ask" }); expect(steps({ position: null, age: DROP_SLOTS + 1n })).toEqual(["take"]); });
  it("only the pool's close is still on it: the money goes at once", () => { for (const age of [1n, L, L + 1n]) expect(steps({ position: null, age, forced: true })).toEqual(["take"]); });
  it("a gain that is not paid yet: what is free goes, and it says that more comes", () => expect(waysOut(at({ position: null, owed: true }))).toEqual({ steps: ["take"], wait: "gain" }));
});
describe("a gain that only the end of the market can pay (fa-2, review of 26 Dec): no position, no price, and somebody who owes it has less than he owes", () => {
  const stuck = (o: Parameters<typeof at>[0] = {}) => at({ position: null, owed: true, stuck: true, dead: 5_000n, ...o });
  it("a market that nobody else is known to trade in: what is free goes, and the market can be ended at once", () => expect(waysOut(stuck())).toEqual({ steps: ["take", "end"], wait: "gain" }));
  it("nothing free in the account: only the end is offered", () => expect(waysOut(stuck({ bare: true }))).toEqual({ steps: ["end"], wait: "gain" }));
  it("where others trade: after a day without a price, and until then it says how long", () => {
    expect(waysOut(stuck({ listed: true }))).toEqual({ steps: ["take"], wait: "gain", endIn: END_SLOTS + 1n - 5_000n }); expect(waysOut(stuck({ listed: true, dead: END_SLOTS }))).toMatchObject({ steps: ["take"], endIn: 1n }); expect(waysOut(stuck({ listed: true, dead: END_SLOTS + 1n }))).toEqual({ steps: ["take", "end"], wait: "gain" });
  });
  it("never while the price is young, while the gain can still be settled, or once the market ends by itself", () => { for (const o of [{ dead: null }, { stuck: false }, { status: 1 }, { status: 2 }, { status: null }]) { const x = waysOut(stuck(o)); expect(x.steps).toEqual(["take"]); expect(x).not.toHaveProperty("endIn"); } });
});
it("no state is without a step or a reason to wait, and every wait ends", () => {
  for (const status of [0, 1, 2, null]) for (const position of [null, { closeSize: 0n }, { closeSize: 5n }]) for (const forced of [false, true]) for (const owed of [false, true]) for (const listed of [false, true]) for (const dead of [null, 5_000n, END_SLOTS + 1n]) for (const age of [undefined, 0n, 40n, 70n, 100n, 151n, 10_000n]) {
    const x = waysOut(at({ status, position, forced, owed, listed, dead, ...(age === undefined ? {} : { age }) })); expect(x.steps.length > 0 || x.wait !== null).toBe(true); if (age === undefined || age > L) expect(x.steps.length).toBeGreaterThan(0);
  }
});
