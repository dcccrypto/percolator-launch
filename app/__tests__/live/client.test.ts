import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { LiveClient, OFF_STATE, STABLE_MS } from "@/lib/live/client";
import { STALE_MS } from "@/lib/live/protocol";

class FakeWS {
  static all: FakeWS[] = []; static OPEN = 1;
  readyState = 0; sent: any[] = []; onopen: any; onmessage: any; onclose: any; onerror: any;
  constructor(public url: string) { FakeWS.all.push(this); }
  send(s: string) { this.sent.push(JSON.parse(s)); }
  close() { this.readyState = 3; }
  open() { this.readyState = 1; this.onopen?.(); }
  push(m: object) { this.onmessage?.({ data: JSON.stringify(m) }); }
  drop() { this.readyState = 3; this.onclose?.(); }
}
let hidden = false;
const make = (url = "wss://live.test") => new LiveClient({ url: () => url, WS: FakeWS as any, hidden: () => hidden, uiMs: () => 100, random: () => 0.5 });
const last = () => FakeWS.all[FakeWS.all.length - 1]!;
const hello = (ws: FakeWS) => ws.push({ t: "hello", now: 1, v: 1 });

beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(1_000_000); FakeWS.all = []; hidden = false; });
afterEach(() => vi.useRealTimers());

describe("LiveClient", () => {
  it("is off with no stream configured: nothing is opened, the page keeps the chain's price", () => {
    const c = make(""); c.subscribe("BTC", () => {});
    expect(FakeWS.all).toHaveLength(0); expect(c.getSnapshot("BTC")).toBe(OFF_STATE);
  });
  it("one socket for any number of keys and listeners; the set is sent whole; the last unsubscribe closes it after a grace", () => {
    const c = make(); const a = c.subscribe("BTC", () => {}); c.subscribe("BTC", () => {}); const e = c.subscribe("ETH", () => {});
    expect(FakeWS.all).toHaveLength(1); last().open();
    expect(last().sent.at(-1)).toEqual({ t: "sub", k: ["BTC", "ETH"] });
    e(); expect(last().sent.at(-1)).toEqual({ t: "sub", k: ["BTC"] }); a();
  });
  it("is live on a fresh price and heartbeat, and the price moves with each frame", () => {
    const c = make(); const on = vi.fn(); c.subscribe("BTC", on); const ws = last(); ws.open(); hello(ws);
    expect(c.getSnapshot("BTC")).toBe(OFF_STATE); // nothing has arrived yet: the page shows the chain's price, silently
    ws.push({ t: "px", d: [["BTC", 100, 20, "coinbase"]] }); vi.advanceTimersByTime(150);
    expect(c.getSnapshot("BTC")).toEqual({ status: "live", price: 100, ageSec: null, src: "coinbase" });
    ws.push({ t: "px", d: [["BTC", 101, 5, "coinbase"]] }); vi.advanceTimersByTime(150);
    expect(c.getSnapshot("BTC").price).toBe(101); expect(on).toHaveBeenCalled();
  });
  it("turns grey within 2 s of silence (STALE_MS 1.2 s + the 100 ms check), shows the age, and the age counts up", () => {
    const c = make(); c.subscribe("BTC", () => {}); const ws = last(); ws.open();
    ws.push({ t: "px", d: [["BTC", 100, 0, "a"]] }); vi.advanceTimersByTime(300); // t = 0.3 s
    expect(c.getSnapshot("BTC").status).toBe("live");
    vi.advanceTimersByTime(800); expect(c.getSnapshot("BTC").status).toBe("live"); // t = 1.1 s
    vi.advanceTimersByTime(500); // t = 1.6 s: past STALE_MS, inside 2 s
    expect(c.getSnapshot("BTC")).toMatchObject({ status: "stale", price: 100, ageSec: 1 });
    vi.advanceTimersByTime(3_000); expect(c.getSnapshot("BTC").ageSec).toBe(4);
  });
  it("heartbeats keep a calm market live without any new price", () => {
    const c = make(); c.subscribe("SOL", () => {}); const ws = last(); ws.open();
    ws.push({ t: "px", d: [["SOL", 60, 0, "a"]] });
    for (let i = 0; i < 20; i++) { vi.advanceTimersByTime(500); ws.push({ t: "hb", d: { SOL: 300 } }); }
    expect(c.getSnapshot("SOL").status).toBe("live");
  });
  it("a server that reports its source silent (alive age over 2 s) turns the key grey, and a heartbeat alone does not bring the old price back as new", () => {
    const c = make(); c.subscribe("BTC", () => {}); const ws = last(); ws.open();
    ws.push({ t: "px", d: [["BTC", 100, 0, "a"]] }); vi.advanceTimersByTime(300);
    vi.advanceTimersByTime(2_500); ws.push({ t: "hb", d: { BTC: 2600 } }); vi.advanceTimersByTime(300);
    expect(c.getSnapshot("BTC").status).toBe("stale");
    ws.push({ t: "hb", d: { BTC: 100 } }); vi.advanceTimersByTime(300); // the source is back, but no price has come since it was lost
    expect(c.getSnapshot("BTC").status).toBe("stale");
    ws.push({ t: "px", d: [["BTC", 100, 50, "a"]] }); vi.advanceTimersByTime(300); // a price received after: live
    expect(c.getSnapshot("BTC").status).toBe("live");
  });
  it("a reconnect never shows the price from before as new: grey at once, live only on a price received after the reconnect", () => {
    const c = make(); c.subscribe("BTC", () => {}); const ws1 = last(); ws1.open();
    ws1.push({ t: "px", d: [["BTC", 100, 0, "a"]] }); vi.advanceTimersByTime(200);
    ws1.drop(); vi.advanceTimersByTime(150);
    expect(c.getSnapshot("BTC")).toMatchObject({ status: "stale", price: 100 });
    vi.advanceTimersByTime(1_000); const ws2 = last(); expect(ws2).not.toBe(ws1); ws2.open();
    expect(ws2.sent.at(-1)).toEqual({ t: "sub", k: ["BTC"] });
    ws2.push({ t: "hb", d: { BTC: 0 } }); vi.advanceTimersByTime(200);
    expect(c.getSnapshot("BTC").status).toBe("stale");
    ws2.push({ t: "px", d: [["BTC", 100.5, 3_000, "a"]] }); vi.advanceTimersByTime(200); // the server's own price is 3 s old: still not live
    expect(c.getSnapshot("BTC").status).toBe("stale");
    ws2.push({ t: "px", d: [["BTC", 100.6, 40, "a"]] }); vi.advanceTimersByTime(200);
    expect(c.getSnapshot("BTC")).toMatchObject({ status: "live", price: 100.6 });
  });
  it("reconnect backs off and never opens two sockets", () => {
    const c = make(); c.subscribe("BTC", () => {});
    for (let i = 0; i < 4; i++) { last().drop(); vi.advanceTimersByTime(12_000); }
    expect(FakeWS.all.length).toBe(5); expect(FakeWS.all.filter((w) => w.readyState === 0).length).toBe(1);
  });
  it("the wait before a new try goes back to short only after a socket that stayed open for STABLE_MS; one that opens and drops keeps it growing", () => {
    const c = make(); c.subscribe("BTC", () => {}); const waited = (openFor: number) => { const n = FakeWS.all.length; last().open(); vi.advanceTimersByTime(openFor); last().drop(); let ms = 0; while (FakeWS.all.length === n) { vi.advanceTimersByTime(100); ms += 100; } return ms; };
    expect([300, 300, 300, STABLE_MS - 1, 300].map(waited)).toEqual([500, 1_000, 2_000, 4_000, 8_000]);
    expect([STABLE_MS, 300].map(waited)).toEqual([500, 1_000]);
  });
  it("a hidden tab asks for nothing at once and closes after a minute; showing it resumes with a fresh price needed", () => {
    const c = make(); c.subscribe("BTC", () => {}); const ws = last(); ws.open();
    ws.push({ t: "px", d: [["BTC", 100, 0, "a"]] }); vi.advanceTimersByTime(200);
    hidden = true; c.visibility(); expect(ws.sent.at(-1)).toEqual({ t: "sub", k: [] });
    vi.advanceTimersByTime(61_000); expect(ws.readyState).toBe(3);
    hidden = false; c.visibility(); vi.advanceTimersByTime(100);
    const ws2 = last(); expect(ws2).not.toBe(ws); ws2.open(); expect(ws2.sent.at(-1)).toEqual({ t: "sub", k: ["BTC"] });
    expect(c.getSnapshot("BTC").status).toBe("stale");
  });
  it("after a long hide the tick runs again: a server that goes silent without a close still turns the price grey", () => {
    const c = make(); c.subscribe("BTC", () => {}); const ws = last(); ws.open(); ws.push({ t: "px", d: [["BTC", 100, 0, "a"]] }); vi.advanceTimersByTime(200);
    hidden = true; c.visibility(); vi.advanceTimersByTime(61_000);
    hidden = false; c.visibility(); vi.advanceTimersByTime(100); const ws2 = last(); ws2.open(); ws2.push({ t: "px", d: [["BTC", 101, 0, "a"]] }); vi.advanceTimersByTime(100);
    expect(c.getSnapshot("BTC").status).toBe("live");
    vi.advanceTimersByTime(STALE_MS + 300); // no frame, no close event
    expect(c.getSnapshot("BTC").status).toBe("stale");
  });
  it("hearing is throttled: ticks every 10 ms reach a listener at most every 100 ms", () => {
    const c = make(); const on = vi.fn(); c.subscribe("BTC", on); const ws = last(); ws.open();
    for (let i = 0; i < 100; i++) { ws.push({ t: "px", d: [["BTC", 100 + i, 0, "a"]] }); vi.advanceTimersByTime(10); }
    expect(on.mock.calls.length).toBeLessThanOrEqual(11); expect(c.getSnapshot("BTC").price).toBeGreaterThan(190);
  });
  it("frames for keys nobody asked about, and frames that do not parse, change nothing", () => {
    const c = make(); const on = vi.fn(); c.subscribe("BTC", on); const ws = last(); ws.open();
    ws.push({ t: "px", d: [["ETH", 5, 0, "a"]] }); ws.onmessage({ data: "garbage" }); vi.advanceTimersByTime(300);
    expect(on).not.toHaveBeenCalled(); expect(c.getSnapshot("ETH")).toBe(OFF_STATE);
  });
});
