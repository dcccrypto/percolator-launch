// @vitest-environment happy-dom
/**
 * Random sequences over one amount box and its side (type, choose, change the unit, press, every answer in any order, another market), with the locks of the page. Three rules:
 *   LANDED  an amount that went through never shows again
 *   UNSURE  an amount whose answer was unclear never shows again unlocked
 *   PAIR    amount and side on screen are a pair that was on screen right after something the person did
 */
import { it, expect, vi, afterEach } from "vitest";
import { act, renderHook, cleanup } from "@testing-library/react";
import { __forgetTypedForTest, useChoice, useTypedAmount, REST_MS, type Outcome, type Settle } from "@/hooks/lean/useTypedAmount";

const rnd = (seed: number) => () => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return (seed >>> 8) / 8388608; };
const run = (seed: number, steps = 30): Record<string, string> => {
  const r = rnd(seed), pick = <T,>(a: readonly T[]) => a[Math.floor(r() * a.length)];
  const h = renderHook((p: { m: string }) => { const box = useTypedAmount("order", p.m), [side, setSide] = useChoice<"L" | "S">("order", p.m, "L"); return { box, side, setSide }; }, { initialProps: { m: "A" } });
  let n = 0; const log: string[] = [], bad: Record<string, string> = {}, out: { settle: Settle; id: string }[] = [], landed = new Set<string>(), unsure = new Set<string>(), pairs = new Set<string>();
  const cur = () => h.result.current, id = (t: string) => t.replace("u", "");
  for (let i = 0; i < steps; i++) {
    const op = pick(["type", "type", "side", "convert", "press", "press", "press", "settle", "settle", "settle", "market"]), t0 = cur().box.text;
    let user = false;
    if (op === "market") { const m = pick(["A", "B"]); log.push(`market ${m}`); h.rerender({ m }); }
    else if (op === "type" && !cur().box.locked) { const t = String(++n); log.push(`type ${t}`); act(() => cur().box.type(t)); user = true; }
    else if (op === "side") { const s = pick(["L", "S"] as const); log.push(`side ${s}`); const free = !cur().box.locked; act(() => cur().setSide(s)); user = free; }
    else if (op === "convert" && !cur().box.locked && t0) { log.push("convert"); act(() => cur().box.convert(t0.endsWith("u") ? t0.slice(0, -1) : `${t0}u`, !cur().box.usd)); user = true; }
    else if (op === "press" && !cur().box.resting && t0) { log.push(`press ${t0}`); let settle!: Settle; act(() => { settle = cur().box.sending(); }); out.push({ settle, id: id(t0) }); }
    else if (op === "settle" && out.length) { const [p] = out.splice(Math.floor(r() * out.length), 1), o = pick<Outcome>(["landed", "failed", "unknown"]); log.push(`${p.id} ${o}`); act(() => p.settle(o)); if (o !== "failed") (o === "landed" ? landed : unsure).add(p.id); act(() => { vi.advanceTimersByTime(REST_MS + 1); }); }
    else continue;
    const t = cur().box.text;
    if (!t) continue;
    if (user) pairs.add(`${id(t)}/${cur().side}`);
    for (const [rule, broken] of [["LANDED", landed.has(id(t))], ["UNSURE", unsure.has(id(t)) && !cur().box.locked], ["PAIR", !pairs.has(`${id(t)}/${cur().side}`)]] as const) if (broken) bad[rule] ??= log.join(" | ");
  }
  h.unmount(); cleanup(); __forgetTypedForTest();
  return bad;
};
afterEach(() => { vi.useRealTimers(); });
it("random sequences keep the three rules", () => {
  vi.useFakeTimers(); const broken: Record<string, string> = {};
  for (let seed = 1; seed <= 600; seed++) for (const [rule, how] of Object.entries(run(seed))) if (!broken[rule] || how.length < broken[rule].length) broken[rule] = how;
  expect(broken).toEqual({});
}, 60_000);
