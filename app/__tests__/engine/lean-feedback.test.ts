// @vitest-environment node
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { NextRequest } from "next/server";
import { cleanFeedback, feedbackLimitOk, resetFeedbackLimits, webhookBody, webhookUrl } from "@/app/api/lean/feedback/core";
import { POST } from "@/app/api/lean/feedback/route";

const HOOK = "https://discord.com/api/webhooks/123456789/abc-DEF_ghi";
const req = (body: unknown, headers: Record<string, string> = { origin: "https://devnet.example", host: "devnet.example", "x-forwarded-for": "203.0.113.5" }) =>
  new NextRequest("https://devnet.example/api/lean/feedback", { method: "POST", headers: { "content-type": "application/json", ...headers }, body: typeof body === "string" ? body : JSON.stringify(body) });

describe("feedback text", () => {
  it("is plain, bounded text: control characters and mentions removed, short ones refused", () => {
    expect(cleanFeedback({ message: "short" })).toBeNull();
    expect(cleanFeedback(null)).toBeNull();
    expect(cleanFeedback({ message: 12345678 })).toBeNull();
    const f = cleanFeedback({ message: "hello @everyone and <@123> \u0000\u0007 it broke", kind: "weird", page: "/trade/abc\n\nINJECT", wallet: "not a wallet" })!;
    expect(f.message).not.toMatch(/@everyone|<@1/); expect(f.message).not.toMatch(/[\u0000-\u0008]/);
    expect(f.kind).toBe("other"); expect(f.wallet).toBe(""); expect(f.page).toBe("/trade/abc INJECT");
    expect(cleanFeedback({ message: "x".repeat(5000) })!.message.length).toBe(1500);
    expect(cleanFeedback({ message: "a real message here", wallet: "2m4oenaj1LGcVt8EbL3TgvpEZAdr9m9YeDxfnm35GHWR", kind: "bug" })).toMatchObject({ kind: "bug", wallet: "2m4oenaj1LGcVt8EbL3TgvpEZAdr9m9YeDxfnm35GHWR" });
  });
  it("a link cannot show another address than its own: [text](url) reaches the team as typed text (aw9-web-1226 L3)", () => {
    for (const m of ["see [vercel.com](https://evil.example/x) now", "see [vercel.com] (https://evil.example/x) now"]) expect(cleanFeedback({ message: m, page: "/a[b](https://evil.example)" })).toMatchObject({ message: expect.not.stringMatching(/\]\s*\(/), page: expect.not.stringMatching(/\]\s*\(/) });
    expect(cleanFeedback({ message: "a list [1] and (2) stay" })!.message).toBe("a list [1] and (2) stay");
  });
  it("the webhook message allows no mentions and is under the Discord limit", () => {
    const b = webhookBody(cleanFeedback({ message: "y".repeat(1500), wallet: "2m4oenaj1LGcVt8EbL3TgvpEZAdr9m9YeDxfnm35GHWR" })!, "abcdef1234567");
    expect(b.allowed_mentions).toEqual({ parse: [] }); expect(b.content.length).toBeLessThanOrEqual(1900);
    expect(b.content).toContain("2m4o…GHWR"); expect(b.content).toContain("build abcdef12");
  });
  it("only a discord webhook https URL counts as configured", () => {
    expect(webhookUrl({ LEAN_FEEDBACK_WEBHOOK: HOOK } as unknown as NodeJS.ProcessEnv)).toBe(HOOK);
    for (const v of [undefined, "", "http://discord.com/api/webhooks/1/a", "https://evil.example/api/webhooks/1/a", "https://discord.com.evil.example/api/webhooks/1/a", "https://discord.com/api/webhooks/x/a"]) expect(webhookUrl({ LEAN_FEEDBACK_WEBHOOK: v } as unknown as NodeJS.ProcessEnv)).toBeNull();
  });
  it("limits: 5 per address per hour, 300 overall", () => {
    resetFeedbackLimits();
    for (let i = 0; i < 5; i++) expect(feedbackLimitOk("a", 1000 + i)).toBe(true);
    expect(feedbackLimitOk("a", 1010)).toBe(false); expect(feedbackLimitOk("b", 1010)).toBe(true);
    expect(feedbackLimitOk("a", 1000 + 3_600_001)).toBe(true);
    resetFeedbackLimits();
    for (let i = 0; i < 300; i++) expect(feedbackLimitOk(null, 5000 + i)).toBe(true);
    expect(feedbackLimitOk(null, 6000)).toBe(false);
  });
});

describe("POST /api/lean/feedback", () => {
  beforeEach(() => { resetFeedbackLimits(); vi.spyOn(console, "log").mockImplementation(() => {}); vi.spyOn(console, "error").mockImplementation(() => {}); });
  afterEach(() => { vi.restoreAllMocks(); delete process.env.LEAN_FEEDBACK_WEBHOOK; });
  it("is off (503) without the webhook, and sends nothing", async () => {
    const f = vi.spyOn(globalThis, "fetch");
    expect((await POST(req({ message: "something broke here" }))).status).toBe(503);
    expect(f).not.toHaveBeenCalled();
  });
  it("refuses another origin, junk and empty text; sends one webhook post for a good message and never the sender's address", async () => {
    process.env.LEAN_FEEDBACK_WEBHOOK = HOOK;
    const f = vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response(null, { status: 204 }));
    expect((await POST(req({ message: "something broke here" }, { origin: "https://evil.example", host: "devnet.example" }))).status).toBe(403);
    expect((await POST(req("not json"))).status).toBe(400);
    expect((await POST(req({ message: "no" }))).status).toBe(400);
    expect(f).not.toHaveBeenCalled();
    const ok = await POST(req({ message: "the long button did nothing on SOL-PERP", kind: "bug", page: "/trade/x" }));
    expect(ok.status).toBe(200);
    expect(f).toHaveBeenCalledTimes(1);
    const [url, init] = f.mock.calls[0]!; expect(url).toBe(HOOK);
    expect(String((init as RequestInit).body)).toContain("the long button did nothing"); expect(String((init as RequestInit).body)).not.toContain("203.0.113.5");
  });
  it("answers 502 when the webhook fails, 429 after 5 messages from one address, 413 for a huge body", async () => {
    process.env.LEAN_FEEDBACK_WEBHOOK = HOOK;
    const f = vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response(null, { status: 500 }));
    expect((await POST(req({ message: "the faucet said busy twice" }))).status).toBe(502);
    f.mockResolvedValue(new Response(null, { status: 204 }));
    for (let i = 0; i < 4; i++) expect((await POST(req({ message: `message number ${i} here` }))).status).toBe(200);
    expect((await POST(req({ message: "one more message here" }))).status).toBe(429);
    expect((await POST(req({ message: "z".repeat(9000) }, { origin: "https://devnet.example", host: "devnet.example", "x-forwarded-for": "198.51.100.9" }))).status).toBe(413);
  });
  it("a chunked body with no content-length is cut off at 8 KB while it is read", async () => {
    process.env.LEAN_FEEDBACK_WEBHOOK = HOOK;
    const f = vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response(null, { status: 204 }));
    let sent = 0;
    const body = new ReadableStream<Uint8Array>({ pull(c) { if (sent >= 3_000_000) { c.close(); return; } sent += 1000; c.enqueue(new TextEncoder().encode("a".repeat(1000))); } });
    const r = new NextRequest("https://devnet.example/api/lean/feedback", { method: "POST", headers: { origin: "https://devnet.example", host: "devnet.example", "x-forwarded-for": "198.51.100.10" }, body, duplex: "half" } as RequestInit);
    expect((await POST(r)).status).toBe(413);
    expect(sent).toBeLessThan(100_000); expect(f).not.toHaveBeenCalled();
  });
  it("a body that errors half way (client abort) is a 400, not a 500; exactly 8000 bytes is read in full", async () => {
    process.env.LEAN_FEEDBACK_WEBHOOK = HOOK;
    vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response(null, { status: 204 }));
    const broken = new ReadableStream<Uint8Array>({ start(c) { c.enqueue(new TextEncoder().encode('{"message":"abc')); c.error(new Error("aborted")); } });
    const r = new NextRequest("https://devnet.example/api/lean/feedback", { method: "POST", headers: { origin: "https://devnet.example", host: "devnet.example", "x-forwarded-for": "198.51.100.20" }, body: broken, duplex: "half" } as RequestInit);
    expect((await POST(r)).status).toBe(400);
    const { readCapped } = await import("@/app/api/lean/feedback/core");
    const exact = (n: number) => ({ body: new ReadableStream<Uint8Array>({ start(c) { c.enqueue(new TextEncoder().encode("a".repeat(n))); c.close(); } }) });
    expect((await readCapped(exact(8000), 8000))?.length).toBe(8000);
    expect(await readCapped(exact(8001), 8000)).toBeNull();
  });
  it("no Origin and no Referer is refused; a Referer on the same host is enough", async () => {
    process.env.LEAN_FEEDBACK_WEBHOOK = HOOK;
    vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response(null, { status: 204 }));
    expect((await POST(req({ message: "something broke here" }, { host: "devnet.example", "x-forwarded-for": "198.51.100.11" }))).status).toBe(403);
    expect((await POST(req({ message: "something broke here" }, { referer: "https://devnet.example/try", host: "devnet.example", "x-forwarded-for": "198.51.100.12" }))).status).toBe(200);
  });
});
