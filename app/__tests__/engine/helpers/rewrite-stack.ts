/** The rewritten-Core stack manifest (captured from a local stack), presented as this build's devnet, in the closed dex of its RiskController: the app starts on no other. */
import local from "../fixtures/stack-manifest.rewrite-local.json";
import { PublicKey } from "@solana/web3.js";
import { closedDexOf } from "@/lib/engine/closed-dex";
import { LEAN_GENESIS } from "@/lib/engine/cluster";

/** the captured stack is from before the RiskController had its own dex */
const RISK = "4uQeVj5tqViQh7yWWGStvkEG1Zmhx6uasJtWCJziofM";
export const devnetStackManifest = (): Record<string, any> => {
  const m = structuredClone(local) as Record<string, any>, dex = closedDexOf(new PublicKey(RISK), new PublicKey(m.programs.percolator.id), new PublicKey(m.mint)).toBase58();
  return { ...m, network: "devnet", genesisHash: LEAN_GENESIS.devnet, programs: { ...m.programs, risk_controller: { id: RISK } }, dex, singletons: { ...m.singletons, dex }, legacy: { ...m.legacy, dex } };
};
