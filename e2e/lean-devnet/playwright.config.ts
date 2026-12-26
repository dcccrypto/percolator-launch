/**
 * Lean devnet journey (CI devnet smoke): a fresh wallet walks the public app end to end. Not part of the default e2e run (root config ignores
 * this folder). Run: `npx playwright test -c e2e/lean-devnet` with LEAN_E2E_BASE_URL (default https://devnet.percolator.trade).
 * LEAN_E2E_CHROMIUM = path to a chromium binary when the Playwright-managed one is not installed.
 */
import { defineConfig } from "@playwright/test";

export default defineConfig({
  testDir: ".",
  testMatch: /.*\.spec\.ts/,
  fullyParallel: false,
  workers: 1,
  retries: 0,
  timeout: 40 * 60_000,
  reporter: [["list"], ["json", { outputFile: process.env.LEAN_E2E_OUT ? `${process.env.LEAN_E2E_OUT}/report.json` : "lean-devnet-report.json" }]],
  use: {
    baseURL: process.env.LEAN_E2E_BASE_URL || "https://devnet.percolator.trade",
    viewport: { width: 1360, height: 960 },
    actionTimeout: 30_000,
    navigationTimeout: 120_000,
    screenshot: "on",
    trace: "retain-on-failure",
    // LEAN_E2E_HOSTMAP=1: resolve devnet.percolator.trade to 127.0.0.1 (a local production build served on :3123 passes /api/rpc's origin check as that host)
    // the local build is then served over https with an own certificate: without https the browser gives a page no key store
    ignoreHTTPSErrors: !!process.env.LEAN_E2E_HOSTMAP,
    launchOptions: { ...(process.env.LEAN_E2E_CHROMIUM ? { executablePath: process.env.LEAN_E2E_CHROMIUM } : {}), ...(process.env.LEAN_E2E_HOSTMAP ? { args: ["--host-resolver-rules=MAP devnet.percolator.trade 127.0.0.1"] } : {}) },
  },
});
