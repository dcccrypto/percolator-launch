/** "Size cost" is the one name in the Lean app: no text of it says crowding, busy-market fee or utilisation any more (comments may) */
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const files = (d: string): string[] => readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? files(join(d, e.name)) : /\.tsx?$/.test(e.name) ? [join(d, e.name)] : []));
const code = (s: string) => s.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:"'`\w])\/\/[^\n]*/g, "$1");

describe("one name", () => {
  it("nowhere another word for it", () => {
    const old = /\bcrowding\b|busy-market|market is busy|utili[sz]ation fee/i, root = process.cwd();
    expect(["components/lean", "lib/engine", "hooks/lean"].flatMap((d) => files(join(root, d))).filter((f) => old.test(code(readFileSync(f, "utf8")))).map((f) => f.slice(root.length + 1))).toEqual([]);
  });
});
