#!/usr/bin/env node
/**
 * v22dev 10a: fail the build if an RPC provider key ended up in the BROWSER bundle.
 *
 * lib/public-env-guard.ts strips NEXT_PUBLIC_* RPC keys before `next build` inlines them. This is the second line: after the build,
 * scan every client asset under .next/static for a key-like RPC URL (a hard-coded key, a key that came in some other way, or a
 * provider whose key format the env guard does not know yet). Exit 1 on a hit. Output names the FILE and the provider HOST only;
 * the key itself is never printed.
 *
 * Exempt by design: the value of NEXT_PUBLIC_HELIUS_WS_API_KEY (PERC-469, the dedicated WS-only key) when it is set in this build's env.
 *
 * Usage: node scripts/check-bundle-rpc-keys.mjs [dir]   (default: .next/static, relative to the app dir)
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

/** Hosts of keyed RPC providers. */
const PROVIDER_HOST = String.raw`(?:[a-z0-9-]+\.)*(?:helius-rpc\.com|rpcpool\.com|quiknode\.pro|alchemy\.com|chainstack\.com|ankr\.com|getblock\.io|onfinality\.io|drpc\.org|syndica\.io)`;

/**
 * A credential: 16+ url-safe chars with at least one digit and one letter (so `api-key=`, `/public`, `/v2/` and placeholders such as
 * `<api-key>` / `YOUR_API_KEY` / `${key}` are not hits).
 */
const CRED = String.raw`(?=[A-Za-z0-9_-]*\d)(?=[A-Za-z0-9_-]*[A-Za-z])[A-Za-z0-9_-]{16,}`;

const PATTERNS = [
  // ?api-key= / ?apikey= / ?dkey= / ?token= on a provider host (Helius, OnFinality keyed, dRPC, ...)
  new RegExp(String.raw`(?:https?|wss?):\/\/(${PROVIDER_HOST})[^\s"'\`<>]*?[?&](?:api[-_]?key|apikey|dkey|access[-_]?token|token)=(${CRED})`, "gi"),
  // key in the path (Triton /<token>, QuickNode /<token>/, Alchemy /v2/<key>, Chainstack /<token>, Ankr /solana/<key>, GetBlock)
  new RegExp(String.raw`(?:https?|wss?):\/\/(${PROVIDER_HOST})(?:\/[A-Za-z0-9_.-]{1,24})*?\/(${CRED})(?=[\/?#"'\`\s]|$)`, "gi"),
  // any host: ?api-key=<cred> (the existing S3-C10 rule, now checked on the built output too)
  new RegExp(String.raw`(?:https?|wss?):\/\/([a-z0-9.-]+)[^\s"'\`<>]*?[?&](?:api[-_]?key|apikey)=(${CRED})`, "gi"),
];

const PLACEHOLDER = /your|api[-_]?key|example|placeholder|x{6,}|0{12,}/i;

/**
 * Find key-like RPC URLs in `text`. Returns `{ host }` per hit (never the key).
 * @param {string} text
 * @param {{ exempt?: string[] }} [opts]
 */
export function findBundledRpcKeys(text, opts = {}) {
  const exempt = new Set((opts.exempt ?? []).filter((s) => s && s.length >= 8));
  const hits = [];
  const seen = new Set();
  for (const re of PATTERNS) {
    re.lastIndex = 0;
    for (const m of text.matchAll(re)) {
      const host = m[1];
      const cred = m[2];
      if (!cred || exempt.has(cred) || PLACEHOLDER.test(cred)) continue;
      const k = `${host}\0${cred}`; // one hit per (host, key), however many patterns match it
      if (seen.has(k)) continue;
      seen.add(k);
      hits.push({ host });
    }
  }
  return hits;
}

function* walk(dir) {
  for (const name of readdirSync(dir)) {
    const p = path.join(dir, name);
    const st = statSync(p);
    if (st.isDirectory()) yield* walk(p);
    else if (/\.(js|mjs|cjs|html|json|map|txt)$/.test(name)) yield p;
  }
}

/** Scan a directory; returns `[{ file, host }]`. */
export function scanDir(dir, opts = {}) {
  const out = [];
  for (const file of walk(dir)) {
    for (const h of findBundledRpcKeys(readFileSync(file, "utf8"), opts)) out.push({ file: path.relative(dir, file), host: h.host });
  }
  return out;
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const appDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
  const dir = path.resolve(appDir, process.argv[2] ?? ".next/static");
  let exists = false;
  try {
    exists = statSync(dir).isDirectory();
  } catch {
    /* missing */
  }
  if (!exists) {
    console.error(`[check-bundle-rpc-keys] no build output at ${path.relative(appDir, dir) || dir}: run next build first`);
    process.exit(2);
  }
  const wsKey = (process.env.NEXT_PUBLIC_HELIUS_WS_API_KEY ?? "").trim();
  const hits = scanDir(dir, { exempt: wsKey ? [wsKey] : [] });
  if (hits.length > 0) {
    console.error(`[check-bundle-rpc-keys] SECURITY: ${hits.length} key-like RPC URL(s) in the browser bundle (keys not printed):`);
    for (const h of hits.slice(0, 20)) console.error(`  ${h.file}  host=${h.host}`);
    console.error("Use server-only APP_DEVNET_RPC_URLS / APP_MAINNET_RPC_URLS behind /api/rpc. Never a NEXT_PUBLIC_* RPC key.");
    process.exit(1);
  }
  console.log(`[check-bundle-rpc-keys] OK: no key-like RPC URL in ${path.relative(appDir, dir)}`);
}
