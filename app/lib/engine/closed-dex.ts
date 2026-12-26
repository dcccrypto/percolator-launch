/**
 * The closed dex: only the RiskController opens accounts in it, one for each pool and one for each seat. A wallet has no trading account of its own there: its money is in the markets it uses.
 * Its address says so (the program derives it from Core and the money's mint), so nothing has to be read or configured.
 */
import { PublicKey } from "@solana/web3.js";
import { isStackManifest } from "./addons/deployment";
import type { LeanDeployment } from "@percolator/lean";

export const closedDexOf = (riskController: PublicKey, percolator: PublicKey, mint: PublicKey): PublicKey =>
  PublicKey.findProgramAddressSync([Buffer.from("pldx"), percolator.toBuffer(), mint.toBuffer()], riskController)[0];

/** is the dex of this deployment the closed one? */
export function isClosedDex(manifest: unknown, d: Pick<LeanDeployment, "dex" | "quoteMint" | "programs">): boolean {
  const id = isStackManifest(manifest) ? (manifest as { programs?: { risk_controller?: { id?: unknown } } }).programs?.risk_controller?.id : undefined;
  return typeof id === "string" && closedDexOf(new PublicKey(id), d.programs.percolator, d.quoteMint).equals(d.dex);
}
/** a deployment with an open dex: wallets could have accounts of their own there, in several markets, and this app knows nothing of them. It does not start on one */
export const NOT_CLOSED = "This deployment is not one that this app can run on: its markets are not in a closed dex.";
