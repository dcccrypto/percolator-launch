// @vitest-environment node
/**
 * The deployment manifest the app reads is the one ~/leanmig/e2e/stack writes (schema percolator-lean-stack/1, see its README):
 * program ids, singletons, mint, dex, Pyth feeds. Fixtures are copies of that script's own output (local network).
 */
import { describe, it, expect } from "vitest";
import { PublicKey } from "@solana/web3.js";
import { deploymentFromManifest } from "@percolator/lean";
import { addonDeploymentFromManifest, addonCapabilities, isStackManifest, leanManifestFromStack } from "@/lib/engine/addons/deployment";
import journey from "../fixtures/stack-manifest.local.json";
import extras from "../fixtures/stack-manifest.local-extras-betagate.json";

describe("stack manifest (percolator-lean-stack/1)", () => {
  it("is recognised by its schema tag; the older add-on manifest shape is not", () => {
    expect(isStackManifest(journey)).toBe(true);
    expect(isStackManifest({ launcher: { program: "x", cfg: "y" } })).toBe(false);
    expect(isStackManifest(null)).toBe(false);
  });
  it("journey slice: launcher + cfg + registry, FeedRelay + root, RiskController, Pyth sponsored feeds; no extras", () => {
    const d = addonDeploymentFromManifest(journey);
    expect(d.launcher?.program.toBase58()).toBe(journey.programs.launcher.id);
    expect(d.launcher?.cfg.toBase58()).toBe(journey.singletons.launcherCfg);
    expect(d.launcher?.feedRegistry?.toBase58()).toBe(journey.singletons.launcherFeedRegistry);
    expect(d.feedRelay?.toBase58()).toBe(journey.programs.feed_relay.id);
    expect(d.relayRoot?.toBase58()).toBe(journey.singletons.relayRoot);
    expect(d.risk?.program.toBase58()).toBe(journey.programs.risk_controller.id);
    expect(d.custody).toBeUndefined();
    expect(d.betaGate).toBeUndefined();
    expect(Object.keys(d.pyth?.feeds ?? {}).sort()).toEqual(["BTC", "ETH", "SOL"]);
    expect(d.pyth?.feeds.SOL).toMatchObject({ feedId: journey.pythFeeds.SOL.feedId, shard: 0, bump: journey.pythFeeds.SOL.bump });
    expect(d.pyth?.feeds.SOL.pda.toBase58()).toBe(journey.pythFeeds.SOL.pda);
    expect(d.pyth?.pushProgram.toBase58()).toBe(journey.pythPushProgram);
    expect(addonCapabilities(d)).toMatchObject({ createMarket: true, funding: true, leverageLimits: true, custody: false, earnTranches: false });
  });
  it("extras + betagate: custody, BetaGate program + cfg, buffer tranche / LTV / earn ids", () => {
    const d = addonDeploymentFromManifest(extras);
    expect(d.custody?.program.toBase58()).toBe(extras.programs.position_custody.id);
    expect(d.betaGate?.cfg.toBase58()).toBe(extras.singletons.betaGateCfg);
    expect(d.betaGate?.program?.toBase58()).toBe(extras.programs.betagate.id);
    expect(addonCapabilities(d).custody).toBe(true);
  });
  it("the same file gives the base Lean deployment (programs, dex, mint) through the SDK's own parser", () => {
    const lean = deploymentFromManifest(leanManifestFromStack(journey));
    expect(lean.programs.percolator.toBase58()).toBe(journey.programs.percolator.id);
    expect(lean.programs.percolatorVault.toBase58()).toBe(journey.programs.percolator_vault.id);
    expect(lean.dex.toBase58()).toBe(journey.singletons.dex);
    expect(lean.quoteMint.toBase58()).toBe(journey.singletons.quoteMint);
    expect(lean.quoteMint.toBase58()).toBe(journey.mint);
    expect(Object.keys(lean.markets)).toEqual([]); // markets are created through the launcher
  });
  it("refuses a stack manifest of another schema / without the launcher singletons, and a malformed key", () => {
    expect(() => addonDeploymentFromManifest({ ...journey, schema: "percolator-lean-stack/2" })).toThrow(/schema/);
    expect(() => addonDeploymentFromManifest({ ...journey, singletons: { ...journey.singletons, launcherCfg: "nope" } })).toThrow(/launcherCfg/);
    expect(() => leanManifestFromStack({ ...journey, legacy: undefined })).toThrow(/legacy/);
  });
  it("the older add-on manifest shape still loads (relay root absent)", () => {
    const k = new PublicKey(new Uint8Array(32).fill(3)).toBase58();
    const d = addonDeploymentFromManifest({ launcher: { program: k, cfg: k }, feedRelay: k, risk: { program: k } });
    expect(d.launcher?.feedRegistry).toBeUndefined();
    expect(d.relayRoot).toBeUndefined();
  });
});

import { loadAddonDeployment } from "@/lib/engine/addons/deployment";
import { afterEach, beforeEach, vi } from "vitest";
describe("loadAddonDeployment from the stack manifest", () => {
  afterEach(() => { vi.unstubAllEnvs(); });
  beforeEach(() => { vi.stubEnv("NEXT_PUBLIC_LEAN_CLUSTER", "local"); }); // the fixtures are local-network manifests: the cluster guard (lib/engine/cluster.ts) must be told
  const fetcher = (body: unknown) => (async () => ({ ok: true, status: 200, json: async () => body })) as unknown as typeof fetch;
  it("uses the Lean deployment manifest when it is a stack manifest and no add-on manifest is set", async () => {
    vi.stubEnv("NEXT_PUBLIC_LEAN_DEPLOYMENT_URL", "/stack.json");
    const d = await loadAddonDeployment(fetcher(journey));
    expect(d?.launcher?.program.toBase58()).toBe(journey.programs.launcher.id);
  });
  it("a plain Toly manifest at the Lean URL means no add-ons; an explicit add-on URL wins", async () => {
    vi.stubEnv("NEXT_PUBLIC_LEAN_DEPLOYMENT_URL", "/lean.json");
    expect(await loadAddonDeployment(fetcher({ abi: "v2" }))).toBeNull();
    vi.stubEnv("NEXT_PUBLIC_LEAN_ADDONS_URL", "/addons.json");
    expect((await loadAddonDeployment(fetcher(extras)))?.betaGate?.cfg.toBase58()).toBe(extras.singletons.betaGateCfg);
  });
});
