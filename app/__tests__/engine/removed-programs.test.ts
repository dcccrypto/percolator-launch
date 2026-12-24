/**
 * The launch does not offer BufferTranche, position NFTs, BetaGate, PropAmm trading, EarnTranche, the long-tail vault or the reward module:
 * a manifest without their programs loads, no app code names them in the SDK, and the reviews table and partly-filled rule that stay still hold.
 */
import { describe, it, expect } from "vitest";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { Keypair } from "@solana/web3.js";
import fixture from "./fixtures/stack-manifest.rewrite-local.json";
import { leanDeploymentOf } from "@/lib/engine/lean";
import { assertDeploymentPin } from "@/lib/engine/pin";
import { addonDeploymentFromManifest, addonCapabilities } from "@/lib/engine/addons/deployment";
import { ADDON_REVIEWS, clearedForRealFunds, notPlainlyPassed, reviewFor } from "@/lib/engine/addons/review-status";
import { partlyFilled } from "@/lib/engine/flows";

const id = () => Keypair.generate().publicKey.toBase58();
/** the e2e stack's own manifest (local network), cut down to what the app offers, plus `extra` programs */
const stack = (extra: Record<string, unknown> = {}) => {
  const programs: Record<string, unknown> = { ...fixture.programs };
  for (const k of ["propamm", "prop_amm", "reward_module", "buffer_tranche", "position_custody"]) delete programs[k];
  return { ...fixture, programs: { ...programs, ...extra } };
};

describe("a manifest without the programs this app does not offer", () => {
  it("loads, pins and reports none of them", () => {
    const m = stack({});
    const d = leanDeploymentOf(m);
    expect(d.programs.propAmm).toBeUndefined();
    expect(d.programs.rewardModule).toBeUndefined();
    expect(d.programs.percolator.toBase58()).toBe(fixture.programs.percolator.id);
    expect(() => assertDeploymentPin(d, {}, "local")).not.toThrow();
    const a = addonDeploymentFromManifest(m);
    expect(Object.keys(addonCapabilities(a)).sort()).not.toContain("custody");
  });
  it("still loads with them, under either matcher name", () => {
    for (const name of ["propamm", "prop_amm"]) {
      const matcher = id(), reward = id();
      const d = leanDeploymentOf(stack({ [name]: { id: matcher }, reward_module: { id: reward }, buffer_tranche: { id: id() }, position_custody: { id: id() } }));
      expect(d.programs.propAmm?.toBase58()).toBe(matcher);
      expect(d.programs.rewardModule?.toBase58()).toBe(reward);
    }
  });
  it("still refuses a manifest that lacks a program the app needs", () => {
    const m = stack({});
    delete (m.programs as Record<string, unknown>).percolator;
    expect(() => leanDeploymentOf(m)).toThrow();
  });
});

describe("removed SDK names", () => {
  const files = (dir: string): string[] => readdirSync(dir).flatMap((n) => {
    const p = join(dir, n);
    return statSync(p).isDirectory() ? files(p) : /\.(ts|tsx)$/.test(n) ? [p] : [];
  });
  // allowed: the refusal of a gated launcher cfg (a field of the account), and the optional matcher id of the manifest
  const allowed = [/cfg\.betaGate\.equals\(PublicKey\.default\)/g, /\bpropAmm\b(?=[^\n]*)/g];
  it("appear nowhere in app/, components/lean, hooks/lean or lib/engine", () => {
    const root = process.cwd(), hits: string[] = [];
    for (const dir of ["app", "components/lean", "hooks/lean", "lib/engine"]) {
      for (const f of files(join(root, dir))) {
        let s = readFileSync(f, "utf8");
        if (f.endsWith("launcher/plans.ts")) s = s.replace(allowed[0]!, "");
        if (f.endsWith("lib/engine/lean.ts") || f.endsWith("lib/engine/pin.ts")) s = s.replace(allowed[1]!, "");
        const m = s.match(/companions\.(bufferTranche|betaGate|positionCustody|longTailVault)|betaGate|positionCustody|longTailVault|propAmm|bufferTranche/g);
        if (m) hits.push(`${f.slice(root.length + 1)}: ${[...new Set(m)].join(", ")}`);
      }
    }
    expect(hits).toEqual([]);
  });
});

describe("kept rules of the removed pages", () => {
  it("every add-on still shown has a review entry, and nothing is cleared for real funds", () => {
    expect(ADDON_REVIEWS.map((r) => r.addon).sort()).toEqual(["funding", "launcher", "limits"]);
    for (const a of ["launcher", "funding", "limits"]) expect(reviewFor(a), a).toBeDefined();
    expect(clearedForRealFunds()).toBe(false);
    expect(notPlainlyPassed()).toHaveLength(3);
  });
  it("an order that says part of it is open counts as landed", () => {
    expect(partlyFilled(new Error("The order stopped after 1 fill: 4 of 10 is open"))).toBe(true);
    expect(partlyFilled(new Error("User rejected the request."))).toBe(false);
  });
});
