// @vitest-environment node
/** launch#4243, found and written by 0x-SquidSol: POST /api/lean/feedback while the webhook is away, and after it. */
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { feedbackLimitOk, feedbackNotSent, resetFeedbackLimits } from "@/app/api/lean/feedback/core";
import { POST } from "@/app/api/lean/feedback/route";
beforeEach(() => { vi.useFakeTimers(); resetFeedbackLimits(); process.env.LEAN_FEEDBACK_WEBHOOK = "https://discord.com/api/webhooks/1/abc"; vi.spyOn(console, "error").mockImplementation(() => {}); });
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); vi.restoreAllMocks(); delete process.env.LEAN_FEEDBACK_WEBHOOK; });
const send = async () => (await POST(new NextRequest("http://app.test/api/lean/feedback", { method: "POST", body: JSON.stringify({ message: "the page shows a wrong price" }), headers: { origin: "http://app.test", host: "app.test", "content-type": "application/json", "x-forwarded-for": "203.0.113.5" } }))).status;
async function tries(first: number | "unreachable") {
  let up = false; const f = vi.fn(async () => { if (first === "unreachable" && !up) throw new TypeError("fetch failed"); return new Response(null, { status: up || first === "unreachable" ? 204 : first }); }); vi.stubGlobal("fetch", f); const out: number[] = [];
  for (let i = 0; i < 6; i++) out.push(await send()); up = true; await vi.advanceTimersByTimeAsync(61_000); const later: number[] = []; for (let i = 0; i < 6; i++) later.push(await send());
  console.log(`webhook answers ${first}: ${out.join(" ")} | it is well, a minute later: ${later.join(" ")} | asked ${f.mock.calls.length} times`); return { out, later };
}
it("control: five that arrived are all for an hour", async () => { const r = await tries(204); expect(r.out).toEqual([200, 200, 200, 200, 200, 429]); expect(r.later[0]).toBe(429); });
for (const how of [503, "unreachable"] as const) it(`five that did not arrive do not use up the hour, and no more than five a minute are tried: ${how}`, async () => { const r = await tries(how); expect(r.out).toEqual([502, 502, 502, 502, 502, 429]); expect(r.later).toEqual([200, 200, 200, 200, 200, 429]); });
it("the hour of all callers together is free again too: 300 that did not arrive", () => {
  for (let i = 0; i < 300; i++) { expect(feedbackLimitOk(null, 1_000)).toBe(true); feedbackNotSent(null, 1_000); }
  expect(feedbackLimitOk(null, 1_000)).toBe(false); expect(feedbackLimitOk(null, 62_000)).toBe(true);
});
