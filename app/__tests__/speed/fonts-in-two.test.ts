// @vitest-environment node
/** The web fonts come in two files each: what our own pages write is in the first, so the second is fetched only for a letter of somebody else (a token's name). */
import { describe, expect, it } from "vitest";
import { readFileSync, readdirSync, statSync } from "node:fs";
import path from "node:path";

const APP = path.resolve(__dirname, "../..");
const layout = readFileSync(path.join(APP, "app/layout.tsx"), "utf8"), css = readFileSync(path.join(APP, "app/globals.css"), "utf8");
const faces = [...layout.matchAll(/localFont\(\{ src: "\.\/(fonts\/[^"]+)", variable: "([^"]+)"([^;]*)\}\);/g)].map((m) => ({ file: m[1]!, variable: m[2]!, rest: m[3]! }));
const second = faces.filter((f) => f.variable.endsWith("-rest"));
const ranges = (s: string) => [...(s.match(/unicode-range", value: "([^"]+)"/)?.[1] ?? "").matchAll(/U\+([0-9A-F]+)(?:-([0-9A-F]+))?/g)].map((m) => [parseInt(m[1]!, 16), parseInt(m[2] ?? m[1]!, 16)] as const);
const files = (dir: string): string[] => readdirSync(path.join(APP, dir), { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? files(`${dir}/${e.name}`) : /\.tsx?$/.test(e.name) ? [`${dir}/${e.name}`] : []));

describe("the web fonts", () => {
  it("three families in two files each; the first ones are small", () => {
    expect(faces.map((f) => f.variable).sort()).toEqual(["--font-geist", "--font-geist-rest", "--font-jetbrains-mono", "--font-jetbrains-mono-rest", "--font-outfit", "--font-outfit-rest"]);
    const first = faces.filter((f) => !second.includes(f)).reduce((s, f) => s + statSync(path.join(APP, "app", f.file)).size, 0);
    expect(first).toBeLessThan(110_000); // 186 KB in one piece
  });
  it("the second is never fetched ahead, has its own letters only, and stands before the first's stand-in of the device", () => {
    for (const f of second) {
      expect(f.rest).toContain("preload: false"); expect(f.rest).toContain("adjustFontFallback: false");
      expect(ranges(f.rest).length).toBeGreaterThan(3);
      expect(css).toContain(`var(${f.variable}), var(${f.variable.replace("-rest", "")}),`);
    }
  });
  it("no letter that the Lean pages write themselves needs the second file", () => {
    const needs = new Map<string, string>();
    for (const file of [...files("components/lean"), ...files("hooks/lean"), ...files("lib/engine")]) {
      const text = readFileSync(path.join(APP, file), "utf8").replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|\s)\/\/.*$/gm, "");
      for (const c of text) if (c.charCodeAt(0) > 126 && second.some((f) => ranges(f.rest).some(([a, b]) => c.codePointAt(0)! >= a && c.codePointAt(0)! <= b))) needs.set(c, file);
    }
    expect([...needs]).toEqual([]);
  });
});
