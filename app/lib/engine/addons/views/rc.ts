/**
 * Chain reads + plans for the market-limits views: FeedRelay funding (read, crank with the relay root, crankLanded read-back) and the RiskController
 * (the one controller of a market, read, crank, trade, close through the SDK's exit planner).
 * Plans return EnginePlan; flows go through runPlan (one wallet prompt per call).
 */
import { isRefusedAfterSigning } from "@/lib/error-text";
import { PublicKey, type Connection, type TransactionInstruction } from "@solana/web3.js";
import { LeanClient, SIDE, STATUS, parseMarket, parsePortfolio, companions, readMarketCreator, readRiskCfg, type Market, type Portfolio } from "@percolator/lean";
import type { AddonsContext, AddonFlowDeps } from "../context";
import { runPlan, EngineRefusal } from "../context";
import { ownCfgs } from "../deployment";
import { PressChanged, positionChanged, sameSize } from "../../press";
import type { EnginePlan } from "../../types";
import { scanAccounts } from "../../scan";
import type { FundingMarket } from "./funding";
import type { LimitsInput } from "./limits";
import { quoteFor, opensPosition, HALTED_LINE } from "./quote";
import { prefetchedConnection } from "./batch";
import { oldPriceLine, slotsAge } from "./market-stale";
import { writeOff } from "./broke";
import { formatUnits } from "../../units";
import { costBlock } from "../launcher/token-costs";
import type { RelayCfg } from "./types";

const { feedRelay: F, riskController: RC, riskExit: RX, riskExitFallback: RXF } = companions;
type RiskCfg = companions.riskController.RiskCfg;
export const RELAY_CFG_SIZE = F.RELAY_CFG_SIZE, RC_CFG_SIZE = RC.RC_CFG_SIZE;

const bytes = (i: { data: Uint8Array } | null, what: string): Buffer => { if (!i) throw new Error(`${what}: account not found`); return Buffer.from(i.data); };

// ------------------------------------------------------------------ FeedRelay
export async function discoverRelayCfg(ctx: AddonsContext, market: PublicKey): Promise<{ address: PublicKey; cfg: RelayCfg } | null> {
  const prog = ctx.dep.feedRelay;
  if (!prog) return null;
  const rows = await scanAccounts(ctx.conn, prog, [{ dataSize: RELAY_CFG_SIZE }, { memcmp: { offset: 232, bytes: market.toBase58() } }]);
  for (const r of rows) {
    let cfg: RelayCfg;
    try { cfg = F.parseRelayCfg(Buffer.from(r.account.data)); } catch { continue; }
    if (cfg.mode === 1 && cfg.market.equals(market)) return { address: r.pubkey, cfg };
  }
  return null;
}

/**
 * Is `market`'s FeedRelay halted (cfg byte 7, written only by the guardian's SetHalt)? `relayCfg`: the cfg the market list found (null = the market has
 * no relay; undefined = not known, scan for it). Only a mode-1 cfg owned by the deployment's FeedRelay program and naming this market counts: InitRelay
 * binds such a cfg to the market (its PDA is the market's birth-frozen oracleAuth, FeedRelay.lean:2679), so a lookalike decides nothing.
 */
export async function relayHalted(ctx: AddonsContext, market: PublicKey, relayCfg?: PublicKey | null): Promise<boolean> {
  if (!ctx.dep.feedRelay || relayCfg === null) return false;
  if (relayCfg === undefined) return relayCfgHalted((await discoverRelayCfg(ctx, market))?.cfg ?? null, market);
  return relayCfgHalted(await readOwnedRelayCfg(ctx, relayCfg), market);
}
/** the relay cfg at `address`, parsed only if the deployment's FeedRelay program owns it (null otherwise); an RPC failure rejects */
export async function readOwnedRelayCfg(ctx: AddonsContext, address: PublicKey): Promise<RelayCfg | null> {
  const prog = ctx.dep.feedRelay;
  if (!prog) return null;
  const info = await ctx.conn.getAccountInfo(address, "confirmed");
  if (!info || !info.owner.equals(prog)) return null;
  try { return F.parseRelayCfg(Buffer.from(info.data)); } catch { return null; }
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
 * The relay before that takes them and does not look
 */
const namingPool = (ix: TransactionInstruction, pool: PoolAt | null): TransactionInstruction => { if (pool) for (const pubkey of [pool.cfg, pool.lpPortfolio]) ix.keys.push({ pubkey, isSigner: false, isWritable: false }); return ix; };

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
    instructions: [namingPool(F.crank(prog, { cfg: a.cfg, market: c.market, source: c.sourceAccount, relayPda: pda, percolator: ctx.lean.deployment.programs.percolator, root: ctx.dep.relayRoot }), pool)],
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
  const who = creator ?? (l ? (await readMarketCreator(ctx.conn, { ...core, launcherProgram: l.program, launcherCfgs: ownCfgs(l), market }))?.creator : null);
  return who ? readRiskCfg(ctx.conn, { ...core, riskProgram: risk.program, market, creator: who }) : null;
}

/** the most OTHER markets a trader can hold a position in while trading here */
export const MAX_OTHER_MARKETS = RC.MAX_OTHERS;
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

/** everything limitsView / previewOrder need, read from chain */
export async function readLimitsInput(ctx: AddonsContext, cfgAddress: PublicKey, takerPortfolio?: PublicKey | null): Promise<{ input: LimitsInput; marketAddress: PublicKey }> {
  const cfgInfo = await ctx.conn.getAccountInfo(cfgAddress, "confirmed"), rawCfg = parseOwnedRiskCfg(ctx, cfgInfo), cfgBytes = cfgInfo!.data;
  const [mi, pi, slot] = await Promise.all([ctx.conn.getAccountInfo(rawCfg.market, "confirmed"), ctx.conn.getAccountInfo(rawCfg.lpPortfolio, "confirmed"), ctx.conn.getSlot("confirmed")]);
  const m = parseMarket(bytes(mi, "market"));
  // the wallet's own position on this market and its record (what it opened through this market's liquidity)
  let taker: LimitsInput["taker"];
  if (takerPortfolio) {
    const prog = ctx.dep.risk!.program, [recKey] = RC.deriveTakerRec(prog, cfgAddress, takerPortfolio);
    const [pi2, ri] = await Promise.all([ctx.conn.getAccountInfo(takerPortfolio, "confirmed"), ctx.conn.getAccountInfo(recKey, "confirmed")]);
    let rs = 0n;
    if (ri && ri.data.length === RC.REC_SIZE) { try { rs = recSigned(RC.parseTakerRec(Buffer.from(ri.data)), m); } catch { /* not a record */ } }
    taker = { signed: signedOf(pi2 ? parsePortfolio(Buffer.from(pi2.data)) : null, m, rawCfg.market), recSigned: rs };
  }
  return { marketAddress: rawCfg.market, input: limitsFrom(ctx, { cfg: rawCfg, cfgBytes, market: m, lp: parsePortfolio(bytes(pi, "LP portfolio")), slot: BigInt(slot), taker }) };
}

/** the same from accounts that were read already */
export function limitsFrom(ctx: AddonsContext, a: { cfg: RiskCfg; cfgBytes: Uint8Array; market: Market; lp: Portfolio; slot: bigint; taker?: LimitsInput["taker"] }): LimitsInput {
  const { cfg: rawCfg, cfgBytes, market: m, lp, slot, taker } = a;
  RC.assertCfgBound(rawCfg, { percolator: ctx.lean.deployment.programs.percolator, dex: ctx.lean.deployment.dex, market: rawCfg.market, marketId: m.marketId });
  // the record totals are raw basis on chain: in contracts at each side's live ratio from here on
  const cfg: RiskCfg = { ...rawCfg, rcLong: RC.effCeil(rawCfg.rcLong, m.oiLong, m.rawBasisLong), rcShort: RC.effCeil(rawCfg.rcShort, m.oiShort, m.rawBasisShort) };
  let lpLock: LimitsInput["lpLock"] = null;
  try { const l = RC.lpModel(m, rawCfg, lp, cfg.market); lpLock = { ok: l.ok, wUnits: l.W, eq: l.eq, req: l.req }; } catch { lpLock = null; }
  const lpEquity = lp.capital + lp.totalLockedMm, lpSigned = signedOf(lp, m, cfg.market), leg = lp.legs.find((l) => l.market.equals(cfg.market)), sideK = leg?.sideName === "short" ? m.kShort : m.kLong;
  const lpGain = !!leg && (leg.posPnl > 0n || (leg.rawBasis > 0n && sideK > leg.entryK));
  // gains that the market still owes the pool count before winners are closed (the program's G-2)
  const owed = lp.legs.find((l) => l.rawBasis > 0n && l.market.equals(cfg.market))?.posPnl ?? 0n;
  const book = rawCfg.version === companions.riskController.RC_CFG_ORDERS && RC.isUserMarket(m) ? companions.poolOrders.lossBook(cfgBytes, { maxMoveBps: m.maxMoveBps, mark: m.markPrice, slot, equity: lpEquity, owed, position: lpSigned }) : null;
  return {
    cfg, nowSlot: slot, lpEquity, lpGain, lpSigned, taker, lpLock, ...(book ? { book: { loss: book.loss, closeWinners: book.closeWinners } } : {}),
    market: { markPrice: m.markPrice, imBps: m.imBps, mmBps: m.mmBps, minMm: m.minMm, tradeFeeBps: m.tradeFeeBps, liqFeeBps: m.liqFeeBps, fundingCfg: m.fundingCfg, status: m.status, oiLong: m.oiLong, oiShort: m.oiShort, rawBasisLong: m.rawBasisLong, rawBasisShort: m.rawBasisShort },
  };
}
/** the pool behind an open seat page, all of one slot; null when an account is missing or not this pool's */
export function limitsOfSeat(ctx: AddonsContext, r: { cfg: { owner: PublicKey; data: Uint8Array } | null; lp: { data: Uint8Array } | null; market: Market; slot: bigint; held: bigint }): LimitsInput | null {
  if (!r.cfg || !r.lp) return null;
  // the program counts a seat's position as its record: it can only be opened through the pool
  try { return limitsFrom(ctx, { cfg: parseOwnedRiskCfg(ctx, r.cfg as Parameters<typeof parseOwnedRiskCfg>[1]), cfgBytes: r.cfg.data, market: r.market, lp: parsePortfolio(Buffer.from(r.lp.data)), slot: r.slot, taker: { signed: r.held, recSigned: r.held } }); } catch { return null; }
}

/** RC op 2, permissionless: ratchet the leverage ceiling towards the live target */
export function planCrankRc(ctx: AddonsContext, a: { cfg: RiskCfg; cfgAddress: PublicKey }): EnginePlan {
  const prog = ctx.dep.risk?.program;
  if (!prog) throw new Error("no RiskController program in this deployment");
  return { label: "refresh leverage limits", signers: [], instructions: [RC.crank(prog, { cfg: a.cfgAddress, market: a.cfg.market, lpPortfolio: a.cfg.lpPortfolio })] };
}

/** the addresses every order against a market's liquidity names; the cfg is read fresh and must belong to this deployment */
async function poolKeys(ctx: AddonsContext, cfgAddress: PublicKey): Promise<{ keys: companions.riskExit.PoolKeys; cfg: RiskCfg; m: Market; crank?: TransactionInstruction }> {
  const program = ctx.dep.risk?.program;
  if (!program) throw new Error("no RiskController program in this deployment");
  const cfg = parseOwnedRiskCfg(ctx, await ctx.conn.getAccountInfo(cfgAddress, "confirmed"));
  const percolator = ctx.lean.deployment.programs.percolator, dex = ctx.lean.deployment.dex;
  // a close goes without the price source: that it could not be read must not stop one
  const [mi, feedProof] = await Promise.all([ctx.conn.getAccountInfo(cfg.market, "confirmed"), feedProofOf(ctx, cfg.market, { cfg: cfgAddress, lpPortfolio: cfg.lpPortfolio }).catch(() => undefined)]), m = parseMarket(bytes(mi, "market"));
  RC.assertCfgBound(cfg, { percolator, dex, market: cfg.market, marketId: m.marketId });
  return { cfg, m, ...(feedProof?.crank ? { crank: feedProof.crank } : {}), keys: { program, cfg: cfgAddress, percolator, dex, market: cfg.market, lpPortfolio: cfg.lpPortfolio, rcPda: RC.deriveRcPda(program, cfgAddress)[0], feedProof } };
}

/** the price accounts of a market never change once they exist; `crank` = its price update, for a market on one of our token feeds */
type Priced = companions.riskController.FeedProof & { crank?: TransactionInstruction };
const proofs = new Map<string, Priced>();
export const __clearProofsForTest = () => proofs.clear();
/**
 * What an order that can open has to show the RiskController: the market's relay cfg and the price account behind it (the program checks that the price is young and near the mark
 * right before the order). Undefined = the relay could not be found: only a close can go without.
 */
export async function feedProofOf(ctx: AddonsContext, market: PublicKey, /** the market's pool; not given = it is looked up */ pool?: PoolAt): Promise<Priced | undefined> {
  const key = market.toBase58(), had = proofs.get(key);
  if (had) return had;
  const prog = ctx.dep.feedRelay;
  if (!prog) return undefined;
  // the relay that drives this market: the one whose address signs for its oracle authority. Another account that only names the market is not it
  const [info, rows] = await Promise.all([ctx.conn.getAccountInfo(market, "confirmed"), scanAccounts(ctx.conn, prog, [{ dataSize: RELAY_CFG_SIZE }, { memcmp: { offset: 232, bytes: key } }])]);
  const auth = parseMarket(bytes(info, "market")).oracleAuth, hit = rows.find((r) => F.deriveRelayPda(prog, r.pubkey)[0].equals(auth));
  if (!hit) return undefined;
  const relay = { address: hit.pubkey, cfg: F.parseRelayCfg(Buffer.from(hit.account.data)) };
  const proof: Priced = { relayCfg: relay.address, feed: relay.cfg.sourceAccount };
  if (relay.cfg.sourceType === F.USER_MARKET.relay.sourceType) proof.crank = namingPool(F.crank(prog, { cfg: relay.address, market, source: relay.cfg.sourceAccount, relayPda: auth, percolator: ctx.lean.deployment.programs.percolator, root: ctx.dep.relayRoot }), pool ?? await poolAt(ctx, market));
  proofs.set(key, proof);
  return proof;
}

/** `percent` % of a position; a rest too small to divide is one unit */
export const partOf = (signed: bigint, percent: bigint): bigint => { const v = ((signed < 0n ? -signed : signed) * percent) / 100n; return v > 0n ? v : 1n; };

export const NO_PROOF_LINE = "This market's price source could not be read, so the order was not sent. Try again in a moment. Closing still works.";
/**
 * One order against the market's liquidity, with the refresh of the trader's whole account in front when it holds other markets. `qty` in contracts (1e6 = one unit);
 * `limitPx`: needed on every order that is not `reduceOnly` (the SDK throws without one); `reduceOnly`: the program cuts the order to what the position is worth and refuses one that would not reduce (1023).
 */
export async function planRcTrade(ctx: AddonsContext, a: { owner: PublicKey; account: PublicKey; cfgAddress: PublicKey; buys: boolean; qty: bigint; limitPx?: bigint; reduceOnly?: boolean }): Promise<EnginePlan> {
  if (a.qty <= 0n) throw new Error("size must be > 0");
  const { keys, cfg, m, crank } = await poolKeys(ctx, a.cfgAddress);
  const [info, rec] = await Promise.all([ctx.conn.getAccountInfo(a.account, "confirmed"), ctx.conn.getAccountInfo(RC.deriveTakerRec(keys.program, a.cfgAddress, a.account)[0], "confirmed")]);
  if (!info) throw new Error("trading account not found");
  const taker = parsePortfolio(Buffer.from(info.data));
  const others = taker.legs.filter((l) => !l.market.equals(cfg.market)).length;
  if (others > MAX_OTHER_MARKETS) throw new Error(`You have positions on ${others} other markets. Trading here works with at most ${MAX_OTHER_MARKETS} other open markets: close one first.`);
  if (!a.reduceOnly && !keys.feedProof) throw new Error(NO_PROOF_LINE);
  return {
    label: `${a.reduceOnly ? "reduce: " : ""}${a.buys ? "buy" : "sell"} on a risk-controlled market`, signers: [],
    instructions: RX.orderIxs({ ...keys, riskCfg: cfg, m, rec, taker, takerPortfolio: a.account, takerOwner: a.owner, buys: a.buys, qty: a.qty, limitPx: a.limitPx, reduceOnly: a.reduceOnly,
      // the price update first: a mark that lags its token by more than the spread takes no new position, and this brings it there in the same transaction
      ...(crank && !a.reduceOnly ? { first: [crank] } : {}) }),
  };
}

/** the program would not take a NEW position at this price: RiskController's own check (1034), or the price update in front of the order (the relay's codes) */
const PRICE_REFUSALS = new Set([1034, 961, 965, 300, 301]);
/** which of the reasons it was, in the SDK's words */
async function whyNoOpen(ctx: AddonsContext, cfgAddress: PublicKey): Promise<string> {
  try {
    const { keys } = await poolKeys(ctx, cfgAddress);
    if (keys.feedProof) return (await RX.priceGate(ctx.conn, { ...keys, feedProof: keys.feedProof })).text || RC.REFUSAL_TEXT.far; // it has caught up by now
  } catch { /* the plain line below */ }
  return RC.REFUSAL_TEXT.far;
}

/** the market's last price and its age in slots when it is older than Core allows, else null */
export async function oldPrice(ctx: AddonsContext, market: PublicKey): Promise<{ mark: bigint; slots: bigint; at: string } | null> {
  const [info, slot] = await Promise.all([ctx.conn.getAccountInfo(market, "confirmed"), ctx.conn.getSlot("confirmed")]);
  if (!info) return null;
  const m = parseMarket(Buffer.from(info.data)), slots = BigInt(slot) - m.lastOracleSlot;
  return m.status === 0 && slots > m.maxStaleness ? { mark: m.markPrice, slots, at: `${market.toBase58()}:${m.lastOracleSlot}` } : null;
}
/** `told`: the page shows the old price and its age at the button (closeNote). `per`: tokens in one unit of the market, for the price in words */
interface Told { told?: boolean; per?: bigint }
/** the old prices that a press has named */
const named = new Set<string>();
/** The page did not know yet that the price is old: the first press says price and age, and sends nothing. */
async function sayOldPrice(ctx: AddonsContext, market: PublicKey, { told, per }: Told): Promise<void> {
  const old = told ? null : await oldPrice(ctx, market).catch(() => null); // a failed read never holds up a way out
  if (old && !named.has(old.at)) { named.add(old.at); throw new Error(`${oldPriceLine(old.mark, old.slots, per)} Nothing was sent. Press again to send it.`); }
}

export const PART_CLOSED_LINE = "Part of your position is closed.";
const UNCHANGED_LINE = "Your position is unchanged.";
/** The price is too old and the pool does not take the position at it. The client's planner would end the market here, for everybody; this app never does: the holder waits for a price. */
export class NoPriceError extends Error {
  constructor(readonly slots: bigint | null = null, readonly partClosed = false) {
    super(`${partClosed ? `${PART_CLOSED_LINE} The rest` : "Your position"} cannot be closed now: the market's price is ${slots === null ? "too" : slotsAge(slots)} old, and the pool does not take it at that price. ${partClosed ? "" : `Nothing was sent and your position is unchanged. `}Try again when a new price arrives.`);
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

/** The program refused an order that takes a position back while the price is old: the age, what to try, and what became of the position. Null: the price is not old, or the position itself changed (1023). */
async function oldPriceRefusal(ctx: AddonsContext, market: PublicKey, e: unknown, partClosed = false): Promise<EngineRefusal | null> {
  if (!(e instanceof EngineRefusal) || e.code === null || e.code === 1023) return null;
  const old = await oldPrice(ctx, market).catch(() => null);
  if (!old) return null;
  const why = e.code === 107 || e.code === 108 ? `${RC_REFUSAL_TEXT[e.code]}. The market's price is` : "the market's price is";
  return new EngineRefusal(e.code, `refused, ${why} ${slotsAge(old.slots)} old. Try a smaller size, or again when a new price arrives. ${partClosed ? PART_CLOSED_LINE : UNCHANGED_LINE}`, e.flow, e);
}

// ------------------------------------------------------------------ read-ahead for a trade / close press
/**
 * The addresses a market's risk cfg points at (market, LP portfolio). They are set once when trading is enabled and never change, so the last read of
 * a cfg tells the NEXT press which accounts to fetch together with it. Used ONLY to choose what to batch: every value a flow acts on is parsed from the batch's own fresh bytes,
 * and an account the memo got wrong is simply read on its own.
 */
const cfgShapes = new Map<string, PublicKey[]>();
export const __clearCfgShapesForTest = () => cfgShapes.clear();

export interface ReadAhead {
  /** the same context over a connection that already holds the batch: reads of those accounts are answered from it (use for the FIRST plan only: a re-plan must read afresh) */
  ctx: AddonsContext;
  /** the wallet's trading account, verified from the batch (owner and dex match); null = no usable hint, use findAccount */
  account: PublicKey | null;
}

/**
 * A trade or close press used to read, one after the other: the account hint, the cfg, then market + LP + slot, then the taker's portfolio + record, then the cfg and the
 * portfolio again for the plan (5-7 round trips before the wallet prompt). Here the cfg, the wallet's account, its coverage record, the market, the LP (and an optional relay
 * cfg) and the slot go out together (one HTTP request through the batching transport). On the first press of a market in this page the LP is only known after the cfg
 * is read, so it takes two round trips; later presses one. A failed batch falls back to plain reads. The result is used by ONE flow press; a fresh one is made per press.
 */
export async function readAhead(ctx: AddonsContext, cfgAddress: PublicKey, owner: PublicKey, extra: readonly (PublicKey | null | undefined)[] = []): Promise<ReadAhead> {
  // best effort: whatever goes wrong in here, the press carries on exactly as it did before (plain reads, findAccount)
  try { return await readAheadUnsafe(ctx, cfgAddress, owner, extra); } catch { return { ctx, account: null }; }
}
async function readAheadUnsafe(ctx: AddonsContext, cfgAddress: PublicKey, owner: PublicKey, extra: readonly (PublicKey | null | undefined)[]): Promise<ReadAhead> {
  const prog = ctx.dep.risk?.program;
  const hint = ctx.lean.accountHint(owner);
  const keys: PublicKey[] = [cfgAddress];
  const push = (k: PublicKey | null | undefined) => { if (k && !keys.some((x) => x.equals(k))) keys.push(k); };
  push(hint); push(prog && hint ? RC.deriveTakerRec(prog, cfgAddress, hint)[0] : null);
  for (const k of cfgShapes.get(cfgAddress.toBase58()) ?? []) push(k);
  for (const k of extra) push(k);
  const cc = await prefetchedConnection(ctx.conn, keys, "confirmed", { slot: true });
  const lean = Object.create(ctx.lean, { conn: { value: cc }, client: { value: new LeanClient(cc as unknown as Connection, ctx.lean.client.deployment) } }) as AddonsContext["lean"];
  const ahead: AddonsContext = { ...ctx, conn: cc, lean };
  try {
    const raw = parseOwnedRiskCfg(ahead, await cc.getAccountInfo(cfgAddress, "confirmed"));
    const shape = [raw.market, raw.lpPortfolio];
    const known = cfgShapes.get(cfgAddress.toBase58());
    if (!known || known.length !== shape.length || known.some((k, i) => !k.equals(shape[i]))) { cfgShapes.set(cfgAddress.toBase58(), shape); await cc.prefetch(shape, "confirmed"); }
  } catch { /* the flow's own read of the cfg reports it */ }
  let account: PublicKey | null = null;
  if (hint) {
    try {
      const info = await cc.getAccountInfo(hint, "confirmed");
      const p = info ? parsePortfolio(Buffer.from(info.data)) : null;
      if (p && p.owner.equals(owner) && p.dex.equals(ctx.lean.deployment.dex)) account = hint; // the same check findAccount makes on a remembered address
    } catch { /* not a portfolio any more: findAccount scans */ }
  }
  // No verified account of this wallet: the account is found by a scan next, and everything after it must be read fresh as before (the batch would be older than the scan, and a
  // null answer for the account in it must not be replayed to the plan): give the plain context back (council r1 G1/G2).
  return account ? { ctx: ahead, account } : { ctx, account: null };
}

/** Plain names for the refusals a risk-controlled order can hit besides the RC's own table (decode only). */
export const RC_REFUSAL_TEXT: Record<number, string> = {
  1031: "the market's liquidity has no room for this size: try a smaller one",
  122: "one of your positions on another market could not be brought up to date (for example its market has closed): close or settle that position first",
  106: "oracle price too old, retry after the next price update",
  107: "not enough margin on one side of this trade: try a smaller size or add collateral",
  108: "not enough free funds on one side of this trade: try a smaller size or add collateral",
  1023: "this order does not reduce your position",
  1024: "the market has no room left on this side right now: try a smaller size",
  1025: "this order would take your position above the market's current leverage limit: make it smaller or add collateral",
  1026: "this market is too new for new orders: try again in a little while",
  1027: "the price moved past your limit: try again",
  1036: "the liquidity cannot be withdrawn, and the risk settings cannot be lowered, while traders still have open positions on this active market: try again once they have closed, or when the market winds down",
};
/** the same code means something else when the call is a set-up / settings change (InitRisk, SetDials): 1023 is badParams there */
export const RC_SETUP_REFUSAL_TEXT: Record<number, string> = {
  1023: "the risk controller's settings were refused: the spread must be at least twice the market's trading fee, and the spread plus the utilisation fee must stay below the gap between the market's initial and maintenance margin",
  1036: RC_REFUSAL_TEXT[1036],
};
/** 1023 is badParams on many paths; the spread wording is right only for InitRisk / SetDials, so other set-up steps get the generic one */
export const RC_SETUP_OTHER_1023_TEXT = "the step was refused because a setting was not accepted";
export const plainRcSetupRefusal = (code: number | null, step: "init-risk" | "other" = "init-risk"): string | null => {
  if (code === null) return null;
  const t = code === 1023 && step === "other" ? RC_SETUP_OTHER_1023_TEXT : RC_SETUP_REFUSAL_TEXT[code];
  return t ? `${t} (${code})` : null;
};
export const plainRcRefusal = (code: number | null): string | null => (code !== null && RC_REFUSAL_TEXT[code] ? `${RC_REFUSAL_TEXT[code]} (${code})` : null);

/**
 * Policy for a REDUCING order: if Core refuses it with 106 (oracle too old), or the pool does not take the position at the old price, run `refresh` (a price / limits crank) and try ONCE more; any other
 * refusal, or a non-reducing order, is reported as is. The final refusal keeps its code.
 */
export async function retryReduceOnStale<T>(reducing: boolean, attempt: () => Promise<T>, refresh: () => Promise<void>): Promise<T> {
  try { return await attempt(); } catch (e) {
    if (!reducing || !(e instanceof NoPriceError || (e instanceof EngineRefusal && e.code === 106)) || isRefusedAfterSigning(e)) throw e;
    await refresh();
    return attempt();
  }
}

export const NOTHING_TO_REDUCE = "Your position on this market has changed, so this order would not reduce it. Nothing was sent: look at your position and order again.";
/**
 * Trade on an RC market with the wallet's existing trading account (create + fund it with the base depositFlow first). One wallet prompt (a reducing order refused 106 gets one price crank and one retry).
 * `relayCfg`: the market's FeedRelay cfg as the market list found it (null = none; omitted = scan). An order that opens or grows a position on a halted relay is
 * refused before anything is signed; the halt read runs alongside the limits read (no extra round trip) and a reduction never waits on it.
 */
export async function rcTradeFlow(d: AddonFlowDeps, a: { cfgAddress: PublicKey; buys: boolean; qty: bigint; /** instead of `qty`: this many % of the position as it is read at the press */ percent?: bigint; /** hears the position the order was built on */ onHeld?: (signed: bigint) => void; limitPx?: bigint; reduceOnly?: boolean; relayCfg?: PublicKey | null; told?: boolean; per?: bigint; /** one of the deployment's own markets: its terms are ours (token-costs.ts) */ listed?: boolean }, io: { read?: typeof readLimitsInput; plan?: typeof planRcTrade } = {}): Promise<{ signature: string; /** the worst price the order could take; none = it only reduced */ limitPx?: bigint }> {
  const owner = d.wallet.publicKey;
  // one batched read of everything the press needs (see readAhead); the flow only needs the account's ADDRESS, the position size comes from the limits read below
  const ahead = await readAhead(d.ctx, a.cfgAddress, owner, [a.relayCfg]);
  const acct = ahead.account ? { address: ahead.account } : await d.ctx.lean.findAccount(owner);
  if (!acct) throw new Error("no trading account: deposit first");
  const { relayCfg, percent, onHeld, told, per, listed, ...order } = a;
  // a known relay cfg is read alongside the limits read (no extra round trip); only an opening order waits on it
  const relayP = relayCfg && d.ctx.dep.feedRelay ? readOwnedRelayCfg(ahead.ctx, relayCfg) : null;
  relayP?.catch(() => {}); // a reduction never awaits it: no unhandled rejection
  const { input } = await (io.read ?? readLimitsInput)(ahead.ctx, a.cfgAddress, acct.address);
  const held = input.taker?.signed ?? 0n, reducing = held !== 0n && (a.buys ? held < 0n : held > 0n);
  // the fresh read here decides what the order is: an order that opens ANY part (flat, same side, or a flip) always carries a price limit (the one shown, or one derived
  // from this read); an order that only reduces or closes carries the one that was shown, or none. No limit to be had for an opening order: nothing is sent.
  if (percent !== undefined) order.qty = partOf(held, percent);
  onHeld?.(held);
  const opens = opensPosition(held, a.buys, order.qty);
  // pressed as a reduction, and there is nothing left to reduce (liquidated, ADL, closed in another tab): say so, no wallet prompt
  if (a.reduceOnly && !reducing) throw new Error(NOTHING_TO_REDUCE);
  d.press?.holds(held); // the order is for the position that was on the screen
  if (!opens) await sayOldPrice(ahead.ctx, input.cfg.market, { told, per });
  // FeedRelay halt: Core would still take this open at the frozen mark until maxStaleness (Kernels.lean:956), so it is refused here. A failed relay read
  // refuses the open too (fails closed); a reduction, a close or a reduce-only order (the program clamps it to the close cap) never reaches this check.
  if (opens && !a.reduceOnly) {
    const dear = costBlock(!!listed, input); if (dear) throw new Error(dear);
    const halted = relayCfg === undefined ? await relayHalted(d.ctx, input.cfg.market) : relayP ? relayCfgHalted(await relayP, input.cfg.market) : false;
    if (halted) throw new Error(HALTED_LINE);
  }
  const limitPx = opens && !a.reduceOnly ? (a.limitPx !== undefined && a.limitPx > 0n ? a.limitPx : quoteFor(input, a.buys, order.qty)?.limitPx) : a.limitPx || undefined;
  if (opens && !a.reduceOnly && limitPx === undefined) throw new Error("This order could not be priced just now, so it was not sent. Try again after the next price update, or try a smaller size.");
  // An order that only reduces is reduce-only, and carries a price limit only when one was on the screen: if the position vanishes before the transaction lands (liquidation, ADL, another
  // tab), the program refuses it (1023) instead of opening a fresh position of the same size at no limit (audit M-4).
  const reduceOnly = a.reduceOnly || !opens;
  // the FIRST plan builds from the press's batch (read a moment ago, same snapshot the order was decided on); any re-plan (a refused price, a stale leg) reads afresh
  // (an opening order with no known relay cfg runs a relay SCAN between the batch and the plan: then the batch is older than one round trip, so even the first plan reads fresh; council r2 F3)
  let planned = opens && !a.reduceOnly && relayCfg === undefined ? 1 : 0;
  // a second send (a refused price, a stale leg) goes only for the very position the first was made for
  let tried = 0;
  const send = () => runPlan(d, a.buys ? "Buying…" : "Selling…", async () => {
    if (tried++ > 0 && d.press) { const again = (await (io.read ?? readLimitsInput)(d.ctx, a.cfgAddress, acct.address)).input.taker?.signed ?? 0n; if (!sameSize(held, again)) throw new PressChanged(positionChanged(held, again), again); }
    return (io.plan ?? planRcTrade)(planned++ === 0 ? ahead.ctx : d.ctx, { owner, account: acct.address, ...order, limitPx, reduceOnly });
  });
  const refresh = async () => {
    d.onStatus?.("Updating the price…");
    const relay = await discoverRelayCfg(d.ctx, input.cfg.market);
    try {
      if (relay) await crankRelayFlow(d, relay.address); // a price update (permissionless)
      else await runPlan(d, "Refreshing leverage limits…", async () => planCrankRc(d.ctx, { cfg: input.cfg, cfgAddress: a.cfgAddress }));
    } catch { /* e.g. too soon: the retry below reports the real refusal */ }
  };
  try {
    const { signature } = await retryReduceOnStale(reducing, send, refresh);
    return { signature, limitPx };
  } catch (e) {
    const old = reducing ? await oldPriceRefusal(d.ctx, input.cfg.market, e) : null;
    if (old) throw old;
    if (e instanceof EngineRefusal && e.code !== null && PRICE_REFUSALS.has(e.code)) throw new EngineRefusal(e.code, await whyNoOpen(d.ctx, a.cfgAddress), e.flow, e);
    const plain = e instanceof EngineRefusal ? plainRcRefusal(e.code) : null;
    if (e instanceof EngineRefusal && plain) throw new EngineRefusal(e.code, plain, e.flow, e);
    throw e;
  }
}

/**
 * Close the wallet's position. Normally one wallet prompt. What its record covers goes first, at the mark; a rest needs another order. When the market's liquidity cannot take
 * the whole position over right now (found by the test run before any prompt) it goes in pieces, largest first, as far as it can. An old price gets one price update and one
 * retry; what the pool does not take at it stays open (NoPriceError). `told`: the page shows the old price and its age at the button; else the first press says it.
 */
export async function closeRcPositionFlow(d: AddonFlowDeps, a: { cfgAddress: PublicKey } & Told): Promise<{ signature: string }> {
  const owner = d.wallet.publicKey;
  const ahead = await readAhead(d.ctx, a.cfgAddress, owner); // one batched read for the press (see readAhead)
  const acct = ahead.account ? { address: ahead.account } : await d.ctx.lean.findAccount(owner);
  if (!acct) throw new Error("no trading account: nothing to close");
  const cfg = parseOwnedRiskCfg(ahead.ctx, await ahead.ctx.conn.getAccountInfo(a.cfgAddress, "confirmed"));
  const plan = (ctx: AddonsContext, qty?: bigint) => planRcExit(ctx, { owner, account: acct.address, cfgAddress: a.cfgAddress, qty });
  /** the position, below zero for a short: a position of the same size on the other side is another one */
  const legQty = async (conn: AddonsContext["conn"] = d.ctx.conn) => { const i = await conn.getAccountInfo(acct.address, "confirmed"), l = i && legOf(parsePortfolio(Buffer.from(i.data)), cfg.market); return !l ? 0n : l.side === SIDE.LONG ? l.rawBasis : -l.rawBasis; };
  let was: bigint | null = null, changed: PressChanged | null = null;
  /** what is left may only be less of the position that was pressed for */
  const still = async () => { const now = await legQty(); if (was === null || now === 0n || ((now > 0n) === (was > 0n) && (was > 0n ? now <= was : now >= was))) { if (was !== null) was = now; return; } changed = new PressChanged(positionChanged(was, now), now); throw changed; };
  const pause = () => (d.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms))))(400);
  const refresh = async () => {
    d.onStatus?.("Updating the price…");
    // a scan the network refuses must not hide the way out either
    try { const relay = await discoverRelayCfg(d.ctx, cfg.market); if (relay) await crankRelayFlow(d, relay.address); } catch { /* the retry reports the real refusal */ }
  };
  let planned = 0, last = "", refused: unknown = null, noPrice: NoPriceError | null = null;
  const partClosed = () => new Error("Part of your position was closed. The market's liquidity cannot take the rest right now: try again after the next price update.");
  try {
    try {
      const before = await legQty(ahead.ctx.conn); was = before;
      if (d.press?.held !== undefined) d.press.holds((await readLimitsInput(ahead.ctx, a.cfgAddress, acct.address)).input.taker?.signed ?? 0n);
      // the FIRST plan builds from the press's batch; a re-plan (refused price) reads afresh
      const r = await retryReduceOnStale(true, () => runPlan(d, "Closing…", async () => {
        if (planned > 0 && (await legQty()) !== before) throw new PressChanged("Your position changed after you pressed. Check it and press again.");
        const ctx = planned++ === 0 ? ahead.ctx : d.ctx, p = await plan(ctx);
        await sayOldPrice(ctx, cfg.market, a); // only now: what cannot go at all says that instead
        return p;
      }), refresh);
      last = r.signature;
      if ((r.plan as Awaited<ReturnType<typeof plan>>).rest === 0n) return { signature: last };
      // an order built on a read from before that fill would be the same order again
      for (let i = 0; (await legQty()) === before; i++) { if (i >= 12) throw new Error("Part of your position is closed. Press Close again for the rest."); await pause(); }
    } catch (e) {
      if (!(e instanceof EngineRefusal) || !RXF.isHandOffRefusal(e.code) || isRefusedAfterSigning(e)) throw e;
      refused = e;
    }
    /** contracts that the part which is out takes away: with them gone, more than what then should be left is not what was pressed for */
    let sells = 0n;
    // the rest, or the pieces: each is tested before its prompt, so only one that will go through asks the wallet
    const out = await RXF.exitWithSplitFallback({
      legQty: () => legQty().then((q) => (q < 0n ? -q : q)), pause,
      build: async (qty) => {
        await still();
        try { const p = await plan(d.ctx, qty === RX.MAXQ ? undefined : qty); noPrice = null; const all = was === null ? 0n : was < 0n ? -was : was, goes = (qty === RX.MAXQ || qty > all ? all : qty) - p.rest; sells = goes > 0n ? goes : 0n; return { ixs: p.instructions, steps: p.steps, rest: p.rest }; } catch (e) { noPrice = e instanceof NoPriceError ? e : null; throw e; }
      },
      send: async (instructions) => {
        try { last = (await runPlan(d, "Closing in parts…", async () => ({ label: "close position", signers: [], instructions }))).signature; if (was !== null) was += was > 0n ? -sells : sells; return { landed: true, code: null }; } catch (x) {
          if (!(x instanceof EngineRefusal) || isRefusedAfterSigning(x)) throw x;
          refused = x; return { landed: false, code: x.code };
        }
      },
    });
    if (changed) throw changed;
    if (out.flat && last) return { signature: last };
    if (last) throw noPrice ?? partClosed();
    throw refused;
  } catch (e) {
    if (e instanceof NoPriceError) throw new NoPriceError(e.slots, last !== "");
    const old = await oldPriceRefusal(d.ctx, cfg.market, e, last !== "");
    if (old) throw old;
    const plain = e instanceof EngineRefusal ? plainRcRefusal(e.code) : null;
    if (e instanceof EngineRefusal && plain) throw new EngineRefusal(e.code, plain, e.flow, e);
    throw e;
  }
}
