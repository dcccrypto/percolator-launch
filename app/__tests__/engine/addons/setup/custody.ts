/**
 * ADMIN / deployment step for the custody companion: custody InitConfig (the custody program's upgrade authority = the funder
 * pins Toly's Core + the canonical Dex, once). Returns this part of the AddonDeployment manifest JSON.
 */
import { PublicKey } from "@solana/web3.js";
import { initConfig, deriveCfgPda, parseCustodyCfg } from "@/lib/engine/addons/vendor/custody";
import { adminSender, type Stack } from "../harness";

export async function setupCustody(s: Stack): Promise<{ custody: { program: string } }> {
  const program = s.programs.custody.programId, core = new PublicKey(s.leanManifest.percolator), dex = new PublicKey(s.leanManifest.dex);
  const send = adminSender(s.conn, s.funder);
  const existing = await s.conn.getAccountInfo(deriveCfgPda(program)[0], "confirmed");
  if (!existing) await send([initConfig(program, { authority: s.funder.publicKey, percolator: core, dex })]);
  const cfg = parseCustodyCfg((await s.conn.getAccountInfo(deriveCfgPda(program)[0], "confirmed"))!.data as Buffer);
  if (!cfg.percolator.equals(core) || !cfg.dex.equals(dex)) throw new Error("custody config pins a different Core/Dex than this deployment");
  return { custody: { program: program.toBase58() } };
}
