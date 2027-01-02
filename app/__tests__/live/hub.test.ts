import { describe, expect, it } from "vitest";
import { PriceHub } from "@/lib/live/hub";
import { STALE_MS } from "@/lib/live/protocol";

const mk = () => { let t = 1_000_000; const hub = new PriceHub({ now: () => t }); const adv = (ms: number) => { t += ms; }; return { hub, adv, now: () => t }; };
const client = (hub: PriceHub) => { const frames: any[] = []; const c = hub.addClient((f) => { frames.push(JSON.parse(f)); return true; }); return { c, frames }; };

describe("PriceHub", () => {
  it("publishes only keys that moved, one frame per client, and only to those who asked", () => {
    const { hub } = mk(); hub.setOrder("BTC", ["a"]); hub.setOrder("ETH", ["a"]);
    const x = client(hub), y = client(hub);
    hub.setSubscription(x.c, ["BTC", "ETH"]); hub.setSubscription(y.c, ["ETH"]);
    x.frames.length = 0; y.frames.length = 0;
    hub.update("BTC", "a", 100); hub.update("ETH", "a", 5); hub.flush();
    expect(x.frames).toHaveLength(1); expect(x.frames[0].d.map((r: any[]) => r[0])).toEqual(["BTC", "ETH"]);
    expect(y.frames[0].d.map((r: any[]) => r[0])).toEqual(["ETH"]);
    hub.flush(); expect(x.frames).toHaveLength(1); // nothing moved
    hub.update("BTC", "a", 100); hub.flush(); expect(x.frames).toHaveLength(1); // same price is not a change
    hub.update("BTC", "a", 101); hub.flush(); expect(x.frames).toHaveLength(2);
  });
  it("a new subscriber gets the current price at once, with its true age", () => {
    const { hub, adv } = mk(); hub.setOrder("BTC", ["a"]); hub.update("BTC", "a", 100); adv(700);
    const x = client(hub); hub.setSubscription(x.c, ["BTC"]);
    const px = x.frames.find((f) => f.t === "px");
    expect(px.d[0][1]).toBe(100); expect(px.d[0][2]).toBe(700);
  });
  it("fails over to the next source when the best one is not heard for STALE_MS, and back when it returns", () => {
    const { hub, adv } = mk(); hub.setOrder("BTC", ["a", "b"]); const x = client(hub); hub.setSubscription(x.c, ["BTC"]);
    hub.update("BTC", "a", 100); hub.update("BTC", "b", 99.9); hub.flush();
    expect(hub.current("BTC")).toMatchObject({ src: "a", price: 100 });
    adv(STALE_MS + 1); hub.update("BTC", "b", 99.8); hub.flush();
    expect(hub.current("BTC")).toMatchObject({ src: "b", price: 99.8 });
    expect(x.frames.at(-1).d[0][3]).toBe("b");
    hub.update("BTC", "a", 100.1); hub.flush();
    expect(hub.current("BTC")).toMatchObject({ src: "a" });
  });
  it("a calm market stays alive on pings; silence does not", () => {
    const { hub, adv } = mk(); hub.setOrder("SOL", ["a"]); hub.update("SOL", "a", 60);
    adv(1000); hub.aliveSource("a"); adv(1000);
    expect(hub.current("SOL")?.price).toBe(60); expect(hub.aliveAge("SOL")).toBe(1000);
    adv(STALE_MS); expect(hub.current("SOL")).toBeNull(); expect(hub.aliveAge("SOL")).toBe(-1);
  });
  it("a source that reconnected (price cleared) and answers pings does not make the key look alive: no heartbeat without a price", () => {
    const { hub, adv } = mk(); hub.setOrder("ETH", ["a"]); hub.update("ETH", "a", 3000); hub.reset("a"); adv(100); hub.aliveSource("a");
    expect(hub.aliveAge("ETH")).toBe(-1); hub.update("ETH", "a", 3001); expect(hub.aliveAge("ETH")).toBe(0);
  });
  it("a trade delivered more than STALE_MS late does not count as alive (a lagging stream)", () => {
    const { hub, now } = mk(); hub.setOrder("BTC", ["a"]);
    hub.update("BTC", "a", 100, now() - STALE_MS - 500);
    expect(hub.current("BTC")).toBeNull();
    hub.alive("BTC", "a", now() - STALE_MS - 500); expect(hub.current("BTC")).toBeNull();
  });
  it("a dropped source is reset: its old price is not published again by a later ping, only a new price is", () => {
    const { hub, adv } = mk(); hub.setOrder("BTC", ["a"]); const x = client(hub); hub.setSubscription(x.c, ["BTC"]);
    hub.update("BTC", "a", 100); hub.flush(); const n = x.frames.length;
    hub.reset("a"); adv(100); hub.aliveSource("a"); hub.flush();
    expect(hub.current("BTC")).toBeNull(); expect(x.frames.length).toBe(n);
    hub.update("BTC", "a", 100); hub.flush(); // the same number again, but it is new: published
    expect(x.frames.length).toBe(n + 1);
  });
  it("refuses keys without a source and caps keys per client", () => {
    const h = new PriceHub({ maxKeysPerClient: 2 }); for (const k of ["A", "B", "C"]) h.setOrder(k, ["s"]);
    const x = client(h); h.setSubscription(x.c, ["A", "B", "C", "ZZ"]);
    expect(x.c.keys.size).toBe(2); expect(x.frames.some((f) => f.t === "err")).toBe(true);
  });
  it("heartbeats carry each key's alive age; a client with no keys gets none", () => {
    const { hub, adv } = mk(); hub.setOrder("BTC", ["a"]); hub.update("BTC", "a", 1); const x = client(hub), y = client(hub);
    hub.setSubscription(x.c, ["BTC"]); x.frames.length = 0; adv(400); hub.heartbeat();
    expect(x.frames[0]).toEqual({ t: "hb", d: { BTC: 400 } }); expect(y.frames.filter((f) => f.t === "hb")).toHaveLength(0);
  });
  it("a slow client is skipped, not queued", () => {
    const { hub } = mk(); hub.setOrder("BTC", ["a"]); let ok = true; const c = hub.addClient(() => ok); hub.setSubscription(c, ["BTC"]);
    ok = false; hub.update("BTC", "a", 5); hub.flush(); expect(hub.stats.dropped).toBeGreaterThan(0);
  });
});
