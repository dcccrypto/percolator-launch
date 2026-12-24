// @vitest-environment node
import { describe, it, expect } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { leanGpaPrograms } from "../../lib/engine/lean-gpa-programs";

const ID = (c: string) => c.repeat(44).slice(0, 44);
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "lean-gpa-"));
const manifest = path.join(dir, "stack-manifest.json");
fs.writeFileSync(manifest, JSON.stringify({ schema: "percolator-lean-stack/1", programs: { percolator: { id: ID("A") }, launcher: { id: ID("B") }, risk_controller: { id: ID("C") } }, mint: ID("M") }));

describe("the /api/rpc getProgramAccounts allowlist on a Lean build", () => {
  it("is empty on a build that is not the Lean engine (the Rust build keeps its own list only)", () => {
    expect(leanGpaPrograms({ LEAN_STACK_MANIFEST: manifest })).toEqual([]);
  });
  it("lists the programs of the stack manifest and of LEAN_PROGRAM_IDS, and never the quote mint or a token program", () => {
    const got = leanGpaPrograms({ NEXT_PUBLIC_PERCOLATOR_ENGINE: "lean", LEAN_STACK_MANIFEST: manifest, LEAN_PROGRAM_IDS: `${ID("D")}, ${ID("E")}` });
    expect(new Set(got)).toEqual(new Set([ID("A"), ID("B"), ID("C"), ID("D"), ID("E")]));
  });
  it("ignores a missing or malformed manifest instead of opening or crashing the proxy", () => {
    expect(leanGpaPrograms({ NEXT_PUBLIC_PERCOLATOR_ENGINE: "lean", LEAN_STACK_MANIFEST: path.join(dir, "nope.json") })).toEqual([]);
    const bad = path.join(dir, "bad.json"); fs.writeFileSync(bad, "{not json");
    expect(leanGpaPrograms({ NEXT_PUBLIC_PERCOLATOR_ENGINE: "lean", LEAN_STACK_MANIFEST: bad })).toEqual([]);
  });
  it("accepts only base58-looking ids", () => {
    expect(leanGpaPrograms({ NEXT_PUBLIC_PERCOLATOR_ENGINE: "lean", LEAN_PROGRAM_IDS: `x, 0OIl, ${ID("F")}` })).toEqual([ID("F")]);
  });
});
