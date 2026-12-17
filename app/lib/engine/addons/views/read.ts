/** Everything the Market limits panel shows, read from chain: one item per market that has a funding or leverage story. */
import { PublicKey } from "@solana/web3.js";
import type { AddonsContext } from "../context";
import { companions, parseMarket } from "@percolator/lean";
import { cycleConnection } from "./batch";
import { RECORD_MAGIC } from "../launcher/reads";
import { tradingStateOf, type TradingState, type MarketMargins } from "./enable";
import { fundingView, type FundingView } from "./funding";
import { limitsView, previewOrder, maxOrderQty, type LimitsInput, type LimitsView } from "./limits";
import { readFundingInput, readLimitsInput, RELAY_CFG_SIZE, RC_CFG_SIZE } from "./rc";

const { feedRelay: F, riskController: RC, launcher: L } = companions;
import type { RelayCfg } from "./types";

export interface MarketItem {
  address: PublicKey;
  label: string;
  markPrice: bigint;
  funding: FundingView;
  relayCfg: PublicKey | null;
  limits: LimitsView | null;
  limitsInput: LimitsInput | null;
  riskCfg: PublicKey | null;
  /** the wallet's position on this market (base deployment markets by label, any other market from the risk controller's record) */
  position: { side: "long" | "short"; notional: bigint } | null;
  nowSlot: bigint;
  /** who created the market through OUR launcher (null = not a launcher market) */
  creator?: PublicKey | null;
  /** where the creator's trading setup stands (risk controller, receivers, liquidity); absent for markets with no setup of ours to wait for */
  trading?: TradingState;
  /** the Core market's margins and fee (the setup's dials scale with them) */
  margins?: MarketMargins;
}

/** The wallet's position on one market: by label for the base deployment's markets; for any other market (a launcher market) from the risk controller's taker record. */
export function positionOf(
  sym: string | undefined, positions: readonly { marketId: string; side: "long" | "short"; notional: bigint }[], taker: { signed: bigint } | undefined, markPrice: bigint,
): MarketItem["position"] {
  if (sym) { const p = positions.find((x) => x.marketId === sym); return p ? { side: p.side, notional: p.notional } : null; }
  const s = taker?.signed ?? 0n;
  if (s === 0n) return null;
  const a = s < 0n ? -s : s;
  return { side: s > 0n ? "long" : "short", notional: (a * markPrice) / 1_000_000n };
}

async function relayCfgs(ctx: AddonsContext): Promise<{ address: PublicKey; cfg: RelayCfg }[]> {
  const prog = ctx.dep.feedRelay;
  if (!prog) return [];
  const rows = await ctx.conn.getProgramAccounts(prog, { commitment: "confirmed", filters: [{ dataSize: RELAY_CFG_SIZE }] });
  const out: { address: PublicKey; cfg: RelayCfg }[] = [];
  for (const r of rows) { try { const cfg = F.parseRelayCfg(Buffer.from(r.account.data)); if (cfg.mode === 1) out.push({ address: r.pubkey, cfg }); } catch { /* skip */ } }
  return out;
}
/** the deployment's risk cfgs with their data: from the one program-account read, or one batched read of the listed addresses (never one request per cfg) */
async function riskCfgs(ctx: AddonsContext): Promise<{ address: PublicKey; data: Buffer | null }[]> {
  const risk = ctx.dep.risk;
  if (!risk) return [];
  if (risk.cfgs?.length) { const infos = await ctx.conn.getMultipleAccountsInfo(risk.cfgs, "confirmed"); return risk.cfgs.map((address, i) => ({ address, data: infos[i] ? Buffer.from(infos[i]!.data) : null })); }
  const rows = await ctx.conn.getProgramAccounts(risk.program, { commitment: "confirmed", filters: [{ dataSize: RC_CFG_SIZE }] });
  return rows.map((r) => ({ address: r.pubkey, data: Buffer.from(r.account.data) }));
}

/** market -> creator for every activated record of OUR launcher cfg (one program-account read) */
async function launcherCreators(ctx: AddonsContext): Promise<Map<string, PublicKey>> {
  const l = ctx.dep.launcher;
  const out = new Map<string, PublicKey>();
  if (!l) return out;
  const rows = await ctx.conn.getProgramAccounts(l.program, { commitment: "confirmed", filters: [{ dataSize: L.MARKET_RECORD_SIZE }, { memcmp: { offset: 0, bytes: RECORD_MAGIC } }] });
  for (const r of rows) {
    try { const rec = L.parseMarketRecord(Buffer.from(r.account.data)); if (rec.cfg.equals(l.cfg) && rec.verified > 0) out.set(rec.market.toBase58(), rec.creator); } catch { /* not a record */ }
  }
  return out;
}

export async function readMarketItems(ctx0: AddonsContext, owner: PublicKey | null): Promise<MarketItem[]> {
  // ONE batching connection for the whole cycle: programs read once, then every account of every market in one getMultipleAccounts (see batch.ts)
  const cycle = cycleConnection(ctx0.conn), ctx: AddonsContext = { ...ctx0, conn: cycle };
  const [base, relays, rcs, acct, creators] = await Promise.all([
    ctx.lean.getMarkets().catch(() => []), relayCfgs(ctx), riskCfgs(ctx), owner ? ctx.lean.findAccount(owner).catch(() => null) : Promise.resolve(null),
    launcherCreators(ctx).catch(() => new Map<string, PublicKey>()),
  ]);
  const labels = new Map<string, string>(base.map((m) => [m.address.toBase58(), m.symbol]));
  const relayBy = new Map(relays.map((r) => [r.cfg.market.toBase58(), r]));
  const rcBy = new Map<string, PublicKey>();
  const rcParsed: { address: PublicKey; cfg: ReturnType<typeof RC.parseRiskCfg> }[] = [];
  for (const a of rcs) {
    try {
      const c = RC.parseRiskCfg(a.data!);
      RC.assertCfgBound(c, { percolator: ctx.lean.deployment.programs.percolator, dex: ctx.lean.deployment.dex, market: c.market }); // untrusted cfg = hidden
      rcBy.set(c.market.toBase58(), a.address); rcParsed.push({ address: a.address, cfg: c });
      cycle.seed(a.address, { data: a.data!, executable: false, lamports: 0, owner: ctx.dep.risk!.program });
    } catch { /* not a cfg of this deployment */ }
  }
  const keys = [...new Set([...labels.keys(), ...relayBy.keys(), ...rcBy.keys(), ...creators.keys()])];
  // everything the per-market reads below will ask for, in one batched read
  const want: PublicKey[] = keys.map((k) => new PublicKey(k));
  for (const { address, cfg } of rcParsed) {
    want.push(cfg.lpPortfolio);
    if (!cfg.rxLong.equals(PublicKey.default) && !cfg.rxShort.equals(PublicKey.default)) want.push(cfg.rxLong, cfg.rxShort);
    if (acct?.address && ctx.dep.risk) want.push(acct.address, RC.deriveTakerRec(ctx.dep.risk.program, address, acct.address)[0]);
  }
  await cycle.prefetch(want).catch(() => { /* a failed batch only costs the per-account reads below */ });
  const out: MarketItem[] = [];
  for (const k of keys) {
    const address = new PublicKey(k);
    const f = await readFundingInput(ctx, address, relayBy.get(k) ?? null);
    const rcAddr = rcBy.get(k) ?? null;
    let lim: LimitsInput | null = null;
    if (rcAddr) { try { lim = (await readLimitsInput(ctx, rcAddr, acct?.address ?? null)).input; } catch { lim = null; } }
    const sym = labels.get(k);
    const pos = positionOf(sym, acct?.positions ?? [], lim?.taker, f.market.markPrice);
    // the setup state matters for markets with no setup of ours to wait for only when they carry a risk cfg; a failed cfg read leaves it unknown (the chain still decides)
    const trading = sym && !rcAddr ? undefined : rcAddr && !lim ? undefined : tradingStateOf({ cfg: lim?.cfg ?? null, lpEquity: lim?.lpEquity ?? 0n, rx: lim?.rxCapital ?? null });
    let margins: MarketMargins | undefined;
    try { const mi = await ctx.conn.getAccountInfo(address, "confirmed"); const m = parseMarket(Buffer.from(mi!.data)); margins = { imBps: m.imBps, mmBps: m.mmBps, tradeFeeBps: m.tradeFeeBps }; } catch { margins = undefined; }
    out.push({
      address, label: sym ?? `Market ${k.slice(0, 4)}…${k.slice(-4)}`, markPrice: f.market.markPrice,
      funding: fundingView(f.relay, f.market, f.nowSlot), relayCfg: relayBy.get(k)?.address ?? null,
      limits: lim ? limitsView(lim) : null, limitsInput: lim, riskCfg: rcAddr,
      position: pos, nowSlot: f.nowSlot, creator: creators.get(k) ?? null, trading, margins,
    });
  }
  return out;
}
export { previewOrder, maxOrderQty };
