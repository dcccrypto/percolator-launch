/** The rewritten-Core stack manifest (captured from a local stack), presented as this build's devnet, in the closed dex of its RiskController: the app starts on no other. */
import local from "../fixtures/stack-manifest.rewrite-local.json";
import { PublicKey } from "@solana/web3.js";
import { closedDexOf } from "@/lib/engine/closed-dex";
import { LEAN_GENESIS } from "@/lib/engine/cluster";

export const devnetStackManifest = (): Record<string, any> => {
  const m = structuredClone(local) as Record<string, any>, at = (x: string) => new PublicKey(x);
  return { ...m, network: "devnet", genesisHash: LEAN_GENESIS.devnet, dex: closedDexOf(at(m.programs.risk_controller.id), at(m.programs.percolator.id ?? m.programs.percolator), at(m.quoteMint)).toBase58() };
};
