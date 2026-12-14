/**
 * Chain reads + plans for the market-limits views: FeedRelay funding (read, crank) and RiskController (discover, read, crank, trade).
 * Plans return EnginePlan; flows go through runPlan (one wallet prompt per call).
 */
import { PublicKey } from "@solana/web3.js";
import { ADL_ONE, parseMarket, parsePortfolio, SIDE } from "@percolator/lean";
import type { AddonsContext, AddonFlowDeps } from "../context";
import { runPlan, EngineRefusal } from "../context";
import type { EnginePlan } from "../../types";
import { crank as relayCrankIx, deriveRelayPda, parseRelayCfg, RELAY_CFG_SIZE } from "../vendor/feedrelay";
import { RC_CFG_SIZE, crank as rcCrankIx, deriveRcPda, deriveTakerRec, parseTakerRec, parseRiskCfg, trade as rcTradeIx, assertCfgBound, type RiskCfg } from "../vendor/risk";
import { readPremiumRaw, type FundingMarket } from "./funding";
import type { LimitsInput } from "./limits";
import type { RelayCfg } from "./types";

const bytes = (i: { data: Uint8Array } | null, what: string): Buffer => { if (!i) throw new Error(`${what}: account not found`); return Buffer.from(i.data); };

// ------------------------------------------------------------------ FeedRelay
export async function discoverRelayCfg(ctx: AddonsContext, market: PublicKey): Promise<{ address: PublicKey; cfg: RelayCfg } | null> {
  const prog = ctx.dep.feedRelay;
  if (!prog) return null;
  const rows = await ctx.conn.getProgramAccounts(prog, { commitment: "confirmed", filters: [{ dataSize: RELAY_CFG_SIZE }, { memcmp: { offset: 232, bytes: market.toBase58() } }] });
  for (const r of rows) {
    let cfg: RelayCfg;
    try { cfg = parseRelayCfg(Buffer.from(r.account.data)); } catch { continue; }
    if (cfg.mode === 1 && cfg.market.equals(market)) return { address: r.pubkey, cfg };
  }
  return null;
}

export async function readFundingInput(ctx: AddonsContext, market: PublicKey, known?: { address: PublicKey; cfg: RelayCfg } | null): Promise<{ relay: RelayCfg | null; relayAddress: PublicKey | null; market: FundingMarket; nowSlot: bigint }> {
  const [info, found, slot] = await Promise.all([ctx.conn.getAccountInfo(market, "confirmed"), known === undefined ? discoverRelayCfg(ctx, market) : Promise.resolve(known), ctx.conn.getSlot("confirmed")]);
  const data = bytes(info, "market"), m = parseMarket(data);
  return {
    relay: found?.cfg ?? null, relayAddress: found?.address ?? null, nowSlot: BigInt(slot),
    market: {
      markPrice: m.markPrice, lastOracleSlot: m.lastOracleSlot, maxMoveBps: m.maxMoveBps, fundingCfg: m.fundingCfg, oiLong: m.oiLong, oiShort: m.oiShort,
      rawBasisLong: m.rawBasisLong, rawBasisShort: m.rawBasisShort, premiumRaw: readPremiumRaw(data),
    },
  };
}

/** Relay op 3 (permissionless): price + premium funding CPI into Core UpdateOracle. Keeper-style: anyone may press it. */
export async function planCrankRelay(ctx: AddonsContext, a: { cfg: PublicKey }): Promise<EnginePlan> {
  const prog = ctx.dep.feedRelay;
  if (!prog) throw new Error("no FeedRelay program in this deployment");
  const c = parseRelayCfg(bytes(await ctx.conn.getAccountInfo(a.cfg, "confirmed"), "relay cfg"));
  if (c.mode !== 1) throw new Error("this relay does not drive a market's funding (mode 0)");
  const [pda] = deriveRelayPda(prog, a.cfg);
  return {
    label: "update price and funding", signers: [],
    instructions: [relayCrankIx(prog, { cfg: a.cfg, market: c.market, source: c.sourceAccount, relayPda: pda, percolator: ctx.lean.deployment.programs.percolator })],
  };
}
export const crankRelayFlow = (d: AddonFlowDeps, cfg: PublicKey) => runPlan(d, "Updating funding…", () => planCrankRelay(d.ctx, { cfg }));

// ------------------------------------------------------------------ RiskController
export async function discoverRiskCfg(ctx: AddonsContext, market: PublicKey): Promise<{ address: PublicKey; cfg: RiskCfg } | null> {
  const risk = ctx.dep.risk;
  if (!risk) return null;
  const listed = risk.cfgs ?? [];
  const found: { address: PublicKey; cfg: RiskCfg }[] = [];
  if (listed.length) {
    const infos = await ctx.conn.getMultipleAccountsInfo(listed, "confirmed");
    infos.forEach((i, k) => { if (i) { try { found.push({ address: listed[k], cfg: parseRiskCfg(Buffer.from(i.data)) }); } catch { /* not a cfg */ } } });
  } else {
    const rows = await ctx.conn.getProgramAccounts(risk.program, { commitment: "confirmed", filters: [{ dataSize: RC_CFG_SIZE }, { memcmp: { offset: 72, bytes: market.toBase58() } }] });
    for (const r of rows) { try { found.push({ address: r.pubkey, cfg: parseRiskCfg(Buffer.from(r.account.data)) }); } catch { /* skip */ } }
  }
  for (const f of found) {
    if (!f.cfg.market.equals(market)) continue;
    try { assertCfgBound(f.cfg, { percolator: ctx.lean.deployment.programs.percolator, dex: ctx.lean.deployment.dex, market }); } catch { continue; } // a cfg bound elsewhere is not trusted
    return f;
  }
  return null;
}

/** everything limitsView / previewOrder need, read from chain */
export async function readLimitsInput(ctx: AddonsContext, cfgAddress: PublicKey, takerPortfolio?: PublicKey | null): Promise<{ input: LimitsInput; marketAddress: PublicKey }> {
  const cfg = parseRiskCfg(bytes(await ctx.conn.getAccountInfo(cfgAddress, "confirmed"), "risk cfg"));
  const [mi, pi, slot] = await Promise.all([
    ctx.conn.getAccountInfo(cfg.market, "confirmed"), ctx.conn.getAccountInfo(cfg.lpPortfolio, "confirmed"), ctx.conn.getSlot("confirmed"),
  ]);
  const m = parseMarket(bytes(mi, "market")), lp = parsePortfolio(bytes(pi, "LP portfolio"));
  let lpSigned = 0n;
  const leg = lp.legs.find((l) => l.market.equals(cfg.market) && l.side !== SIDE.FLAT && l.rawBasis > 0n);
  if (leg) {
    const adl = leg.side === SIDE.LONG ? m.adlLong : m.adlShort;
    const eff = (leg.rawBasis * adl + ADL_ONE - 1n) / ADL_ONE; // Core's effQtyCeil
    lpSigned = leg.side === SIDE.LONG ? eff : -eff;
  }
  // the wallet's own position on this market and its coverage record (v2: what it opened THROUGH the RC; reducing that is not subject to the RC gate; see limits.ts KNOWN LIMITS)
  let taker: LimitsInput["taker"];
  if (takerPortfolio) {
    const prog = ctx.dep.risk!.program, [recKey] = deriveTakerRec(prog, cfgAddress, takerPortfolio);
    const [pi2, ri] = await Promise.all([ctx.conn.getAccountInfo(takerPortfolio, "confirmed"), ctx.conn.getAccountInfo(recKey, "confirmed")]);
    let signed = 0n, recSigned = 0n;
    if (pi2) {
      const tl = parsePortfolio(Buffer.from(pi2.data)).legs.find((l) => l.market.equals(cfg.market) && l.side !== SIDE.FLAT && l.rawBasis > 0n);
      if (tl) { const adl = tl.side === SIDE.LONG ? m.adlLong : m.adlShort, eff = (tl.rawBasis * adl + ADL_ONE - 1n) / ADL_ONE; signed = tl.side === SIDE.LONG ? eff : -eff; }
    }
    if (ri && ri.data.length === 80) { try { const r = parseTakerRec(Buffer.from(ri.data)); recSigned = r.isLong ? r.mag : -r.mag; } catch { /* not a record */ } }
    taker = { signed, recSigned };
  }
  return {
    marketAddress: cfg.market,
    input: {
      cfg, nowSlot: BigInt(slot), lpEquity: lp.capital + lp.totalLockedMm, lpSigned, taker,
      market: { markPrice: m.markPrice, imBps: m.imBps, mmBps: m.mmBps, minMm: m.minMm, status: m.status, oiLong: m.oiLong, oiShort: m.oiShort, adlLong: m.adlLong, adlShort: m.adlShort },
    },
  };
}

/** RC op 2, permissionless: ratchet the leverage ceiling towards the live target */
export function planCrankRc(ctx: AddonsContext, a: { cfg: RiskCfg; cfgAddress: PublicKey }): EnginePlan {
  const prog = ctx.dep.risk?.program;
  if (!prog) throw new Error("no RiskController program in this deployment");
  return { label: "refresh leverage limits", signers: [], instructions: [rcCrankIx(prog, { cfg: a.cfgAddress, market: a.cfg.market, lpPortfolio: a.cfg.lpPortfolio })] };
}

/**
 * ONE RC fill: the taker's portfolio trades against the RC-owned LP. `qty` in POS_SCALE units; `limitPx` 0 = no limit.
 * Trailing accounts = the taker's other open markets (the program re-reads them for the margin check).
 */
export async function planRcTrade(ctx: AddonsContext, a: { owner: PublicKey; account: PublicKey; cfgAddress: PublicKey; buys: boolean; qty: bigint; limitPx?: bigint }): Promise<EnginePlan> {
  const prog = ctx.dep.risk?.program;
  if (!prog) throw new Error("no RiskController program in this deployment");
  if (a.qty <= 0n) throw new Error("size must be > 0");
  const cfg = parseRiskCfg(bytes(await ctx.conn.getAccountInfo(a.cfgAddress, "confirmed"), "risk cfg"));
  const p = ctx.lean.deployment.programs.percolator;
  assertCfgBound(cfg, { percolator: p, dex: ctx.lean.deployment.dex, market: cfg.market });
  const taker = await ctx.lean.client.getPortfolio(a.account);
  if (!taker) throw new Error("trading account not found");
  const others = [...new Set(taker.legs.filter((l) => l.side !== SIDE.FLAT && l.rawBasis > 0n && !l.market.equals(cfg.market)).map((l) => l.market.toBase58()))].map((s) => new PublicKey(s));
  const [rcPda] = deriveRcPda(prog, a.cfgAddress);
  return {
    label: `${a.buys ? "buy" : "sell"} on a risk-controlled market`, signers: [],
    instructions: [rcTradeIx(prog, {
      cfg: a.cfgAddress, percolator: p, dex: ctx.lean.deployment.dex, market: cfg.market, lpPortfolio: cfg.lpPortfolio, rcPda,
      takerPortfolio: a.account, takerOwner: a.owner, takerBuys: a.buys, qty: a.qty, limitPx: a.limitPx, markets: others,
    })],
  };
}

/** Plain names for the refusals a risk-controlled order can hit besides the RC's own table (decode only). */
export const RC_REFUSAL_TEXT: Record<number, string> = {
  1031: "LP exposure rule",
  106: "oracle price too old, retry after the next price update",
  107: "margin: close a little less or add collateral",
};
export const plainRcRefusal = (code: number | null): string | null => (code !== null && RC_REFUSAL_TEXT[code] ? `${RC_REFUSAL_TEXT[code]} (${code})` : null);

/**
 * Policy for a REDUCING order: if Core refuses it with 106 (oracle too old) run `refresh` (a price / limits crank) and try ONCE more; any other
 * refusal, or a non-reducing order, is reported as is. The final refusal keeps its code.
 */
export async function retryReduceOnStale<T>(reducing: boolean, attempt: () => Promise<T>, refresh: () => Promise<void>): Promise<T> {
  try { return await attempt(); } catch (e) {
    if (!reducing || !(e instanceof EngineRefusal) || e.code !== 106) throw e;
    await refresh();
    return attempt();
  }
}

/** Trade on an RC market with the wallet's existing trading account (create + fund it with the base depositFlow first). One wallet prompt (a reducing order refused 106 gets one price crank and one retry). */
export async function rcTradeFlow(d: AddonFlowDeps, a: { cfgAddress: PublicKey; buys: boolean; qty: bigint; limitPx?: bigint }): Promise<{ signature: string }> {
  const owner = d.wallet.publicKey;
  const acct = await d.ctx.lean.findAccount(owner);
  if (!acct) throw new Error("no trading account: deposit first");
  const { input } = await readLimitsInput(d.ctx, a.cfgAddress, acct.address);
  const held = input.taker?.signed ?? 0n, reducing = held !== 0n && (a.buys ? held < 0n : held > 0n);
  const send = () => runPlan(d, a.buys ? "Buying…" : "Selling…", () => planRcTrade(d.ctx, { owner, account: acct.address, ...a }));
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
    return { signature };
  } catch (e) {
    const plain = e instanceof EngineRefusal ? plainRcRefusal(e.code) : null;
    if (e instanceof EngineRefusal && plain) throw new EngineRefusal(e.code, plain, e.flow, e);
    throw e;
  }
}
