// @vitest-environment node
/** The post-build guards: check-bundle-buffer skips unless the build is Lean; check-bundle-e2e-wallet refuses the test wallet on a production build. */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { spawnSync } from "node:child_process";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

const script = (n: string) => path.join(process.cwd(), "scripts", n);
const run = (n: string, args: string[], env: Record<string, string>) => {
  const e = { ...process.env, ...env };
  for (const k of ["NEXT_PUBLIC_PERCOLATOR_ENGINE", "NEXT_PUBLIC_E2E_TEST_WALLET", "VERCEL_ENV"]) if (!(k in env)) delete e[k];
  const r = spawnSync(process.execPath, [script(n), ...args], { env: e, encoding: "utf8" });
  return { code: r.status, out: `${r.stdout}${r.stderr}` };
};
let clean: string, polyfillNoBigInt: string, marked: string, root: string;
beforeAll(() => {
  root = mkdtempSync(path.join(tmpdir(), "bundle-"));
  const mk = (name: string, body: string) => { const d = path.join(root, name); mkdirSync(d); writeFileSync(path.join(d, "a.js"), body); return d; };
  clean = mk("clean", "console.log(1)");
  polyfillNoBigInt = mk("poly", "B.prototype.readUInt16LE = function(){};");
  marked = mk("marked", "window.__e2eWallet = 1");
});
afterAll(() => rmSync(root, { recursive: true, force: true }));

describe("check-bundle-buffer", () => {
  it("skips (exit 0) on a default build: engine unset, empty or rust, no dir argument", () => {
    for (const env of [{}, { NEXT_PUBLIC_PERCOLATOR_ENGINE: "" }, { NEXT_PUBLIC_PERCOLATOR_ENGINE: "rust" }]) {
      const r = run("check-bundle-buffer.mjs", [], env);
      expect(r.code).toBe(0); expect(r.out).toMatch(/skipped/);
    }
  });
  it("checks on a Lean build (any case / spaces): a polyfill without the BigInt accessors fails, no polyfill at all fails", () => {
    const r = run("check-bundle-buffer.mjs", [polyfillNoBigInt], { NEXT_PUBLIC_PERCOLATOR_ENGINE: " Lean " });
    expect(r.code).toBe(1); expect(r.out).toMatch(/without readBigUInt64LE/);
    expect(run("check-bundle-buffer.mjs", [clean], { NEXT_PUBLIC_PERCOLATOR_ENGINE: "lean" }).code).toBe(1);
  });
  it("an explicit dir argument is checked even when the engine is unset", () => {
    expect(run("check-bundle-buffer.mjs", [polyfillNoBigInt], {}).code).toBe(1);
  });
});

describe("check-bundle-e2e-wallet", () => {
  it("fails a production build that has NEXT_PUBLIC_E2E_TEST_WALLET=1, before the test-build skip", () => {
    const r = run("check-bundle-e2e-wallet.mjs", [clean], { NEXT_PUBLIC_E2E_TEST_WALLET: "1", VERCEL_ENV: "production" });
    expect(r.code).toBe(1); expect(r.out).toMatch(/must never ship/);
  });
  it("the flag on a non-production build is the test build: skipped (exit 0)", () => {
    for (const env of [{ NEXT_PUBLIC_E2E_TEST_WALLET: "1" }, { NEXT_PUBLIC_E2E_TEST_WALLET: "1", VERCEL_ENV: "preview" }]) {
      const r = run("check-bundle-e2e-wallet.mjs", [marked], env);
      expect(r.code).toBe(0); expect(r.out).toMatch(/skipped/);
    }
  });
  it("without the flag, a production bundle with a test-wallet marker fails and a clean one passes", () => {
    expect(run("check-bundle-e2e-wallet.mjs", [marked], { VERCEL_ENV: "production" }).code).toBe(1);
    expect(run("check-bundle-e2e-wallet.mjs", [clean], { VERCEL_ENV: "production" }).code).toBe(0);
  });
});
