/**
 * Chain reads + plans for the market-limits views: FeedRelay v3 funding (read, crank with the relay root, crankLanded read-back) and RiskController v8
 * (discover cfg 552 B, read, crank, trade with the receivers + flags, close through risk-exit buildExit / buildFullExit).
 * Plans return EnginePlan; flows go through runPlan (one wallet prompt per call).
 */
import { PublicKey, type Connection } from "@solana/web3.js";
import { getAssociatedTokenAddressSync } from "@solana/spl-token";
import { ADL_ONE, LeanClient, parseMarket, parsePortfolio, SIDE, companions, classifyRiskCfgs, readMarketCreator, type RiskCfgSurvey } from "@percolator/lean";
import type { AddonsContext, AddonFlowDeps } from "../context";
import { runPlan, EngineRefusal } from "../context";
import { sendPlan, errorCodeOf } from "../../send";
import type { EnginePlan } from "../../types";
import { readPremiumRaw, type FundingMarket } from "./funding";
import type { LimitsInput } from "./limits";
import { quoteFor, opensPosition, HALTED_LINE } from "./quote";
import { readOldPrice, worstPrice, agreedTo, OldPriceError, type OldPrice, type OldPriceYes } from "./old-price";
import { prefetchedConnection } from "./batch";
import { withRcFreshLegs } from "./rc-legs";
import type { RelayCfg } from "./types";

const { feedRelay: F, riskController: RC, riskExit: RX } = companions;
type RiskCfg = companions.riskController.RiskCfg;
export const RELAY_CFG_SIZE = F.RELAY_CFG_SIZE, RC_CFG_SIZE = RC.RC_CFG_SIZE;

const bytes = (i: { data: Uint8Array } | null, what: string): Buffer => { if (!i) throw new Error(`${what}: account not found`); return Buffer.from(i.data); };

// ------------------------------------------------------------------ FeedRelay v3
export async function discoverRelayCfg(ctx: AddonsContext, market: PublicKey): Promise<{ address: PublicKey; cfg: RelayCfg } | null> {
  const prog = ctx.dep.feedRelay;
  if (!prog) return null;
  const rows = await ctx.conn.getProgramAccounts(prog, { commitment: "confirmed", filters: [{ dataSize: RELAY_CFG_SIZE }, { memcmp: { offset: 232, bytes: market.toBase58() } }] });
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
      rawBasisLong: m.rawBasisLong, rawBasisShort: m.rawBasisShort, maxStaleness: m.maxStaleness, premiumRaw: readPremiumRaw(data), status: m.status,
    },
  };
}

/** Relay op 3 (permissionless): price + premium funding CPI into Core UpdateOracle. Keeper-style: anyone may press it. Takes the relay root (6 accounts). */
export async function planCrankRelay(ctx: AddonsContext, a: { cfg: PublicKey }): Promise<EnginePlan> {
  const prog = ctx.dep.feedRelay;
  if (!prog) throw new Error("no FeedRelay program in this deployment");
  const c = F.parseRelayCfg(bytes(await ctx.conn.getAccountInfo(a.cfg, "confirmed"), "relay cfg"));
  if (c.mode !== 1) throw new Error("this relay does not drive a market's funding (mode 0)");
  if (c.version !== F.RELAY_VERSION) throw new Error(`this relay is version ${c.version}; only FeedRelay v${F.RELAY_VERSION} is served`);
  const [pda] = F.deriveRelayPda(prog, a.cfg);
  return {
    label: "update price and funding", signers: [],
    instructions: [F.crank(prog, { cfg: a.cfg, market: c.market, source: c.sourceAccount, relayPda: pda, percolator: ctx.lean.deployment.programs.percolator, root: ctx.dep.relayRoot })],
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

// ------------------------------------------------------------------ RiskController v8
/**
 * Every cfg bound to `market` and to this Core / dex: the deployment's listed cfgs, or a memcmp scan of the RiskController program. NOT filtered by who
 * created it: any wallet can InitRisk a second cfg for the same market, so which one may be used is decided by `surveyMarketRiskCfgs`.
 */
export async function boundRiskCfgs(ctx: AddonsContext, market: PublicKey): Promise<{ address: PublicKey; cfg: RiskCfg }[]> {
  const risk = ctx.dep.risk;
  if (!risk) return [];
  const listed = risk.cfgs ?? [];
  const found: { address: PublicKey; cfg: RiskCfg }[] = [];
  if (listed.length) {
    const infos = await ctx.conn.getMultipleAccountsInfo(listed, "confirmed");
    infos.forEach((i, k) => { if (i && i.owner.equals(risk.program)) { try { found.push({ address: listed[k], cfg: RC.parseRiskCfg(Buffer.from(i.data)) }); } catch { /* not a cfg */ } } });
  } else {
    const rows = await ctx.conn.getProgramAccounts(risk.program, { commitment: "confirmed", filters: [{ dataSize: RC_CFG_SIZE }, { memcmp: { offset: 72, bytes: market.toBase58() } }] });
    for (const r of rows) { try { found.push({ address: r.pubkey, cfg: RC.parseRiskCfg(Buffer.from(r.account.data)) }); } catch { /* skip */ } }
  }
  return found.filter((f) => {
    if (!f.cfg.market.equals(market)) return false;
    try { RC.assertCfgBound(f.cfg, { percolator: ctx.lean.deployment.programs.percolator, dex: ctx.lean.deployment.dex, market }); return true; } catch { return false; } // a cfg bound elsewhere is not trusted
  });
}

/** One risk cfg account, parsed only if it is owned by the deployment's RiskController program (anyone can create a lookalike account under another program). */
export function parseOwnedRiskCfg(ctx: AddonsContext, info: { data: Uint8Array; owner?: PublicKey } | null, what = "risk cfg"): RiskCfg {
  const prog = ctx.dep.risk?.program;
  if (!prog) throw new Error("no RiskController program in this deployment");
  const i = bytes(info, what);
  if (!info!.owner || !info!.owner.equals(prog)) throw new Error(`${what}: this account is not owned by the RiskController program, so it is not used`);
  return RC.parseRiskCfg(i);
}

/** all risk cfgs of the market, the creator's (launcher MarketRecord) marked canonical; `selected` is the only one this app trades on */
export async function surveyMarketRiskCfgs(ctx: AddonsContext, market: PublicKey): Promise<RiskCfgSurvey> {
  const cfgs = await boundRiskCfgs(ctx, market);
  const l = ctx.dep.launcher;
  const record = l ? await readMarketCreator(ctx.conn, l.program, market, [l.cfg]) : null;
  return classifyRiskCfgs({ market, cfgs, record, trusted: ctx.dep.risk?.cfgs }); // no launcher record: only a cfg the deployment lists is selectable (audit B-1)
}

/** The risk cfg this app may trade on for `market`: the creator's on a launcher market (null while only other parties' cfgs exist), the only cfg on any other market. Never a non-canonical one. */
export async function discoverRiskCfg(ctx: AddonsContext, market: PublicKey): Promise<{ address: PublicKey; cfg: RiskCfg } | null> {
  const s = await surveyMarketRiskCfgs(ctx, market);
  return s.selected ? { address: s.selected.address, cfg: s.selected.cfg } : null;
}

/** RC trade: 12 fixed accounts + up to 8 other markets of the taker (Companions/RiskController.lean, 20-account limit) */
export const MAX_OTHER_MARKETS = 8;
const legOf = (p: ReturnType<typeof parsePortfolio>, market: PublicKey) => p.legs.find((l) => l.market.equals(market) && l.side !== SIDE.FLAT && l.rawBasis > 0n);

/**
 * TakerRec -> signed EFFECTIVE units. A version-2 record (`mag` in Core raw basis) is converted with the client's `effCeil` on its side's live
 * (oi, raw), exactly as the RC's own `wLive` converts the aggregates; a version-1 record (effective units) is taken as is.
 */
export function recSigned(rec: { isLong: boolean; version: number; mag: bigint }, m: { oiLong: bigint; oiShort: bigint; rawBasisLong: bigint; rawBasisShort: bigint }): bigint {
  const eff = rec.version === 2 ? (rec.isLong ? RC.effCeil(rec.mag, m.oiLong, m.rawBasisLong) : RC.effCeil(rec.mag, m.oiShort, m.rawBasisShort)) : rec.mag;
  return rec.isLong ? eff : -eff;
}

/** everything limitsView / previewOrder need, read from chain */
export async function readLimitsInput(ctx: AddonsContext, cfgAddress: PublicKey, takerPortfolio?: PublicKey | null): Promise<{ input: LimitsInput; marketAddress: PublicKey }> {
  const rawCfg = parseOwnedRiskCfg(ctx, await ctx.conn.getAccountInfo(cfgAddress, "confirmed"));
  const hasRx = !rawCfg.rxLong.equals(PublicKey.default) && !rawCfg.rxShort.equals(PublicKey.default);
  const [mi, pi, slot, rxs] = await Promise.all([
    ctx.conn.getAccountInfo(rawCfg.market, "confirmed"), ctx.conn.getAccountInfo(rawCfg.lpPortfolio, "confirmed"), ctx.conn.getSlot("confirmed"),
    hasRx ? ctx.conn.getMultipleAccountsInfo([rawCfg.rxLong, rawCfg.rxShort], "confirmed") : Promise.resolve([null, null]),
  ]);
  const m = parseMarket(bytes(mi, "market")), lp = parsePortfolio(bytes(pi, "LP portfolio"));
  // v8 cfgs keep the record aggregates in RAW basis: convert with each side's live (oi, raw) so the model below works in effective units
  const cfg: RiskCfg = { ...rawCfg, rcLong: RC.effCeil(rawCfg.rcLong, m.oiLong, m.rawBasisLong), rcShort: RC.effCeil(rawCfg.rcShort, m.oiShort, m.rawBasisShort) };
  let lpSigned = 0n;
  const leg = legOf(lp, cfg.market);
  if (leg) {
    const adl = leg.side === SIDE.LONG ? m.adlLong : m.adlShort;
    const eff = (leg.rawBasis * adl + ADL_ONE - 1n) / ADL_ONE; // Core's effQtyCeil
    lpSigned = leg.side === SIDE.LONG ? eff : -eff;
  }
  let lpLock: LimitsInput["lpLock"] = null, rxCapital: LimitsInput["rxCapital"] = null;
  if (rxs[0] && rxs[1]) {
    try { rxCapital = { long: parsePortfolio(Buffer.from(rxs[0].data)).capital, short: parsePortfolio(Buffer.from(rxs[1].data)).capital }; } catch { rxCapital = null; }
    try {
      const lm = RC.lpModel(m, { rcLong: rawCfg.rcLong, rcShort: rawCfg.rcShort, padBps: rawCfg.padBps, rxHeldL: rawCfg.rxHeldL, rxHeldS: rawCfg.rxHeldS }, lp, parsePortfolio(Buffer.from(rxs[0].data)), parsePortfolio(Buffer.from(rxs[1].data)), cfg.market);
      lpLock = { ok: lm.lp.ok, wUnits: lm.lp.W, eq: lm.lp.eq, req: lm.lp.reqL };
    } catch { lpLock = null; }
  }
  // the wallet's own position on this market and its coverage record (what it opened THROUGH the RC; reducing that is not subject to the RC gate; see limits.ts KNOWN LIMITS)
  let taker: LimitsInput["taker"], old: OldPrice | null = null;
  if (takerPortfolio) {
    const prog = ctx.dep.risk!.program, [recKey] = RC.deriveTakerRec(prog, cfgAddress, takerPortfolio);
    const [pi2, ri] = await Promise.all([ctx.conn.getAccountInfo(takerPortfolio, "confirmed"), ctx.conn.getAccountInfo(recKey, "confirmed")]);
    let signed = 0n, rs = 0n;
    if (pi2) {
      const holder = parsePortfolio(Buffer.from(pi2.data)), tl = legOf(holder, cfg.market);
      old = readOldPrice(m, cfg.market, holder, lp, BigInt(slot), { spreadBps: cfg.spreadBps, rec: ri?.data });
      if (tl) { const adl = tl.side === SIDE.LONG ? m.adlLong : m.adlShort, eff = (tl.rawBasis * adl + ADL_ONE - 1n) / ADL_ONE; signed = tl.side === SIDE.LONG ? eff : -eff; }
    }
    if (ri && ri.data.length === RC.REC_SIZE) { try { rs = recSigned(RC.parseTakerRec(Buffer.from(ri.data)), m); } catch { /* not a record */ } }
    taker = { signed, recSigned: rs };
  }
  return {
    marketAddress: cfg.market,
    input: {
      cfg, nowSlot: BigInt(slot), lpEquity: lp.capital + lp.totalLockedMm, lpSigned, taker, lpLock, rxCapital, ...(old ? { old } : {}),
      market: { markPrice: m.markPrice, imBps: m.imBps, mmBps: m.mmBps, minMm: m.minMm, status: m.status, oiLong: m.oiLong, oiShort: m.oiShort, adlLong: m.adlLong, adlShort: m.adlShort },
    },
  };
}

/** RC op 2, permissionless: ratchet the leverage ceiling towards the live target */
export function planCrankRc(ctx: AddonsContext, a: { cfg: RiskCfg; cfgAddress: PublicKey }): EnginePlan {
  const prog = ctx.dep.risk?.program;
  if (!prog) throw new Error("no RiskController program in this deployment");
  return { label: "refresh leverage limits", signers: [], instructions: [RC.crank(prog, { cfg: a.cfgAddress, market: a.cfg.market, lpPortfolio: a.cfg.lpPortfolio })] };
}

/**
 * ONE RC fill (v8): the taker's portfolio trades against the RC-owned LP; 12 + m accounts (cfg, percolator, dex, market, lp, rxLong, rxShort, rcPda, taker, owner, TakerRec,
 * system, +m other open markets of the taker). `qty` in POS_SCALE units; `limitPx` 0 = no limit; `reduceOnly` sets flag bit 0 (the program clamps to the
 * close cap and refuses an order that does not reduce, 1023).
 */
export async function planRcTrade(ctx: AddonsContext, a: { owner: PublicKey; account: PublicKey; cfgAddress: PublicKey; buys: boolean; qty: bigint; limitPx?: bigint; reduceOnly?: boolean; refreshOthers?: boolean }): Promise<EnginePlan> {
  const prog = ctx.dep.risk?.program;
  if (!prog) throw new Error("no RiskController program in this deployment");
  if (a.qty <= 0n) throw new Error("size must be > 0");
  const cfg = parseOwnedRiskCfg(ctx, await ctx.conn.getAccountInfo(a.cfgAddress, "confirmed"));
  const p = ctx.lean.deployment.programs.percolator;
  RC.assertCfgBound(cfg, { percolator: p, dex: ctx.lean.deployment.dex, market: cfg.market });
  if (cfg.rxLong.equals(PublicKey.default) || cfg.rxShort.equals(PublicKey.default)) throw new Error("this market's receivers are not set up yet (RiskController InitReceiver): trading is not open");
  const taker = await ctx.lean.client.getPortfolio(a.account);
  if (!taker) throw new Error("trading account not found");
  const others = [...new Set(taker.legs.filter((l) => l.side !== SIDE.FLAT && l.rawBasis > 0n && !l.market.equals(cfg.market)).map((l) => l.market.toBase58()))].map((s) => new PublicKey(s));
  // the RC takes at most 8 other open markets besides the 12 fixed accounts (20 in all); more would be refused before anything moves, so say it plainly
  if (others.length > MAX_OTHER_MARKETS) throw new Error(`You have positions on ${others.length} other markets. Trading here works with at most ${MAX_OTHER_MARKETS} other open markets: close one first.`);
  const [rcPda] = RC.deriveRcPda(prog, a.cfgAddress);
  const trade = RC.trade(prog, {
    cfg: a.cfgAddress, percolator: p, dex: ctx.lean.deployment.dex, market: cfg.market, lpPortfolio: cfg.lpPortfolio, rxLong: cfg.rxLong, rxShort: cfg.rxShort, rcPda,
    takerPortfolio: a.account, takerOwner: a.owner, takerBuys: a.buys, qty: a.qty, limitPx: a.limitPx, markets: others, reduceOnly: a.reduceOnly,
  });
  return {
    label: `${a.reduceOnly ? "reduce: " : ""}${a.buys ? "buy" : "sell"} on a risk-controlled market`, signers: [],
    // Core's Trade needs every other open leg of the trader (and of the LP) refreshed in this same slot: RefreshLeg in front of the RC trade.
    // An order that opens or adds always needs them. A reduction is priced at the mark, where Core does not ask for them (Kernels.lean:1052-1061), so it goes
    // without by default: a RefreshLeg of an underwater OTHER leg is refused (107) and would block the reduction. The flows ask for them on a retry (`refreshOthers`).
    instructions: (a.refreshOthers ?? !a.reduceOnly) ? await withRcFreshLegs(ctx, [trade], { strict: !a.reduceOnly }) : [trade],
  };
}

export const ENDS_MARKET_LINE = "There is no fresh price, and the pool cannot take your position at the last one. Wait for a price, or end the market: trading on it then stops for everyone, for good.";
export const PRICE_BACK_LINE = "The price is back. Press Close again.";
export const PRICE_UPDATE_FAILED_LINE = "The price update did not go through, so press Close once more first.";
/** the price is too old, and the position could only leave by ending the market for everybody: never done unless the user says so. `updateFailed`: the app tried to bring a price in and could not. `refused`: the pool should have taken it, but the chain refused */
export class EndsMarketError extends Error {
  constructor(readonly updateFailed = false, readonly refused = false) { super(ENDS_MARKET_LINE); this.name = "EndsMarketError"; }
}

/**
 * Close the wallet's position on an RC market through the client's exit builder (risk-exit `buildExit` / `buildFullExit`, exit cases 0/1/3/4/5): the
 * reduce-only trade(s), a Core ClearDeadLeg / StartWindDown where the market needs it, and for the 1-atom case the RC Split. `topUp` (default on) passes the
 * holder's token account and the Core vault so the RC's Split can deposit the receiver's shortfall from the holder's own wallet (sized on-chain). `qty` undefined = the whole position.
 * On a price that is too old, the pool's own close comes first (old-price.ts): `oldPrice` is the person's yes to that price and size; without it OldPriceError says what they are.
 * Only when the pool takes nothing is ending the market an answer. `endMarket`: the user agreed to that; without it such a plan is never handed out (EndsMarketError).
 * `refused`: they agreed after the chain had refused the pool's close. `old` in the plan: it goes on an old price.
 */
export async function planRcExit(ctx: AddonsContext, a: { owner: PublicKey; account: PublicKey; cfgAddress: PublicKey; qty?: bigint; topUp?: boolean; refreshOthers?: boolean; oldPrice?: OldPriceYes; endMarket?: boolean; refused?: boolean }): Promise<EnginePlan & { steps: companions.riskExit.ExitStep[]; exitCase: number; old?: OldPrice }> {
  const prog = ctx.dep.risk?.program;
  if (!prog) throw new Error("no RiskController program in this deployment");
  const cfg = parseOwnedRiskCfg(ctx, await ctx.conn.getAccountInfo(a.cfgAddress, "confirmed"));
  const p = ctx.lean.deployment.programs.percolator, dex = ctx.lean.deployment.dex;
  RC.assertCfgBound(cfg, { percolator: p, dex, market: cfg.market });
  if (cfg.rxLong.equals(PublicKey.default) || cfg.rxShort.equals(PublicKey.default)) throw new Error("this market's receivers are not set up yet: nothing to exit through");
  const [rcPda] = RC.deriveRcPda(prog, a.cfgAddress);
  const topUp = a.topUp === false ? undefined : { vault: await ctx.lean.client.vaultAccounts(), sourceToken: getAssociatedTokenAddressSync(ctx.lean.deployment.quoteMint, a.owner) };
  const ctxExit: companions.riskExit.ExitCtx = { program: prog, cfg: a.cfgAddress, percolator: p, dex, market: cfg.market, lpPortfolio: cfg.lpPortfolio, rxLong: cfg.rxLong, rxShort: cfg.rxShort, rcPda, holderPortfolio: a.account, holderOwner: a.owner, topUp };
  const build = (slot?: bigint) => { const c = slot === undefined ? ctxExit : { ...ctxExit, slot }; return a.qty === undefined ? RX.buildFullExit(ctx.conn, c) : RX.buildExit(ctx.conn, c, a.qty); };
  let r = await build(), old: OldPrice | undefined;
  if (!r.ixs.length) throw new Error("no position to close on this market");
  if (r.steps.some((x) => x.op === "windDown")) { // the client's builder knows no other way on an old price
    const [mi, hi, li, slot, ri] = await Promise.all([ctx.conn.getAccountInfo(cfg.market, "confirmed"), ctx.conn.getAccountInfo(a.account, "confirmed"), ctx.conn.getAccountInfo(cfg.lpPortfolio, "confirmed"), ctx.conn.getSlot("confirmed"), ctx.conn.getAccountInfo(RC.deriveTakerRec(prog, a.cfgAddress, a.account)[0], "confirmed")]);
    const m = parseMarket(bytes(mi, "market"));
    old = readOldPrice(m, cfg.market, parsePortfolio(bytes(hi, "trading account")), parsePortfolio(bytes(li, "LP portfolio")), BigInt(slot), { spreadBps: cfg.spreadBps, rec: ri?.data }) ?? undefined;
    if (old && !(a.endMarket && a.refused)) {
      if (old.held === 0n) r = await build(m.lastOracleSlot); // only dust is left: Core clears it at any price age, so the builder may plan as on a fresh price
      else if (old.takes > 0n) {
        if (!agreedTo(a.oldPrice, old)) throw new OldPriceError(old);
        const yes = a.oldPrice!.qty ?? RX.MAXQ, qty = a.qty !== undefined && a.qty < yes ? a.qty : yes;
        const p = await planRcTrade(ctx, { owner: a.owner, account: a.account, cfgAddress: a.cfgAddress, buys: !old.long, qty, limitPx: worstPrice(old), reduceOnly: true, refreshOthers: a.refreshOthers });
        return { ...p, label: "close position", steps: [{ op: "trade", buys: !old.long, qty, closeAll: qty === RX.MAXQ, ec: 3 }], exitCase: 3, old };
      }
    }
    if (!a.endMarket && r.steps.some((x) => x.op === "windDown")) throw new EndsMarketError();
  } else if (a.oldPrice) throw new Error(PRICE_BACK_LINE); // agreed to the old price, and there is a new one
  // the client's exit carries the other markets on its RC trade but refreshes their legs only on the dead-leg route. A close at the mark needs none; on a retry
  // (`refreshOthers`) the refreshes go in front of each RC trade
  return { label: a.qty === undefined ? "close position" : "reduce position", signers: [], instructions: a.refreshOthers ? await withRcFreshLegs(ctx, r.ixs, { strict: false }) : r.ixs, steps: r.steps, exitCase: r.ec, ...(old ? { old } : {}) };
}

/**
 * `d` with a sender that notes a 122 (stalePortfolioLeg). A reduction goes without the other-market refreshes first (a RefreshLeg of an underwater other leg
 * is refused 107 and would block it) and carries them only once Core has refused it 122; a 106 / 126 retry must not add them.
 */
// ------------------------------------------------------------------ read-ahead for a trade / close press
/**
 * The addresses a market's risk cfg points at (market, LP portfolio, the two receivers). They are set once when trading is enabled and never change, so the last read of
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
 * A trade or close press used to read, one after the other: the account hint, the cfg, then market + LP + receivers + slot, then the taker's portfolio + record, then the cfg and the
 * portfolio again for the plan (5-7 round trips before the wallet prompt). Here the cfg, the wallet's account, its coverage record, the market, the LP, the receivers (and an optional relay
 * cfg) and the slot go out together (one HTTP request through the batching transport). On the first press of a market in this page the receivers etc. are only known after the cfg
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
  const lean = Object.create(ctx.lean, { conn: { value: cc }, client: { value: new LeanClient(cc as unknown as Connection, ctx.lean.deployment) } }) as AddonsContext["lean"];
  const ahead: AddonsContext = { ...ctx, conn: cc, lean };
  try {
    const raw = parseOwnedRiskCfg(ahead, await cc.getAccountInfo(cfgAddress, "confirmed"));
    const shape = [raw.market, raw.lpPortfolio, raw.rxLong, raw.rxShort].filter((k) => !k.equals(PublicKey.default));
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

function noting122(d: AddonFlowDeps): { d: AddonFlowDeps; seen: () => boolean; old: () => boolean } {
  let seen = false, old = false; // `old`: 106 (the price was too old)
  const base = d.sender ?? sendPlan;
  return { d: { ...d, sender: async (a) => { try { return await base(a); } catch (e) { const c = errorCodeOf(e); if (c === 122) seen = true; if (c === 106) old = true; throw e; } } }, seen: () => seen, old: () => old };
}

/** Plain names for the refusals a risk-controlled order can hit besides the RC's own table (decode only). */
export const RC_REFUSAL_TEXT: Record<number, string> = {
  1031: "LP exposure rule",
  122: "one of your positions on another market could not be brought up to date (for example its market has closed): close or settle that position first",
  106: "oracle price too old, retry after the next price update",
  107: "margin: close a little less or add collateral",
  1023: "this order does not reduce your position",
  1024: "the market has no room left on this side right now: try a smaller size",
  1025: "this order would take your position above the market's current leverage limit: make it smaller or add collateral",
  1026: "this market is too new for new orders: try again in a little while",
  1027: "the price moved past your limit: try again",
  1038: "the close needs a split first: press Close position again",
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
 * Policy for a REDUCING order: if Core refuses it with 106 (oracle too old), or the pool cannot take all of it on the old price, run `refresh` (a price / limits crank) and try ONCE more; any other
 * refusal, or a non-reducing order, is reported as is. The final refusal keeps its code.
 */
export async function retryReduceOnStale<T>(reducing: boolean, attempt: () => Promise<T>, refresh: () => Promise<void>): Promise<T> {
  try { return await attempt(); } catch (e) {
    if (!reducing || !(e instanceof EndsMarketError || (e instanceof OldPriceError && e.old.takes < e.old.held) || (e instanceof EngineRefusal && e.code === 106))) throw e;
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
export async function rcTradeFlow(d: AddonFlowDeps, a: { cfgAddress: PublicKey; buys: boolean; qty: bigint; limitPx?: bigint; reduceOnly?: boolean; relayCfg?: PublicKey | null }, io: { read?: typeof readLimitsInput; plan?: typeof planRcTrade } = {}): Promise<{ signature: string }> {
  const owner = d.wallet.publicKey;
  // one batched read of everything the press needs (see readAhead); the flow only needs the account's ADDRESS, the position size comes from the limits read below
  const ahead = await readAhead(d.ctx, a.cfgAddress, owner, [a.relayCfg]);
  const acct = ahead.account ? { address: ahead.account } : await d.ctx.lean.findAccount(owner);
  if (!acct) throw new Error("no trading account: deposit first");
  const { relayCfg, ...order } = a;
  // a known relay cfg is read alongside the limits read (no extra round trip); only an opening order waits on it
  const relayP = relayCfg && d.ctx.dep.feedRelay ? readOwnedRelayCfg(ahead.ctx, relayCfg) : null;
  relayP?.catch(() => {}); // a reduction never awaits it: no unhandled rejection
  const { input } = await (io.read ?? readLimitsInput)(ahead.ctx, a.cfgAddress, acct.address);
  const held = input.taker?.signed ?? 0n, reducing = held !== 0n && (a.buys ? held < 0n : held > 0n);
  // the fresh read here decides what the order is: an order that opens ANY part (flat, same side, or a flip) always carries a price limit (the one shown, or one derived
  // from this read); an order that only reduces or closes carries none. No limit to be had for an opening order: nothing is sent.
  const opens = opensPosition(held, a.buys, a.qty);
  // pressed as a reduction, and there is nothing left to reduce (liquidated, ADL, closed in another tab): say so, no wallet prompt
  if (a.reduceOnly && !reducing) throw new Error(NOTHING_TO_REDUCE);
  // FeedRelay halt: Core would still take this open at the frozen mark until maxStaleness (Kernels.lean:956), so it is refused here. A failed relay read
  // refuses the open too (fails closed); a reduction, a close or a reduce-only order (the program clamps it to the close cap) never reaches this check.
  if (opens && !a.reduceOnly) {
    const halted = relayCfg === undefined ? await relayHalted(d.ctx, input.cfg.market) : relayP ? relayCfgHalted(await relayP, input.cfg.market) : false;
    if (halted) throw new Error(HALTED_LINE);
  }
  const limitPx = opens && !a.reduceOnly ? (a.limitPx !== undefined && a.limitPx > 0n ? a.limitPx : quoteFor(input, a.buys, a.qty)?.limitPx) : undefined;
  if (opens && !a.reduceOnly && limitPx === undefined) throw new Error("This order could not be priced just now, so it was not sent. Try again after the next price update, or try a smaller size.");
  // An order that only reduces carries no price limit (by design) but IS reduce-only: if the position vanishes before the transaction lands (liquidation, ADL, another
  // tab), the program refuses it (1023) instead of opening a fresh position of the same size at no limit (audit M-4).
  const reduceOnly = a.reduceOnly || !opens;
  // a reduction is first sent without the other-market refreshes (see planRcTrade); they go in only after Core refused it 122 (a 106 retry does not add them)
  const w = noting122(d);
  // the FIRST plan builds from the press's batch (read a moment ago, same snapshot the order was decided on); any re-plan (a refused price, a stale leg) reads afresh
  // (an opening order with no known relay cfg runs a relay SCAN between the batch and the plan: then the batch is older than one round trip, so even the first plan reads fresh; council r2 F3)
  let planned = opens && !a.reduceOnly && relayCfg === undefined ? 1 : 0;
  let old = input.old;
  const send = () => runPlan(w.d, a.buys ? "Buying…" : "Selling…", async () => {
    const first = planned++ === 0;
    if (reducing && !first && (old || w.old())) old = (await (io.read ?? readLimitsInput)(d.ctx, a.cfgAddress, acct.address)).input.old;
    // on an old price a reduction goes only as far as the pool takes it (old-price.ts), and with the worst price it may fill at
    if (reducing && old && (a.qty < old.held ? a.qty : old.held) > old.takes) throw new OldPriceError(old);
    return (io.plan ?? planRcTrade)(first ? ahead.ctx : d.ctx, { owner, account: acct.address, ...order, limitPx: reducing && reduceOnly && old ? worstPrice(old) : limitPx, reduceOnly, refreshOthers: !reduceOnly || w.seen() });
  });
  const refresh = async () => {
    d.onStatus?.("Updating the price…");
    try {
      const relay = await discoverRelayCfg(d.ctx, input.cfg.market); // a scan the network refuses must not hide the real answer either
      if (relay) await crankRelayFlow(d, relay.address); // a price update (permissionless)
      else await runPlan(d, "Refreshing leverage limits…", async () => planCrankRc(d.ctx, { cfg: input.cfg, cfgAddress: a.cfgAddress }));
    } catch { /* e.g. too soon: the retry below reports the real refusal */ }
  };
  try {
    const { signature } = await retryReduceOnStale(reducing, send, refresh);
    return { signature };
  } catch (e) {
    const plain = e instanceof EngineRefusal ? plainRcRefusal(e.code) : null;
    if (e instanceof EngineRefusal && plain) throw new EngineRefusal(e.code, plain, e.flow, e);
    throw e;
  }
}

/** a yes to one of the two questions a close can end in: OldPriceError (`oldPrice`) and EndsMarketError (`endMarket`, `refused` as the question had it) */
export interface CloseYes { oldPrice?: OldPriceYes; endMarket?: boolean; refused?: boolean }
/**
 * Close (all or `qty` of) the wallet's position on an RC market: the client's exit route in one wallet prompt; a refusal 106 (oracle too old) gets one price crank and one retry.
 * On an old price it ends in a question, and never sends what was not agreed to: the pool may change between the question, the plan and the landing, and that leads to a new question.
 */
export async function closeRcPositionFlow(d: AddonFlowDeps, a: { cfgAddress: PublicKey; qty?: bigint; topUp?: boolean } & CloseYes): Promise<{ signature: string; exitCase: number }> {
  const owner = d.wallet.publicKey;
  const ahead = await readAhead(d.ctx, a.cfgAddress, owner); // one batched read for the press (see readAhead)
  const acct = ahead.account ? { address: ahead.account } : await d.ctx.lean.findAccount(owner);
  if (!acct) throw new Error("no trading account: nothing to close");
  const cfg = parseOwnedRiskCfg(ahead.ctx, await ahead.ctx.conn.getAccountInfo(a.cfgAddress, "confirmed"));
  let exitCase = 9, updateFailed = false, onOld = false;
  const w = noting122(d); // the first plan goes without the other-market refreshes; one after a 122 refusal carries them
  let planned = 0; // the FIRST plan builds from the press's batch; a re-plan (refused price, stale leg) reads afresh
  const send = () => runPlan(w.d, "Closing…", async () => { const p = await planRcExit(planned++ === 0 ? ahead.ctx : d.ctx, { owner, account: acct.address, ...a, refreshOthers: w.seen() }); exitCase = p.exitCase; onOld = !!p.old && !p.steps.some((x) => x.op === "windDown"); return p; });
  const refresh = async () => {
    d.onStatus?.("Updating the price…");
    try { const relay = await discoverRelayCfg(d.ctx, cfg.market); if (relay) await crankRelayFlow(d, relay.address); } catch { updateFailed = true; /* the retry reports the real refusal */ }
  };
  try {
    const { signature } = await retryReduceOnStale(true, send, refresh);
    return { signature, exitCase };
  } catch (e) {
    if (e instanceof EndsMarketError) throw new EndsMarketError(updateFailed);
    // the chain refused what the pool should have taken: no close is possible, as long as the price is still old (1023 the position changed, 122 another market's leg: said as they are)
    if (onOld && e instanceof EngineRefusal && e.code !== null && ![1023, 122].includes(e.code)) {
      const { qty, topUp, cfgAddress } = a;
      if (await planRcExit(d.ctx, { owner, account: acct.address, cfgAddress, qty, topUp }).then((p) => !!p.old, (x) => x instanceof OldPriceError || x instanceof EndsMarketError)) throw new EndsMarketError(updateFailed, true);
    }
    const plain = e instanceof EngineRefusal ? plainRcRefusal(e.code) : null;
    if (e instanceof EngineRefusal && plain) throw new EngineRefusal(e.code, plain, e.flow, e);
    throw e;
  }
}
