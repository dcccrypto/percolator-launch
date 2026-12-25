/**
 * THE rule of the live price: it is for looking. A size, a limit, a maximum, a deposit or withdrawal, margin, liquidation and health never see it. Two fences:
 * by imports here (who may touch it at all, and that the leaves hand it to nobody), and by presses in seat-press.test.tsx (a hostile live price changes nothing that is sent or shown in the ticket).
 */
import { describe, expect, it } from "vitest";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";

const ROOT = join(__dirname, "..", "..");
const walk = (d: string): string[] => readdirSync(d).flatMap((f) => { const p = join(d, f); return statSync(p).isDirectory() ? (f === "node_modules" || f === ".next" ? [] : walk(p)) : /\.(ts|tsx)$/.test(f) ? [p] : []; });
const files = ["app", "components", "hooks", "lib", "scripts"].flatMap((d) => walk(join(ROOT, d))).map((f) => relative(ROOT, f));
const src = (f: string): string => readFileSync(join(ROOT, f), "utf8");
/** any way to name the module: import, re-export, dynamic import, require */
const names = (what: string) => new RegExp(`["'\`](?:[^"'\`\\n]*/)?(?:${what})(?:\\.tsx?)?["'\`]`);
const STREAM = names("lib/live(?:/[^\"'`\\n]*)?|live/(?:client|protocol)"), HOOK = names("useLiveMark"), LEAF = names("LiveMark");
const who = (re: RegExp) => files.filter((f) => !f.startsWith("lib/live/") && re.test(src(f))).sort();

describe("money never reads the live price", () => {
  it("the stream is read by one hook file, the hook by the text leaves and the chart, the leaves by the market bar and the tables", () => {
    expect(who(STREAM)).toEqual(["hooks/useLiveMark.ts"]);
    expect(who(HOOK)).toEqual(["components/lean/app/trade/LeanChart.tsx", "components/lean/app/trade/LiveMark.tsx"]);
    expect(who(LEAF)).toEqual(["components/lean/app/shared.tsx", "components/lean/app/trade/MarketBar.tsx"]);
  });
  it("the ticket, the pages, the provider, every flow and every engine or Lean hook are not among them", () => {
    const money = files.filter((f) => /^(lib\/engine|hooks\/lean|components\/lean\/addons|components\/lean\/app\/pages)\//.test(f) || /^hooks\/use(Trade|ClosePosition|Deposit|Withdraw)/.test(f) || ["components/lean/app/LeanAppProvider.tsx", "lib/tx.ts", "lib/trading.ts"].includes(f));
    expect(money.length).toBeGreaterThan(60); for (const f of ["components/lean/addons/SeatTicket.tsx", "hooks/lean/addons/useSeat.ts", "components/lean/app/pages/LeanTrade.tsx"]) expect(money).toContain(f);
    expect(money.filter((f) => STREAM.test(src(f)) || HOOK.test(src(f)) || LEAF.test(src(f)))).toEqual([]);
  });
  it("the leaves give the number to nobody: no context, no callback, no store, no flow, no wallet; only components are exported", () => {
    for (const f of ["components/lean/app/trade/LiveMark.tsx", "hooks/useLiveMark.ts"]) expect(`${f}: ${/createContext|priceStore|useSWR|lib\/engine\/(flows|send|lean)\b|addons\/(seat|flows)|useWallet|signTransaction|sendTransaction|localStorage|window\.|document\.|dispatchEvent/.exec(src(f))?.[0] ?? "ok"}`).toBe(`${f}: ok`);
    const leaf = src("components/lean/app/trade/LiveMark.tsx");
    expect([...leaf.matchAll(/^export (.*?)[:=(]/gm)].map((m) => m[1])).toEqual(["const LiveHeadline", "const LivePx", "const LivePnl"]);
    expect(leaf).not.toMatch(/\bon[A-Z]\w*=|=> void/);
  });
  it("files that hold both a leaf and other code use the leaf as an element only, never the number", () => {
    for (const f of ["components/lean/app/shared.tsx", "components/lean/app/trade/MarketBar.tsx"]) {
      const uses = [...src(f).matchAll(/.?\bLive(?:Headline|Px|Pnl)\b/g)].map((m) => m[0]).filter((u) => !/^[</]/.test(u));
      expect([f, uses.length]).toEqual([f, f.endsWith("shared.tsx") ? 2 : 1]); // the import line
    }
  });
  it("the chart gets it as a line of its own; the price store, which order code reads, never holds it", () => {
    const chart = src("components/lean/app/trade/LeanChart.tsx");
    expect([...chart.matchAll(/applyOnChainPoll\(([^)]*)\)/g)].map((m) => m[1])).toEqual(["slab, mark"]);
    expect(chart).toMatch(/mark = it\.markPrice;/); expect(chart).not.toMatch(/import .*(applyLiveTick|applyWsTick)/);
    expect(src("lib/priceStore/priceStore.ts")).not.toMatch(/lib\/live/);
  });
  it("the patterns see every way to import it, and not their neighbours", () => {
    for (const w of ['from "@/lib/live/client"', 'import("../live/client")', "require('../../lib/live')", 'export * from "@/lib/live/protocol"']) expect([w, STREAM.test(w)]).toEqual([w, true]);
    for (const w of ['from "@/hooks/useLiveMark"', "from './useLiveMark'", "import(`../hooks/useLiveMark`)"]) expect([w, HOOK.test(w)]).toEqual([w, true]);
    for (const w of ['from "./trade/LiveMark"', 'from "./LiveMark"', 'from "@/components/lean/app/trade/LiveMark"']) expect([w, LEAF.test(w)]).toEqual([w, true]);
    for (const w of ['"@/hooks/useLivePrice"', '"@/lib/chart/live-client"', '"./OLiveMark2"']) expect([w, STREAM.test(w) || HOOK.test(w) || LEAF.test(w)]).toEqual([w, false]);
  });
});
