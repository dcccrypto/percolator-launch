// @vitest-environment node
/**
 * A route's own file is fetched ahead for every link in sight, with everything it imports. The page of the older engine is therefore never imported there: it stands in RustPage.tsx,
 * behind an import() that only a build of that engine makes.
 */
import { describe, expect, it } from "vitest";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";

const APP = path.resolve(__dirname, "../../app");
const pages = (dir: string): string[] => readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? (e.name === "api" ? [] : pages(path.join(dir, e.name))) : e.name === "page.tsx" ? [path.join(dir, e.name)] : []));
/** client routes that choose between the two engines */
const both = pages(APP).map((f) => [path.relative(APP, f), readFileSync(f, "utf8")] as const).filter(([, s]) => /^\s*["']use client["']/.test(s) && /isLeanEngine/.test(s));
const ALLOWED = [/^next\/(dynamic|navigation)$/, /^@\/lib\/engine\/config$/, /^@\/components\/lean\//];

describe("a route that both engines have", () => {
  it("is found", () => expect(both.map(([f]) => f)).toEqual(expect.arrayContaining(["page.tsx", "trade/page.tsx", "stake/page.tsx", "portfolio/page.tsx", "faucet/page.tsx", "trade/[slab]/page.tsx"])));
  it.each(both)("%s imports the Lean page and nothing of the other engine", (_f, src) => {
    const named = [...src.matchAll(/^import\s+(?:[^"';]*?from\s+)?["']([^"']+)["']/gm)].map((m) => m[1]!);
    expect(named.length).toBeGreaterThan(0);
    expect(named.filter((n) => !ALLOWED.some((a) => a.test(n)))).toEqual([]);
  });
});
