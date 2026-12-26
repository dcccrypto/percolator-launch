/** The rewritten-Core stack manifest (captured from a local stack), presented as this build's devnet. */
import local from "../fixtures/stack-manifest.rewrite-local.json";
import { LEAN_GENESIS } from "@/lib/engine/cluster";

export const devnetStackManifest = (): Record<string, any> => ({ ...(structuredClone(local) as Record<string, any>), network: "devnet", genesisHash: LEAN_GENESIS.devnet });
