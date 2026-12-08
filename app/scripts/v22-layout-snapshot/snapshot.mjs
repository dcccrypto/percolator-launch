#!/usr/bin/env node
/**
 * v22dev item 13: regenerate lib/v22/engine-layout.snapshot.json from a wrapper source file.
 *
 *   node scripts/v22-layout-snapshot/snapshot.mjs <path/to/src/v16_program.rs> "<label: repo@ref (commit)>"
 *
 * Re-point (item 13 final, after the RC freeze): run it on the RC wrapper's src/v16_program.rs (e.g.
 * `git -C ~/percolator-prog show <rc-sha>:src/v16_program.rs > /tmp/v16.rs`), commit the JSON, and run
 * __tests__/lib/v22/engine-layout-parity.test.ts. Every app pin that no longer matches the RC fails there.
 * Refuses to write when any wanted value is unresolved or any of the source's own size/offset asserts disagrees.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { snapshotFromSource, WANT } from "./parse.mjs";

const [srcPath, label] = process.argv.slice(2);
if (!srcPath || !label) {
  console.error("usage: snapshot.mjs <v16_program.rs> <source label>");
  process.exit(2);
}
const r = snapshotFromSource(readFileSync(srcPath, "utf8"), WANT);
const bad = r.selfChecks.filter((c) => !c.ok);
if (r.unresolved.length || bad.length) {
  console.error(JSON.stringify({ unresolved: r.unresolved, failedSelfChecks: bad }, null, 2));
  process.exit(1);
}
const out = {
  source: label,
  generatedBy: "app/scripts/v22-layout-snapshot/snapshot.mjs",
  consts: r.consts,
  constSource: r.constSource,
  fields: r.fields,
  sizes: r.sizes,
  selfChecksPassed: r.selfChecks.length,
};
const dest = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "lib", "v22", "engine-layout.snapshot.json");
writeFileSync(dest, JSON.stringify(out, null, 2) + "\n");
console.log(`wrote ${dest} (${r.selfChecks.length} source asserts re-checked)`);
