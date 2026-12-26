// @vitest-environment node
/**
 * The deployment manifest the app reads is the one ~/leanmig/e2e/stack writes (schema percolator-lean-stack/1, see its README):
 * program ids, singletons, mint, dex, Pyth feeds. Fixtures are copies of that script's own output (local network).
 */
import { describe, it, expect } from "vitest";
import { PublicKey } from "@solana/web3.js";
import { deploymentFromManifest } from "@percolator/lean";
import { ownCfgs, addonDeploymentFromManifest, addonCapabilities, isStackManifest, leanManifestFromStack } from "@/lib/engine/addons/deployment";
import journey from "../fixtures/stack-manifest.local.json";
import rewrite from "../fixtures/stack-manifest.rewrite-local.json";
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
    expect(Object.keys(d.pyth?.feeds ?? {}).sort()).toEqual(["BTC", "ETH", "SOL"]);
    expect(d.pyth?.feeds.SOL).toMatchObject({ feedId: journey.pythFeeds.SOL.feedId, shard: 0, bump: journey.pythFeeds.SOL.bump });
    expect(d.pyth?.feeds.SOL.pda.toBase58()).toBe(journey.pythFeeds.SOL.pda);
    expect(d.pyth?.pushProgram.toBase58()).toBe(journey.pythPushProgram);
    expect(addonCapabilities(d)).toMatchObject({ createMarket: true, funding: true, leverageLimits: true });
  });
  it("extras: programs and keys the app does not offer are ignored", () => {
    const d = addonDeploymentFromManifest(extras);
    expect(d.launcher?.program.toBase58()).toBe(extras.programs.launcher.id);
    expect(JSON.stringify(d)).not.toContain(extras.programs.position_custody.id);
    expect(JSON.stringify(d)).not.toContain(extras.programs.betagate.id);
    expect(Object.keys(addonCapabilities(d)).sort()).toEqual(["createMarket", "funding", "leverageLimits", "tokenMarkets"]);
    expect(addonCapabilities(d).tokenMarkets).toBe(false); // that stack has no PushFeed
  });
  it("the new stack's manifest gives the base deployment through the SDK as it is: programs from `programs`, never the legacy block", () => {
    const wrong = new PublicKey(new Uint8Array(32).fill(7)).toBase58();
    const lean = deploymentFromManifest(leanManifestFromStack({ ...rewrite, legacy: { ...rewrite.legacy, percolator: wrong, dex: wrong } }));
    expect(lean.programs.percolator.toBase58()).toBe(rewrite.programs.percolator.id);
    expect(lean.programs.propAmm.toBase58()).toBe(rewrite.programs.propamm.id);
    expect(lean.dex.toBase58()).toBe(rewrite.dex);
    expect(lean.quoteMint.toBase58()).toBe(rewrite.mint);
    expect(Object.keys(lean.markets).sort()).toEqual(["BTC", "ETH", "SOL"]);
    expect(() => deploymentFromManifest(leanManifestFromStack({ ...rewrite, programs: {} }))).toThrow(/percolator/);
  });
  const coreOnly = Object.fromEntries(Object.entries(rewrite.programs).filter(([k]) => k !== "launcher" && k !== "feed_relay")) as typeof rewrite.programs;
  it("the new stack's example manifest: launcher and relay on, limits off", () => {
    expect(addonCapabilities(addonDeploymentFromManifest(rewrite))).toMatchObject({ createMarket: true, funding: true, leverageLimits: false });
  });
  it("a stack without add-on programs has every add-on capability off, with no error", () => {
    const d = addonDeploymentFromManifest({ ...rewrite, programs: coreOnly });
    expect(Object.values(addonCapabilities(d)).some(Boolean)).toBe(false);
  });
  it("each add-on program that is present turns its capability on; a launcher without its launcher cfg stays off", () => {
    const id = (n: number) => new PublicKey(new Uint8Array(32).fill(n)).toBase58();
    const programs = { ...coreOnly, risk_controller: { id: id(1) }, launcher: { id: id(3) } };
    const without = addonDeploymentFromManifest({ ...rewrite, programs, singletons: { ...rewrite.singletons, launcherCfg: null } });
    expect(addonCapabilities(without)).toMatchObject({ leverageLimits: true, createMarket: false });
    const withCfg = addonDeploymentFromManifest({ ...rewrite, programs, singletons: { ...rewrite.singletons, launcherCfg: id(4) } });
    expect(addonCapabilities(withCfg)).toMatchObject({ leverageLimits: true, createMarket: true });
    expect([withCfg.risk?.program.toBase58(), withCfg.launcher?.program.toBase58()]).toEqual([id(1), id(3)]);
  });
  it("a second launcher cfg is taken by its exact name only: an older cfg that the manifest keeps is not ours", () => {
    const id = (n: number) => new PublicKey(new Uint8Array(32).fill(n)).toBase58(), of = (more: object) => addonDeploymentFromManifest({ ...journey, singletons: { ...journey.singletons, ...more } }).launcher!;
    const own = (more: object) => ownCfgs(of(more)).map(String), A = journey.singletons.launcherCfg;
    expect(own({})).toEqual([A]); expect(own({ launcherCfgBuffer: null })).toEqual([A]);
    expect(own({ launcherCfgFirst: id(7), launcherCfgDelay300: id(8) })).toEqual([A]);
    expect(own({ launcherCfgBuffer: id(9), launcherCfgFirst: id(7) })).toEqual([A, id(9)]);
    for (const bad of ["x", 5, A]) expect(() => of({ launcherCfgBuffer: bad })).toThrow(/launcherCfgBuffer/);
    const plain = (cfgBuffer?: string) => addonDeploymentFromManifest({ launcher: { program: id(1), cfg: id(2), cfgBuffer } }).launcher!;
    expect(ownCfgs(plain(id(3))).map(String)).toEqual([id(2), id(3)]); expect(ownCfgs(plain()).map(String)).toEqual([id(2)]); expect(() => plain(id(2))).toThrow(/cfgBuffer/);
  });
  it("refuses a stack manifest of another schema, and a malformed key", () => {
    expect(() => addonDeploymentFromManifest({ ...journey, schema: "percolator-lean-stack/2" })).toThrow(/schema/);
    expect(() => addonDeploymentFromManifest({ ...journey, singletons: { ...journey.singletons, launcherCfg: "nope" } })).toThrow(/launcherCfg/);
    expect(() => leanManifestFromStack({ ...journey, programs: undefined })).toThrow(/programs/);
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
    expect((await loadAddonDeployment(fetcher(extras)))?.launcher?.cfg.toBase58()).toBe(extras.singletons.launcherCfg);
  });
});
