#!/usr/bin/env node
// Vendors the companion TypeScript clients (~/leanmig/companions, local git) into lib/engine/addons/vendor at a PINNED commit.
// Source = `git show <sha>:<path>` (committed bytes only, never the working tree). The ONLY edit is the import path of
// percolator-cli's src/lean modules -> "@percolator/lean" (which re-exports them flat) and Buffer BigInt calls -> browser-safe helpers. Records sha256 of source and output.
// usage: node scripts/sync-addon-clients.mjs [--check] [--repo ~/leanmig/companions]
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";

// Per-client pins (companions commit at which each client file is the LATEST COMMITTED version we integrate against). Re-pin a client
// only together with the matching ELF in ~/leanmig/work/lean-app-it/addons-elf*/SHA256SUMS and a green journey run.
const PINS = {
  "launcher.ts": "0670a1a1a5e949c2a36b2ff1f6bb37134df280cb", // v5 (v6 not committed yet)
  "tranche.ts": "0670a1a1a5e949c2a36b2ff1f6bb37134df280cb", // @954530b (v2 not committed yet)
  "stake.ts": "0670a1a1a5e949c2a36b2ff1f6bb37134df280cb",
  "custody.ts": "1151290", // v3
  "feedrelay.ts": "76d671f", // r1 fixes
  "risk.ts": "9284554", // v2
};
const args = process.argv.slice(2);
const opt = (k, d) => { const i = args.indexOf(k); return i >= 0 ? args[i + 1] : d; };
const repo = opt("--repo", path.join(os.homedir(), "leanmig/companions"));
const fullSha = (c) => execFileSync("git", ["-C", repo, "rev-parse", c], { encoding: "utf8" }).trim();
const check = args.includes("--check");
const outDir = path.join(path.dirname(new URL(import.meta.url).pathname), "../lib/engine/addons/vendor");
const FILES = {
  "launcher.ts": "client/launcher.ts",
  "tranche.ts": "earn-tranche/client/tranche.ts",
  "stake.ts": "stake-buffer/client/stake.ts",
  "custody.ts": "client/custody.ts",
  "feedrelay.ts": "client/feedrelay.ts",
  "risk.ts": "client/risk.ts",
};
const h = (b) => createHash("sha256").update(b).digest("hex");
// find the index of the ")" matching the "(" at `open`
const closeOf = (s, open) => { let d = 0; for (let i = open; i < s.length; i++) { if (s[i] === "(") d++; else if (s[i] === ")" && --d === 0) return i; } throw new Error("unbalanced parens"); };
// last top-level comma of an argument list
const lastComma = (a) => { let d = 0, last = -1; for (let i = 0; i < a.length; i++) { const c = a[i]; if ("([{".includes(c)) d++; else if (")]}".includes(c)) d--; else if (c === "," && d === 0) last = i; } return last; };
/** browser-safe u64: the app's Buffer polyfill has no BigInt methods (guard: __tests__/lib/browser-buffer-bigint-guard.test.ts) */
function browserSafeU64(src) {
  let s = src, used = false;
  for (;;) { // writes: X.writeBigUInt64LE(value, offset) -> writeU64LE(X, value, offset)
    const m = /([A-Za-z_$][\w$]*)\.writeBigUInt64LE\(/.exec(s); if (!m) break;
    const open = m.index + m[0].length - 1, close = closeOf(s, open), args = s.slice(open + 1, close), c = lastComma(args);
    const val = c < 0 ? args.trim() : args.slice(0, c).trim(), off = c < 0 ? "0" : args.slice(c + 1).trim(); // Node's default offset is 0
    s = s.slice(0, m.index) + `writeU64LE(${m[1]}, ${val}, ${off})` + s.slice(close + 1); used = true;
  }
  for (;;) { // reads: X.readBigUInt64LE(offset) -> readU64LE(X, offset)
    const m = /([A-Za-z_$][\w$]*)\.readBigUInt64LE\(/.exec(s); if (!m) break;
    const open = m.index + m[0].length - 1, close = closeOf(s, open);
    s = s.slice(0, m.index) + `readU64LE(${m[1]}, ${s.slice(open + 1, close).trim()})` + s.slice(close + 1); used = true;
  }
  if (/[.](read|write)Big(U)?Int64(LE|BE)[(]/.test(s)) throw new Error("a Buffer BigInt call survived the rewrite");
  if (!used) return s;
  const imp = 'import { readU64LE, writeU64LE } from "../u64";\n';
  const i = s.search(/^import /m); // after the last import line at the top
  const lines = s.split("\n"); let at = 0; lines.forEach((l, k) => { if (/^(import |} from )/.test(l) || /^export \{[^}]*\} from /.test(l)) at = k + 1; });
  lines.splice(at, 0, imp.trimEnd()); return lines.join("\n");
}
const rewrite = (s) => browserSafeU64(s.replace(/from "(?:\.\.\/)+work\/percolator-cli-local\/src\/lean\/[a-z-]+\.js"/g, 'from "@percolator/lean"'));
const HEADER = (src, sha) => `// VENDORED from dcccrypto companions @ ${sha.slice(0, 12)} (${src}). Do not edit: re-run scripts/sync-addon-clients.mjs.\n// Only changes vs source: percolator-cli import paths -> "@percolator/lean"; Buffer BigInt read/write -> readU64LE/writeU64LE (browser-safe, ../u64). See UPSTREAM.json.\n`;
const manifest = { repo: "~/leanmig/companions (local git)", files: {} };
let bad = 0;
for (const [name, src] of Object.entries(FILES)) {
  const sha = fullSha(PINS[name]);
  const source = execFileSync("git", ["-C", repo, "show", `${sha}:${src}`], { maxBuffer: 1 << 24 });
  let text = rewrite(source.toString("utf8"));
  // merge duplicate "@percolator/lean" import statements is unnecessary; TS accepts several.
  const out = HEADER(src, sha) + text;
  manifest.files[name] = { source: src, commit: sha, sourceSha256: h(source), outputSha256: h(out) };
  const dest = path.join(outDir, name);
  if (check) { const cur = fs.existsSync(dest) ? fs.readFileSync(dest, "utf8") : null; if (cur !== out) { console.error(`DRIFT ${name}`); bad++; } }
  else { fs.mkdirSync(outDir, { recursive: true }); fs.writeFileSync(dest, out); }
}
if (check) { const cur = JSON.parse(fs.readFileSync(path.join(outDir, "UPSTREAM.json"), "utf8")); if (JSON.stringify(cur) !== JSON.stringify(manifest)) { console.error("DRIFT UPSTREAM.json"); bad++; } console.log(bad ? `FAIL ${bad}` : "vendored addon clients match the pin"); process.exit(bad ? 1 : 0); }
fs.writeFileSync(path.join(outDir, "UPSTREAM.json"), JSON.stringify(manifest, null, 2) + "\n");
console.log(`synced ${Object.keys(FILES).length} clients: ` + Object.entries(manifest.files).map(([n, f]) => `${n}@${f.commit.slice(0, 8)}`).join(" "));
