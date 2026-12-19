#!/usr/bin/env node
/**
 * Fail the build if a Buffer polyfill WITHOUT the BigInt accessors ships in the browser bundle.
 *
 * The vendored companion clients of @percolator/lean call Buffer.readBigUInt64LE / writeBigUInt64LE. Next's own compiled polyfill
 * (next/dist/compiled/buffer) lacks them, and a free `Buffer` is bound to it unless next.config.ts routes it to the `buffer`
 * package (turbopack.resolveAlias["next/dist/compiled/buffer"]). Every client chunk that defines a Buffer polyfill
 * (`Buffer.prototype.readUInt16LE = ...`) must therefore also define readBigUInt64LE. Exit 1 otherwise.
 *
 * Usage: node scripts/check-bundle-buffer.mjs [dir]   (default: .next/static, relative to the app dir)
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const DEFINES_POLYFILL = /\.prototype\.readUInt16LE\s*=/;
const HAS_BIGINT = /\.prototype\.readBigUInt64LE\s*=/;

/** @returns {string[]} the chunks (relative names) that define a Buffer polyfill lacking the BigInt accessors */
export function polyfillsWithoutBigInt(files) {
  return files.filter(([, text]) => DEFINES_POLYFILL.test(text) && !HAS_BIGINT.test(text)).map(([name]) => name);
}
function walk(dir, out = []) {
  for (const e of readdirSync(dir)) {
    const p = path.join(dir, e);
    if (statSync(p).isDirectory()) walk(p, out);
    else if (p.endsWith(".js")) out.push(p);
  }
  return out;
}
const here = path.dirname(fileURLToPath(import.meta.url));
if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url))) {
  if (process.env.NEXT_PUBLIC_PERCOLATOR_ENGINE?.trim().toLowerCase() !== "lean" && !process.argv[2]) { console.log("check-bundle-buffer: skipped (not a Lean-engine build; the default build keeps Next's own polyfill)"); process.exit(0); }
  const dir = path.resolve(process.argv[2] ?? path.join(here, "..", ".next", "static"));
  const files = walk(dir).map((f) => [path.relative(dir, f), readFileSync(f, "utf8")]);
  const defining = files.filter(([, t]) => DEFINES_POLYFILL.test(t)).length;
  const bad = polyfillsWithoutBigInt(files);
  if (defining === 0) { console.error(`check-bundle-buffer: no Buffer polyfill found under ${dir} (wrong dir, or the bundle no longer ships one)`); process.exit(1); }
  if (bad.length) { console.error(`check-bundle-buffer: Buffer polyfill without readBigUInt64LE in: ${bad.join(", ")}`); process.exit(1); }
  console.log(`check-bundle-buffer: ok (${defining} chunk(s) define a Buffer polyfill, all with BigInt accessors)`);
}
