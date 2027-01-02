/** Where an order's time goes: every step once, the server's steps from its own stamps. */
import { describe, expect, it } from "vitest";
import { OrderClock, serverSteps, timesText } from "@/lib/engine/addons/seat/timing";

it("the steps add up to the whole; a stage that is told twice counts once; after the end nothing changes", () => {
  let t = 1_000; const c = new OrderClock(() => t), at = (ms: number, m: Parameters<OrderClock["mark"]>[0], s?: unknown) => { t = 1_000 + ms; c.mark(m, s); };
  at(120, "read"); at(125, "sent"); at(430, "filling", { arrived: 9_000, checked: 9_002, priced: 9_290, signed: 9_300, sent: 9_301 }); at(500, "filling", { arrived: 1 }); at(700, "filled"); t = 1_712;
  const r = c.end()!; expect(r.total).toBe(712); expect(timesText(r)).toBe("read account 120, sign and send 5, servers 305, · check 2, · price 288, · second signature 10, · send 1, chain 270, screen 12");
  expect(r.steps.filter(([n]) => !n.startsWith("·")).reduce((s, [, ms]) => s + ms, 0)).toBe(r.total); expect(c.end()).toBeNull();
});
it("what a server says is not trusted to be numbers", () => { expect(serverSteps(null)).toEqual([]); expect(serverSteps({ arrived: "x", checked: NaN, priced: 5, sent: 3 })).toEqual([["send", 0]]); });

describe("an order that the wallet signs a payment for first", () => {
  it("counts from the press: what the page does before the wallet opens and after it has answered is in, the time the wallet stood open is not", () => {
    let t = 1_000; const c = new OrderClock(() => t);
    t += 900; c.asks(); t += 7_000; c.answered(); // somebody reads for seven seconds
    t += 1_200; c.mark("paid"); t += 10; c.mark("read"); t += 5; c.mark("sent"); t += 1_600; c.mark("filling"); t += 800; expect(c.taken()).toBe(4_515); c.mark("filled"); t += 50;
    const r = c.end()!; expect(r.total).toBe(4_565); expect(timesText(r)).toBe("get ready 900, money in 1200, read account 10, sign and send 5, servers 1600, chain 800, screen 50");
  });
  it("a wallet that is asked twice is left out twice, and a second word of the same kind changes nothing", () => {
    let t = 0; const c = new OrderClock(() => t);
    t = 100; c.asks(); c.asks(); t = 1_100; c.answered(); c.answered(); t = 1_300; c.asks(); t = 1_500; expect(c.taken()).toBe(300); t = 2_300; c.answered(); t = 2_400; expect(c.taken()).toBe(400);
  });
});
