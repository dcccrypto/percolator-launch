// @vitest-environment happy-dom
// Rows for the faults the review of see-errors-1225 found: each was red before its fix.
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { cleanEvent, cleanPath, cleanText } from "@/lib/obs/report/sanitize";

/** a repeatable stream of bytes */
const bytes = (n: number, seed: number) => { let x = seed * 2654435761 >>> 0; return Buffer.from(Array.from({ length: n }, () => { x ^= x << 13; x >>>= 0; x ^= x >>> 17; x ^= x << 5; x >>>= 0; return x & 255; })); };
/** does any run of 16 characters of the secret survive */
const leaks = (out: string, secret: string) => { for (let i = 0; i + 16 <= secret.length; i++) if (out.includes(secret.slice(i, i + 16))) return true; return false; };

describe("bytes and provider keys do not get through", () => {
  it("base64 of a transaction, of a signature, of 32 bytes", () => {
    for (let s = 1; s <= 200; s++) for (const n of [32, 64, 700]) {
      const b64 = bytes(n, s).toString("base64");
      expect(leaks(cleanText(`send failed: ${b64} end`, 300), b64), `${n} bytes, seed ${s}`).toBe(false);
    }
  });
  it("lists of bytes however they are written, also when cut short", () => {
    const list = Array.from(bytes(1200, 7));
    for (const t of [`bytes [${list.join(",")}]`, `{"secretKey":{${list.slice(0, 64).map((v, i) => `"${i}":${v}`).join(",")}}}`, `<Buffer ${list.slice(0, 40).map((v) => v.toString(16).padStart(2, "0")).join(" ")}>`, list.slice(0, 32).join(", ")]) {
      const out = cleanText(t, 300);
      expect(out, t.slice(0, 40)).toContain("[redacted]");
      expect(out).not.toContain(list.slice(8, 14).join(","));
      expect(out).not.toContain(list.slice(8, 14).map((v) => v.toString(16).padStart(2, "0")).join(" "));
    }
  });
  it("an RPC provider's key in the path, and a uuid", () => {
    const uuid = "1b4e28ba-2fa1-11d2-883f-0016d3cca427", key = "Zk0-9aQvLm3Tn8xRb2cPd7sWfHg5JyUe";
    for (const t of [`https://x.rpcpool.com/${uuid}`, `https://solana-devnet.g.alchemy.com/v2/${key}`, `GET x.quiknode.pro/${key}/ failed`, `token ${uuid} refused`]) {
      const out = cleanText(t, 300);
      expect(out).not.toContain(uuid); expect(out).not.toContain(key);
    }
    expect(cleanPath(`solana-devnet.g.alchemy.com/v2/${key}`)).not.toContain(key.slice(0, 8));
  });
  it("the pages and routes we want to read stay readable", () => {
    const addr = "2m4oenaj1LGcVt8EbL3TgvpEZAdr9m9YeDxfnm35GHWR";
    expect(cleanPath(`/trade/${addr}`)).toBe("/trade/2m4o…GHWR");
    expect(cleanText(`GET /api/lean/candles/${addr} answered 500`, 300)).toBe("GET /api/lean/candles/2m4o…GHWR answered 500");
    expect(cleanText("The market moved past your limit of 1,234.56 USDC (1, 2, 3)", 300)).toBe("The market moved past your limit of 1,234.56 USDC (1, 2, 3)");
  });
  it("a report that waited two days keeps its own time", () => {
    const now = 1_800_000_000_000;
    expect(cleanEvent({ msg: "x", t: now - 30 * 3_600_000 }, now)!.t).toBe(now - 30 * 3_600_000);
  });
});

describe("kept reports are not lost on the way", () => {
  let posts: string[], answer: () => Promise<Response>;
  beforeEach(() => {
    vi.resetModules(); vi.useFakeTimers();
    delete (window as any).__percObs; localStorage.clear(); sessionStorage.clear(); document.body.innerHTML = "";
    vi.stubEnv("NEXT_PUBLIC_LEAN_ERROR_FALLBACK", "1"); vi.stubEnv("NEXT_PUBLIC_OBS_BEACON_URL", "https://inbox.example/report");
    posts = []; answer = async () => new Response(null, { status: 204 });
    vi.stubGlobal("fetch", vi.fn(async (_i: unknown, init: RequestInit = {}) => { posts.push(String(init.body)); return answer(); }));
  });
  afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); vi.unstubAllEnvs(); });
  const start = async () => { const m = await import("@/lib/obs/report/client"); m.installReporter(); return m; };
  const held = () => localStorage.getItem("obs.queue") ?? "";

  it("while a send has not been answered, the report is still written down", async () => {
    const m = await start();
    answer = () => new Promise<Response>(() => {});
    m.noteError(new Error("sent into silence"));
    await vi.advanceTimersByTimeAsync(2_000);
    expect(posts).toHaveLength(1);
    expect(held()).toContain("sent into silence");
  });
  it("leaving the page with both addresses gone keeps what was not sent", async () => {
    const m = await start();
    answer = async () => { throw new TypeError("offline"); };
    const beacon = vi.fn(() => true);
    Object.defineProperty(navigator, "sendBeacon", { value: beacon, configurable: true });
    m.noteError(new Error("first one"));
    await vi.advanceTimersByTimeAsync(2_000);
    m.noteError(new Error("second one"));
    window.dispatchEvent(new Event("pagehide"));
    expect(held()).toContain("first one");
    expect(held()).toContain("second one");
    expect(beacon).not.toHaveBeenCalled();
  });
  it("a class built on WebSocket keeps its own methods", async () => {
    class Fake extends EventTarget { constructor(public url: string) { super(); } close() {} }
    vi.stubGlobal("WebSocket", Fake);
    await start();
    class Mine extends (window.WebSocket as unknown as typeof Fake) { hello() { return "hi"; } }
    expect(new Mine("wss://x.example").hello()).toBe("hi");
  });
});
