// @vitest-environment node
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { NextRequest } from "next/server";
import { flushServer, noteServer, observed, resetServerObs, sinkConfig } from "@/lib/obs/report/server";
import { POST } from "@/app/api/lean/client-error/route";
import { resetErrorLimits } from "@/app/api/lean/client-error/core";
import { beaconConnectSrc } from "@/lib/obs/report/csp";

const batch = { v: 1, visit: "0123456789abcdef", build: "b1", browser: "chrome-desktop", events: [{ kind: "shown", level: "error", msg: "The network is busy.", page: "/markets" }] };
const req = (body: unknown) => new NextRequest("https://devnet.example/api/lean/client-error", { method: "POST", headers: { origin: "https://devnet.example", host: "devnet.example", "content-type": "application/json", "x-forwarded-for": "203.0.113.5" }, body: JSON.stringify(body) });

describe("what our routes refuse, and the report route", () => {
  let sent: Array<{ url: string; body: any; headers: any }>, sinkStatus: number, lines: string[];
  beforeEach(() => {
    resetServerObs(); resetErrorLimits(); sent = []; sinkStatus = 204; lines = [];
    vi.stubEnv("LEAN_ERROR_FALLBACK", "1"); vi.stubEnv("OBS_SINK_URL", "https://inbox.example/"); vi.stubEnv("OBS_SINK_KEY", "k-123");
    vi.stubGlobal("fetch", vi.fn(async (url: string, init: any) => { sent.push({ url, body: JSON.parse(init.body), headers: init.headers }); return new Response(null, { status: sinkStatus }); }));
    for (const f of ["warn", "error"] as const) vi.spyOn(console, f).mockImplementation((...a) => void lines.push(a.join(" ")));
  });
  afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs(); vi.restoreAllMocks(); });

  it("the same refusal is counted and sent once, with the limit that refused it and no address", async () => {
    for (let i = 0; i < 7; i++) noteServer({ route: "/api/rpc", status: 429, msg: "refused: too many requests from one address", limit: "rpc-600-a-minute" });
    await flushServer();
    expect(sent).toHaveLength(1);
    expect(sent[0]!.url).toBe("https://inbox.example/server");
    expect(sent[0]!.headers["x-obs-key"]).toBe("k-123");
    expect(sent[0]!.body.events[0]).toMatchObject({ kind: "server", level: "error", n: 7, limit: "rpc-600-a-minute", req: { path: "/api/rpc", status: 429 } });
    expect(lines.filter((l) => l.startsWith("[obs]"))).toHaveLength(1);
  });
  it("a batch from the browser is scrubbed and stored; 502 when the store does not take it, so the browser uses its second address", async () => {
    expect((await POST(req(batch))).status).toBe(204);
    expect(sent[0]!.body).toMatchObject({ src: "browser", visit: batch.visit });
    expect(JSON.stringify([sent, lines])).not.toContain("203.0.113.5");
    sinkStatus = 500;
    expect((await POST(req(batch))).status).toBe(502);
    expect((await POST(req({ v: 1, events: [] }))).status).toBe(400);
    expect((await POST(req({ ...batch, pad: "x".repeat(20_000) }))).status).toBe(413);
  });
  it("a sender cannot pose as one of our routes", async () => {
    await POST(req({ ...batch, src: "server" }));
    expect(sent[0]!.body.src).toBe("browser");
  });
  it("observed: a 4xx answer is recorded with its own reason and the visit; a good one is not", async () => {
    const h = observed("/api/lean/x", async (_r: { headers: Headers }) => Response.json({ error: "The faucet is empty right now" }, { status: 503 }));
    await h({ headers: new Headers({ "x-visit": "0123456789abcdef" }) });
    await observed("/api/lean/y", async () => Response.json({ ok: 1 }))();
    await flushServer();
    expect(sent[0]!.body.events).toHaveLength(1);
    expect(sent[0]!.body.events[0]).toMatchObject({ msg: "The faucet is empty right now", visit: "0123456789abcdef", req: { path: "/api/lean/x", status: 503 } });
  });
  it("off: nothing is noted", async () => {
    vi.stubEnv("LEAN_ERROR_FALLBACK", "");
    noteServer({ route: "/x", msg: "y", status: 500 }); await flushServer();
    expect(sent).toEqual([]); expect(lines).toEqual([]);
  });
  it("the sink and the beacon address must be https, or this machine", () => {
    expect(sinkConfig({ OBS_SINK_URL: "http://evil.example", OBS_SINK_KEY: "k" } as never)).toBeNull();
    expect(sinkConfig({ OBS_SINK_URL: "http://127.0.0.1:8799", OBS_SINK_KEY: "k" } as never)).not.toBeNull();
    expect(beaconConnectSrc("https://inbox.example/report")).toBe("https://inbox.example ");
    expect(beaconConnectSrc("http://evil.example/report")).toBe("");
    expect(beaconConnectSrc("https://a.example;script-src *")).toBe("");
  });
});

describe("error reports are counted apart from a visitor's other calls", () => {
  afterEach(() => { vi.unstubAllEnvs(); vi.restoreAllMocks(); });
  it("a page that sends reports without end is refused them, and can still load", async () => {
    vi.resetModules();
    vi.stubEnv("UPSTASH_REDIS_REST_URL", ""); vi.stubEnv("UPSTASH_REDIS_REST_TOKEN", "");
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const { middleware } = await import("@/middleware");
    const call = (path: string) => middleware(new NextRequest(`http://localhost${path}`, { method: "POST", headers: { "x-forwarded-for": "9.9.9.9" } }));
    for (let i = 0; i < 120; i++) expect((await call("/api/lean/client-error")).status).toBe(200);
    const over = await call("/api/lean/client-error");
    expect(over.status).toBe(429);
    expect(over.headers.get("retry-after")).toMatch(/^\d+$/);
    expect((await call("/api/lean/tokens")).headers.get("x-ratelimit-remaining")).toBe("119");
  });
});

describe("a burst of failures is counted whole", () => {
  it("a hundred visits refused at once are a hundred in the store", async () => {
    vi.stubEnv("LEAN_ERROR_FALLBACK", "1"); vi.stubEnv("OBS_SINK_URL", "http://127.0.0.1:8799"); vi.stubEnv("OBS_SINK_KEY", "k");
    const got: string[] = [];
    vi.stubGlobal("fetch", vi.fn(async (_u: unknown, init: RequestInit) => { for (const e of JSON.parse(String(init.body)).events) got.push(e.visit); return new Response(null, { status: 204 }); }));
    vi.spyOn(console, "warn").mockImplementation(() => {});
    resetServerObs();
    for (let i = 0; i < 100; i++) noteServer({ route: "/api/rpc", status: 429, msg: "refused", visit: i.toString(16).padStart(16, "0") });
    await flushServer();
    expect(new Set(got).size).toBe(100);
    vi.unstubAllGlobals(); vi.unstubAllEnvs(); vi.restoreAllMocks(); resetServerObs();
  });
});
