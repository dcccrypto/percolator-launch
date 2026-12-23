/** Everything the Market limits panel shows, read from chain: one item per market that has a funding or leverage story. */
import { PublicKey } from "@solana/web3.js";
import type { AddonsContext } from "../context";
import { companions, parseMarket, parsePortfolio, classifyRiskCfgs, type MktState, type RiskCfgSurvey } from "@percolator/lean";
import { toMktState, foreignMarketLabel } from "../../lean";
import { userPriceCheck, oiCapAbove, type PriceCheck } from "./user-price";
import { cycleConnection } from "./batch";
import { launcherRecordRows, userMarketsOf } from "../launcher/reads";
import { listFeeds, userLabel, type Flag, type Tier } from "@/lib/feeds/client";
import { sharedRead, LEAN_SLOW_POLL_MS } from "../../poll";
import { tradingStateOf, type TradingState, type MarketMargins } from "./enable";
import { fundingView, type FundingView } from "./funding";
import { limitsView, previewOrder, maxOrderQty, type LimitsInput, type LimitsView } from "./limits";
import { readFundingInput, MarketGone, readLimitsInput, relayCfgHalted, RELAY_CFG_SIZE, RC_CFG_SIZE } from "./rc";

const { feedRelay: F, riskController: RC, launcher: L } = companions;
import type { RelayCfg } from "./types";

export interface MarketItem {
  address: PublicKey;
  label: string;
  markPrice: bigint;
  funding: FundingView;
  relayCfg: PublicKey | null;
  /** the relay's halt bit is set (FeedRelay cfg byte 7, from the shared relay scan): opens and size increases are off, reductions and closes are not */
  halted?: boolean;
  limits: LimitsView | null;
  limitsInput: LimitsInput | null;
  /** the risk cfg this market trades on: the creator's on a launcher market, never another party's (see riskCfgWarning); null = none usable */
  riskCfg: PublicKey | null;
  /** who can withdraw from that cfg's accounts (its liquidity authority), whatever the launcher's verified flag says: that flag only decides what is offered to others for trading */
  lpAuth?: PublicKey | null;
  /** plain sentence when another party also created a risk controller for this market (or only others did); null otherwise */
  riskCfgWarning?: string | null;
  /** the cfgs that are NOT used, with the reason */
  riskCfgOthers?: { address: PublicKey; lpAuth: PublicKey; reason: string }[];
  /** the wallet's position on this market (base deployment markets by label, any other market from the risk controller's record) */
  position: { side: "long" | "short"; notional: bigint } | null;
  /** the wallet has a trading account but reading it failed: its position is unknown, so Buy / Sell must not guess whether an order reduces or opens */
  walletUnknown?: boolean;
  nowSlot: bigint;
  /** who created the market through OUR launcher (null = not a launcher market) */
  creator?: PublicKey | null;
  /** the Launcher MarketRecord of this market (null = not a launcher market): RC v8c InitRisk takes it as its 8th account to prove the creator controls the market's fee recipient */
  record?: PublicKey | null;
  /** where the creator's trading setup stands (risk controller, receivers, liquidity); absent for markets with no setup of ours to wait for */
  trading?: TradingState;
  /** listed in the deployment's base manifest (has a symbol) with no risk controller of ours: the core ticket trades it, there is no setup to wait for */
  baseListed?: boolean;
  /** the Core market's margins and fee (the setup's dials scale with them) */
  margins?: MarketMargins;
  /** the Core market account as the health function reads it (margins, K, open interest, pool); absent when the read failed */
  coreState?: MktState;
  /** Core market status word (0 = active, else wind-down / resolved / closed); absent = unknown, treated as active */
  status?: number;
  /** the asset the market's price relay follows (the deployment's Pyth feed symbol, e.g. "BTC"); null = unknown feed or no relay */
  asset?: string | null;
  /** the relay (EWMA on) or, on a user token's market, its adapter (a weight or a clamp under 100 %) smooths the price: the long-tail market class */
  smoothed?: boolean;
  /** a launcher market that is neither activated nor on a listed feed: shown only to a wallet with a position or liquidity in it (visibleItems) */
  unlisted?: boolean;
  /** unlisted markets: the wallet's account has a leg on it (a position the risk controller's record does not show) */
  held?: boolean;
  /** unlisted markets: the wallet has a trading account but this market's taker record could not be read */
  positionUnknown?: boolean;
  /** user-token markets: the mark is far from its feed, or the feed has no current price. Opening is paused while set (openBlockLine) */
  priceCheck?: PriceCheck;
  /** user-token markets: the open interest cap is above what the create form allows for this token */
  oiCapAbove?: boolean;
  /** user-token markets only (class 0 on a listed PushFeed feed; never "verified"): what the token is, as the feed list says */
  displaySymbol?: string; mint?: string; tier?: Tier; flags?: Flag[]; unitExp?: number; priceSource?: string;
  /** a user market has no relay view, so its price age comes from the Core market itself (market-stale.ts) */
  oracle?: { dtSlots: bigint; maxStalenessSlots: bigint };
}
export const USER_PRICE_SOURCE = "this token's own PushFeed feed (at least 2 of 3 independent price pushers, reading on-chain pools and Jupiter)";

/** a market's display name: the asset ticker as a perp ("BTC-PERP"), with a short address when several markets follow the same asset; the raw label otherwise */
export function marketName(it: Pick<MarketItem, "address" | "label" | "asset">, all?: readonly Pick<MarketItem, "asset">[]): string {
  if (!it.asset) return it.label;
  const k = it.address.toBase58();
  const dup = all ? all.filter((x) => x.asset === it.asset).length > 1 : true;
  return dup ? `${it.asset}-PERP · ${k.slice(0, 4)}` : `${it.asset}-PERP`;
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

/** the rows below change when a market is launched or activated, not every few seconds: one scan a minute is shared by every reader (and refreshed after any send) */
const SCAN_TTL_MS = LEAN_SLOW_POLL_MS;
async function relayCfgs(ctx: AddonsContext): Promise<{ address: PublicKey; cfg: RelayCfg }[]> {
  const prog = ctx.dep.feedRelay;
  if (!prog) return [];
  const rows = await sharedRead(`gpa:relay:${prog.toBase58()}`, SCAN_TTL_MS, () => ctx.conn.getProgramAccounts(prog, { commitment: "confirmed", filters: [{ dataSize: RELAY_CFG_SIZE }] }));
  const out: { address: PublicKey; cfg: RelayCfg }[] = [];
  for (const r of rows) { try { const cfg = F.parseRelayCfg(Buffer.from(r.account.data)); if (cfg.mode === 1) out.push({ address: r.pubkey, cfg }); } catch { /* skip */ } }
  return out;
}
/** the deployment's risk cfgs with their data: from the one program-account read, or one batched read of the listed addresses (never one request per cfg) */
export async function riskCfgs(ctx: AddonsContext): Promise<{ address: PublicKey; data: Buffer | null; owner: PublicKey }[]> {
  const risk = ctx.dep.risk;
  if (!risk) return [];
  if (risk.cfgs?.length) {
    const infos = await ctx.conn.getMultipleAccountsInfo(risk.cfgs, "confirmed");
    // a listed account that the RiskController program does not own is not a cfg of this deployment: dropped here, before it can be selected to trade on
    return risk.cfgs.flatMap((address, i) => { const x = infos[i]; return x && x.owner?.equals(risk.program) ? [{ address, data: Buffer.from(x.data), owner: x.owner }] : []; });
  }
  const rows = await sharedRead(`gpa:rc:${risk.program.toBase58()}`, SCAN_TTL_MS, () => ctx.conn.getProgramAccounts(risk.program, { commitment: "confirmed", filters: [{ dataSize: RC_CFG_SIZE }] }));
  return rows.map((r) => ({ address: r.pubkey, data: Buffer.from(r.account.data), owner: risk.program }));
}

/** market -> record of OUR launcher cfg (one program-account read); `verified` = activated (those are listed markets, as are user-token markets: userMarketsOf) */
type LaunchRecord = { creator: PublicKey; verified: boolean; record: PublicKey; rec: ReturnType<typeof L.parseMarketRecord> };
async function launcherCreators(ctx: AddonsContext): Promise<Map<string, LaunchRecord>> {
  const l = ctx.dep.launcher;
  const out = new Map<string, LaunchRecord>();
  if (!l) return out;
  const rows = await launcherRecordRows(ctx.conn, l.program);
  for (const r of rows) {
    try { const rec = L.parseMarketRecord(Buffer.from(r.account.data)); if (rec.cfg.equals(l.cfg)) out.set(rec.market.toBase58(), { creator: rec.creator, verified: rec.verified > 0, record: r.pubkey, rec }); } catch { /* not a record */ }
  }
  return out;
}

export async function readMarketItems(ctx0: AddonsContext, owner: PublicKey | null): Promise<MarketItem[]> {
  // ONE batching connection for the whole cycle: programs read once, then every account of every market in one getMultipleAccounts (see batch.ts)
  const cycle = cycleConnection(ctx0.conn), ctx: AddonsContext = { ...ctx0, conn: cycle };
  let walletUnknown = false, incomplete = false;
  const [base, relays, rcs, acct, records] = await Promise.all([
    ctx.lean.getMarkets().catch(() => { incomplete = true; return []; }), relayCfgs(ctx), riskCfgs(ctx), owner ? ctx.lean.findAccount(owner).catch(() => { walletUnknown = true; return null; }) : Promise.resolve(null),
    launcherCreators(ctx).catch(() => { incomplete = true; return new Map<string, LaunchRecord>(); }),
  ]);
  const noWord: string[] = []; // user markets on a feed the list of feeds cannot say anything about yet, and their creators
  const users = await userMarketsOf(ctx, [...records.values()], (r) => noWord.push(r.rec.market.toBase58(), r.creator.toBase58())).catch(() => { incomplete = true; return new Map<string, never>(); });
  // class-0 records that are not activated: user markets only the list of feeds can name. When that list could not be read (or only an older copy, which may lack
  // their feed), the markets it did not name and their creators are kept so a page can say "could not be checked" instead of "not found".
  const maybe = [...records].filter(([m, r]) => r.rec.oracleClass === 0 && !r.verified && !users.has(m));
  const list = maybe.length ? await listFeeds() : null;
  // the same when the wallet's account could not be looked up: any of them may hold its position
  const unknown = maybe.length && (!list || list.stale) ? maybe.flatMap(([m, r]) => [m, r.creator.toBase58()]) : [...noWord, ...(walletUnknown ? maybe.map(([m]) => m) : [])];
  const unchecked = unknown.length ? new Set(unknown) : null;
  /** unactivated markets the wallet's account has a leg on: read (and shown to it) with or without a risk controller */
  const held = new Set((acct?.positions ?? []).flatMap((p) => maybe.flatMap(([m]) => (p.marketAddress === m || p.marketId === foreignMarketLabel(new PublicKey(m)) ? [m] : []))));
  /** the markets the launcher activated, and the user-token markets: listed, with their creator */
  const creators = new Map([...records].filter(([m, r]) => r.verified || users.has(m)).map(([m, r]) => [m, r.creator] as const));
  const labels = new Map<string, string>(base.map((m) => [m.address.toBase58(), m.symbol]));
  const relayBy = new Map(relays.map((r) => [r.cfg.market.toBase58(), r]));
  const feedSym = new Map(Object.entries(ctx.dep.pyth?.feeds ?? {}).map(([sym, f]) => [f.feedId.toLowerCase(), sym] as const));
  const assetOf = (k: string): string | null => { const id = relayBy.get(k)?.cfg.sourceFeedId; try { return id ? feedSym.get(Buffer.from(id).toString("hex").toLowerCase()) ?? null : null; } catch { return null; } };
  const rcBy = new Map<string, PublicKey>();
  const rcParsed: { address: PublicKey; cfg: ReturnType<typeof RC.parseRiskCfg> }[] = [];
  const bound: { address: PublicKey; cfg: ReturnType<typeof RC.parseRiskCfg> }[] = [];
  for (const a of rcs) {
    try {
      const c = RC.parseRiskCfg(a.data!);
      RC.assertCfgBound(c, { percolator: ctx.lean.deployment.programs.percolator, dex: ctx.lean.deployment.dex, market: c.market }); // untrusted cfg = hidden
      bound.push({ address: a.address, cfg: c });
      cycle.seed(a.address, { data: a.data!, executable: false, lamports: 0, owner: a.owner });
    } catch { /* not a cfg of this deployment */ }
  }
  // Any wallet can create a second cfg for a market: the creator's (launcher record) is the one to trade on, the others are listed and warned about, never selected
  const surveys = new Map<string, RiskCfgSurvey>();
  const boundBy = new Map<string, typeof bound>();
  for (const b of bound) { const m = b.cfg.market.toBase58(); boundBy.set(m, [...(boundBy.get(m) ?? []), b]); }
  for (const [m, cfgs] of boundBy) {
    const market = new PublicKey(m), creator = records.get(m)?.creator; // the record names the creator whether or not it is activated yet
    const s = classifyRiskCfgs({ market, cfgs, record: creator ? { creator, market } : null, trusted: ctx.dep.risk?.cfgs }); // no launcher record: only a cfg the deployment lists is selectable (audit B-1)
    surveys.set(m, s);
    if (s.selected) { rcBy.set(m, s.selected.address); rcParsed.push({ address: s.selected.address, cfg: s.selected.cfg }); }
  }
  const keys = [...new Set([...labels.keys(), ...relayBy.keys(), ...rcBy.keys(), ...creators.keys(), ...held])];
  // everything the per-market reads below will ask for, in one batched read
  const want: PublicKey[] = [...keys, ...[...users.values()].map((u) => u.feed.feed)].map((k) => new PublicKey(k));
  for (const { address, cfg } of rcParsed) {
    want.push(cfg.lpPortfolio);
    if (!cfg.rxLong.equals(PublicKey.default) && !cfg.rxShort.equals(PublicKey.default)) want.push(cfg.rxLong, cfg.rxShort);
    if (acct?.address && ctx.dep.risk) want.push(acct.address, RC.deriveTakerRec(ctx.dep.risk.program, address, acct.address)[0]);
  }
  await cycle.prefetch(want); // a failed batch fails the read (retried with backoff), never one request per account
  const out: MarketItem[] = [];
  const closed: ClosedMarket[] = [];
  for (const k of keys) {
    const address = new PublicKey(k);
    let f: Awaited<ReturnType<typeof readFundingInput>>;
    try { f = await readFundingInput(ctx, address, relayBy.get(k) ?? null); } catch (e) {
      // a closed market is left out of the list and handed on (closedMarketsOf) with the cfg that may still hold liquidity; the other markets are still listed. A failed RPC read still fails the read.
      if (e instanceof MarketGone) {
        const sel = surveys.get(k)?.selected;
        // does a closed market still hold money in any of the three accounts? (read in the same batch as the rest; unknown counts as holding, no cfg as empty)
        let holds = false;
        if (sel) {
          holds = true;
          try {
            const keys = [sel.cfg.lpPortfolio, sel.cfg.rxLong, sel.cfg.rxShort].filter((x) => !x.equals(PublicKey.default));
            const infos = await ctx.conn.getMultipleAccountsInfo(keys, "confirmed");
            holds = infos.some((i) => { if (!i) return false; try { return parsePortfolio(Buffer.from(i.data)).capital > 0n; } catch { return true; } });
          } catch { holds = true; }
        }
        closed.push({ market: address, creator: creators.get(k) ?? records.get(k)?.creator ?? null, riskCfg: sel?.address ?? null, lpAuth: sel?.cfg.lpAuth ?? null, holds });
        continue;
      }
      throw e;
    }
    const rcAddr = rcBy.get(k) ?? null;
    let lim: LimitsInput | null = null;
    if (rcAddr) { try { lim = (await readLimitsInput(ctx, rcAddr, acct?.address ?? null)).input; } catch { lim = null; } }
    const sym = labels.get(k);
    const pos = positionOf(sym, acct?.positions ?? [], lim?.taker, f.market.markPrice);
    // any other class-0 record that is not activated is a stranger's market (or one whose feed is not listed), even with a risk controller on it: see visibleItems
    const r = records.get(k), u = users.get(k), user = u?.feed, unlisted = !!r && !r.verified && r.rec.oracleClass === 0 && !user && !sym;
    const priceCheck = u ? userPriceCheck(f.market.markPrice, await ctx.conn.getAccountInfo(new PublicKey(u.feed.feed), "confirmed"), u.program, f.nowSlot) : undefined;
    // never a bare well-known name for a user token: flagged ones, and one that reads like another market's asset, carry the mint
    const name = user ? userLabel(user.displaySymbol, user.mint, user.flags) : null;
    const asset = sym ? sym.replace(/-?PERP$/i, "") || sym : name ?? assetOf(k);
    // the setup state matters for markets with no setup of ours to wait for only when they carry a risk cfg; a failed cfg read leaves it unknown (the chain still decides)
    const trading = sym && !rcAddr ? undefined : rcAddr && !lim ? undefined : tradingStateOf({ cfg: lim?.cfg ?? null, lpEquity: lim?.lpEquity ?? 0n, rx: lim?.rxCapital ?? null });
    let margins: MarketMargins | undefined;
    let coreState: MktState | undefined;
    try { const mi = await ctx.conn.getAccountInfo(address, "confirmed"); const m = parseMarket(Buffer.from(mi!.data)); margins = { imBps: m.imBps, mmBps: m.mmBps, tradeFeeBps: m.tradeFeeBps, minMm: m.minMm, markPrice: m.markPrice }; coreState = toMktState(address, m); } catch { margins = undefined; coreState = undefined; }
    out.push({
      address, label: sym ?? name ?? `Market ${k.slice(0, 4)}…${k.slice(-4)}`, markPrice: f.market.markPrice,
      funding: fundingView(f.relay, f.market, f.nowSlot), relayCfg: relayBy.get(k)?.address ?? null, halted: relayCfgHalted(relayBy.get(k)?.cfg ?? null, address),
      limits: lim ? limitsView(lim) : null, limitsInput: lim, riskCfg: rcAddr, lpAuth: surveys.get(k)?.selected?.cfg.lpAuth ?? null,
      riskCfgWarning: surveys.get(k)?.warning ?? null,
      riskCfgOthers: (surveys.get(k)?.nonCanonical ?? []).map((c) => ({ address: c.address, lpAuth: c.cfg.lpAuth, reason: c.reason })),
      position: pos, walletUnknown, nowSlot: f.nowSlot, creator: creators.get(k) ?? null, record: records.get(k)?.record ?? null, trading, baseListed: !!sym && !rcAddr ? true : undefined, margins, coreState, status: f.market.status,
      ...(unlisted ? { unlisted, held: held.has(k), positionUnknown: !!acct?.address && !!rcAddr && !lim } : {}),
      ...(priceCheck ? { priceCheck } : {}), ...(u && oiCapAbove(u.maxOi, f.market.markPrice, u.feed.tier) ? { oiCapAbove: true } : {}),
      asset, smoothed: !!u || BigInt(relayBy.get(k)?.cfg.ewmaAlphaBps ?? 0n) > 0n,
      ...(user ? {
        displaySymbol: user.displaySymbol, mint: user.mint, tier: user.tier, flags: user.flags, unitExp: user.unitExp, priceSource: USER_PRICE_SOURCE,
        oracle: coreState ? { dtSlots: f.nowSlot > f.market.lastOracleSlot ? f.nowSlot - f.market.lastOracleSlot : 0n, maxStalenessSlots: f.market.maxStaleness } : undefined,
      } : {}),
    });
  }
  // a user token whose label equals another market's asset (a bridged "SOL", "BTC"...) carries its mint too
  const taken = new Set(out.filter((x) => !x.mint).map((x) => x.asset));
  for (const x of out) if (x.mint && x.asset && taken.has(x.asset)) x.asset = x.label = `${x.asset} (${x.mint.slice(0, 4)})`;
  closedBy.set(out, closed);
  if (incomplete) incompleteBy.add(out);
  if (unchecked) uncheckedBy.set(out, unchecked);
  return out;
}
/** a market that was listed (launcher record / cfg) whose account is gone or no longer a market, with the cfg that may still hold the wallet's liquidity */
export interface ClosedMarket { market: PublicKey; creator: PublicKey | null; riskCfg: PublicKey | null; lpAuth: PublicKey | null; /** one of the three accounts still holds money (true when that could not be read) */ holds: boolean }
const closedBy = new WeakMap<MarketItem[], ClosedMarket[]>();
/** lists whose read of the market list or the launcher records FAILED (swallowed so the page still shows what it could read): an empty or short list of such a read proves nothing */
const incompleteBy = new WeakSet<MarketItem[]>();
/** lists read while the feed list was unreadable: the markets, and their creators, that may be user markets missing from the list */
const uncheckedBy = new WeakMap<MarketItem[], Set<string>>();
export const feedUnchecked = (items: readonly MarketItem[] | undefined, marketOrCreator: string | null | undefined): boolean => !!items && !!marketOrCreator && !!uncheckedBy.get(items as MarketItem[])?.has(marketOrCreator);
/** the markets (and creators) of this list that could not be checked, as one string: SWR must see a read that differs only in this (useMarketLimits) */
export const uncheckedKey = (items: MarketItem[]): string => [...(uncheckedBy.get(items) ?? [])].join(",");
/**
 * What this wallet is shown: an unlisted market only when the wallet has a position in it (to close) or its liquidity (to withdraw). It is left out as "not
 * yours" only when the reads SHOW no position: with the account or the taker record unread it is recorded as unchecked, so a page never says "not found".
 */
export function visibleItems(items: MarketItem[], owner: PublicKey | null): MarketItem[] {
  const seen = items.filter((x) => !x.unlisted || !!x.position || !!x.held || (!!owner && !!x.lpAuth?.equals(owner)));
  if (seen.length === items.length) return items;
  const out = sameRead(items, seen);
  const unread = items.filter((x) => x.positionUnknown && !seen.includes(x)).map((x) => x.address.toBase58());
  if (unread.length) uncheckedBy.set(out, new Set([...(uncheckedBy.get(out) ?? []), ...unread]));
  return out;
}
/** a reordered or edited copy of a list keeps what was recorded about the read it came from (both are keyed by the array itself) */
export function sameRead(from: MarketItem[], to: MarketItem[]): MarketItem[] {
  const c = closedBy.get(from);
  if (c) closedBy.set(to, c);
  if (incompleteBy.has(from)) incompleteBy.add(to);
  const u = uncheckedBy.get(from);
  if (u) uncheckedBy.set(to, u);
  return to;
}
export const listIncomplete = (items: readonly MarketItem[] | undefined): boolean => !!items && incompleteBy.has(items as MarketItem[]);
/** something could be missing from this list (a failed read, or markets that could not be checked): an empty one must not be called "none" */
export const listPartial = (items: readonly MarketItem[] | undefined): boolean => listIncomplete(items) || (!!items && uncheckedKey(items as MarketItem[]) !== "");
export const closedMarketsOf = (items: readonly MarketItem[] | undefined): ClosedMarket[] => (items ? closedBy.get(items as MarketItem[]) ?? [] : []);

/** the three accounts hold money: the market must stay listed (and open) whatever its state. Unknown (the read of the accounts failed) counts as holding. */
export const holdsLiquidity = (it: Pick<MarketItem, "trading" | "riskCfg">): boolean => !!it.riskCfg && (!it.trading || it.trading.lpEquity > 0n || it.trading.rx.long > 0n || it.trading.rx.short > 0n);
export { previewOrder, maxOrderQty };
