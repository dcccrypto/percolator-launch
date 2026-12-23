// @vitest-environment node
/** ux-speed-1223: a failed getSlot in a cycle is not remembered; the next caller asks again (review of #4112, finding 1). */
import { describe, it, expect } from "vitest";
import type { Connection } from "@solana/web3.js";
import { cycleConnection, prefetchedConnection } from "@/lib/engine/addons/views/batch";

function conn(failFirst: number) {
  let n = 0;
  const c = { getSlot: async () => { n++; if (n <= failFirst) throw new Error("429"); return 777; }, getMultipleAccountsInfo: async () => [] };
  return { c: c as unknown as Connection, calls: () => n };
}

describe("cycle getSlot", () => {
  it("a rejected slot read is asked again by the next caller", async () => {
    const { c, calls } = conn(1);
    const cc = cycleConnection(c);
    await expect(cc.getSlot()).rejects.toThrow("429");
    await expect(cc.getSlot()).resolves.toBe(777);
    await expect(cc.getSlot()).resolves.toBe(777);
    expect(calls()).toBe(2);                         // a good answer is still remembered
  });
  it("prefetchedConnection with slot: a failed early slot read does not break the press", async () => {
    const { c } = conn(1);
    const cc = await prefetchedConnection(c, [], "confirmed", { slot: true });
    await expect(cc.getSlot()).resolves.toBe(777);
  });
});
