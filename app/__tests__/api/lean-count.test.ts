/** POST /api/lean/count: a step of a visitor's way becomes one "info" line where our route failures go, with nothing of the request in it. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { POST } from "@/app/api/lean/count/route";
import { resetServerObs } from "@/lib/obs/report/server";
import { STEPS } from "@/lib/obs/steps";

const HOST = "devnet.percolator.trade", SINK = "https://inbox.example";
let batches: Array<Record<string, any>> = [];
const post = (body: unknown, h: Record<string, string> = {}, host = HOST) =>
  POST(new NextRequest(`https://${host}/api/lean/count`, { method: "POST", headers: { host, origin: `https://${host}`, "content-type": "application/json", ...h }, body: typeof body === "string" ? body : JSON.stringify(body) }));
const flush = () => vi.advanceTimersByTimeAsync(6_000);
const lines = () => batches.flatMap((b) => b.events as Array<Record<string, any>>).map((e) => `${e.msg} x${e.n ?? 1}`);

beforeEach(() => {
  batches = []; resetServerObs(); vi.useFakeTimers();
  vi.stubEnv("LEAN_ERROR_FALLBACK", "1"); vi.stubEnv("OBS_SINK_URL", SINK); vi.stubEnv("OBS_SINK_KEY", "k"); vi.stubEnv("LEAN_COUNT_HOSTS", "");
  vi.stubGlobal("fetch", vi.fn(async (_u: string, init: RequestInit) => { batches.push(JSON.parse(String(init.body))); return new Response(null, { status: 204 }); }));
  vi.spyOn(console, "warn").mockImplementation(() => {});
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllEnvs(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

describe("POST /api/lean/count", () => {
  it("every step is taken, counted together, as an info line of the server", async () => {
    for (const step of STEPS) expect((await post({ step, ours: false })).status).toBe(204);
    await post({ step: "page", ours: false }); await post({ step: "page", ours: false });
    await flush();
    expect(lines()).toContain("step page x3");
    expect(lines().map((l) => l.split(" ")[1]).sort()).toEqual([...STEPS].sort());
    expect(batches.every((b) => b.src === "server" && b.visit === "")).toBe(true);
    expect(batches[0]!.events.every((e: any) => e.level === "info" && e.req.path === "/api/lean/count")).toBe(true);
  });
  it("nothing of the request is kept: no address, no cookie, no visit id, no extra field", async () => {
    await post({ step: "page", ours: false, who: "me@x.io" }, { "x-forwarded-for": "203.0.113.9", "x-real-ip": "203.0.113.9", cookie: "session=abc123", "x-visit": "0123456789abcdef", "user-agent": "Mozilla/5.0 secretAgent", referer: `https://${HOST}/trade/secretpage` });
    await flush();
    expect(batches).toHaveLength(1);
    expect(Object.keys(batches[0]!.events[0]).sort()).toEqual(["kind", "level", "msg", "req", "t"]);
    expect(JSON.stringify(batches)).not.toMatch(/203\.0\.113|abc123|0123456789abcdef|me@x\.io|secretAgent|secretpage/);
  });
  it("ours: said by the sender, or asked on a name that is not public", async () => {
    await post({ step: "page", ours: true });
    await post({ step: "page", ours: false }, {}, "percolator-test-build.vercel.app");
    await post({ step: "page", ours: "yes" }); // not the flag: a stranger on the public name
    await flush();
    expect(lines().sort()).toEqual(["step page ours x2", "step page x1"]);
  });
  it("LEAN_COUNT_HOSTS names the public ones", async () => {
    vi.stubEnv("LEAN_COUNT_HOSTS", "a.example, b.example");
    await post({ step: "page" }, {}, "b.example"); await post({ step: "page" });
    await flush();
    expect(lines().sort()).toEqual(["step page ours x1", "step page x1"]);
  });
  it("refuses what is no step, another site, a big body and junk; off means 404", async () => {
    expect((await post({ step: "password" })).status).toBe(400);
    expect((await post("not json")).status).toBe(400);
    expect((await post("null")).status).toBe(400);
    expect((await post({ step: "page", pad: "x".repeat(200) })).status).toBe(413);
    expect((await post({ step: "page" }, { origin: "https://evil.example" })).status).toBe(403);
    vi.stubEnv("LEAN_ERROR_FALLBACK", "");
    expect((await post({ step: "page" })).status).toBe(404);
    await flush();
    expect(batches).toEqual([]);
  });
});
