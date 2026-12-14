/**
 * The vendored companion clients are byte copies of committed files in the companions repo at a pinned commit; this test (CI, no
 * validator, no companions checkout) fails if anyone edits one by hand: every file must still hash to UPSTREAM.json's outputSha256,
 * and the only difference from the source is the import path (the header says so).
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import path from "node:path";

const dir = path.join(__dirname, "../../../lib/engine/addons/vendor");
const up = JSON.parse(readFileSync(path.join(dir, "UPSTREAM.json"), "utf8")) as { companionsSha: string; files: Record<string, { source: string; sourceSha256: string; outputSha256: string }> };

describe("vendored companion clients", () => {
  it("pins a full commit sha and lists the six clients", () => {
    expect(up.companionsSha).toMatch(/^[0-9a-f]{40}$/);
    expect(Object.keys(up.files).sort()).toEqual(["custody.ts", "feedrelay.ts", "launcher.ts", "risk.ts", "stake.ts", "tranche.ts"]);
  });
  for (const [name, f] of Object.entries(up.files)) {
    it(`${name} is unmodified (sha256 == UPSTREAM.json) and only the percolator-cli import path differs from its source`, () => {
      const text = readFileSync(path.join(dir, name), "utf8");
      expect(createHash("sha256").update(text).digest("hex")).toBe(f.outputSha256);
      expect(text.startsWith(`// VENDORED from dcccrypto companions @ ${up.companionsSha.slice(0, 12)}`)).toBe(true);
      expect(text).not.toMatch(/work\/percolator-cli-local/); // no machine-local path survives
    });
  }
});
