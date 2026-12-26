// @vitest-environment jsdom
/** A pushed mark is drawn as text when it is newer than the chain read of the list, and only then. */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { act, cleanup, render } from "@testing-library/react";
import { Keypair } from "@solana/web3.js";
import { ListReadAt, MarkPx } from "@/components/lean/app/displayMarks";
import { _resetStore, applyFeedEvent, setConnected } from "@/lib/feed/store";

const it0 = { address: Keypair.generate().publicKey, markPrice: 100_000_000n };
const push = (v: string | null, ageMs: number | null) => act(() => applyFeedEvent({ kind: "marks", asOf: 0, marks: [{ market: it0.address.toBase58(), markE6: v, ageMs }] }));
beforeEach(() => _resetStore()); afterEach(() => { cleanup(); _resetStore(); });

describe("MarkPx", () => {
  it("chain mark until a newer pushed one; back to the chain mark when the feed is gone, the mark is older, of unknown age, or taken back", () => {
    let readAt: number | null = Date.now() - 5_000;
    const r = render(<ListReadAt.Provider value={() => readAt}><MarkPx it={it0} /></ListReadAt.Provider>), shown = () => r.container.textContent;
    expect(shown()).toBe("$100.00");
    act(() => setConnected(true)); push("90000000", 1); expect(shown()).toBe("$100.00"); // no beat yet
    act(() => applyFeedEvent({ kind: "beat", asOf: 0, slot: 1, passAgeMs: 1, ws: "up" })); expect(shown()).toBe("$90.00");
    push("80000000", 60_000); expect(shown()).toBe("$100.00"); push("80000000", null); expect(shown()).toBe("$100.00");
    push("80000000", 1); expect(shown()).toBe("$80.00"); push(null, null); expect(shown()).toBe("$100.00");
    push("80000000", 1); expect(shown()).toBe("$80.00"); act(() => setConnected(false)); expect(shown()).toBe("$100.00");
    readAt = null; act(() => { setConnected(true); applyFeedEvent({ kind: "beat", asOf: 0, slot: 1, passAgeMs: 1, ws: "up" }); }); push("80000000", 1); expect(shown()).toBe("$100.00");
  });
});
