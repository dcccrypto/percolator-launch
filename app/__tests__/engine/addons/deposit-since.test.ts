/** What the history of a seat says of a confirmed deposit, and when a wallet's press goes out (seat/deposit-note.ts). */
import { describe, expect, it, vi } from "vitest";
import { Keypair } from "@solana/web3.js";
import { goingOut, sinceDeposit } from "@/lib/engine/addons/seat/deposit-note";

const seat = Keypair.generate().publicKey, dep = { sigs: ["first", "dep"], slot: 100 };
const tx = (signature: string, slot: number, err: unknown = null) => ({ signature, slot, err }) as never;
const program = Keypair.generate().publicKey, other = Keypair.generate().publicKey;
/** a transaction: what each instruction does, in which program, and whether it names the seat */
const did = (...ins: [op: number, by?: "other", seatToo?: false][]) => ({ meta: null, transaction: { message: { staticAccountKeys: [program, seat, other], compiledInstructions: ins.map(([op, by, seatToo]) => ({ programIdIndex: by ? 2 : 0, accountKeyIndexes: seatToo === false ? [] : [1], data: new Uint8Array([op]) })) } } });
const ask = (list: never[], atLeast?: bigint, what: unknown = did([13])) => { const get = vi.fn(async (..._: unknown[]) => list), read = vi.fn(async (..._: unknown[]) => what); return { get, read, answer: sinceDeposit({ getSignaturesForAddress: get, getTransaction: read } as never, program, seat, dep, atLeast) }; };

describe("sinceDeposit", () => {
  // a plain deposit names the account that holds the money and not the seat: the seat's history does not list it
  it("a deposit that the seat's history does not name, and nothing there from after it", async () => { await expect(ask([tx("older", 90)]).answer).resolves.toBe(true); await expect(ask([]).answer).resolves.toBe(true); });
  it("a deposit that the history names (it opened the account or wrote a key) is not something else", async () => { await expect(ask([tx("dep", 100), tx("older", 90)]).answer).resolves.toBe(true); });
  it("something after it", async () => { await expect(ask([tx("later", 120), tx("older", 90)]).answer).resolves.toBe("since"); });
  it("something after it in the same slot", async () => { await expect(ask([tx("later", 100), tx("dep", 100)]).answer).resolves.toBe("since"); });
  it("only a failed one after it", async () => { await expect(ask([tx("later", 120, {}), tx("older", 90)]).answer).resolves.toBe(true); });
  it("a list that is full of newer failed ones may hide a newer one that went through", async () => {
    await expect(ask(Array.from({ length: 25 }, (_, i) => tx(`f${i}`, 200 - i, {}))).answer).resolves.toBe("since");
    await expect(ask([...Array.from({ length: 24 }, (_, i) => tx(`f${i}`, 200 - i, {})), tx("older", 90)]).answer).resolves.toBe(true);
  });
  it("no node behind the deposit, or behind the seat that was read, may answer", async () => {
    for (const [read, least] of [[undefined, 100], [90n, 100], [130n, 130]] as const) { const a = ask([], read); await a.answer; expect(a.get).toHaveBeenCalledWith(seat, { limit: 25, minContextSlot: least }, "confirmed"); }
  });
  it("a node that does not answer for that slot says nothing", async () => { await expect(sinceDeposit({ getSignaturesForAddress: async () => { throw new Error("minimum context slot has not been reached"); } } as never, program, seat, dep)).rejects.toThrow(); });
});

describe("sinceDeposit: what a later transaction did with the seat", () => {
  const later = [tx("later", 120)];
  it("closings that anybody may send do not count", async () => { for (const op of [16, 21, 22, 23]) await expect(ask(later, undefined, did([op])).answer).resolves.toBe(true); await expect(ask(later, undefined, did([10, "other"], [21, undefined, false], [22])).answer).resolves.toBe(true); });
  it("a fill, a pay-out, a wish to close and the account's closing count", async () => { for (const op of [13, 14, 15, 19]) await expect(ask(later, undefined, did([op])).answer).resolves.toBe("since"); });
  it("a closing beside a pay-out counts", async () => { await expect(ask(later, undefined, did([22], [13])).answer).resolves.toBe("since"); });
  it("a transaction in which the program does nothing with the seat counts", async () => { await expect(ask(later, undefined, did([21, "other"])).answer).resolves.toBe("since"); });
  it("more newer ones than are read count", async () => { const a = ask(Array.from({ length: 6 }, (_, i) => tx(`l${i}`, 130 - i)), undefined, did([22])); await expect(a.answer).resolves.toBe("since"); expect(a.read).not.toHaveBeenCalled(); });
  it("a transaction that the node cannot give yet: nothing is said", async () => { await expect(ask(later, undefined, null).answer).rejects.toThrow(); });
  it("the node is heard after each answer", async () => {
    const heard = vi.fn(); await sinceDeposit({ getSignaturesForAddress: async () => [tx("a", 120), tx("b", 121)], getTransaction: async () => did([22]) } as never, program, seat, dep, undefined, heard); expect(heard).toHaveBeenCalledTimes(3);
  });
});

describe("goingOut", () => {
  it("a wallet that only signs: once it has signed, not when it says no", async () => {
    const goes = vi.fn(); await expect(goingOut({ signTransaction: async () => { throw new Error("no"); } }, goes).signTransaction()).rejects.toThrow(); expect(goes).not.toHaveBeenCalled();
    await goingOut({ signTransaction: async () => "signed" }, goes).signTransaction(); expect(goes).toHaveBeenCalledTimes(1);
  });
  it("a wallet that sends by itself: as soon as it is asked", () => {
    const goes = vi.fn(); void goingOut({ signAndSendTransaction: () => new Promise(() => {}) }, goes).signAndSendTransaction(); expect(goes).toHaveBeenCalledTimes(1);
  });
});
