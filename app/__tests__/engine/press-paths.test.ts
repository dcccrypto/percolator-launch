/**
 * Every path that signs is bound to the press that started it (lib/engine/press.ts). This reads the sources, so a new path that goes round it fails here:
 *  - a page or hook that starts a flow hands it `press.deps(…)`, never a wallet it built itself;
 *  - in the engine only the files below may call a signer or a sender.
 */
import { describe, it, expect } from "vitest";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";

const ROOT = join(__dirname, "../..");
const walk = (dir: string): string[] => readdirSync(join(ROOT, dir)).flatMap((n) => {
  const p = `${dir}/${n}`;
  return statSync(join(ROOT, p)).isDirectory() ? walk(p) : /\.tsx?$/.test(n) ? [p] : [];
});
const code = (file: string) => readFileSync(join(ROOT, file), "utf8").replace(/\/\*[\s\S]*?\*\/|(^|[^:])\/\/.*$/gm, "$1");

/** every exported function of the engine that takes a flow's wallet */
const FLOWS = [...new Set([
  "runPlan", "sendWithRetry", "sendPlan",
  ...walk("lib/engine").flatMap((f) => [...code(f).matchAll(/export (?:async )?function (\w+)(?:<[^(]*>)?\(\s*\w+: (?:AddonFlowDeps|FlowDeps|TokenLaunchDeps|OpenDeps|TradeDeps)\b/g)].map((m) => m[1])),
])];

/** what a page or hook may not do; returns what it does wrong */
export function uiFaults(src: string): string[] {
  const calls = FLOWS.filter((n) => new RegExp(`(?<![\\w.])${n}(?:<[^()]*>)?\\(`).test(src));
  const out: string[] = [];
  if (calls.length && !/\.deps\(/.test(src)) out.push(`starts ${calls.join(", ")} without press.deps()`);
  if (/(?:sign\w*Transactions?)\s*\(/.test(src)) out.push("calls the wallet's signer itself");
  if (/wallet:\s*\{\s*\.\.\./.test(src)) out.push("builds a flow's wallet itself");
  if (calls.includes("seatOrder") && !/check: \w+\.check\b/.test(src)) out.push("signs a seat order without the press's check");
  return out;
}

/** the only places in the engine that reach a signer or a sender, and why each is covered */
const SENDERS: Record<string, string> = {
  "lib/engine/send.ts": "sendPlan: gets the press's wallet from the flow",
  "lib/engine/press.ts": "the guard itself",
  "lib/engine/addons/context.ts": "the stop guard around the flow's wallet",
  "lib/engine/addons/launcher/open.ts": "one approval for several: signs with the press's wallet, asks the press before each send",
  "lib/engine/addons/seat/flow.ts": "the browser key's order: asks the press right before it is sent",
  "lib/engine/addons/views/lp-withdraw.ts": "counts the wallet's prompts around the press's wallet",
  "lib/engine/addons/views/enable.ts": "holds a second refill: wraps the flow's own wallet",
};
const PRIMITIVE = /(?<![\w])(?:sendTx|signAllCompat|broadcastSignedTx|sendRawTransaction|sendTransaction|signTransaction|signAllTransactions|signAndSendTransaction)\s*\(|\blane\.send\(/;

describe("every signing path uses the press", () => {
  // the Lean folders, and any other page, component or hook that reaches into the engine
  const ui = [...walk("hooks/lean"), ...walk("components/lean"), ...["app", "components", "hooks"].flatMap(walk).filter((f) => !/^(hooks|components)\/lean\//.test(f) && /from "@\/lib\/engine\//.test(code(f)))];
  it("finds the flows and the pages that start them", () => {
    for (const n of ["rcTradeFlow", "closeRcPositionFlow", "withdrawPress", "openTradingFlow", "launchTokenFlow", "depositFlow", "closeFlow", "seatOrder", "crankRelayFlow"]) expect(FLOWS).toContain(n);
    expect(ui.filter((f) => FLOWS.some((n) => new RegExp(`(?<![\\w.])${n}\\(`).test(code(f)))).length).toBeGreaterThanOrEqual(6);
  });
  it.each(ui)("%s", (file) => expect(uiFaults(code(file))).toEqual([]));
  it("only the listed engine files reach a signer or a sender", () => {
    const found = walk("lib/engine").filter((f) => PRIMITIVE.test(code(f))).map((f) => relative(".", f));
    expect(found.filter((f) => !(f in SENDERS))).toEqual([]);
  });
  it("the two senders that do not go through the wallet ask the press", () => {
    expect(code("lib/engine/addons/seat/flow.ts")).toMatch(/d\.check\?\.\(\);\s*const out = await d\.lane\.send\(/);
    expect(code("lib/engine/addons/launcher/open.ts")).toMatch(/d\.press\?\.check\(\);[\s\S]{0,300}broadcastSignedTx\(/);
  });
  it("would catch a new path that goes round it", () => {
    expect(uiFaults(`await runPlan({ ctx, wallet: { ...w, publicKey: wallet } }, "x", plan);`)).toHaveLength(2);
    expect(uiFaults(`await depositFlow({ adapter, connection, wallet }, amount);`)).toHaveLength(1);
    expect(uiFaults(`const t = await wallet.signTransaction(tx);`)).toHaveLength(1);
    expect(uiFaults(`await runPlan({ ctx, ...press().deps(w, owner) }, "x", plan);`)).toEqual([]);
  });
});
