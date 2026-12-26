// @vitest-environment node
/** live-test-1225, phone-2 on real devnet: an order that came too late ended with "Too slow". It is sent once more, and only when the first can never fill. */
import { describe, expect, it } from "vitest"; import { onceMore, type End } from "@/lib/engine/addons/seat/flow";
const seat = (seq: bigint, held = 0n) => ({ seat: { seq }, held }), same = (a: { held: bigint }, b: { held: bigint }) => a.held === b.held, no = (why: string): End => ({ kind: "refused", why, text: "" });
describe("once more", () => {
  for (const why of ["1046", "over", "late"]) it(`after "${why}", with the number still free`, async () => { expect(await onceMore(no(why), seat(7n), async () => seat(7n), same)).toEqual(seat(7n)); });
  it("never when the number was used: the first has filled", async () => { expect(await onceMore(no("1046"), seat(7n), async () => seat(8n, 5n), same)).toBeNull(); });
  it("never when the position is another one", async () => { expect(await onceMore(no("1046"), seat(7n), async () => seat(7n, 5n), same)).toBeNull(); });
  it("never while it is unsure, after a fill, or without a read", async () => {
    let reads = 0; const read = async () => { reads++; return seat(7n); };
    expect(await onceMore({ kind: "unsure", text: "" }, seat(7n), read, same)).toBeNull(); expect(await onceMore({ kind: "filled" } as End, seat(7n), read, same)).toBeNull(); expect(reads).toBe(0);
    expect(await onceMore(no("1046"), seat(7n), async () => { throw new Error("x"); }, same)).toBeNull();
  });
  for (const why of ["1049", "number", "away", "key", "1051", "busy", "worst"]) it(`never after "${why}"`, async () => { expect(await onceMore(no(why), seat(7n), async () => seat(7n), same)).toBeNull(); });
});
