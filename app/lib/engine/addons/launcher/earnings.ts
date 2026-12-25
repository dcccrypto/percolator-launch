/**
 * A creator's share of the trading fees. The program keeps a market's fees in the market itself until somebody sends Launcher op 2 `Distribute`, which pays all three at once:
 * the protocol, the market's loss buffer and the creator (program: Launcher.lean handleDistribute). Anybody may send it: the price keeper does once a market holds $1 (keeper rewrite/payouts.ts), and "Claim" does it at any time.
 * The amounts come from the chain: what waits is `market.rewardAccrued`, the split is the one written in the market's launch record, what was paid before is `record.cumCreator`.
 */
import { PublicKey, TransactionInstruction } from "@solana/web3.js";
import { TOKEN_PROGRAM_ID, createAssociatedTokenAccountIdempotentInstruction, getAssociatedTokenAddressSync } from "@solana/spl-token";
import { parseMarket, companions } from "@percolator/lean";
import type { EnginePlan } from "../../types";
import type { AddonsContext } from "../context";
import { inDexOf } from "../in-dex";
import { inOurMoney } from "../my-money";

const { launcher: L } = companions;
const BPS = 10_000n;

/** what of `accrued` goes to the creator (Launcher.planCreator): the rest after the protocol's and the buffer's parts, each rounded down */
export const creatorPart = (accrued: bigint, protocolBps: bigint, bufferBps: bigint): bigint => accrued - (accrued * protocolBps) / BPS - (accrued * bufferBps) / BPS;

export interface Earnings {
  market: PublicKey; record: PublicKey; creator: PublicKey;
  /** the creator's share of the fees that wait in the market, quote atoms: what a claim pays now */
  claimable: bigint;
  /** what claims have paid the creator before, quote atoms */
  claimed: bigint;
  /** the creator's share of every fee, bps */
  shareBps: bigint;
}

/** the earnings of the markets behind `records`, keyed by market. A record or market that cannot be read is left out: it is "not known", never zero */
export async function readEarnings(ctx: AddonsContext, records: readonly PublicKey[]): Promise<Map<string, Earnings>> {
  const out = new Map<string, Earnings>(), l = ctx.dep.launcher;
  if (!l || !records.length) return out;
  const read = async (keys: PublicKey[]) => {
    const got = [];
    for (let i = 0; i < keys.length; i += 100) got.push(...(await ctx.conn.getMultipleAccountsInfo(keys.slice(i, i + 100), "confirmed")));
    return got;
  };
  const infos = await read([...records]);
  const all = records.flatMap((record, i) => {
    const a = infos[i];
    if (!a || !a.owner.equals(l.program)) return [];
    try { return [{ record, r: L.parseMarketRecord(Buffer.from(a.data)) }]; } catch { return []; }
  });
  // a market from before a move was launched under another config of the same program: its fees are the creator's all the same, when they are in our money
  const cfgs = [...new Map(all.filter((x) => !x.r.cfg.equals(l.cfg)).map((x) => [x.r.cfg.toBase58(), x.r.cfg])).values()], found = cfgs.length ? await read(cfgs) : [], dexOf = new Map<string, PublicKey>();
  cfgs.forEach((k, i) => { const a = found[i]; try { const c = a?.owner.equals(l.program) ? L.parseLauncherCfg(Buffer.from(a.data)) : null; if (c?.percolator.equals(ctx.lean.deployment.programs.percolator)) dexOf.set(k.toBase58(), c.dex); } catch { /* not a config */ } });
  const ours = await inOurMoney(ctx, [...dexOf.values()]), recs = all.filter(({ r }) => { const d = dexOf.get(r.cfg.toBase58()); return r.cfg.equals(l.cfg) || (!!d && ours(d)); });
  const markets = await read(recs.map((x) => x.r.market));
  recs.forEach(({ record, r }, i) => {
    const a = markets[i];
    if (!a || !a.owner.equals(ctx.lean.deployment.programs.percolator)) return;
    try {
      const m = parseMarket(Buffer.from(a.data));
      if (m.marketId !== r.marketId) return; // another market was made at the address since
      out.set(r.market.toBase58(), { market: r.market, record, creator: r.creator, claimable: creatorPart(m.rewardAccrued, r.protocolBps, r.bufferBps), claimed: r.cumCreator, shareBps: BPS - r.protocolBps - r.bufferBps });
    } catch { /* not a market */ }
  });
  return out;
}

/** Launcher op 2. The vendored SDK has this builder and does not export it; the account order is checked against it in __tests__/engine/addons/earnings.test.ts */
export function distributeIx(program: PublicKey, a: { cfg: PublicKey; record: PublicKey; percolator: PublicKey; dex: PublicKey; market: PublicKey; splitPda: PublicKey; mint: PublicKey; dexVault: PublicKey; protocolTok: PublicKey; creatorTok: PublicKey; tokenProgram: PublicKey; bufTok: PublicKey; bufPool: PublicKey }): TransactionInstruction {
  const r = (pubkey: PublicKey) => ({ pubkey, isSigner: false, isWritable: false }), w = (pubkey: PublicKey) => ({ pubkey, isSigner: false, isWritable: true });
  return new TransactionInstruction({
    programId: program,
    keys: [r(a.cfg), w(a.record), r(a.percolator), r(a.dex), w(a.market), r(a.splitPda), r(a.mint), w(a.dexVault), w(a.protocolTok), w(a.creatorTok), r(a.tokenProgram), w(a.bufTok), r(a.bufPool)],
    data: Buffer.from([2]),
  });
}

export const NOTHING_TO_CLAIM = "There is nothing to claim on this market yet.";

/**
 * One claim. `payer` signs and pays the network fee; the money goes to the accounts of the recorded creator, the protocol and the market's loss buffer, whoever presses.
 * A token account that does not exist yet is made first (the payer pays its rent, once).
 */
export async function planClaim(from: AddonsContext, a: { record: PublicKey; payer: PublicKey }): Promise<EnginePlan> {
  const l = from.dep.launcher;
  if (!l) throw new Error("Claiming is not available here.");
  const NOT_READ = "This market's launch record could not be read.", [ri, own] = await from.conn.getMultipleAccountsInfo([a.record, l.cfg], "confirmed");
  if (!ri || !ri.owner.equals(l.program)) throw new Error(NOT_READ);
  const rec = L.parseMarketRecord(Buffer.from(ri.data)), ci = rec.cfg.equals(l.cfg) ? own : await from.conn.getAccountInfo(rec.cfg, "confirmed");
  if (!ci || !ci.owner.equals(l.program)) throw new Error(NOT_READ);
  const cfg = L.parseLauncherCfg(Buffer.from(ci.data));
  if (!cfg.percolator.equals(from.lean.deployment.programs.percolator) || !(await inOurMoney(from, [cfg.dex]))(cfg.dex)) throw new Error("This market was not launched here.");
  const ctx = rec.cfg.equals(l.cfg) ? from : inDexOf(from, cfg.dex);
  const mi = await ctx.conn.getAccountInfo(rec.market, "confirmed");
  if (!mi) throw new Error("This market could not be read.");
  const m = parseMarket(Buffer.from(mi.data));
  if (m.rewardAccrued === 0n) throw new Error(NOTHING_TO_CLAIM);
  const vault = await ctx.lean.client.vaultAccounts(), mint = vault.mint;
  const [splitPda] = L.deriveSplitPda(l.program, a.record);
  const [bufPool] = L.deriveBufferPool(ctx.lean.deployment.programs.insuranceModule, rec.market, cfg.bufCooldown, cfg.bufDelay);
  const owners = [cfg.protocolOwner, rec.creator, splitPda];
  const [protocolTok, creatorTok, bufTok] = owners.map((o) => getAssociatedTokenAddressSync(mint, o, true));
  const toks = [protocolTok!, creatorTok!, bufTok!];
  const there = await ctx.conn.getMultipleAccountsInfo(toks, "confirmed");
  return {
    label: "claim your fees", signers: [],
    instructions: [
      ...toks.flatMap((t, i) => (there[i] ? [] : [createAssociatedTokenAccountIdempotentInstruction(a.payer, t, owners[i]!, mint)])),
      distributeIx(l.program, { cfg: rec.cfg, record: a.record, percolator: cfg.percolator, dex: cfg.dex, market: rec.market, splitPda, mint, dexVault: vault.vault, protocolTok: protocolTok!, creatorTok: creatorTok!, tokenProgram: TOKEN_PROGRAM_ID, bufTok: bufTok!, bufPool }),
    ],
  };
}

export interface FeeSplit { protocolBps: bigint; bufferBps: bigint; /** how long after asking the loss buffer can leave, slots */ bufDelay: bigint; bufCooldown: bigint }
/** the split every market launched now gets, from the launcher's config on chain */
export async function readSplit(ctx: AddonsContext): Promise<FeeSplit | null> {
  const l = ctx.dep.launcher;
  if (!l) return null;
  const a = await ctx.conn.getAccountInfo(l.cfg, "confirmed");
  if (!a || !a.owner.equals(l.program)) return null;
  const c = L.parseLauncherCfg(Buffer.from(a.data));
  return { protocolBps: c.protocolBps, bufferBps: c.bufferBps, bufDelay: c.bufDelay, bufCooldown: c.bufCooldown };
}
