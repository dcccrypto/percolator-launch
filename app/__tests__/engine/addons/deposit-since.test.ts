/** What the history of a seat says of a confirmed deposit, and when a wallet's press goes out (seat/deposit-note.ts). */
import { describe, expect, it, vi } from "vitest";
import { Keypair } from "@solana/web3.js";
import { goingOut, sinceDeposit } from "@/lib/engine/addons/seat/deposit-note";

const seat = Keypair.generate().publicKey, dep = { sigs: ["first", "dep"], slot: 100 };
const tx = (signature: string, slot: number, err: unknown = null) => ({ signature, slot, err }) as never;
const ask = (list: never[], atLeast?: bigint) => { const get = vi.fn(async (..._: unknown[]) => list); return { get, answer: sinceDeposit({ getSignaturesForAddress: get } as never, seat, dep, atLeast) }; };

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
  it("a node that does not answer for that slot says nothing", async () => { await expect(sinceDeposit({ getSignaturesForAddress: async () => { throw new Error("minimum context slot has not been reached"); } } as never, seat, dep)).rejects.toThrow(); });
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
