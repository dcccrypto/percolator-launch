/**
 * ADMIN / deployment step for the launcher: InitLauncher, signed by the funder = the launcher program's upgrade authority
 * (companions/e2e/launcher-e2e.ts section L0). User steps do NOT live here.
 */
import { Keypair, PublicKey } from "@solana/web3.js";
import { adminSender, newProgAcct, type Stack } from "../harness";
import { LAUNCHER_CFG_SIZE, initLauncher } from "@/lib/engine/addons/vendor/launcher";
import { parseAdapterFeed } from "@/lib/engine/addons/launcher/plans";

export interface LauncherSetupOpts { protocolBps?: bigint; bufferBps?: bigint; lpBps?: bigint; minTradeFeeBps?: bigint; bufCooldown?: bigint; bufDelay?: bigint; feedOwners?: PublicKey[]; /** default = the deployment's FeedRelay program (class 1 on); null = a launcher WITHOUT the relay (class-1 launches are refused 913) */ feedRelay?: PublicKey | null }
export const LAUNCHER_DEFAULTS = { protocolBps: 2000n, bufferBps: 1200n, lpBps: 3200n, minTradeFeeBps: 5n, bufCooldown: 0n, bufDelay: 300n } as const;

/** creates one LauncherCfg. Returns the AddonDeployment part and the protocol owner key (guardian of the protocol's share). */
export async function setupLauncher(s: Stack, o: LauncherSetupOpts = {}) {
  const m = s.leanManifest, send = adminSender(s.conn, s.funder);
  const P = s.programs.launcher.programId;
  const btcAdapter = new PublicKey(m.markets.BTC.adapterCfg);
  const feedOwner = parseAdapterFeed((await s.conn.getAccountInfo(btcAdapter, "confirmed"))!.data as Buffer).owner; // the feed owner Toly's own BTC market uses
  const protocolOwner = Keypair.generate();
  const cfg = await newProgAcct(s.conn, s.funder, P, LAUNCHER_CFG_SIZE);
  const d = { ...LAUNCHER_DEFAULTS, ...o };
  await send([cfg.ix, initLauncher(P, {
    cfg: cfg.key, percolator: new PublicKey(m.percolator), dex: new PublicKey(m.dex), protocolOwner: protocolOwner.publicKey,
    insuranceModule: new PublicKey(m.insuranceModule), oracleAdapter: new PublicKey(m.oracleAdapter), percolatorVault: new PublicKey(m.percolatorVault),
    protocolBps: d.protocolBps, bufferBps: d.bufferBps, lpBps: d.lpBps, minTradeFeeBps: d.minTradeFeeBps, bufCooldown: d.bufCooldown, bufDelay: d.bufDelay,
    feedOwners: o.feedOwners ?? [feedOwner], authority: s.funder.publicKey, feedRelay: o.feedRelay === null ? undefined : (o.feedRelay ?? s.programs.feed_relay.programId),
  })], [cfg.kp]);
  return { launcher: { program: P.toBase58(), cfg: cfg.key.toBase58() }, feedRelay: s.programs.feed_relay.programId.toBase58(), protocolOwner, feedOwner };
}
