// @vitest-environment node
import { describe, expect, it } from "vitest";
// @ts-expect-error a plain script without types
import { above, count, find, kept, sums } from "@/scripts/check-kit.mjs";

const rules = (src: string) => (find(src) as { rule: string }[]).map((f) => f.rule);

describe("the check of the design system", () => {
  it("finds a second button, a raw colour, the code font and an odd size", () => {
    expect(rules(`<button className="x" />`)).toEqual(["control"]);
    expect(rules(`<p style={{ color: "#ff3b5c" }} />`)).toEqual(["colour"]);
    expect(rules(`<p className="text-red-500 bg-white" />`)).toEqual(["colour", "colour"]);
    expect(rules(`<p className="font-mono text-[13px]" />`)).toEqual(["code", "size"]);
  });
  it("lets the kit's names, a comment, an address and a page anchor through", () => {
    expect(rules(`<Button kind="act" /> // #fff and <button>`)).toEqual([]);
    expect(rules(`/* <table> */ <a href="https://x.test/a">b</a>`)).toEqual([]);
    expect(rules(`<p className="text-body text-long bg-panel fig" />`)).toEqual([]);
    expect(rules(`<a href="/portfolio#markets">x</a>`)).toEqual([]);
  });
  it("a count may fall, not rise", () => {
    const now = count(find("<button/><button/>"));
    expect(above(now, { control: 2 })).toEqual([]);
    expect(above(now, { control: 1 })).toEqual(["control"]);
    expect(above(now)).toEqual(["control"]);
    expect(sums({ a: { control: 1 }, b: { control: 2, size: 1 } })).toEqual({ control: 3, size: 1 });
  });
  it("--write follows code that moved, and never raises a sum", () => {
    expect(kept({ b: { control: 2 } }, { a: { control: 3 } })).toEqual({ b: { control: 2 } });
    expect(kept({ a: { control: 1 }, b: { control: 3 } }, { a: { control: 3 } })).toEqual({ a: { control: 1 } });
  });
});
