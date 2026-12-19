#!/usr/bin/env node
/**
 * Fail the build if the TEST-ONLY wallet adapter (lib/e2e/test-wallet.ts) ships in a browser bundle.
 *
 * The adapter is reachable only through a `process.env.NEXT_PUBLIC_E2E_TEST_WALLET === "1"` branch in
 * WalletAdapterProviderClient.tsx. A build that does NOT set that flag must contain none of its markers. With
 * NEXT_PUBLIC_E2E_TEST_WALLET=1 in the build environment (the app-journey test build) this check is skipped.
 *
 * Usage: node scripts/check-bundle-e2e-wallet.mjs [dir] [--expect-present]   (default dir: .next/static)
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const MARKERS = ["__e2eWallet", "E2E Test Wallet", "e2e-test-wallet"];
/** @returns {string[]} names of the chunks that contain any marker */
export function chunksWithMarkers(files) {
  return files.filter(([, text]) => MARKERS.some((m) => text.includes(m))).map(([name]) => name);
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
  const args = process.argv.slice(2);
  const expectPresent = args.includes("--expect-present");
  const dir = path.resolve(args.find((a) => !a.startsWith("--")) ?? path.join(here, "..", ".next", "static"));
  if (process.env.NEXT_PUBLIC_E2E_TEST_WALLET === "1" && process.env.VERCEL_ENV === "production") {
    console.error("check-bundle-e2e-wallet: NEXT_PUBLIC_E2E_TEST_WALLET=1 is set on a production build; the test wallet must never ship");
    process.exit(1);
  }
  if (!expectPresent && process.env.NEXT_PUBLIC_E2E_TEST_WALLET === "1") {
    console.log("check-bundle-e2e-wallet: skipped (this is the test build, NEXT_PUBLIC_E2E_TEST_WALLET=1)");
    process.exit(0);
  }
  const files = walk(dir).map((f) => [path.relative(dir, f), readFileSync(f, "utf8")]);
  const hit = chunksWithMarkers(files);
  if (expectPresent) {
    if (!hit.length) { console.error(`check-bundle-e2e-wallet: expected the test wallet in ${dir}, found none`); process.exit(1); }
    console.log(`check-bundle-e2e-wallet: present in ${hit.length} chunk(s) as expected`);
  } else {
    if (hit.length) { console.error(`check-bundle-e2e-wallet: the test wallet is in the bundle: ${hit.join(", ")}`); process.exit(1); }
    console.log(`check-bundle-e2e-wallet: ok (${files.length} chunks, no test-wallet marker)`);
  }
}
