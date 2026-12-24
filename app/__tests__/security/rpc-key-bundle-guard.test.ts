// @vitest-environment node
/**
 * v22dev 10a: no RPC provider key may reach the browser.
 *  1. lib/public-env-guard.ts (runs before `next build`) also catches PATH-token keys (Triton, QuickNode, Alchemy, ...), comma lists,
 *     and NEXT_PUBLIC_* names that say "<provider> key".
 *  2. scripts/check-bundle-rpc-keys.mjs (runs after `next build`) fails on a key-like RPC URL in .next/static.
 *  3. Source scan: no client code builds a keyed provider URL from a NEXT_PUBLIC_* variable.
 * All keys below are fake.
 */
import { mkdtempSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { describe, expect, it } from "vitest";
import { findPublicRpcKeyLeaks, urlEmbeddedKey } from "@/lib/public-env-guard";
// @ts-expect-error plain .mjs script, no type declarations
import { findBundledRpcKeys, scanDir } from "../../scripts/check-bundle-rpc-keys.mjs";

const APP = path.resolve(__dirname, "../..");
const FAKE = "Fk3y0000aaaa1111bbbb2222";

describe("public env guard: path-token keys and provider key names", () => {
  it("flags keys carried in the URL path or a provider token param", () => {
    expect(urlEmbeddedKey(`https://acme-devnet.rpcpool.com/${FAKE}`)).toBe(FAKE);
    expect(urlEmbeddedKey(`https://x.solana-devnet.quiknode.pro/${FAKE}/`)).toBe(FAKE);
    expect(urlEmbeddedKey(`https://solana-devnet.g.alchemy.com/v2/${FAKE}`)).toBe(FAKE);
    expect(urlEmbeddedKey(`https://solana-devnet.core.chainstack.com/${FAKE}`)).toBe(FAKE);
    expect(urlEmbeddedKey(`https://lb.drpc.org/ogrpc?network=solana&dkey=${FAKE}`)).toBe(FAKE);
    expect(urlEmbeddedKey(`https://solana-devnet.api.onfinality.io/rpc?apikey=${FAKE}`)).toBe(FAKE);
  });

  it("keyless endpoints and non-RPC URLs are not flagged", () => {
    for (const u of [
      "https://solana-devnet.api.onfinality.io/public",
      "wss://solana-devnet.api.onfinality.io/public-ws",
      "https://api.devnet.solana.com",
      "https://abcdefghijklmnop1234.supabase.co",
      "wss://price-ws.up.railway.app/ws?token=abc123def456ghi789", // not a provider host: an app token is out of scope here
    ])
      expect(urlEmbeddedKey(u)).toBeNull();
  });

  it("flags a NEXT_PUBLIC_*_URLS list with one keyed entry, and a raw provider-named key; leaves Supabase/analytics keys alone", () => {
    const leaks = findPublicRpcKeyLeaks({
      NEXT_PUBLIC_DEVNET_RPC_URLS: `https://api.devnet.solana.com,https://acme.rpcpool.com/${FAKE}`,
      NEXT_PUBLIC_TRITON_TOKEN: FAKE,
      NEXT_PUBLIC_QUICKNODE_API_KEY: FAKE,
      NEXT_PUBLIC_SUPABASE_ANON_KEY: "eyJhbGciOiJIUzI1NiJ9.fake",
      NEXT_PUBLIC_CF_BEACON_TOKEN: "beacon-123",
      NEXT_PUBLIC_HELIUS_WS_API_KEY: "ws-only-by-design-123456",
    }).map((l) => l.name);
    expect(leaks).toEqual(["NEXT_PUBLIC_DEVNET_RPC_URLS", "NEXT_PUBLIC_QUICKNODE_API_KEY", "NEXT_PUBLIC_TRITON_TOKEN"]);
  });
});

describe("bundle scan (scripts/check-bundle-rpc-keys.mjs)", () => {
  it("finds keyed RPC URLs in built JS and never returns the key", () => {
    const js = [
      `const a="https://devnet.helius-rpc.com/?api-key=${FAKE}";`,
      `fetch("https://acme.rpcpool.com/${FAKE}")`,
      `x="https://solana-devnet.g.alchemy.com/v2/${FAKE}"`,
      `y="https://rpc.unknown-provider.test/?apiKey=${FAKE}"`,
    ].join("\n");
    const hits = findBundledRpcKeys(js);
    expect(hits.map((h: { host: string }) => h.host).sort()).toEqual(["acme.rpcpool.com", "devnet.helius-rpc.com", "rpc.unknown-provider.test", "solana-devnet.g.alchemy.com"]);
    expect(JSON.stringify(hits)).not.toContain(FAKE);
  });

  it("ignores keyless endpoints, templates and placeholders; exempts the WS-only key value", () => {
    const js = [
      `"https://solana-devnet.api.onfinality.io/public"`,
      `"https://api.devnet.solana.com"`,
      "`https://devnet.helius-rpc.com/?api-key=${apiKey}`",
      `"https://mainnet.helius-rpc.com/?api-key=<api-key>"`,
      `"https://mainnet.helius-rpc.com/?api-key=YOUR_API_KEY_1234567890"`,
      `"https://solana-mainnet.g.alchemy.com/v2/"`,
      `"wss://devnet.helius-rpc.com/?api-key=${FAKE}"`,
    ].join("\n");
    expect(findBundledRpcKeys(js, { exempt: [FAKE] })).toEqual([]);
  });

  it("CLI: exit 1 on a bundled key (host only in the output), exit 0 when clean", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "bundle-scan-"));
    try {
      mkdirSync(path.join(dir, "chunks"));
      writeFileSync(path.join(dir, "chunks", "ok.js"), `const u="https://api.devnet.solana.com";`);
      const script = path.join(APP, "scripts/check-bundle-rpc-keys.mjs");
      const env = { ...process.env, NEXT_PUBLIC_HELIUS_WS_API_KEY: "" };
      const clean = spawnSync(process.execPath, [script, dir], { encoding: "utf8", env });
      expect(clean.status).toBe(0);
      writeFileSync(path.join(dir, "chunks", "bad.js"), `const u="https://acme.rpcpool.com/${FAKE}";`);
      const dirty = spawnSync(process.execPath, [script, dir], { encoding: "utf8", env });
      expect(dirty.status).toBe(1);
      expect(dirty.stderr).toContain("host=acme.rpcpool.com");
      expect(dirty.stderr + dirty.stdout).not.toContain(FAKE);
      expect(scanDir(dir)).toHaveLength(1);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("is wired after `next build` in the app build script", () => {
    const pkg = JSON.parse(readFileSync(path.join(APP, "package.json"), "utf8")) as { scripts: Record<string, string> };
    expect(pkg.scripts.build).toMatch(/next build && node scripts\/check-bundle-rpc-keys\.mjs/);
  });
});

describe("source scan: client code never builds a keyed provider URL from NEXT_PUBLIC_*", () => {
  function* files(dir: string): Generator<string> {
    for (const n of readdirSync(dir)) {
      if (n === "node_modules" || n === ".next" || n === "__tests__" || n === "api") continue;
      const p = path.join(dir, n);
      if (statSync(p).isDirectory()) yield* files(p);
      else if (/\.(ts|tsx)$/.test(n)) yield p;
    }
  }
  it("no client file reads process.env.NEXT_PUBLIC_HELIUS_API_KEY and builds a helius-rpc.com/?api-key= URL (useDevnetFaucet did)", () => {
    const offenders: string[] = [];
    for (const root of ["hooks", "components", "app", "lib"]) {
      for (const f of files(path.join(APP, root))) {
        const src = readFileSync(f, "utf8");
        if (/process\.env\.NEXT_PUBLIC_HELIUS_API_KEY/.test(src) && /helius-rpc\.com\/\?api-key=\$\{/.test(src)) offenders.push(path.relative(APP, f));
      }
    }
    expect(offenders).toEqual([]);
  });
});
