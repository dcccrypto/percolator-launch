/** Builds the add-on context on top of the base Lean adapter. Only reached when the Lean engine is selected. */
import type { Connection } from "@solana/web3.js";
import type { EngineAdapter } from "../types";
import { LeanAdapter } from "../lean";
import { addonCapabilities, addonDeploymentFromManifest, loadAddonDeployment, type AddonCapabilities } from "./deployment";
import type { AddonsContext } from "./context";
import { stakeMarkets } from "./earn/stake";

/** the quote mint could not be read (a network failure): the add-ons are NOT off, they have not loaded yet */
export class AddonsNotLoadedError extends Error {
  constructor(cause?: unknown) { super("The add-ons are still loading: the quote token could not be read yet.", { cause }); this.name = "AddonsNotLoadedError"; }
}

/** null when the adapter is not Lean or no add-on manifest is configured (the base journey is unaffected) */
export async function createAddonsContext(connection: Connection, adapter: EngineAdapter | null, manifest?: unknown): Promise<{ ctx: AddonsContext; caps: AddonCapabilities } | null> {
  if (!adapter || !(adapter instanceof LeanAdapter)) return null;
  const dep = manifest !== undefined ? addonDeploymentFromManifest(manifest) : await loadAddonDeployment();
  if (!dep) return null;
  // every add-on panel parses and shows amounts with 6 decimals: refuse a quote mint that has another number rather than sign amounts off by 10^(d-6)
  let quoteDecimals: number;
  try { quoteDecimals = (await adapter.info()).quoteDecimals; } catch (e) { throw new AddonsNotLoadedError(e); } // a failed read says nothing about the mint: the caller retries
  if (quoteDecimals !== 6) throw new Error(`The add-ons only support a quote token with 6 decimals; this deployment's has ${quoteDecimals}, so they are switched off.`);
  const ctx: AddonsContext = { conn: connection, lean: adapter, dep };
  const caps = addonCapabilities(dep);
  // Toly's own manifest markets already carry buffer pools: staking does not need the launcher
  if (stakeMarkets(ctx).length > 0) caps.stake = true;
  return { ctx, caps };
}
