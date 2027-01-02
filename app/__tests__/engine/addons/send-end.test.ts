// @vitest-environment node
/** Core's op 14 ends a market for everybody. One press may send it, for its own market and once; from anywhere else it never reaches a wallet. */
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { beforeEach, expect, it, vi } from "vitest";
import { Keypair } from "@solana/web3.js";
import { clearDeadLeg, startWindDown } from "@percolator/lean";
const h = vi.hoisted(() => ({ sent: 0, asked: 0 }));
vi.mock("@/lib/tx", async (o) => ({ ...(await o<object>()), sendTx: async () => { h.sent++; return "sig"; }, signAllCompat: async () => { h.asked++; throw new Error("asked"); } }));
import { EndPress, endPress, noteCore, sendPlan } from "@/lib/engine/send";
import { mergePlans, runPlan } from "@/lib/engine/addons/context";
import { signTogether } from "@/lib/engine/addons/launcher/open";
import type { EnginePlan } from "@/lib/engine/types";

const k = () => Keypair.generate().publicKey, core = k(), market = k(), end = (m = market) => startWindDown(core, { market: m }), wallet = { publicKey: k() } as never, NO = /would end the market for everyone.*Nothing was sent/;
const plan = (o: Partial<EnginePlan> = {}): EnginePlan => ({ label: "x", signers: [], instructions: [end(), clearDeadLeg(core, { market, portfolio: k() })], ...o });
const send = (p: EnginePlan) => sendPlan({ connection: {} as never, wallet, plan: p });
noteCore(core); beforeEach(() => { h.sent = 0; h.asked = 0; });

it("the press itself: sent, once", async () => { const p = plan({ ends: endPress(market) }); await expect(send(p)).resolves.toBe("sig"); await expect(send(p)).rejects.toThrow(NO); expect(h.sent).toBe(1); });
it("without the press, with the press of another market, with one that nobody pressed, and with two markets in it: refused", async () => {
  for (const p of [plan(), plan({ ends: endPress(k()) }), plan({ ends: new EndPress(market) }), plan({ ends: endPress(market), instructions: [end(), end(k())] }), plan({ ends: endPress(market), instructions: [end(), end()] })]) await expect(send(p)).rejects.toThrow(NO);
  expect(h.sent).toBe(0);
});
it("a plan put together from others, or built again from its instructions, has lost the press", async () => {
  await expect(send(mergePlans("both", plan({ ends: endPress(market) }), plan({ instructions: [] })))).rejects.toThrow(NO);
  const p = plan({ ends: endPress(market) }); await expect(runPlan({ ctx: { conn: {}, lean: { isTransientError: () => false, explainError: String }, dep: {} } as never, wallet, sleep: async () => {} }, "x", async () => ({ label: "x", signers: [], instructions: p.instructions }))).rejects.toThrow(NO); expect(h.sent).toBe(0);
});
it("transactions signed together are looked at as well, before the wallet is asked", async () => { await expect(signTogether({ ctx: { conn: {} }, wallet } as never, [plan({ instructions: [] }), plan()])).rejects.toThrow(NO); expect(h.asked).toBe(0); });
it("in the whole app only the two \"End the market\" plans (seat/plans.ts: planEnd, planEndMarket) make that press, through one function that asks for the price first; only the exit planner is told that a market may end", () => {
  const files = (d: string): string[] => readdirSync(d).flatMap((n) => { const p = join(d, n); return statSync(p).isDirectory() ? (n === "node_modules" || n.startsWith(".") ? [] : files(p)) : /\.tsx?$/.test(n) ? [p] : []; });
  const all = ["lib", "components", "hooks", "app"].flatMap((d) => files(join(process.cwd(), d))), having = (r: RegExp) => all.filter((f) => r.test(readFileSync(f, "utf8"))).map((f) => f.slice(process.cwd().length + 1)).sort();
  expect(having(/\bendPress\(|new EndPress/)).toEqual(["lib/engine/addons/seat/plans.ts", "lib/engine/send.ts"]); expect(having(/mayEnd: true/)).toEqual(["lib/engine/addons/seat/plans.ts"]);
  expect(having(/\bstartWindDown\b/)).toEqual(["lib/engine/addons/seat/plans.ts"]); const plans = readFileSync(join(process.cwd(), "lib/engine/addons/seat/plans.ts"), "utf8"); expect(plans.match(/endPress\(/g)).toHaveLength(1); expect(plans.match(/mayEnd: true/g)).toHaveLength(1); expect(plans.match(/startWindDown\(/g)).toHaveLength(1);
  // both of them are inside it, after the question whether the price is really gone
  const f = plans.slice(plans.indexOf("async function ending(")), body = f.slice(0, f.indexOf("\n}")); expect(body.indexOf("PRICE_IS_BACK")).toBeGreaterThan(0); expect(body.indexOf("startWindDown(")).toBeGreaterThan(body.indexOf("PRICE_IS_BACK")); expect(body.indexOf("endPress(")).toBeGreaterThan(body.indexOf("PRICE_IS_BACK"));
});
