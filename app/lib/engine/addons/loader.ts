/** Builds the add-on context on top of the base Lean adapter. Only reached when the Lean engine is selected. */
import type { Connection } from "@solana/web3.js";
import type { EngineAdapter } from "../types";
import { LeanAdapter } from "../lean";
import { addonCapabilities, addonDeploymentFromManifest, loadAddonDeployment, type AddonCapabilities } from "./deployment";
import type { AddonsContext } from "./context";

/** null when the adapter is not Lean or no add-on manifest is configured (the base journey is unaffected) */
export async function createAddonsContext(connection: Connection, adapter: EngineAdapter | null, manifest?: unknown): Promise<{ ctx: AddonsContext; caps: AddonCapabilities } | null> {
  if (!adapter || !(adapter instanceof LeanAdapter)) return null;
  const dep = manifest !== undefined ? addonDeploymentFromManifest(manifest) : await loadAddonDeployment();
  if (!dep) return null;
  return { ctx: { conn: connection, lean: adapter, dep }, caps: addonCapabilities(dep) };
}
