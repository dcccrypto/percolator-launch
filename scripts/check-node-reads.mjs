#!/usr/bin/env node
/**
 * Rent and SOL balances are numbers that ONE node states. web3.js answers 0 for a rent question that failed, and a wrong node can say anything.
 * app/lib/rent-read.ts asks and looks at the answer (rentFor, balanceAt, lamportsSaid). This check fails when a file under app/ asks a node itself and is
 * not in ALLOWED below with the reason why a wrong answer costs nobody anything. (31 Dec: 3 of a day's 6 review stops were such a read.)
 *
 *   node scripts/check-node-reads.mjs      every source file under app/ (tests left out); exit 1 with file and line
 *
 * Not seen: token balances (getTokenAccountBalance), `.lamports` of an account that was read, a method taken from the connection under another name.
 */
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const HOME = "app/lib/rent-read.ts";
/** file -> [number of direct reads, why a wrong answer does no harm]. Fewer reads than stated fails too: then lower the number. */
export const ALLOWED = {
  "app/app/api/mobile/create-market/route.ts": [3, "old mobile route, left as it was (mobile work ended 10 Dec)"],
  "app/app/api/auto-fund/route.ts": [1, "decides whether the public devnet airdrop is asked; test SOL that is not ours"],
  "app/app/api/playground/faucet/route.ts": [1, "leaves the public devnet airdrop out when the wallet has SOL"],
  "app/app/devnet-mint/devnet-mint-content.tsx": [2, "shown, and a warning before a devnet transaction"],
  "app/components/lean/addons/LaunchTokenPanel.tsx": [1, "shown, and a warning; the chain decides whether the wallet can pay"],
  "app/components/lean/app/pages/LeanWallet.tsx": [1, "shown"],
  "app/components/lean/app/start/Onboard.tsx": [1, "shown, and which step of the welcome is open"],
  "app/hooks/useCreateMarket.ts": [2, "a warning before sending, and on devnet an airdrop of test SOL; the chain decides whether the wallet can pay"],
  "app/hooks/useDevnetFaucet.ts": [1, "shown, and whether the faucet is offered"],
  "app/hooks/useSolBalance.ts": [1, "shown"],
  "app/lib/tx.ts": [1, "a warning before sending; the chain decides whether the wallet can pay"],
  "app/lib/v22/share-naming-fallback.ts": [1, "leaves the name of a share out when the wallet seems to hold too little"],
};

const NAMES = "getBalance|getBalanceAndContext|getMinimumBalanceForRentExemption";
const READ = new RegExp(`(?:\\.\\s*(?:${NAMES})|\\[\\s*["'\`](?:${NAMES})["'\`]\\s*\\])\\s*(?:\\?\\.\\s*)?(?:\\(|\\.\\s*(?:bind|call|apply)\\b)|\\bgetMinimumBalanceForRentExempt(?!ion)\\w+\\s*\\(|\\bmethod["']?\\s*:\\s*["'\`](?:getBalance|getMinimumBalanceForRentExemption)["'\`]`, "g");

/** the text with its comments blanked (same length, same lines); strings stay */
export function withoutComments(s) {
  let out = "", q = "";
  for (let i = 0; i < s.length; i++) {
    const c = s[i], two = c + s[i + 1];
    if (q) { out += c; if (c === "\\") out += s[++i] ?? ""; else if (c === q || (c === "\n" && q !== "`")) q = ""; continue; }
    if (two === "//" || two === "/*") {
      const end = two === "//" ? s.indexOf("\n", i) : s.indexOf("*/", i + 2) + 2, to = end < i + 2 ? s.length : end;
      out += s.slice(i, to).replace(/[^\n]/g, " "); i = to - 1; continue;
    }
    if (c === '"' || c === "'" || c === "`") q = c;
    out += c;
  }
  return out;
}

/** the lines of `text` that ask a node for rent or a SOL balance */
export const readsIn = (text) => { const t = withoutComments(text); return [...t.matchAll(READ)].map((m) => t.slice(0, m.index).split("\n").length); };

/** what is wrong, as lines to print. `files`: [path from the root of the repo, text] */
export function problems(files, allowed = ALLOWED) {
  const bad = [], seen = new Set();
  for (const [file, text] of files) {
    if (file === HOME) continue;
    const lines = readsIn(text), may = allowed[file]?.[0] ?? 0; if (allowed[file]) seen.add(file);
    if (lines.length > may) bad.push(`${file}:${lines.join(",")}: asks a node for rent or a SOL balance itself (${lines.length}, allowed ${may}). Use rentFor / balanceAt from ${HOME}, or say in scripts/check-node-reads.mjs why a wrong answer costs nothing.`);
    if (lines.length < may) bad.push(`${file}: ${lines.length} direct reads, the list in scripts/check-node-reads.mjs says ${may}: lower it.`);
  }
  for (const f of Object.keys(allowed)) if (!seen.has(f)) bad.push(`${f}: in the list of scripts/check-node-reads.mjs, but there is no such file: take it out.`);
  return bad;
}

const SKIP = new Set(["node_modules", ".next", "__tests__", "e2e", "public", "dist", "coverage"]);
export function sources(root) {
  const out = [];
  const walk = (dir) => {
    for (const e of readdirSync(path.join(root, dir), { withFileTypes: true })) {
      const p = `${dir}/${e.name}`;
      if (e.isDirectory()) { if (!SKIP.has(e.name)) walk(p); }
      else if (/\.(?:[cm]?[jt]s|[jt]sx)$/.test(e.name) && !/\.(?:test|spec)\.|\.d\.ts$/.test(e.name)) out.push([p, readFileSync(path.join(root, p), "utf8")]);
    }
  };
  walk("app"); return out;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const files = sources(path.dirname(path.dirname(fileURLToPath(import.meta.url)))), bad = problems(files);
  console.log(bad.length ? bad.join("\n") : `node reads: ${files.length} files, every read of rent and SOL goes through ${HOME} or is in the list`);
  process.exit(bad.length ? 1 : 0);
}
