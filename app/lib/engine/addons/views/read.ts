/** Everything the Market limits panel shows, read from chain: one item per market that has a funding or leverage story. */
import { PublicKey } from "@solana/web3.js";
import type { AddonsContext } from "../context";
import { RELAY_CFG_SIZE, parseRelayCfg } from "../vendor/feedrelay";
import { RC_CFG_SIZE, parseRiskCfg, assertCfgBound } from "../vendor/risk";
import { fundingView, type FundingView } from "./funding";
import { limitsView, previewOrder, maxOrderQty, type LimitsInput, type LimitsView } from "./limits";
import { readFundingInput, readLimitsInput } from "./rc";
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
  /** the wallet's position on this market (only markets of the base Lean deployment are shown in the account) */
  position: { side: "long" | "short"; notional: bigint } | null;
  nowSlot: bigint;
}

async function relayCfgs(ctx: AddonsContext): Promise<{ address: PublicKey; cfg: RelayCfg }[]> {
  const prog = ctx.dep.feedRelay;
  if (!prog) return [];
  const rows = await ctx.conn.getProgramAccounts(prog, { commitment: "confirmed", filters: [{ dataSize: RELAY_CFG_SIZE }] });
  const out: { address: PublicKey; cfg: RelayCfg }[] = [];
  for (const r of rows) { try { const cfg = parseRelayCfg(Buffer.from(r.account.data)); if (cfg.mode === 1) out.push({ address: r.pubkey, cfg }); } catch { /* skip */ } }
  return out;
}
async function riskCfgAddresses(ctx: AddonsContext): Promise<PublicKey[]> {
  const risk = ctx.dep.risk;
  if (!risk) return [];
  if (risk.cfgs?.length) return risk.cfgs;
  const rows = await ctx.conn.getProgramAccounts(risk.program, { commitment: "confirmed", filters: [{ dataSize: RC_CFG_SIZE }] });
  return rows.map((r) => r.pubkey);
}

export async function readMarketItems(ctx: AddonsContext, owner: PublicKey | null): Promise<MarketItem[]> {
  const [base, relays, rcs, acct] = await Promise.all([
    ctx.lean.getMarkets().catch(() => []), relayCfgs(ctx), riskCfgAddresses(ctx), owner ? ctx.lean.findAccount(owner).catch(() => null) : Promise.resolve(null),
  ]);
  const labels = new Map<string, string>(base.map((m) => [m.address.toBase58(), m.symbol]));
  const relayBy = new Map(relays.map((r) => [r.cfg.market.toBase58(), r]));
  const rcBy = new Map<string, PublicKey>();
  for (const a of rcs) {
    try {
      const info = await ctx.conn.getAccountInfo(a, "confirmed");
      const c = parseRiskCfg(Buffer.from(info!.data));
      assertCfgBound(c, { percolator: ctx.lean.deployment.programs.percolator, dex: ctx.lean.deployment.dex, market: c.market }); // untrusted cfg = hidden
      rcBy.set(c.market.toBase58(), a);
    } catch { /* not a cfg of this deployment */ }
  }
  const keys = [...new Set([...labels.keys(), ...relayBy.keys(), ...rcBy.keys()])];
  const out: MarketItem[] = [];
  for (const k of keys) {
    const address = new PublicKey(k);
    const f = await readFundingInput(ctx, address, relayBy.get(k) ?? null);
    const rcAddr = rcBy.get(k) ?? null;
    let lim: LimitsInput | null = null;
    if (rcAddr) { try { lim = (await readLimitsInput(ctx, rcAddr, acct?.address ?? null)).input; } catch { lim = null; } }
    const sym = labels.get(k);
    const pos = sym ? acct?.positions.find((p) => p.marketId === sym) : undefined;
    out.push({
      address, label: sym ?? `Market ${k.slice(0, 4)}…${k.slice(-4)}`, markPrice: f.market.markPrice,
      funding: fundingView(f.relay, f.market, f.nowSlot), relayCfg: relayBy.get(k)?.address ?? null,
      limits: lim ? limitsView(lim) : null, limitsInput: lim, riskCfg: rcAddr,
      position: pos ? { side: pos.side, notional: pos.notional } : null, nowSlot: f.nowSlot,
    });
  }
  return out;
}
export { previewOrder, maxOrderQty };
