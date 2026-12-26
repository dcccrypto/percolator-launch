/** Where an order's time goes: every step once, the server's steps from its own stamps. */
import { expect, it } from "vitest";
import { OrderClock, serverSteps, timesText } from "@/lib/engine/addons/seat/timing";

it("the steps add up to the whole; a stage that is told twice counts once; after the end nothing changes", () => {
  let t = 1_000; const c = new OrderClock(() => t), at = (ms: number, m: Parameters<OrderClock["mark"]>[0], s?: unknown) => { t = 1_000 + ms; c.mark(m, s); };
  at(120, "read"); at(125, "sent"); at(430, "filling", { arrived: 9_000, checked: 9_002, priced: 9_290, signed: 9_300, sent: 9_301 }); at(500, "filling", { arrived: 1 }); at(700, "filled"); t = 1_712;
  const r = c.end()!; expect(r.total).toBe(712); expect(timesText(r)).toBe("read account 120, sign and send 5, servers 305, · check 2, · price 288, · second signature 10, · send 1, chain 270, screen 12");
  expect(r.steps.filter(([n]) => !n.startsWith("·")).reduce((s, [, ms]) => s + ms, 0)).toBe(r.total); expect(c.end()).toBeNull();
});
it("what a server says is not trusted to be numbers", () => { expect(serverSteps(null)).toEqual([]); expect(serverSteps({ arrived: "x", checked: NaN, priced: 5, sent: 3 })).toEqual([["send", 0]]); });
