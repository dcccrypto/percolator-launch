// @vitest-environment node
/**
 * What every page downloads before it can show anything: the modules reached by STATIC imports from the files the root layout mounts.
 * These libraries are loaded on demand there (webperf-1224); one plain `import` anywhere in that graph puts them back into every first load.
 */
import { existsSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import ts from "typescript";
import { describe, expect, it } from "vitest";

const APP = path.resolve(__dirname, "../..");
const ROOTS = ["app/layout.tsx", "app/providers.tsx", "app/template.tsx", "app/error.tsx", "app/global-error.tsx", "app/not-found.tsx", "app/loading.tsx", "instrumentation-client.ts", "components/lean/app/LeanAppProvider.tsx"];
const EXT = ["", ".ts", ".tsx", ".js", "/index.ts", "/index.tsx"];

function staticImports(file: string): string[] {
  const src = ts.createSourceFile(file, readFileSync(file, "utf8"), ts.ScriptTarget.Latest, false);
  return src.statements.flatMap((s) => {
    if (!(ts.isImportDeclaration(s) || ts.isExportDeclaration(s)) || !s.moduleSpecifier) return [];
    const clause = ts.isImportDeclaration(s) ? s.importClause : undefined;
    if (clause?.isTypeOnly || (ts.isExportDeclaration(s) && s.isTypeOnly)) return [];
    const named = clause && !clause.name && clause.namedBindings && ts.isNamedImports(clause.namedBindings) ? clause.namedBindings.elements : undefined;
    if (named?.length && named.every((e) => e.isTypeOnly)) return [];
    return [(s.moduleSpecifier as ts.StringLiteral).text];
  });
}

/** every file and package reached, each with the chain of files that brought it in */
function graph(roots: string[]): Map<string, string[]> {
  const seen = new Map<string, string[]>(roots.map((r) => [path.join(APP, r), [r]]));
  for (const [file, chain] of seen) { // a Map iterates entries added while it is being walked
    if (file.startsWith("pkg:")) continue;
    for (const spec of staticImports(file)) {
      let next: string | undefined = `pkg:${spec}`;
      if (spec.startsWith(".") || spec.startsWith("@/")) {
        const base = spec.startsWith("@/") ? path.join(APP, spec.slice(2)) : path.join(path.dirname(file), spec);
        next = EXT.map((e) => base + e).find((f) => existsSync(f) && statSync(f).isFile());
      }
      if (next && !seen.has(next)) seen.set(next, [...chain, next.replace(`${APP}/`, "")]);
    }
  }
  return seen;
}

describe("the shared first load", () => {
  const reached = graph(ROOTS);
  const chainsTo = (match: (id: string) => boolean) => [...reached].filter(([id]) => match(id)).map(([, chain]) => chain.join(" > "));

  it("walks the graph (a sanity check on the walker itself)", () => {
    expect(chainsTo((id) => id === "pkg:next/dynamic").length).toBeGreaterThan(0);
    expect(chainsTo((id) => id.endsWith("/components/layout/Header.tsx"))).toHaveLength(1);
  });

  it.each([["pkg:gsap"], ["pkg:@sentry/nextjs"]])("does not import %s", (pkg) => {
    expect(chainsTo((id) => id === pkg)).toEqual([]);
  });

  it("does not import the rust engine's lot loader", () => {
    expect(chainsTo((id) => id.endsWith("/components/v22/LotExpLoaderBridge.tsx"))).toEqual([]);
  });
});
