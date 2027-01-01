// @vitest-environment node
/** A close that the market's limit keeps the price servers from taking: no smaller one would pass either, so none is advised; the wallet's close is named. */
import { describe, expect, it } from "vitest";
import { Keypair, PublicKey } from "@solana/web3.js";
import { chainMayClose, seatOrder, type TradeDeps } from "@/lib/engine/addons/seat/flow";
import { CLOSE_AT_LIMIT, NO_CAP, codeText } from "@/lib/engine/addons/seat/words";
import type { Seat } from "@/lib/engine/addons/seat/read";

const k = () => Keypair.generate().publicKey;
/** one order that two servers refuse with `code`; the chain's seat is not seen to move */
async function refusedWith(code: string, reduceOnly: boolean) {
  const me = Keypair.generate(), seat = { wallet: k(), owner: k(), seq: 5n, asked: false, forced: false, askSlot: 0n, keys: [{ place: 0, key: me.publicKey, end: 10_000n }], portfolio: k() } as unknown as Seat;
  const lane = { slot: () => 100n, send: async () => ({ kind: "refused" as const, why: code, text: codeText(Number(code)) }) };
  const conn = { getSlot: async () => 100, getAccountInfoAndContext: async () => ({ context: { slot: 200 }, value: null }) };
  const deps = { ctx: { conn }, pool: { cfg: k(), program: k() }, wallet: seat.owner, lane, keys: { get: async () => ({ publicKey: me.publicKey as PublicKey, sign: async () => new Uint8Array(64) }) }, sleep: async () => {} } as unknown as TradeDeps;
  return seatOrder(deps, { address: k(), seat, slot: 100n }, { buys: false, qty: 1_000n, worst: 1n, reduceOnly });
}

describe("a refusal for the market's limit", () => {
  it.each(["1051", "1024"])("of a close (%s): names the wallet's close and not a smaller order", async (code) => {
    const end = await refusedWith(code, true);
    expect(end).toMatchObject({ kind: "refused", why: code, text: CLOSE_AT_LIMIT }); expect(CLOSE_AT_LIMIT).not.toMatch(/smaller/i); expect(CLOSE_AT_LIMIT).toContain("close with your wallet");
    expect(chainMayClose(end)).toBe(true); // so the box offers that close
  });
  it("of an opening keeps the advice to try a smaller one", async () => { expect(await refusedWith("1051", false)).toMatchObject({ text: codeText(1051) }); });
  it("at a limit of 0 the box says so, and not only that it is still being measured", () => {
    expect(NO_CAP).toContain("limit is 0"); expect(NO_CAP).toContain("your wallet can ask"); expect(NO_CAP).not.toContain("in a moment");
  });
});
