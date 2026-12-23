// @vitest-environment node
/** user-policy.ts is copied byte for byte into the keeper too: the golden file pins event -> memo -> JCS -> sha256, so either repo drifting fails here. */
import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import golden from "@/lib/feeds/user-policy.golden.json";
import { expandUserPolicy, feedEventsInMemo, memoText, type FeedEvent } from "@/lib/feeds/user-policy";
import { jcs, policyHash } from "@/lib/feeds/pushfeed";

describe("user-policy golden", () => {
  it.each(golden.map((g, i) => [i, g] as const))("vector %i", (_i, g) => {
    const e = g.event as FeedEvent;
    expect(memoText(e)).toBe(g.memo);
    expect(jcs(expandUserPolicy(e))).toBe(g.jcs);
    expect(createHash("sha256").update(g.jcs).digest("hex")).toBe(g.sha256);
    expect(policyHash(e).toString("hex")).toBe(g.sha256);
    expect(feedEventsInMemo(`[${g.memo.length}] ${g.memo}`)).toEqual([e]);
  });
});
