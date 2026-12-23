// @vitest-environment node
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { NextRequest } from "next/server";
import { cleanReport, fingerprint, makeBrowserLimiter, scrubClientText, scrubPage, toReport } from "@/lib/obs/client-error";
import { discordLimitOk, errorWebhook, logLimitOk, resetErrorLimits, webhookBody } from "@/app/api/lean/client-error/core";
import { POST } from "@/app/api/lean/client-error/route";

const HOOK = "https://discord.com/api/webhooks/123456789/abc-DEF_ghi";
const ADDR = "2m4oenaj1LGcVt8EbL3TgvpEZAdr9m9YeDxfnm35GHWR";
const SIG = "5VERv8NMvzbJMEkV8xnrLkEaWRtSz9CosKDYjCJjBRnbJLgp8uirBgmQpjKhoR4tjF3ZpRzrFmBV6UjKdiSZkQUW";
const req = (body: unknown, headers: Record<string, string> = { origin: "https://devnet.example", host: "devnet.example", "x-forwarded-for": "203.0.113.5" }) =>
  new NextRequest("https://devnet.example/api/lean/client-error", { method: "POST", headers: { "content-type": "application/json", ...headers }, body: typeof body === "string" ? body : JSON.stringify(body) });
const rep = (o: Record<string, unknown> = {}) => ({ kind: "error", message: "Cannot read properties of undefined (reading 'x')", stack: "TypeError: boom\n    at f (https://devnet.example/_next/static/a.js:1:2)", page: "/trade/abc", ...o });

describe("scrubbing: no personal data leaves", () => {
  it("removes addresses, signatures, e-mails, query strings and url credentials", () => {
    const t = scrubClientText(`failed for ${ADDR} sig ${SIG} mail me@example.com at https://user:pw@rpc.example/v1/path?api-key=SECRET123&x=1#frag and 0x${"ab".repeat(20)}`, 1000);
    for (const bad of [ADDR, SIG, "me@example.com", "SECRET123", "pw@", "frag", "ab".repeat(20)]) expect(t).not.toContain(bad);
    expect(t).toContain("[redacted]"); expect(t).toContain("[email]");
  });
  it("bypasses: a control / zero-width character inside a token, base64 with + and /, JWT, IPs, key=value secrets, non-http urls, relative query", () => {
    const b64 = "Qm9vbS9zaWduYXR1cmUrZGF0YTEyMzQ1Njc4OTBBQkNERUZHSElK+/Zm9v";
    const jwt = "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dBjftJeZ4CVPmB92K27uhbUJU1p1r";
    const cases: Array<[string, string]> = [
      [`bad ${ADDR.slice(0, 20)}\u0001${ADDR.slice(20)}`, ADDR],
      [`bad ${ADDR.slice(0, 20)}\u200b${ADDR.slice(20)}`, ADDR],
      [`sig ${b64}`, b64],
      [`jwt ${jwt}`, jwt],
      ["from 203.0.113.77 and 2001:db8:85a3:0:0:8a2e:370:7334", "203.0.113.77"],
      ["session=abc123secret and Authorization: Bearer tok_live_999", "abc123secret"],
      ["Authorization: Bearer tok_live_999", "tok_live_999"],
      ["connect wss://rpc.example/ws?token=SECRETWS", "SECRETWS"],
      ["fetch /rpc?api-key=SECRETREL&x=1 failed", "SECRETREL"],
      ['{"privateKey":"abc123def456"}', "abc123def456"],
      ['{"privateKey":[12,34,56,78,90,12,34,56,78,90,12,34,56,78,90,12,34,56]}', "56,78,90"],
      ["secretKey [12,34,56,78,90,12,34,56,78,90,12,34,56,78,90,12,34,56,78]", "34,56,78"],
      ["seed phrase: witch collapse practice feed shame open despair creek road again ice least", "creek road"],
      ['mnemonic="abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about"', "abandon abandon abandon"],
      ["https%3A%2F%2Fevil.example%2Fx%3Ftoken%3Dpct123tok", "pct123tok"],
      ["/rpc%3Fapi-key%3DPCTKEY99xyz failed", "PCTKEY99xyz"],
      [`bad ${ADDR.slice(0, 20)}\u2066${ADDR.slice(20)}`, ADDR],
      [`bad ${ADDR.slice(0, 20)}\u{E0041}${ADDR.slice(20)}`, ADDR],
      [`bad ${ADDR.slice(0, 20)}\ufe0f${ADDR.slice(20)}`, ADDR],
      [`bad ${ADDR.slice(0, 20)}%E2%80%8B${ADDR.slice(20)}`, ADDR],
      ["Authorization: Basic dXNlcjpwYXNzd29yZA", "dXNlcjpwYXNzd29yZA"],
      ["peer fe80::1 and ::1 and 2001:db8::8a2e:370:7334", "fe80::1"],
    ];
    for (const [input, secret] of cases) expect(scrubClientText(input, 1000), input).not.toContain(secret);
    expect(scrubClientText("peer ::1 and 2001:db8::8a2e:370:7334 x", 300)).not.toMatch(/::1\b|db8/);
    expect(scrubClientText("at f (https://devnet.example/_next/static/chunks/app/trade/%5Bslab%5D/page-3f9a.js:10:5)", 300)).toContain("page-3f9a.js:10:5"); // line numbers are not an IPv6
    expect(scrubClientText("at https://devnet.example/_next/static/chunks/app/trade/page-3f9a.js:10:5", 300)).toContain("/_next/static/chunks/app/trade/page-3f9a.js"); // plain paths survive
  });
  it("the page is a path only: query, hash and an address in the path are gone", () => {
    expect(scrubPage(`/trader/${ADDR}?ref=me@example.com#x`)).toBe("/trader/:id");
    expect(scrubPage("/trader/vitalik.eth")).toBe("/trader/:id");
    expect(scrubPage("/markets?token=abc")).toBe("/markets");
    expect(scrubPage("/")).toBe("/");
    expect(scrubPage(42)).toBe("");
  });
  it("mentions and control characters are removed, long text is cut", () => {
    const r = cleanReport({ kind: "error", message: "hi @everyone \u0000\u0007 " + "x ".repeat(500), stack: "s\n".repeat(50), page: "/a\nb" })!;
    expect(r.message).not.toMatch(/@everyone|[\u0000-\u0008]/);
    expect(r.message.length).toBeLessThanOrEqual(300); expect(r.stack.split("\n").length).toBeLessThanOrEqual(6); expect(r.page).toBe("/:id");
  });
  it("noise is not reported: wallet prompt rejected, ResizeObserver, aborted fetch; unusable input is null", () => {
    for (const m of ["User rejected the request.", "ResizeObserver loop completed with undelivered notifications", "AbortError: The user aborted a request.", ""]) expect(cleanReport(rep({ message: m }))).toBeNull();
    expect(cleanReport(null)).toBeNull(); expect(cleanReport("x")).toBeNull();
    expect(cleanReport(rep({ kind: "weird" }))!.kind).toBe("error");
  });
  it("toReport takes an Error, a string or garbage", () => {
    expect(toReport(new Error("boom"), "rejection", "/p")).toMatchObject({ kind: "rejection", message: "boom", page: "/p" });
    expect(toReport("plain", "error", "/p")).toMatchObject({ message: "plain" });
    expect(toReport(undefined, "error", "/p")).toMatchObject({ message: "unknown error" });
  });
});

describe("limits", () => {
  beforeEach(() => resetErrorLimits());
  it("browser: the same error once, 5 distinct per page load", () => {
    const ok = makeBrowserLimiter(), mk = (m: string) => cleanReport(rep({ message: m }))!;
    expect(ok(mk("a"))).toBe(true); expect(ok(mk("a"))).toBe(false);
    for (const m of ["b", "c", "d", "e"]) expect(ok(mk(m))).toBe(true);
    expect(ok(mk("f"))).toBe(false);
  });
  it("a boundary report and the window error for the same error count once", () => {
    const ok = makeBrowserLimiter();
    expect(ok(cleanReport(rep({ kind: "error" }))!)).toBe(true); expect(ok(cleanReport(rep({ kind: "boundary" }))!)).toBe(false);
  });
  it("fingerprint ignores digits (ids, counters, line numbers)", () => {
    expect(fingerprint(cleanReport(rep({ message: "slot 123 failed" }))!)).toBe(fingerprint(cleanReport(rep({ message: "slot 9 failed" }))!));
  });
  it("server: 20 per caller per hour, then again after the window; 600 overall", () => {
    const t = 1_000_000;
    for (let i = 0; i < 20; i++) expect(logLimitOk("1.2.3.4", t + i)).toBe(true);
    expect(logLimitOk("1.2.3.4", t + 30)).toBe(false);
    expect(logLimitOk("5.6.7.8", t + 30)).toBe(true);
    expect(logLimitOk("1.2.3.4", t + 3_700_000)).toBe(true);
    resetErrorLimits();
    for (let i = 0; i < 600; i++) expect(logLimitOk(null, t + i)).toBe(true);
    expect(logLimitOk(null, t + 700)).toBe(false);
  });
  it("discord: same error once per 10 min, 20 per hour overall", () => {
    const t = 5_000_000, r = cleanReport(rep())!;
    expect(discordLimitOk(r, t)).toBe(true); expect(discordLimitOk(r, t + 1000)).toBe(false); expect(discordLimitOk(r, t + 601_000)).toBe(true);
    resetErrorLimits();
    for (let i = 0; i < 20; i++) expect(discordLimitOk(cleanReport(rep({ message: `m${"a".repeat(i + 1)}` }))!, t + i)).toBe(true);
    expect(discordLimitOk(cleanReport(rep({ message: "another one" }))!, t + 100)).toBe(false);
  });
  it("webhook message allows no mentions, keeps message and stack in one closed code block, fits Discord, and only a https discord url counts", () => {
    const b = webhookBody(cleanReport(rep({ message: "[click](https://evil.example) `x`", stack: "x\n".repeat(5) + "`" }))!, "abcdef1234567");
    expect(b.allowed_mentions).toEqual({ parse: [] }); expect(b.content.length).toBeLessThanOrEqual(1900); expect(b.content).toContain("build abcdef12");
    expect(b.content.match(/```/g)!.length).toBe(2); expect(b.content.endsWith("```")).toBe(true);
    expect(b.content.indexOf("[click]")).toBeGreaterThan(b.content.indexOf("```"));
    const big = webhookBody({ kind: "error", message: "m".repeat(300), stack: "s".repeat(700), page: "/x" }, "r".repeat(40));
    expect(big.content.length).toBeLessThanOrEqual(1900); expect(big.content.endsWith("```")).toBe(true);
    expect(errorWebhook({ LEAN_ERROR_WEBHOOK: HOOK } as unknown as NodeJS.ProcessEnv)).toBe(HOOK);
    for (const v of [undefined, "", "http://discord.com/api/webhooks/1/a", "https://evil.example/api/webhooks/1/a"]) expect(errorWebhook({ LEAN_ERROR_WEBHOOK: v } as unknown as NodeJS.ProcessEnv)).toBeNull();
  });
});

describe("POST /api/lean/client-error", () => {
  let log: ReturnType<typeof vi.spyOn>, fetchSpy: ReturnType<typeof vi.fn>;
  const OLD = { ...process.env };
  beforeEach(() => { resetErrorLimits(); log = vi.spyOn(console, "error").mockImplementation(() => {}); fetchSpy = vi.fn(async () => new Response(null, { status: 204 })); vi.stubGlobal("fetch", fetchSpy); });
  afterEach(() => { vi.unstubAllGlobals(); log.mockRestore(); process.env = { ...OLD }; });

  it("is off (404, no log, no webhook call) unless LEAN_ERROR_FALLBACK=1", async () => {
    delete process.env.LEAN_ERROR_FALLBACK; process.env.LEAN_ERROR_WEBHOOK = HOOK;
    expect((await POST(req(rep()))).status).toBe(404);
    expect(log).not.toHaveBeenCalled(); expect(fetchSpy).not.toHaveBeenCalled();
  });
  it("on: logs one scrubbed line (no address, no ip) and posts once to the webhook; the repeat only logs", async () => {
    process.env.LEAN_ERROR_FALLBACK = "1"; process.env.LEAN_ERROR_WEBHOOK = HOOK;
    const body = rep({ message: `bad ${ADDR} ${SIG}`, page: `/trader/${ADDR}?x=1`, release: "abcdef123456" });
    expect((await POST(req(body))).status).toBe(204);
    expect(await (await POST(req(body))).status).toBe(204);
    const lines = log.mock.calls.map((c) => c.join(" ")).filter((l) => l.includes("[lean-client-error]"));
    expect(lines.length).toBe(2);
    for (const l of lines) { expect(l).not.toContain(ADDR); expect(l).not.toContain(SIG); expect(l).not.toContain("203.0.113.5"); }
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    const sent = JSON.parse(String((fetchSpy.mock.calls[0] as unknown[][])[1] && ((fetchSpy.mock.calls[0] as [string, { body: string }])[1].body)));
    expect(sent.content).not.toContain(ADDR); expect(sent.allowed_mentions).toEqual({ parse: [] });
  });
  it("without a webhook it only logs", async () => {
    process.env.LEAN_ERROR_FALLBACK = "1"; delete process.env.LEAN_ERROR_WEBHOOK;
    expect((await POST(req(rep()))).status).toBe(204);
    expect(log).toHaveBeenCalled(); expect(fetchSpy).not.toHaveBeenCalled();
  });
  it("no origin and no referer is refused (403); a webhook that is down does not fail the request; the release field is scrubbed", async () => {
    process.env.LEAN_ERROR_FALLBACK = "1"; process.env.LEAN_ERROR_WEBHOOK = HOOK;
    expect((await POST(req(rep(), { host: "devnet.example", "x-forwarded-for": "203.0.113.5" }))).status).toBe(403);
    expect((await POST(req(rep(), { origin: "null", host: "devnet.example" }))).status).toBe(403);
    fetchSpy.mockImplementation(async () => { throw new Error("down"); });
    expect((await POST(req(rep({ release: `${ADDR}me@example.com` })))).status).toBe(204);
    const lines = log.mock.calls.map((c) => c.join(" ")).filter((l) => l.includes("[lean-client-error]"));
    expect(lines.some((l) => l.includes("webhook unreachable"))).toBe(true);
    for (const l of lines) { expect(l).not.toContain(ADDR); expect(l).not.toContain("me@example.com"); }
  });
  it("refuses another origin (403), a body over 4 KB (413), bad JSON (400); noise is accepted and dropped; the 21st from one caller is 429", async () => {
    process.env.LEAN_ERROR_FALLBACK = "1";
    expect((await POST(req(rep(), { origin: "https://evil.example", host: "devnet.example" }))).status).toBe(403);
    expect((await POST(req(rep({ stack: "y".repeat(5000) })))).status).toBe(413);
    expect((await POST(req("{nope"))).status).toBe(400);
    log.mockClear();
    expect((await POST(req(rep({ message: "User rejected the request." })))).status).toBe(204);
    expect(log).not.toHaveBeenCalled();
    resetErrorLimits();
    for (let i = 0; i < 20; i++) expect((await POST(req(rep()))).status).toBe(204);
    expect((await POST(req(rep()))).status).toBe(429);
  });
});
