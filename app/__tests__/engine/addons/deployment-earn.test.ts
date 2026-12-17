// @vitest-environment node
/** The Earn program comes out of the stack manifest (programs.earn_tranche.id); its vaults are discovered on chain, not listed. */
import { describe, it, expect } from "vitest";
import { addonDeploymentFromManifest, addonCapabilities } from "@/lib/engine/addons/deployment";
import { addonForProgram } from "@/lib/engine/addons/errors";
import extras from "../fixtures/stack-manifest.local-extras-betagate.json";
import journey from "../fixtures/stack-manifest.local.json";

describe("Earn program in the stack manifest", () => {
  it("extras manifest: earn.program = programs.earn_tranche.id, the Earn panel is on, and the program's errors are named from the earn table", () => {
    const d = addonDeploymentFromManifest(extras);
    expect(d.earn?.program.toBase58()).toBe(extras.programs.earn_tranche.id);
    expect(addonCapabilities(d).earnTranches).toBe(true);
    expect(addonForProgram(d, extras.programs.earn_tranche.id)).toBe("tranche");
  });
  it("journey slice (no extras): no Earn program, no Earn panel; the older add-on manifest shape with a tranche list still turns it on", () => {
    const d = addonDeploymentFromManifest(journey);
    expect([d.earn, addonCapabilities(d).earnTranches]).toEqual([undefined, false]);
    const old = addonDeploymentFromManifest({ tranches: [{ program: extras.programs.earn_tranche.id, cfg: extras.singletons.earnPins }] });
    expect(addonCapabilities(old).earnTranches).toBe(true);
  });
  it("an add-on manifest with earn.program is read", () => {
    expect(addonDeploymentFromManifest({ earn: { program: extras.programs.earn_tranche.id } }).earn?.program.toBase58()).toBe(extras.programs.earn_tranche.id);
  });
});
