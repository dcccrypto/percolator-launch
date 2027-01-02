/**
 * Chain reads + plans for the market-limits views: FeedRelay funding (read, crank with the relay root, crankLanded read-back) and the RiskController
 * (the one controller of a market, read, crank, trade, close through the SDK's exit planner).
 * Plans return EnginePlan; flows go through runPlan (one wallet prompt per call).
 */
import { PublicKey, type TransactionInstruction } from "@solana/web3.js";
import { STATUS, parseMarket, parsePortfolio, companions, readMarketCreator, readRiskCfg, simulateRefresh, type Market, type Portfolio } from "@percolator/lean";
import type { AddonsContext, AddonFlowDeps } from "../context";
import { runPlan } from "../context";
import type { EnginePlan } from "../../types";
import { scanAccounts } from "../../scan";
import type { FundingMarket } from "./funding";
import type { LimitsInput } from "./limits";
import { slotsAge } from "./market-stale";
import { writeOff } from "./broke";
import { formatUnits } from "../../units";
import type { RelayCfg } from "./types";
import { ourCfgs } from "../launcher/reads";

const { feedRelay: F, riskController: RC, riskExit: RX } = companions;
type RiskCfg = companions.riskController.RiskCfg;
export const RELAY_CFG_SIZE = F.RELAY_CFG_SIZE, RC_CFG_SIZE = RC.RC_CFG_SIZE;

const bytes = (i: { data: Uint8Array } | null, what: string): Buffer => { if (!i) throw new Error(`${what}: account not found`); return Buffer.from(i.data); };

// ------------------------------------------------------------------ FeedRelay
/** the relay that drives a market is the one whose address signs for its oracle authority. Anybody can make another that names the market, and one of a market that was closed at this address stays on the chain */
export const drives = (prog: PublicKey, relay: PublicKey, market: { data: Uint8Array } | null | undefined): boolean => { try { return !!market && parseMarket(Buffer.from(market.data)).oracleAuth.equals(F.deriveRelayPda(prog, relay)[0]); } catch { return false; } };
export async function discoverRelayCfg(ctx: AddonsContext, market: PublicKey): Promise<{ address: PublicKey; cfg: RelayCfg } | null> {
  const prog = ctx.dep.feedRelay;
  if (!prog) return null;
  const [rows, info] = await Promise.all([scanAccounts(ctx.conn, prog, [{ dataSize: RELAY_CFG_SIZE }, { memcmp: { offset: 232, bytes: market.toBase58() } }]), ctx.conn.getAccountInfo(market, "confirmed")]);
  for (const r of rows) {
    if (!drives(prog, r.pubkey, info)) continue;
    let cfg: RelayCfg;
    try { cfg = F.parseRelayCfg(Buffer.from(r.account.data)); } catch { continue; }
    if (cfg.mode === 1 && cfg.market.equals(market)) return { address: r.pubkey, cfg };
  }
  return null;
}

export const relayCfgHalted = (cfg: RelayCfg | null, market: PublicKey): boolean => !!cfg && cfg.mode === 1 && cfg.market.equals(market) && cfg.halt !== 0;

/** a listed market whose account no longer exists or is no longer a market (closed): one such market must not take the whole list down with it */
export class MarketGone extends Error { constructor(readonly market: PublicKey) { super("market: account not found"); this.name = "MarketGone"; } }

export async function readFundingInput(ctx: AddonsContext, market: PublicKey, known?: { address: PublicKey; cfg: RelayCfg } | null): Promise<{ relay: RelayCfg | null; relayAddress: PublicKey | null; market: FundingMarket; nowSlot: bigint }> {
  const [info, found, slot] = await Promise.all([ctx.conn.getAccountInfo(market, "confirmed"), known === undefined ? discoverRelayCfg(ctx, market) : Promise.resolve(known), ctx.conn.getSlot("confirmed")]);
  if (!info || !info.owner.equals(ctx.lean.deployment.programs.percolator)) throw new MarketGone(market); // gone, or only lamports sent to its address
  const data = bytes(info, "market");
  let m: ReturnType<typeof parseMarket>;
  try { m = parseMarket(data); } catch { throw new MarketGone(market); } // closed in place (magic overwritten, rent sent back): not a market any more
  return {
    relay: found?.cfg ?? null, relayAddress: found?.address ?? null, nowSlot: BigInt(slot),
    market: {
      markPrice: m.markPrice, lastOracleSlot: m.lastOracleSlot, maxMoveBps: m.maxMoveBps, fundingCfg: m.fundingCfg, oiLong: m.oiLong, oiShort: m.oiShort,
      rawBasisLong: m.rawBasisLong, rawBasisShort: m.rawBasisShort, maxStaleness: m.maxStaleness, premiumRaw: m.premiumEwma, status: m.status,
    },
  };
}

/** the pool behind a market: its RiskController config and the account of its liquidity */
export type PoolAt = Pick<companions.poolOrders.Pool, "cfg" | "lpPortfolio">;
const poolAt = async (ctx: AddonsContext, market: PublicKey): Promise<PoolAt | null> => { const r = await discoverRiskCfg(ctx, market); return r && { cfg: r.address, lpPortfolio: r.cfg.lpPortfolio }; };
/**
 * A price update of a token's market names the pool behind it: the relay holds the market's price while that pool is at its stop, and with positions in the market it refuses an update without them (984).
 * On a token's market the look at the pool goes right before it, in the same transaction (c51): somebody can make the pool smaller straight in Core, and until the loss up to then is written down the
 * market's price stands still both ways.
 */
const priceUpdate = (ctx: AddonsContext, relayCfg: PublicKey, c: { sourceType: number; market: PublicKey; sourceAccount: PublicKey }, relayPda: PublicKey, pool: PoolAt | null): TransactionInstruction[] => {
  const crank = F.crank(ctx.dep.feedRelay!, { cfg: relayCfg, market: c.market, source: c.sourceAccount, relayPda, percolator: ctx.lean.deployment.programs.percolator, root: ctx.dep.relayRoot });
  if (!pool) return [crank]; for (const pubkey of [pool.cfg, pool.lpPortfolio]) crank.keys.push({ pubkey, isSigner: false, isWritable: false });
  return c.sourceType === F.USER_MARKET.relay.sourceType && ctx.dep.risk ? [companions.poolOrders.look({ program: ctx.dep.risk.program, market: c.market, cfg: pool.cfg, lpPortfolio: pool.lpPortfolio } as companions.poolOrders.Pool), crank] : [crank];
};

/** Relay op 3 (permissionless): price + premium funding CPI into Core UpdateOracle. Keeper-style: anyone may press it. Takes the relay root and, on a token's market, its pool. */
export async function planCrankRelay(ctx: AddonsContext, a: { cfg: PublicKey }): Promise<EnginePlan> {
  const prog = ctx.dep.feedRelay;
  if (!prog) throw new Error("no FeedRelay program in this deployment");
  const c = F.parseRelayCfg(bytes(await ctx.conn.getAccountInfo(a.cfg, "confirmed"), "relay cfg"));
  if (c.mode !== 1) throw new Error("this relay does not drive a market's funding (mode 0)");
  if (c.version !== F.RELAY_VERSION) throw new Error(`this relay is version ${c.version}; only FeedRelay v${F.RELAY_VERSION} is served`);
  const [pda] = F.deriveRelayPda(prog, a.cfg), pool = c.sourceType === F.USER_MARKET.relay.sourceType ? await poolAt(ctx, c.market) : null;
  return {
    label: "update price and funding", signers: [],
    instructions: priceUpdate(ctx, a.cfg, c, pda, pool),
  };
}
/**
 * Crank and read back whether it LANDED. FeedRelay v3 holds a crank the gate refuses: the transaction succeeds (err null, EVT_HOLD in the log), nothing
 * is sent to Core and `crankCount` does not move. So a signature alone does not mean the price or funding moved: compare crankCount before / after.
 */
export async function crankRelayFlow(d: AddonFlowDeps, cfg: PublicKey): Promise<{ signature: string; landed: boolean }> {
  const read = async () => F.parseRelayCfg(bytes(await d.ctx.conn.getAccountInfo(cfg, "confirmed"), "relay cfg"));
  const before = await read();
  const { signature } = await runPlan(d, "Updating funding…", () => planCrankRelay(d.ctx, { cfg }));
  const after = await read();
  const landed = F.crankLanded(before, after);
  d.onStatus?.(landed ? "Price and funding updated." : "Nothing to send right now: the relay held this update (normal; it lands when the price or the funding is due).");
  return { signature, landed };
}

// ------------------------------------------------------------------ RiskController
/** One risk cfg account, parsed only if it is owned by the deployment's RiskController program (anyone can create a lookalike account under another program). */
export function parseOwnedRiskCfg(ctx: AddonsContext, info: { data: Uint8Array; owner?: PublicKey } | null, what = "risk cfg"): RiskCfg {
  const prog = ctx.dep.risk?.program;
  if (!prog) throw new Error("no RiskController program in this deployment");
  const i = bytes(info, what);
  if (!info!.owner || !info!.owner.equals(prog)) throw new Error(`${what}: this account is not owned by the RiskController program, so it is not used`);
  return RC.parseRiskCfg(i);
}

/**
 * The risk controller of `market`: the network allows one per market and creator, at an address made from the two, and only the creator can make it. `creator`: from the
 * market's launch record (read when not given). Null when the market has none yet, or when nobody launched it through our launcher.
 */
export async function discoverRiskCfg(ctx: AddonsContext, market: PublicKey, creator?: PublicKey | null): Promise<{ address: PublicKey; cfg: RiskCfg } | null> {
  const risk = ctx.dep.risk, l = ctx.dep.launcher;
  if (!risk) return null;
  const core = { core: ctx.lean.deployment.programs.percolator, dex: ctx.lean.deployment.dex };
  const who = creator ?? (l ? (await readMarketCreator(ctx.conn, { ...core, launcherProgram: l.program, launcherCfgs: [...await ourCfgs(ctx)], market }))?.creator : null);
  return who ? readRiskCfg(ctx.conn, { ...core, riskProgram: risk.program, market, creator: who }) : null;
}

const legOf = (p: Portfolio, market: PublicKey) => p.legs.find((l) => l.market.equals(market) && l.sideName !== "flat" && l.rawBasis > 0n);
/** contracts a position stands for, rounded up, signed (+ long) */
const signedOf = (p: Portfolio | null, m: Market, market: PublicKey): bigint => {
  const l = p && legOf(p, market);
  if (!l) return 0n;
  return l.sideName === "long" ? RC.effCeil(l.rawBasis, m.oiLong, m.rawBasisLong) : -RC.effCeil(l.rawBasis, m.oiShort, m.rawBasisShort);
};
/** a trader's record (raw basis) in contracts, signed, exactly as the program converts it */
export function recSigned(rec: { isLong: boolean; mag: bigint }, m: { oiLong: bigint; oiShort: bigint; rawBasisLong: bigint; rawBasisShort: bigint }): bigint {
  return rec.isLong ? RC.effCeil(rec.mag, m.oiLong, m.rawBasisLong) : -RC.effCeil(rec.mag, m.oiShort, m.rawBasisShort);
}

/**
 * The vault as the next fill finds it: the servers send a Core Refresh of the trader's account, where it holds something, and of the vault's right in front of the fill. A loss since the vault's
 * last settlement (price and funding) is off its money then; a gain is in it only if the market can pay it, and what the trader lost (`first`) can be what pays it. Every figure of the vault's
 * money and all that is counted from it (size cost, room, leverage) comes from here.
 */
export function vaultNow(m: Market, address: PublicKey, lp: Portfolio, first?: Portfolio | null): Portfolio {
  const bring = (p: Portfolio, at: Market) => { try { return simulateRefresh(p, new Map([[address.toBase58(), at]]), m.lastOracleSlot); } catch { return null; } }; // null: it holds something in another market
  const own = first?.legs.length ? bring(first, m) : null, r = bring(lp, own?.ok ? own.markets.get(address.toBase58())! : m);
  // it owes more than it has (107): the program counts nothing (`settledEq`)
  return r?.ok ? r.portfolio : r?.code === 107 ? { ...lp, capital: 0n, totalLockedMm: 0n } : lp;
}

/** everything limitsView / previewOrder need, read from chain */
export async function readLimitsInput(ctx: AddonsContext, cfgAddress: PublicKey, takerPortfolio?: PublicKey | null): Promise<{ input: LimitsInput; marketAddress: PublicKey }> {
  const cfgInfo = await ctx.conn.getAccountInfo(cfgAddress, "confirmed"), rawCfg = parseOwnedRiskCfg(ctx, cfgInfo), cfgBytes = cfgInfo!.data;
  const [mi, pi, slot] = await Promise.all([ctx.conn.getAccountInfo(rawCfg.market, "confirmed"), ctx.conn.getAccountInfo(rawCfg.lpPortfolio, "confirmed"), ctx.conn.getSlot("confirmed")]);
  const m = parseMarket(bytes(mi, "market"));
  // the wallet's own position on this market and its record (what it opened through this market's liquidity)
  let taker: LimitsInput["taker"], own: Portfolio | null = null;
  if (takerPortfolio) {
    const prog = ctx.dep.risk!.program, [recKey] = RC.deriveTakerRec(prog, cfgAddress, takerPortfolio);
    const [pi2, ri] = await Promise.all([ctx.conn.getAccountInfo(takerPortfolio, "confirmed"), ctx.conn.getAccountInfo(recKey, "confirmed")]);
    let rs = 0n;
    if (ri && ri.data.length === RC.REC_SIZE) { try { rs = recSigned(RC.parseTakerRec(Buffer.from(ri.data)), m); } catch { /* not a record */ } }
    own = pi2 ? parsePortfolio(Buffer.from(pi2.data)) : null;
    taker = { signed: signedOf(own, m, rawCfg.market), recSigned: rs };
  }
  return { marketAddress: rawCfg.market, input: limitsFrom(ctx, { cfg: rawCfg, cfgBytes, market: m, lp: parsePortfolio(bytes(pi, "LP portfolio")), slot: BigInt(slot), taker, own }) };
}

/** the same from accounts that were read already */
export function limitsFrom(ctx: AddonsContext, a: { cfg: RiskCfg; cfgBytes: Uint8Array; market: Market; lp: Portfolio; slot: bigint; taker?: LimitsInput["taker"]; /** the wallet's own account there, which is settled first */ own?: Portfolio | null }): LimitsInput {
  const { cfg: rawCfg, cfgBytes, market: m, slot, taker } = a, lp = vaultNow(m, rawCfg.market, a.lp, a.own);
  RC.assertCfgBound(rawCfg, { percolator: ctx.lean.deployment.programs.percolator, dex: ctx.lean.deployment.dex, market: rawCfg.market, marketId: m.marketId });
  // the record totals are raw basis on chain: in contracts at each side's live ratio from here on
  const cfg: RiskCfg = { ...rawCfg, rcLong: RC.effCeil(rawCfg.rcLong, m.oiLong, m.rawBasisLong), rcShort: RC.effCeil(rawCfg.rcShort, m.oiShort, m.rawBasisShort) };
  let lpLock: LimitsInput["lpLock"] = null;
  try { const l = RC.lpModel(m, rawCfg, lp, cfg.market); lpLock = { ok: l.ok, wUnits: l.W, eq: l.eq, req: l.req }; } catch { lpLock = null; }
  const lpEquity = lp.capital + lp.totalLockedMm, lpSigned = signedOf(lp, m, cfg.market), leg = lp.legs.find((l) => l.market.equals(cfg.market)), sideK = leg?.sideName === "short" ? m.kShort : m.kLong;
  const lpGain = !!leg && (leg.posPnl > 0n || (leg.rawBasis > 0n && sideK > leg.entryK));
  // gains that the market still owes the pool count before winners are closed (the program's G-2)
  const owed = lp.legs.find((l) => l.rawBasis > 0n && l.market.equals(cfg.market))?.posPnl ?? 0n;
  // the programs count what the pool holds rounded down (`contractsOf`); what this page counts against a limit is rounded up
  const units = leg && leg.sideName !== "flat" ? leg.rawBasis : 0n, poolHeld = !units ? 0n : leg!.sideName === "short" ? -companions.poolOrders.contractsOf(units, m.oiShort, m.rawBasisShort) : companions.poolOrders.contractsOf(units, m.oiLong, m.rawBasisLong);
  const book = rawCfg.version === companions.riskController.RC_CFG_ORDERS && RC.isUserMarket(m) ? companions.poolOrders.lossBook(cfgBytes, { maxMoveBps: m.maxMoveBps, mark: m.markPrice, slot, equity: lpEquity, owed, position: poolHeld }) : null;
  return {
    cfg, nowSlot: slot, lpEquity, lpGain, lpSigned, taker, lpLock, ...(book ? { book: { loss: book.loss, closeWinners: book.closeWinners } } : {}),
    market: { markPrice: m.markPrice, imBps: m.imBps, mmBps: m.mmBps, minMm: m.minMm, tradeFeeBps: m.tradeFeeBps, liqFeeBps: m.liqFeeBps, fundingCfg: m.fundingCfg, status: m.status, oiLong: m.oiLong, oiShort: m.oiShort, rawBasisLong: m.rawBasisLong, rawBasisShort: m.rawBasisShort },
  };
}
/** the pool behind an open seat page, all of one slot; null when an account is missing or not this pool's */
export function limitsOfSeat(ctx: AddonsContext, r: { cfg: { owner: PublicKey; data: Uint8Array } | null; lp: { data: Uint8Array } | null; market: Market; slot: bigint; held: bigint; /** the seat's own account */ portfolio?: Portfolio }): LimitsInput | null {
  if (!r.cfg || !r.lp) return null;
  // the program counts a seat's position as its record: it can only be opened through the pool
  try { return limitsFrom(ctx, { cfg: parseOwnedRiskCfg(ctx, r.cfg as Parameters<typeof parseOwnedRiskCfg>[1]), cfgBytes: r.cfg.data, market: r.market, lp: parsePortfolio(Buffer.from(r.lp.data)), slot: r.slot, taker: { signed: r.held, recSigned: r.held }, own: r.portfolio }); } catch { return null; }
}

/** RC op 2, permissionless: ratchet the leverage ceiling towards the live target */
export function planCrankRc(ctx: AddonsContext, a: { cfg: RiskCfg; cfgAddress: PublicKey }): EnginePlan {
  const prog = ctx.dep.risk?.program;
  if (!prog) throw new Error("no RiskController program in this deployment");
  return { label: "refresh leverage limits", signers: [], instructions: [RC.crank(prog, { cfg: a.cfgAddress, market: a.cfg.market, lpPortfolio: a.cfg.lpPortfolio })] };
}

/** the addresses every order against a market's liquidity names; the cfg is read fresh and must belong to this deployment */
async function poolKeys(ctx: AddonsContext, cfgAddress: PublicKey): Promise<{ keys: companions.riskExit.PoolKeys; cfg: RiskCfg; m: Market}> {
  const program = ctx.dep.risk?.program;
  if (!program) throw new Error("no RiskController program in this deployment");
  const cfg = parseOwnedRiskCfg(ctx, await ctx.conn.getAccountInfo(cfgAddress, "confirmed"));
  const percolator = ctx.lean.deployment.programs.percolator, dex = ctx.lean.deployment.dex;
  // a close goes without the price source: that it could not be read must not stop one
  const [mi, feedProof] = await Promise.all([ctx.conn.getAccountInfo(cfg.market, "confirmed"), feedProofOf(ctx, cfg.market, { cfg: cfgAddress, lpPortfolio: cfg.lpPortfolio }).catch(() => undefined)]), m = parseMarket(bytes(mi, "market"));
  RC.assertCfgBound(cfg, { percolator, dex, market: cfg.market, marketId: m.marketId });
  return { cfg, m, keys: { program, cfg: cfgAddress, percolator, dex, market: cfg.market, lpPortfolio: cfg.lpPortfolio, rcPda: RC.deriveRcPda(program, cfgAddress)[0], feedProof } };
}

/** the price accounts of a market never change once they exist, but another market can be made at its address later; `crank` = its price update, with the look at the pool before it */
type Priced = companions.riskController.FeedProof & { crank: TransactionInstruction[] };
const proofs = new Map<string, Priced>();
export const __clearProofsForTest = () => proofs.clear();
/**
 * What an order that can open has to show the RiskController: the market's relay cfg and the price account behind it (the program checks that the price is young and near the mark
 * right before the order). Undefined = the relay could not be found: only a close can go without.
 */
export async function feedProofOf(ctx: AddonsContext, market: PublicKey, /** the market's pool; not given = it is looked up */ pool?: PoolAt): Promise<Priced | undefined> {
  const key = market.toBase58(), had = proofs.get(key), prog = ctx.dep.feedRelay;
  if (!prog) return undefined;
  if (had && drives(prog, had.relayCfg, await ctx.conn.getAccountInfo(market, "confirmed"))) return had;
  // the relay that drives this market: the one whose address signs for its oracle authority. Another account that only names the market is not it
  const [info, rows] = await Promise.all([ctx.conn.getAccountInfo(market, "confirmed"), scanAccounts(ctx.conn, prog, [{ dataSize: RELAY_CFG_SIZE }, { memcmp: { offset: 232, bytes: key } }])]);
  const auth = parseMarket(bytes(info, "market")).oracleAuth, hit = rows.find((r) => F.deriveRelayPda(prog, r.pubkey)[0].equals(auth));
  if (!hit) return undefined;
  const cfg = F.parseRelayCfg(Buffer.from(hit.account.data)), proof: Priced = { relayCfg: hit.pubkey, feed: cfg.sourceAccount,
    crank: priceUpdate(ctx, hit.pubkey, { sourceType: cfg.sourceType, market, sourceAccount: cfg.sourceAccount }, auth, pool ?? await poolAt(ctx, market)) };
  proofs.set(key, proof);
  return proof;
}

/** the market's last price and its age in slots when it is older than Core allows, else null */
export async function oldPrice(ctx: AddonsContext, market: PublicKey): Promise<{ mark: bigint; slots: bigint; at: string } | null> {
  const [info, slot] = await Promise.all([ctx.conn.getAccountInfo(market, "confirmed"), ctx.conn.getSlot("confirmed")]);
  if (!info) return null;
  const m = parseMarket(Buffer.from(info.data)), slots = BigInt(slot) - m.lastOracleSlot;
  return m.status === 0 && slots > m.maxStaleness ? { mark: m.markPrice, slots, at: `${market.toBase58()}:${m.lastOracleSlot}` } : null;
}
const UNCHANGED_LINE = "Your position is unchanged.";
/** The price is too old and the pool does not take the position at it. The client's planner would end the market here, for everybody; this app never does: the holder waits for a price. */
export class NoPriceError extends Error {
  constructor(readonly slots: bigint | null = null) {
    super(`Your position cannot be closed now: the market's price is ${slots === null ? "too" : slotsAge(slots)} old, and the vault does not take it at that price. Nothing was sent and your position is unchanged. Try again when a new price arrives.`);
    this.name = "NoPriceError";
  }
}
/**
 * A leg that auto-deleveraging left with nothing to trade leaves by Core's ClearDeadLeg (op 13). A loss that its holder cannot pay would go to the market's safety buffer, and an
 * emptied buffer ends the market for everybody. The launched Core refuses the settling step in front of it then (107, whatever the buffer holds); this app does not send it at all.
 */
export const clearWaitsLine = (debt: bigint): string => `This position has nothing left to trade, so there is nothing to close. Its loss is $${formatUnits(debt, 6, 2)} more than your collateral. Nothing was sent: wait until it is liquidated, or deposit a little more than that and press Close again.`;
/** What Core would charge to the buffer when it settles this leg: the loss since its entry index, less its own gains, the free collateral and this leg's own locked margin, never another market's (Kernels.lean settleFirewallLoss) */
function unpaidLoss(m: Market, p: Portfolio, market: PublicKey): bigint {
  const l = legOf(p, market), k = l?.sideName === "short" ? m.kShort : m.kLong;
  if (!l || l.entryK <= k) return 0n;
  const loss = (l.rawBasis * (l.entryK - k) + 9_999_999_999n) / 10_000_000_000n, pays = l.posPnl + p.capital + l.lockedMm;
  return loss > pays ? loss - pays : 0n;
}
/**
 * The loss of the holder's leg that nobody has paid, in a market that trades on; all out of one read. In one that is ending (`ends`: by the steps in front of this one) nothing can end any
 * more: a holder who owes more than they have leaves by `writeOff` there, and not by the refresh and the clearing, which Core refuses.
 */
async function deadLeg(ctx: AddonsContext, core: PublicKey, account: PublicKey, market: PublicKey, ends: boolean): Promise<{ debt: bigint; off: TransactionInstruction | null }> {
  const [p, m] = await ctx.conn.getMultipleAccountsInfo([account, market], "confirmed");
  if (!p || !m) throw new Error("Your position could not be read, so nothing was sent. Try again in a moment.");
  const read = parseMarket(Buffer.from(m.data)), book = parsePortfolio(Buffer.from(p.data)), mk = ends ? { ...read, status: STATUS.WINDDOWN } : read;
  if (mk.status === STATUS.ACTIVE) return { debt: unpaidLoss(mk, book, market), off: null };
  if (mk.status !== STATUS.WINDDOWN || unpaidLoss(mk, book, market) === 0n) return { debt: 0n, off: null };
  const rest = book.legs.map((l) => l.market).filter((k) => !k.equals(market)), infos = rest.length ? await ctx.conn.getMultipleAccountsInfo(rest, "confirmed") : [];
  const markets = new Map([[market.toBase58(), mk], ...rest.flatMap((k, i) => (infos[i] ? [[k.toBase58(), parseMarket(Buffer.from(infos[i]!.data))] as const] : []))]);
  if (markets.size <= rest.length) return { debt: 0n, off: null }; // one could not be read: the program decides
  return { debt: 0n, off: writeOff(core, { dex: book.dex, address: account, market, book, markets, slot: BigInt(await ctx.conn.getSlot("confirmed")) })?.ix ?? null };
}

/**
 * Close the wallet's position (all, or `qty` contracts) the way the market's state asks for: the SDK's exit planner picks it (reduce-only order, or Core's own clearing).
 * `rest`: contracts these instructions leave open. No plan from here ends a market that is active: not by Core's StartWindDown (op 14), not by a ClearDeadLeg (op 13) that charges a loss to the buffer.
 */
export async function planRcExit(ctx: AddonsContext, a: { owner: PublicKey; account: PublicKey; cfgAddress: PublicKey; qty?: bigint; /** the holder agreed to end a market without a price, for everybody (seat/way-out.ts "end") */ mayEnd?: boolean }): Promise<EnginePlan & { steps: companions.riskExit.ExitStep[]; rest: bigint }> {
  const { keys } = await poolKeys(ctx, a.cfgAddress);
  const noPrice = async () => new NoPriceError((await oldPrice(ctx, keys.market).catch(() => null))?.slots ?? null);
  const r = await RX.buildExit(ctx.conn, { ...keys, holderPortfolio: a.account, holderOwner: a.owner }, a.qty).catch(async (e) => {
    const text = String((e as Error)?.message);
    // the client's words offer to end a market: this app does not
    if (/too old and the pool cannot close/.test(text)) throw await noPrice();
    if (/wind that market down/.test(text)) throw new Error(`Another market you hold a position on has no fresh price, and Core closes this position only when all of them have one. ${UNCHANGED_LINE} Try again when a new price arrives there.`);
    throw !keys.feedProof && /feedProof/.test(text) ? new Error("This market's price source could not be read, so nothing was sent. Try again in a moment.") : e;
  });
  if (!r.ixs.length) throw new Error("no position to close on this market");
  const ends = r.steps.some((x) => x.op === "windDown"); if (ends && !a.mayEnd) throw await noPrice();
  const { debt, off } = r.steps.some((x) => x.op === "clear") ? await deadLeg(ctx, keys.percolator, a.account, keys.market, ends) : { debt: 0n, off: null };
  if (debt > 0n) throw new Error(clearWaitsLine(debt));
  const instructions = !off ? r.ixs : r.ixs.flatMap((ix, i) => (r.steps[i]!.op === "refresh" ? [] : r.steps[i]!.op === "clear" ? [off] : [ix]));
  return { label: a.qty === undefined ? "close position" : "reduce position", signers: [], instructions, steps: r.steps, rest: r.rest };
}

/** the same code means something else when the call is a set-up / settings change (InitRisk, SetDials): 1023 is badParams there */
export const RC_SETUP_REFUSAL_TEXT: Record<number, string> = {
  1023: "the risk controller's settings were refused: the spread must be at least twice the market's trading fee, and the spread plus the size cost must stay below the gap between the market's initial and maintenance margin",
  1036: "the vault cannot be withdrawn from, and the risk settings cannot be lowered, while traders still have open positions on this active market: try again once they have closed, or when the market winds down",
  300: "the token's price is not fresh right now, so no money moved. Try again in a minute",
};
/** 1023 is badParams on many paths; the spread wording is right only for InitRisk / SetDials, so other set-up steps get the generic one */
export const RC_SETUP_OTHER_1023_TEXT = "the step was refused because a setting was not accepted";
export const plainRcSetupRefusal = (code: number | null, step: "init-risk" | "other" = "init-risk"): string | null => {
  if (code === null) return null;
  const t = code === 1023 && step === "other" ? RC_SETUP_OTHER_1023_TEXT : RC_SETUP_REFUSAL_TEXT[code];
  return t ? `${t} (${code})` : null;
};
