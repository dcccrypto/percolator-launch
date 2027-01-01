// @vitest-environment node
/** What the trade page and its chart import, followed through our own files: nothing of the older engine's SDK (41 KB came with the chart for one word). */
import { describe, expect, it } from "vitest";
import { existsSync, readFileSync, statSync } from "node:fs";
import path from "node:path";

const APP = path.resolve(__dirname, "../..");
const file = (from: string, name: string): string | null => {
  const at = name.startsWith("@/") ? path.join(APP, name.slice(2)) : name.startsWith(".") ? path.join(path.dirname(from), name) : null;
  if (!at) return null;
  return [at, `${at}.ts`, `${at}.tsx`, `${at}/index.ts`, `${at}/index.tsx`].find((f) => existsSync(f) && statSync(f).isFile()) ?? null;
};
/** package name -> the chain of files that leads to it, by static imports of values */
function packages(entry: string): Map<string, string[]> {
  const found = new Map<string, string[]>(), seen = new Set<string>(), queue: string[][] = [[path.join(APP, entry)]];
  for (let chain = queue.shift(); chain; chain = queue.shift()) {
    const at = chain[chain.length - 1]!;
    if (seen.has(at)) continue;
    seen.add(at);
    for (const m of readFileSync(at, "utf8").matchAll(/^\s*(?:import|export)\s+(?!type\b)(?:([^"';]*?)\sfrom\s+)?["']([^"']+)["']/gm)) {
      if (m[1] && /^\{\s*(type\s+[\w$]+(\s+as\s+[\w$]+)?\s*,?\s*)+\}$/.test(m[1].trim())) continue;
      const next = file(at, m[2]!);
      if (next && /\.tsx?$/.test(next)) queue.push([...chain, next]);
      else if (!next && !found.has(m[2]!)) found.set(m[2]!, chain.map((f) => path.relative(APP, f)));
    }
  }
  return found;
}

describe("the code of the trade page", () => {
  it.each(["components/lean/app/pages/LeanTrade.tsx", "components/lean/app/trade/chart/LeanTvPanel.tsx", "components/lean/app/trade/chart/LeanPlainChart.tsx"])("%s: no SDK of the older engine", (entry) => {
    const all = packages(entry);
    expect(all.has("react")).toBe(true); // the walk reaches packages
    expect(all.get("@percolatorct/sdk") ?? null).toBeNull();
  });
});
