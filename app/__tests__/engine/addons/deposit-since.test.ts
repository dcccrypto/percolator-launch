/** What the history of a seat says of a confirmed deposit, and when a wallet's press goes out (seat/deposit-note.ts). */
import { describe, expect, it, vi } from "vitest";
import { Keypair } from "@solana/web3.js";
import { goingOut, sinceDeposit } from "@/lib/engine/addons/seat/deposit-note";

const seat = Keypair.generate().publicKey, dep = { sigs: ["first", "dep"], slot: 100 };
const tx = (signature: string, slot: number, err: unknown = null) => ({ signature, slot, err }) as never;
const ask = (list: never[], atLeast?: bigint) => { const get = vi.fn(async (..._: unknown[]) => list); return { get, answer: sinceDeposit({ getSignaturesForAddress: get } as never, seat, dep, atLeast) }; };

describe("sinceDeposit", () => {
  it("nothing after the deposit", async () => { await expect(ask([tx("dep", 100), tx("older", 90)]).answer).resolves.toBe(true); });
  it("something after it", async () => { await expect(ask([tx("later", 120), tx("dep", 100)]).answer).resolves.toBe("since"); });
  it("something after it in the same slot", async () => { await expect(ask([tx("later", 100), tx("dep", 100)]).answer).resolves.toBe("since"); });
  it("only a failed one after it", async () => { await expect(ask([tx("later", 120, {}), tx("dep", 100)]).answer).resolves.toBe(true); });
  it("the deposit is further back than the list, with a later one in it", async () => { await expect(ask([tx("later", 120)]).answer).resolves.toBe("since"); });
  it("a node that is behind the deposit says nothing", async () => { await expect(ask([tx("older", 90)]).answer).rejects.toThrow(); });
  it("no node behind the seat that was read may answer", async () => {
    const a = ask([tx("dep", 100)], 130n); await a.answer;
    expect(a.get).toHaveBeenCalledWith(seat, { limit: 25, minContextSlot: 130 }, "confirmed");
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
