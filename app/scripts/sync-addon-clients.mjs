#!/usr/bin/env node
// Vendors the companion TypeScript clients (~/leanmig/companions, local git) into lib/engine/addons/vendor at a PINNED commit.
// Source = `git show <sha>:<path>` (committed bytes only, never the working tree). The ONLY edit is the import path of
// percolator-cli's src/lean modules -> "@percolator/lean" (which re-exports them flat). Records sha256 of source and output.
// usage: node scripts/sync-addon-clients.mjs [--check] [--repo ~/leanmig/companions] [--sha <commit>]
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";

const PINNED = "0670a1a1a5e949c2a36b2ff1f6bb37134df280cb"; // companions HEAD at sync time (14 Dec 2026)
const args = process.argv.slice(2);
const opt = (k, d) => { const i = args.indexOf(k); return i >= 0 ? args[i + 1] : d; };
const repo = opt("--repo", path.join(os.homedir(), "leanmig/companions"));
const sha = opt("--sha", PINNED);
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
const rewrite = (s) => s.replace(/from "(?:\.\.\/)+work\/percolator-cli-local\/src\/lean\/[a-z-]+\.js"/g, 'from "@percolator/lean"');
const HEADER = (src) => `// VENDORED from dcccrypto companions @ ${sha.slice(0, 12)} (${src}). Do not edit: re-run scripts/sync-addon-clients.mjs.\n// Only change vs source: percolator-cli import paths -> "@percolator/lean". See UPSTREAM.json.\n`;
const manifest = { companionsSha: sha, repo: "~/leanmig/companions (local git)", files: {} };
let bad = 0;
for (const [name, src] of Object.entries(FILES)) {
  const source = execFileSync("git", ["-C", repo, "show", `${sha}:${src}`], { maxBuffer: 1 << 24 });
  let text = rewrite(source.toString("utf8"));
  // merge duplicate "@percolator/lean" import statements is unnecessary; TS accepts several.
  const out = HEADER(src) + text;
  manifest.files[name] = { source: src, sourceSha256: h(source), outputSha256: h(out) };
  const dest = path.join(outDir, name);
  if (check) { const cur = fs.existsSync(dest) ? fs.readFileSync(dest, "utf8") : null; if (cur !== out) { console.error(`DRIFT ${name}`); bad++; } }
  else { fs.mkdirSync(outDir, { recursive: true }); fs.writeFileSync(dest, out); }
}
if (check) { const cur = JSON.parse(fs.readFileSync(path.join(outDir, "UPSTREAM.json"), "utf8")); if (JSON.stringify(cur) !== JSON.stringify(manifest)) { console.error("DRIFT UPSTREAM.json"); bad++; } console.log(bad ? `FAIL ${bad}` : "vendored addon clients match the pin"); process.exit(bad ? 1 : 0); }
fs.writeFileSync(path.join(outDir, "UPSTREAM.json"), JSON.stringify(manifest, null, 2) + "\n");
console.log(`synced ${Object.keys(FILES).length} clients @ ${sha.slice(0, 12)}`);
