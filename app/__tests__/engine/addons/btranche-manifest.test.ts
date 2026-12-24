// @vitest-environment node
/** The devnet stack manifest (public fields only) as the app reads it: RC v8c, BufferTranche, and the not-accepted LongTailVault gate. */
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { addonDeploymentFromManifest, addonCapabilities, leanManifestFromStack } from "@/lib/engine/addons/deployment";
import { deploymentFromManifest } from "@percolator/lean";
import { reviewFor, ADDON_REVIEWS } from "@/lib/engine/addons/review-status";

const man = JSON.parse(readFileSync(join(__dirname, "../fixtures/stack-manifest.devnet.public.json"), "utf8"));
const RC_V8C = "46pAXGyo8y5YwvREtgrdoE4bMBNfXxgu8t7cRUH8DFWn", RC_LEGACY = "9KMkLuwtreTzCWC7ZDD4VE6Xnwop1f9TcYou66nb1kWZ", BT = "DXaUdvt3ZHoVyRqaTx5aGkERYLX1VNqPNSdG8k1pfyiv";

describe("devnet stack manifest (public fields)", () => {
  it("carries no key material or local paths", () => {
    const s = JSON.stringify(man);
    expect(s).not.toMatch(/keyFiles|\/Users\/|keypair|secret/i);
  });
  it("the RiskController the app uses is v8c, never the retired id that accepts a stranger's InitRisk", () => {
    const d = addonDeploymentFromManifest(man);
    expect(d.risk?.program.toBase58()).toBe(RC_V8C);
    expect(man.programs.risk_controller_legacy.id).toBe(RC_LEGACY);
    expect(JSON.stringify(d)).not.toContain(RC_LEGACY);
  });
  it("BufferTranche is read from programs.buffer_tranche and enables its panel", () => {
    const d = addonDeploymentFromManifest(man);
    expect(d.bufferTranche?.program.toBase58()).toBe(BT);
    expect(addonCapabilities(d).bufferTranche).toBe(true);
    expect(addonCapabilities({}).bufferTranche).toBe(false);
  });
  it("LongTailVault is listed -> the app says 'not available'; there is no capability that offers a flow", () => {
    const d = addonDeploymentFromManifest(man), c = addonCapabilities(d);
    expect(d.longTailVault).toBeDefined();
    expect(c.longTailVaultListed).toBe(true);
    expect(Object.keys(c).filter((k) => /ltv|longtail/i.test(k))).toEqual(["longTailVaultListed"]);
    expect(reviewFor("ltv")?.state).toBe("not-passed");
    expect(addonCapabilities({}).longTailVaultListed).toBe(false);
  });
  it("the base Lean deployment (Core, dex, mint) parses through the SDK from the same file", () => {
    const base = deploymentFromManifest(leanManifestFromStack(man) as never);
    expect(base.programs.percolator.toBase58()).toBe(man.legacy.percolator);
  });
  it("review table: buffer deposits are beta-accepted, never shown as passed; nothing is cleared for real funds", () => {
    expect(reviewFor("bufferTranche")?.state).toBe("beta-accepted");
    expect(ADDON_REVIEWS.some((r) => r.state === "passed" && r.addon === "bufferTranche")).toBe(false);
  });
});
