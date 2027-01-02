import { describe, expect, it } from "vitest";
import { Keypair } from "@solana/web3.js";
import { overlayMarks } from "@/lib/feed/overlay";
import type { FeedMark } from "@/lib/feed/store";

const A = Keypair.generate().publicKey, B = Keypair.generate().publicKey;
const items = [{ address: A, markPrice: 100n, n: "a" }, { address: B, markPrice: 200n, n: "b" }];
const mark = (v: bigint, at: number): FeedMark => ({ markE6: v, ageAtPushMs: 10, at }); // event time = at - 10

describe("overlayMarks (display only)", () => {
  it("not live: the list is returned as it is", () => {
    const m = new Map([[A.toBase58(), mark(999n, 50)]]);
    expect(overlayMarks(items, m, 10, false)).toBe(items);
  });
  it("live: a mark pushed after the chain read replaces the shown mark and nothing else of the item", () => {
    const m = new Map([[A.toBase58(), mark(999n, 50)]]);
    const out = overlayMarks(items, m, 10, true);
    expect(out[0]).toEqual({ address: A, markPrice: 999n, n: "a" }); expect(out[1]).toBe(items[1]); expect(items[0].markPrice).toBe(100n); // the chain's list is not changed
  });
  it("what counts is when the mark was made, not when it arrived; an unknown age is never shown", () => {
    expect(overlayMarks(items, new Map([[A.toBase58(), mark(999n, 20)]]), 10, true)).toBe(items); // made at 10, the list was read at 10
    expect(overlayMarks(items, new Map([[A.toBase58(), mark(999n, 21)]]), 10, true)[0].markPrice).toBe(999n);
    expect(overlayMarks(items, new Map([[A.toBase58(), { ...mark(999n, 50), ageAtPushMs: null }]]), 10, true)).toBe(items);
  });
  it("a mark pushed BEFORE the chain read never hides the newer chain read; zero or equal marks change nothing; the same array comes back", () => {
    const m = new Map([[A.toBase58(), mark(999n, 5)], [B.toBase58(), mark(0n, 50)]]);
    expect(overlayMarks(items, m, 10, true)).toBe(items);
    expect(overlayMarks(items, new Map([[A.toBase58(), mark(100n, 50)]]), 10, true)).toBe(items);
    expect(overlayMarks(items, new Map(), 10, true)).toBe(items);
  });
});
