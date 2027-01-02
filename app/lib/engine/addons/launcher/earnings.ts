/**
 * A creator's share of the trading fees. The program keeps a market's fees in the market itself until somebody sends Launcher op 2 `Distribute`, which pays all of them at once:
 * the protocol, the market's loss buffer, the creator's liquidity in it and the creator (program: Launcher.lean handleDistribute; the split is split.ts). Anybody may send it: the price keeper does once a market holds $1 (keeper rewrite/payouts.ts), and "Claim" does it at any time.
 * The amounts come from the chain: what waits is `market.rewardAccrued`, the split is the one written in the market's launch record, what was paid before is `record.cumCreator`.
 */
import { PublicKey, SYSVAR_CLOCK_PUBKEY, TransactionInstruction } from "@solana/web3.js";
import { TOKEN_PROGRAM_ID, createAssociatedTokenAccountIdempotentInstruction, getAssociatedTokenAddressSync } from "@solana/spl-token";
import { STATUS, parseInsPool, parseMarket, companions } from "@percolator/lean";
import type { EnginePlan } from "../../types";
import type { AddonsContext } from "../context";
import { readsOf, sharedRead } from "../../poll";
import type { AtEnd } from "./at-end";
import { creatorFeeAccount, nothingThere } from "./fee-account";
import { minPoolShares, creatorBps, feeParts, isOurBufferPool, parseCfg, parseRecord, type LauncherCfg, type Split } from "./split";
import { isOurs, launcherRecordRows, ourCfgs, recordOfNow } from "./reads";
import { launcherVersion, newSharesThere } from "../views/programs-now";

const { launcher: L, riskController: RC } = companions;
type Account = { owner: PublicKey; data: Uint8Array } | null | undefined;
type Record_ = ReturnType<typeof parseRecord>;

/** the creator's pool of this market as the program looks for it (Launcher.lean lpOurs): its config at its one address, made for this very market. null = there is none, and its part goes to the creator */
function poolOf(ctx: AddonsContext, rec: Record_, a: Account): companions.riskController.RiskCfg | null {
  const risk = ctx.dep.risk?.program, p = ctx.lean.deployment;
  if (!risk || !a || !a.owner.equals(risk)) return null;
  try { const c = RC.parseRiskCfg(Buffer.from(a.data)); return c.marketId === rec.marketId && c.percolator.equals(p.programs.percolator) && c.dex.equals(p.dex) ? c : null; } catch { return null; }
}
/** can the market's loss buffer be paid (Launcher.lean bufHeld)? Only this market's own, with enough shares in it; a settled market's buffer is paid too */
function takes(ctx: AddonsContext, m: { key: PublicKey; data: Uint8Array }, a: Account, min: bigint): boolean {
  const { programs: p, dex, quoteMint } = ctx.lean.deployment;
  return isOurBufferPool({ insuranceModule: p.insuranceModule, percolator: p.percolator, dex, quoteMint }, m, a) && parseInsPool(Buffer.from(a!.data)).totalShares >= min;
}
/** `takes` by the line of the Launcher that is there. undefined: it matters which one that is, and that was not read */
function takesBy(ctx: AddonsContext, m: { key: PublicKey; data: Uint8Array }, a: Account, version: boolean | null): boolean | undefined {
  const by = (v: boolean) => takes(ctx, m, a, minPoolShares(v));
  return version !== null ? by(version) : by(true) === by(false) ? by(true) : undefined;
}
const poolKey = (ctx: AddonsContext, rec: Record_): PublicKey | null => (ctx.dep.risk ? RC.deriveRiskCfg(ctx.dep.risk.program, rec.market, rec.creator)[0] : null);

export interface Earnings {
  market: PublicKey; record: PublicKey; creator: PublicKey;
  /** the creator's share of the fees that wait in the market, quote atoms: what a claim pays now */
  claimable: bigint;
  /** what claims have paid the creator before, quote atoms */
  claimed: bigint;
  /** the creator's share of every fee, bps */
  shareBps: bigint;
  /** the share that goes into the creator's liquidity in the market, bps; what it was paid so far, and what waits for it, quote atoms */
  liquidityBps: bigint; intoLiquidity: bigint; liquidityWaits: bigint;
  /** the loss buffer's share, bps */
  bufferBps: bigint;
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
  const [infos, cfgs] = await Promise.all([read([...records]), ourCfgs(ctx)]);
  const all = records.flatMap((record, i) => {
    const a = infos[i];
    if (!a || !a.owner.equals(l.program)) return [];
    try { return [{ record, r: parseRecord(Buffer.from(a.data)) }]; } catch { return []; }
  });
  const recs = all.filter(({ r }) => isOurs(cfgs, r));
  const [markets, pools, version] = await Promise.all([read(recs.map((x) => x.r.market)), read(recs.map((x) => poolKey(ctx, x.r) ?? x.r.market)), launcherVersion(ctx)]);
  const seen = markets.map((a) => { try { return a?.owner.equals(ctx.lean.deployment.programs.percolator) ? parseMarket(Buffer.from(a.data)) : null; } catch { return null; } });
  const buffers = await read(seen.map((m, i) => m?.bufferAuth ?? recs[i]!.r.market)); // no buffer named: the market itself, which is none
  recs.forEach(({ record, r }, i) => {
    const a = markets[i], m = seen[i];
    if (!a || !m || m.marketId !== r.marketId) return; // no market, or another one was made at the address since
    try {
      const buffer = takesBy(ctx, { key: r.market, data: a.data }, buffers[i], version), pool = !!poolOf(ctx, r, pools[i]);
      const part = feeParts(r, m.rewardAccrued, { buffer: buffer === true, pool });
      // where it was not read which Launcher is there and a sum that is shown hangs on it, this market is not known
      if (buffer === undefined) { const other = feeParts(r, m.rewardAccrued, { buffer: true, pool }); if (other.creator !== part.creator || other.liquidity !== part.liquidity) return; }
      out.set(r.market.toBase58(), { market: r.market, record, creator: r.creator, claimable: part.creator, claimed: r.cumCreator, shareBps: creatorBps(r), liquidityBps: r.liquidityBps, intoLiquidity: r.cumLiquidity, liquidityWaits: part.liquidity, bufferBps: r.bufferBps });
    } catch { /* not a market */ }
  });
  return out;
}

/** Launcher op 2. The vendored SDK has this builder and does not export it; the account order is checked against it in __tests__/engine/addons/earnings.test.ts */
export function distributeIx(program: PublicKey, a: { cfg: PublicKey; record: PublicKey; percolator: PublicKey; dex: PublicKey; market: PublicKey; splitPda: PublicKey; mint: PublicKey; dexVault: PublicKey; protocolTok: PublicKey; creatorTok: PublicKey; tokenProgram: PublicKey; bufTok: PublicKey; bufPool: PublicKey; /** the market has ended and its config keeps the stakers' part: the program keeps only when asked to (1139) */ keep?: boolean; /** for a record with a part for the liquidity: the config of the creator's pool at its one address and, when the pool is there, its account */ liquidity?: { cfg: PublicKey; portfolio?: PublicKey | null } }): TransactionInstruction {
  const r = (pubkey: PublicKey) => ({ pubkey, isSigner: false, isWritable: false }), w = (pubkey: PublicKey) => ({ pubkey, isSigner: false, isWritable: true });
  return new TransactionInstruction({
    programId: program,
    keys: [r(a.cfg), w(a.record), r(a.percolator), r(a.dex), w(a.market), r(a.splitPda), r(a.mint), w(a.dexVault), w(a.protocolTok), w(a.creatorTok), r(a.tokenProgram), w(a.bufTok), r(a.bufPool), ...(a.liquidity ? [r(a.liquidity.cfg), ...(a.liquidity.portfolio ? [w(a.liquidity.portfolio)] : [])] : [])],
    data: Buffer.from(a.keep ? [2, 1] : [2]),
  });
}

export const NOT_THIS_MARKET = "This market was closed, and another one was made at its address. There is nothing to claim on the old one.";
export const NOTHING_TO_CLAIM = "There is nothing to claim on this market yet.";
export const NO_ACCOUNT_FOR_CREATOR = "The fees of this market wait: none of the creator's token accounts can take them.";
const NOT_READ = "This market's launch record could not be read.", NOT_LAUNCHED_HERE = "This market was not launched here.", NO_MARKET = "This market could not be read.";
/** the node answered, and what it said keeps this one market's claim from being made: nothing about the next one */
export const ofThisMarket = (e: unknown): boolean => e instanceof Error && [NOT_THIS_MARKET, NO_ACCOUNT_FOR_CREATOR, NOT_READ, NOT_LAUNCHED_HERE, NO_MARKET].includes(e.message);

/**
 * One claim. `payer` signs and pays the network fee; the money goes to the accounts of the recorded creator, the protocol and the market's loss buffer, whoever presses.
 * A token account that does not exist yet is made first (the payer pays its rent, once). So is another account of the creator's when their usual one cannot take the money (fee-account.ts).
 */
export async function planClaim(ctx: AddonsContext, a: { record: PublicKey; payer: PublicKey }): Promise<EnginePlan> {
  const l = ctx.dep.launcher;
  if (!l) throw new Error("Claiming is not available here.");
  const ri = await ctx.conn.getAccountInfo(a.record, "confirmed");
  if (!ri || !ri.owner.equals(l.program)) throw new Error(NOT_READ);
  const rec = parseRecord(Buffer.from(ri.data)), ci = await ctx.conn.getAccountInfo(rec.cfg, "confirmed");
  if (!ci || !ci.owner.equals(l.program)) throw new Error(NOT_READ);
  const cfg = parseCfg(Buffer.from(ci.data));
  if (!cfg.percolator.equals(ctx.lean.deployment.programs.percolator) || !cfg.dex.equals(ctx.lean.deployment.dex)) throw new Error(NOT_LAUNCHED_HERE);
  const at = rec.liquidityBps > 0n ? RC.deriveRiskCfg(cfg.riskController, rec.market, rec.creator)[0] : null;
  const [mi, pi] = await ctx.conn.getMultipleAccountsInfo([rec.market, ...(at ? [at] : [])], "confirmed");
  if (!mi) throw new Error(NO_MARKET);
  const m = parseMarket(Buffer.from(mi.data));
  // another market was made at this address since: the program pays nothing on the old one's record (910)
  if (m.marketId !== rec.marketId) throw new Error(NOT_THIS_MARKET);
  if (m.rewardAccrued === 0n) throw new Error(NOTHING_TO_CLAIM);
  const vault = await ctx.lean.client.vaultAccounts(), mint = vault.mint;
  const [splitPda] = L.deriveSplitPda(l.program, a.record);
  const [bufPool] = L.deriveBufferPool(ctx.lean.deployment.programs.insuranceModule, rec.market, cfg.bufCooldown, cfg.bufDelay);
  const owners = [cfg.protocolOwner, splitPda];
  const [protocolTok, transit] = owners.map((o) => getAssociatedTokenAddressSync(mint, o, true));
  // while something is held for an ended market's stakers, the program takes no other account than the one that holds it (908)
  const bufTok = rec.kept > 0n ? rec.keptAt : transit;
  const [there, creator] = await Promise.all([ctx.conn.getMultipleAccountsInfo([protocolTok!, bufTok!], "confirmed"), creatorFeeAccount(ctx.conn, { payer: a.payer, creator: rec.creator, mint })]);
  if (!creator) throw new Error(NO_ACCOUNT_FOR_CREATOR);
  // the account that holds something is there, whatever this node says, and it is not made here: it need not be the usual one
  const make = (i: number) => (nothingThere(there[i]) && !(i === 1 && rec.kept > 0n) ? [createAssociatedTokenAccountIdempotentInstruction(a.payer, [protocolTok!, bufTok!][i]!, owners[i]!, mint)] : []);
  // those that are not the payer's own, whose rent the payer does not see again. One that stands in two places (a creator who is the protocol's owner) is opened once
  const others = [...owners.flatMap((o, i) => (nothingThere(there[i]) && !o.equals(a.payer) ? [[protocolTok!, bufTok!][i]!] : [])), ...(creator.opens && !rec.creator.equals(a.payer) ? [creator.account] : [])];
  const opens = new Set(others.map(String)).size;
  return {
    label: "claim your fees", signers: [], ...(opens ? { opens } : {}), ...(creator.once ? { once: creator.once } : {}), ...(creator.account.equals(getAssociatedTokenAddressSync(mint, rec.creator, true)) ? {} : { aside: true }),
    instructions: [
      ...make(0), ...creator.setup, ...make(1),
      distributeIx(l.program, { cfg: rec.cfg, record: a.record, percolator: cfg.percolator, dex: cfg.dex, market: rec.market, splitPda, mint, dexVault: vault.vault, protocolTok: protocolTok!, creatorTok: creator.account, tokenProgram: TOKEN_PROGRAM_ID, bufTok: bufTok!, bufPool, keep: cfg.keepsAtEnd && m.status === STATUS.RESOLVED, ...(at ? { liquidity: { cfg: at, portfolio: poolOf(ctx, rec, pi)?.lpPortfolio } } : {}) }),
    ],
  };
}

/** the launch record of the market that is at this address now, when it is one of our launcher's */
async function recordAt(ctx: AddonsContext, market: PublicKey, marketId: bigint): Promise<{ rec: Record_; record: PublicKey } | undefined> {
  const l = ctx.dep.launcher; if (!l) return undefined;
  const [cfgs, rows] = await Promise.all([ourCfgs(ctx), launcherRecordRows(ctx.conn, l.program)]);
  return recordOfNow(rows.flatMap((r) => { try { const rec = parseRecord(Buffer.from(r.account.data)); return rec.market.equals(market) && isOurs(cfgs, rec) ? [{ rec, record: r.pubkey }] : []; } catch { return []; } }), marketId);
}

/**
 * The same payout in front of a deposit into the market's loss buffer, or of a way out of it: whoever comes in while fees wait would have a share of what was earned before them, and whoever leaves
 * would go without theirs. null: nothing waits, the market is not one of our launcher's, or none of the creator's accounts can take their part (a stake does not wait for the creator).
 * `stays`: called for the last two, and for a node that answers nothing for the market, where fees may wait and this press cannot pay them out
 */
export async function planPayoutFirst(ctx: AddonsContext, a: { market: PublicKey; payer: PublicKey }, stays?: () => void): Promise<EnginePlan | null> {
  if (!ctx.dep.launcher) return null;
  const mi = await ctx.conn.getAccountInfo(a.market, "confirmed");
  if (!mi) { stays?.(); return null; } // the press read it a moment ago: a node behind, and not a market with nothing waiting
  const row = await recordAt(ctx, a.market, parseMarket(Buffer.from(mi.data)).marketId);
  if (!row) { stays?.(); return null; }
  return planClaim(ctx, { record: row.record, payer: a.payer }).catch((e: unknown) => {
    if (e instanceof Error && e.message === NO_ACCOUNT_FOR_CREATOR) { stays?.(); return null; }
    if (e instanceof Error && e.message === NOTHING_TO_CLAIM) return null;
    throw e;
  });
}

/** of our configs, those that keep the stakers' part in an ended market. What a config says never changes, so they are read once an hour */
async function keepingCfgs(ctx: AddonsContext): Promise<readonly PublicKey[]> {
  const l = ctx.dep.launcher; if (!l) return [];
  const cfgs = (await ourCfgs(ctx)).filter(Boolean);
  if (!cfgs.length) return [];
  const got = await sharedRead(`${readsOf(ctx.conn)}keeps:${cfgs.join()}`, 3_600_000, () => ctx.conn.getMultipleAccountsInfo([...cfgs], "confirmed"), (x) => x.every(Boolean));
  return cfgs.filter((_, i) => { const a = got[i]; if (!a || !a.owner.equals(l.program)) return false; try { return parseCfg(Buffer.from(a.data)).keepsAtEnd; } catch { return false; } });
}

/**
 * `fees`: what waits in the market. `toBuffer`: what of it a payout now puts into the loss buffer; null: this site has no payout for this market (not our launcher's).
 * For what a leaver may lose, neither of which a second read can lower: `settled`, the market's own status; `atMost`, what of the fees its record gives the loss buffer; null: no record was read.
 * `atEnd`: the market has ended and keeps the stakers' part (at-end.ts). `keeps`: it has not ended and will keep it.
 * `keptUnread`: it has ended and may keep something, and what was not read: the record, its config, or that config among ours. `part`: what is kept, where the record says.
 * `unread`: which Launcher is there was not read, and what is said here depends on it: `resolved` and `toBuffer` are then the answers that promise less. `unreadPart`: `toBuffer` is one of them,
 * the line that says whether the fund is paid being that Launcher's
 */
export interface Waiting { resolved: boolean; fees: bigint; toBuffer: bigint | null; settled: boolean; atMost: bigint | null; unread?: true; unreadPart?: true; atEnd?: AtEnd; keeps?: true; keptUnread?: { part?: bigint } }
/** from the market's account as it was read. null: the market with this number is not there. `part`: also work out the buffer's part, which takes the launch records.
 * The launcher names the Clock sysvar as `rentTo` of a market of a config that keeps, and of no other: such a market is never closed, and the program keeps nothing for one that can be */
export async function waitingIn(ctx: AddonsContext, market: PublicKey, marketId: bigint, a: Account, part: boolean): Promise<Waiting | null> {
  if (!a || !a.owner.equals(ctx.lean.deployment.programs.percolator)) return null;
  const m = parseMarket(Buffer.from(a.data));
  if (m.marketId !== marketId) return null;
  // only the launcher names the Clock, for a market of a config that keeps: any other has nothing kept for it, and that is known from the market alone
  const stays = !!m.rentTo?.equals(SYSVAR_CLOCK_PUBKEY);
  if (stays && m.status === STATUS.RESOLVED) {
    const keeping = await keepingCfgs(ctx), row = await recordAt(ctx, market, marketId);
    // the list of records is kept for a while; what is held moves with every payout and every way out, so it is read now
    const now = row ? await ctx.conn.getAccountInfo(row.record, "confirmed") : null, rec = now ? parseRecord(Buffer.from(now.data)) : null;
    const fees = m.rewardAccrued;
    if (row && rec && keeping.some((c) => c.equals(rec.cfg))) {
      // a config that keeps exists under no Launcher but the one whose floor is 2,000 shares (MIN_POOL_SHARES): which one is there is not asked
      const [pool, newShares] = await Promise.all([m.bufferAuth && fees ? ctx.conn.getAccountInfo(m.bufferAuth, "confirmed") : null, fees ? newSharesThere(ctx) : false]);
      const part = fees ? feeParts(rec, fees, { buffer: takes(ctx, { key: market, data: a.data }, pool, minPoolShares(newShares)), pool: false }).buffer : 0n;
      // its pool's program may count the request's limit also after the end: then the page must not promise more
      return { resolved: false, settled: true, fees, toBuffer: 0n, atMost: fees ? feeParts(rec, fees, { buffer: true, pool: false }).buffer : 0n, atEnd: { record: row.record, cfg: rec.cfg, ...(rec.kept > 0n ? { keptAt: rec.keptAt } : {}), kept: rec.kept + part, unsplit: fees } };
    }
    // a node that answers a list in part, or not for the config, must not turn this into a market that keeps nothing. A payout in front puts nothing into the buffer here
    const own = rec ? feeParts(rec, fees, { buffer: true, pool: false }).buffer : null, none = fees === 0n;
    return { resolved: false, settled: true, fees, toBuffer: row || none ? 0n : null, atMost: none ? 0n : own, keptUnread: rec ? { part: rec.kept + own! } : {} };
  }
  // the request's limit is lifted by the InsuranceModule of the same update as the launcher
  const settled = m.status === STATUS.RESOLVED, update = settled ? await launcherVersion(ctx) : false, resolved = update === true, fees = m.rewardAccrued, none = fees === 0n ? 0n : null, will = stays && !settled ? { keeps: true as const } : {};
  const unread = update === null ? { unread: true as const } : {};
  if (fees === 0n || !part) return { resolved, settled, fees, toBuffer: none, atMost: none, ...unread, ...will };
  const row = await recordAt(ctx, market, marketId);
  if (!row) return { resolved, settled, fees, toBuffer: null, atMost: null, ...unread, ...will };
  const [pool, version] = await Promise.all([m.bufferAuth ? ctx.conn.getAccountInfo(m.bufferAuth, "confirmed") : null, launcherVersion(ctx)]);
  const buffer = (there: boolean) => feeParts(row.rec, fees, { buffer: there, pool: false }).buffer;
  const qualifies = takesBy(ctx, { key: market, data: a.data }, pool, version);
  return { resolved, settled, fees, toBuffer: buffer(qualifies === true), atMost: buffer(true), ...unread, ...(qualifies === undefined ? { unread: true as const, unreadPart: true as const } : {}), ...will };
}

/** the launcher config that every new market is made under, or `of`, the one a market's record names, read from the chain. The program copies its split into the market's record for good */
export async function launchCfg(ctx: AddonsContext, of?: PublicKey): Promise<{ key: PublicKey; cfg: LauncherCfg }> {
  const l = ctx.dep.launcher;
  if (!l) throw new Error("no launcher is configured for this deployment");
  const key = of ?? l.cfg, a = await ctx.conn.getAccountInfo(key, "confirmed");
  if (!a || !a.owner.equals(l.program)) throw new Error("the launcher config account is missing or not owned by the launcher program");
  return { key, cfg: parseCfg(Buffer.from(a.data)) };
}

export interface FeeSplit extends Split { /** how long after asking the loss buffer can leave, slots */ bufDelay: bigint; bufCooldown: bigint }
/** the split a market launched now gets */
export async function readSplit(ctx: AddonsContext): Promise<FeeSplit> {
  const { protocolBps, bufferBps, liquidityBps, bufDelay, bufCooldown } = (await launchCfg(ctx)).cfg;
  return { protocolBps, bufferBps, liquidityBps, bufDelay, bufCooldown };
}
