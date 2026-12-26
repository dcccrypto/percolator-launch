/** Everything the Market limits panel shows, read from chain: one item per market that has a funding or leverage story. */
import { PublicKey } from "@solana/web3.js";
import type { AddonsContext } from "../context";
import { bySeat, readSeats, type SeatView } from "../seat/read";
import { companions, parseMarket, parsePortfolio, type Market } from "@percolator/lean";
import { foreignMarketLabel } from "../../lean";
import { tokenPrice, type PriceCheck, type TokenPrice } from "./user-price";
import { cycleConnection } from "./batch";
import { launcherRecordRows, mayBeUserMarket, userMarketsOf } from "../launcher/reads";
import { fundingStays, marketCostsMore } from "../launcher/token-costs";
import { feedsFor, feedUnit, userLabel, type Flag, type Tier } from "@/lib/feeds/client";
import { tickerOf } from "../../per-token";
import { MIN_SPREAD_BPS } from "@/lib/feeds/rules";
import { readsOf, sharedRead, LEAN_SLOW_POLL_MS } from "../../poll";
import { scanAccounts } from "../../scan";
import { tradingStateOf, type TradingState, type MarketMargins } from "./enable";
import { fundingView, type FundingView } from "./funding";
import { limitsView, withCap, previewOrder, maxOrderQty, type LimitsInput, type LimitsView } from "./limits";
import { poolsElsewhere } from "../my-money";
import { readEarnings } from "../launcher/earnings";
import { ownCfgs } from "../deployment";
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
  /** the market's risk controller (one per market and creator, at an address made from the two); null = none yet */
  riskCfg: PublicKey | null;
  /** who can withdraw from that cfg's accounts (its liquidity authority), whatever the launcher's verified flag says: that flag only decides what is offered to others for trading */
  lpAuth?: PublicKey | null;
  /** the wallet's position on this market (base deployment markets by label, any other market from the risk controller's record) */
  position: { side: "long" | "short"; notional: bigint } | null;
  /** the wallet has a trading account but reading it failed: its position is unknown, so Buy / Sell must not guess whether an order reduces or opens */
  walletUnknown?: boolean;
  nowSlot: bigint;
  /** who created the market through OUR launcher (null = not a launcher market) */
  creator?: PublicKey | null;
  /** the Launcher MarketRecord of this market (null = not a launcher market): RC v8c InitRisk takes it as its 8th account to prove the creator controls the market's fee recipient */
  record?: PublicKey | null;
  /** where the opening stands (risk controller, liquidity); absent for markets with no setup of ours to wait for */
  trading?: TradingState;
  /** listed in the deployment's base manifest (has a symbol) with no risk controller of ours: the core ticket trades it, there is no setup to wait for */
  baseListed?: boolean;
  /** listed in the deployment's own manifest (BTC, SOL, ETH): shown first and marked, so a market anybody launched on the same asset is not taken for it */
  official?: boolean;
  /** the slot its launch record was made in (null = not a launcher market) */
  launchSlot?: bigint | null;
  /** the Core market's margins and fee (the setup's dials scale with them) */
  margins?: MarketMargins;
  /** the Core market account as the health function reads it (margins, K, open interest, pool); absent when the read failed */
  coreState?: Market;
  /** Core market status word (0 = active, else wind-down / resolved / closed); absent = unknown, treated as active */
  status?: number;
  /** the asset the market's price relay follows (the deployment's Pyth feed symbol, e.g. "BTC"); null = unknown feed or no relay */
  asset?: string | null;
  /** the relay (EWMA on) or, on a user token's market, its feed (at most 10 % a minute) smooths the price: the long-tail market class */
  smoothed?: boolean;
  /** a launcher market that is neither activated nor on a listed feed: shown only to a wallet with a position or liquidity in it (visibleItems) */
  unlisted?: boolean;
  /** ... because its terms cost traders more than ours may (launcher/token-costs.ts); without it, because it could not be checked */
  dear?: boolean;
  /** unlisted markets: the wallet's account has a leg on it (a position the risk controller's record does not show) */
  held?: boolean;
  /** unlisted markets: the wallet has a trading account but this market's taker record could not be read */
  positionUnknown?: boolean;
  /** orders here are signed in the browser and filled by the price servers (lib/engine/addons/seat); absent = they go through the wallet */
  bySeat?: true;
  /** with `bySeat`: the wallet's seat in this pool (its collateral and position here); null = none yet, undefined = could not be read */
  seat?: SeatView | null;
  /** user-token markets: why a new position would be refused now (openBlockLine) */
  priceCheck?: PriceCheck;
  /** user-token markets: what the pushers agree on, its age and the token's cap */
  tokenPrice?: TokenPrice;
  /** user-token markets only (its relay reads a listed PushFeed feed; never "verified"): what the token is, as the feed list says */
  displaySymbol?: string; mint?: string; tier?: Tier; flags?: Flag[]; priceSource?: string;
  /** how many tokens one unit of the market counts (per-token.ts), whether the market is listed or not: -6 = one; null = it could not be read, and no price, size or entry is shown */
  unitExp: number | null;
  /** the price age of a market without a relay view, from the Core market itself (market-stale.ts) */
  oracle?: { dtSlots: bigint; maxStalenessSlots: bigint };
}
export const USER_PRICE_SOURCE = "this token's own PushFeed feed (at least 2 of 3 price servers, each reading the token's pools itself)";

/** a market's display name: the token's ticker and nothing else ("PENGU"), with a short address when several markets follow the same ticker and this is not the official one; the raw label otherwise. A token that could be taken for another one already carries its mint in `asset` */
export function marketName(it: Pick<MarketItem, "address" | "label" | "asset" | "official">, all?: readonly Pick<MarketItem, "asset">[]): string {
  if (!it.asset) return it.label;
  const k = it.address.toBase58();
  const dup = it.official ? false : all ? all.filter((x) => x.asset === it.asset).length > 1 : true;
  return dup ? `${it.asset} · ${k.slice(0, 4)}` : it.asset;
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
  const rows = await sharedRead(`${readsOf(ctx.conn)}gpa:relay:${prog.toBase58()}`, SCAN_TTL_MS, () => scanAccounts(ctx.conn, prog, [{ dataSize: RELAY_CFG_SIZE }]));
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
  const rows = await sharedRead(`${readsOf(ctx.conn)}gpa:rc:${risk.program.toBase58()}`, SCAN_TTL_MS, () => scanAccounts(ctx.conn, risk.program, [{ dataSize: RC_CFG_SIZE }]));
  return rows.map((r) => ({ address: r.pubkey, data: Buffer.from(r.account.data), owner: risk.program }));
}

/** market -> record of OUR launcher cfgs (one program-account read); `verified` = activated (those are listed markets, as are user-token markets: userMarketsOf) */
type LaunchRecord = { creator: PublicKey; verified: boolean; record: PublicKey; rec: ReturnType<typeof L.parseMarketRecord> };
async function launcherCreators(ctx: AddonsContext): Promise<Map<string, LaunchRecord>> {
  const l = ctx.dep.launcher;
  const out = new Map<string, LaunchRecord>();
  if (!l) return out;
  const own = ownCfgs(l), rows = await launcherRecordRows(ctx.conn, l.program);
  for (const r of rows) {
    try { const rec = L.parseMarketRecord(Buffer.from(r.account.data)); if (own.some((k) => k.equals(rec.cfg))) out.set(rec.market.toBase58(), { creator: rec.creator, verified: rec.verified > 0, record: r.pubkey, rec }); } catch { /* not a record */ }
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
  // records on a relay that are not activated: user markets only the list of feeds can name. When that list could not be read (or only an older copy, which may lack
  // their feed), the markets it did not name and their creators are kept so a page can say "could not be checked" instead of "not found".
  const maybe = [...records].filter(([m, r]) => (mayBeUserMarket(r.rec) || (r.rec.oracleClass === 0 && !r.verified)) && !users.has(m));
  const list = maybe.length ? await feedsFor(ctx.conn) : null;
  // the same when the wallet's account could not be looked up: any of them may hold its position
  const unknown = maybe.length && (!list || list.stale) ? maybe.flatMap(([m, r]) => [m, r.creator.toBase58()]) : [...noWord, ...(walletUnknown ? maybe.map(([m]) => m) : [])];
  const unchecked = unknown.length ? new Set(unknown) : null;
  /** unactivated markets the wallet's account has a leg on: read (and shown to it) with or without a risk controller */
  const held = new Set((acct?.positions ?? []).flatMap((p) => maybe.flatMap(([m]) => (p.marketAddress === m || p.marketId === foreignMarketLabel(new PublicKey(m)) ? [m] : []))));
  /** the markets the launcher activated, and the user-token markets: listed, with their creator */
  const creators = new Map([...records].filter(([m, r]) => r.verified || users.has(m)).map(([m, r]) => [m, r.creator] as const));
  const labels = new Map<string, string>(base.map((m) => [m.address.toBase58(), m.symbol]));
  // a list can come back short (scan.ts). What the record of a listed market names is read by its address, so that market is never without its price or "not set up" because of that
  const lost = [...records].filter(([m]) => creators.has(m)).flatMap(([, r]) => [
    ...(ctx.dep.feedRelay && r.rec.oracleClass === L.ORACLE_CLASS.feedRelay && !relays.some((x) => x.address.equals(r.rec.adapterCfg)) ? [r.rec.adapterCfg] : []),
    ...(ctx.dep.risk && !ctx.dep.risk.cfgs?.length ? [RC.deriveRiskCfg(ctx.dep.risk.program, r.rec.market, r.creator)[0]].filter((x) => !rcs.some((y) => y.address.equals(x))) : []),
  ]);
  if (lost.length) (await ctx.conn.getMultipleAccountsInfo(lost, "confirmed")).forEach((a, i) => {
    if (!a) return;
    const address = lost[i], data = Buffer.from(a.data);
    if (ctx.dep.risk && a.owner.equals(ctx.dep.risk.program)) { if (data.length === RC_CFG_SIZE) rcs.push({ address, data, owner: a.owner }); }
    else if (a.owner.equals(ctx.dep.feedRelay!)) { try { const cfg = F.parseRelayCfg(data); if (cfg.mode === 1) relays.push({ address, cfg }); } catch { /* not a relay */ } }
  });
  const relayBy = new Map(relays.map((r) => [r.cfg.market.toBase58(), r]));
  // which token a market is on, and in what unit it counts, is a matter of its price feed and not of whether it is listed: a market that is taken off keeps both.
  // The relay is the one the launch record names; anybody can make another one that names the market
  const sourceOf = (k: string) => { const rec = records.get(k)?.rec, r = rec?.adapterCfg ? relays.find((x) => x.address.equals(rec.adapterCfg) && x.cfg.market.toBase58() === k) : relayBy.get(k); return r && r.cfg.sourceType === F.USER_MARKET.relay.sourceType ? r.cfg.sourceAccount.toBase58() : null; };
  const feedOf = (k: string) => { const at = sourceOf(k); return at ? list?.feeds.find((x) => x.feed === at) ?? null : null; };
  const feedSym = new Map(Object.entries(ctx.dep.pyth?.feeds ?? {}).map(([sym, f]) => [f.feedId.toLowerCase(), sym] as const));
  const assetOf = (k: string): string | null => { const id = relayBy.get(k)?.cfg.sourceFeedId; try { return id ? feedSym.get(Buffer.from(id).toString("hex").toLowerCase()) ?? null : null; } catch { return null; } };
  // the one controller a market can have: made by its creator, at the address of (market, creator). Anything else that names the market is not looked at
  const rcBy = new Map<string, PublicKey>();
  const rcParsed = new Map<string, { address: PublicKey; cfg: ReturnType<typeof RC.parseRiskCfg> }>();
  const listed = ctx.dep.risk?.cfgs ?? [];
  for (const a of rcs) {
    try {
      const c = RC.parseRiskCfg(a.data!), m = c.market.toBase58(), creator = records.get(m)?.creator;
      RC.assertCfgBound(c, { percolator: ctx.lean.deployment.programs.percolator, dex: ctx.lean.deployment.dex, market: c.market, marketId: c.marketId }); // the market's number of now is compared where its limits are read
      if (!(creator && RC.deriveRiskCfg(ctx.dep.risk!.program, c.market, creator)[0].equals(a.address)) && !listed.some((x) => x.equals(a.address))) continue;
      rcBy.set(m, a.address); rcParsed.set(m, { address: a.address, cfg: c });
    } catch { /* not a cfg of this deployment (or prepared and not set up yet) */ }
  }
  const keys = [...new Set([...labels.keys(), ...relayBy.keys(), ...rcBy.keys(), ...creators.keys(), ...held])];
  // everything the per-market reads below will ask for, in one batched read
  const want: PublicKey[] = [...keys, ...[...users.values()].map((u) => u.feed.feed), ...keys.flatMap((k) => { const at = users.has(k) || feedOf(k) ? null : sourceOf(k); return at ? [at] : []; })].map((k) => new PublicKey(k));
  for (const { address, cfg } of rcParsed.values()) {
    // again, with the market and the pool's portfolio: the scan is shared for a minute, and what a pool lost is counted from a price and a position of one moment (lossBook)
    want.push(address, cfg.lpPortfolio);
    if (acct?.address && ctx.dep.risk) want.push(acct.address, RC.deriveTakerRec(ctx.dep.risk.program, address, acct.address)[0]);
  }
  // in a pool that takes signed orders the wallet's position is the one of its seat there, never one of its trading account
  let seats = new Map<string, SeatView>(), seatsUnknown = false;
  const seated = [...rcParsed.values()].filter((x) => bySeat(x.cfg)).map((x) => ({ cfg: x.address, market: x.cfg.market }));
  if (seated.length) {
    if (owner) { try { seats = await readSeats(ctx0, seated, owner); } catch { seatsUnknown = true; } }
    for (const [cfg, v] of seats) want.push(v.seat.portfolio, RC.deriveTakerRec(ctx.dep.risk!.program, new PublicKey(cfg), v.seat.portfolio)[0]);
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
        const sel = rcParsed.get(k);
        // does a closed market still hold liquidity? (read in the same batch as the rest; unknown counts as holding, no controller as empty)
        let holds = false;
        if (sel) {
          holds = true;
          try { const i = await ctx.conn.getAccountInfo(sel.cfg.lpPortfolio, "confirmed"); holds = !!i && parsePortfolio(Buffer.from(i.data)).capital > 0n; } catch { holds = true; }
        }
        closed.push({ market: address, creator: creators.get(k) ?? records.get(k)?.creator ?? null, riskCfg: sel?.address ?? null, lpAuth: sel?.cfg.lpAuth ?? null, holds });
        continue;
      }
      throw e;
    }
    const rcAddr = rcBy.get(k) ?? null;
    let lim: LimitsInput | null = null;
    const seat = rcAddr && bySeat(rcParsed.get(k)!.cfg) ? seats.get(rcAddr.toBase58()) ?? null : undefined;
    if (rcAddr) { try { lim = (await readLimitsInput(ctx, rcAddr, seat === undefined ? acct?.address ?? null : seat?.seat.portfolio ?? null)).input; } catch { lim = null; } }
    const sym = labels.get(k);
    const inSeat = seat?.account.positions[0]; // the seat itself says what it holds, also when the pool behind it could not be read
    const pos = seat !== undefined ? (inSeat ? { side: inSeat.side, notional: inSeat.notional } : null) : positionOf(sym, acct?.positions ?? [], lim?.taker, f.market.markPrice);
    const posUnread = seat === undefined && !sym && !!rcAddr && !lim && !!acct;
    // any other record that is not activated is a stranger's market (or one whose feed is not listed), even with a risk controller on it: see visibleItems
    const r = records.get(k), u = users.get(k), user = u?.feed, token = user ?? (sym ? null : feedOf(k)), source = sourceOf(k);
    // never a bare well-known name for a user token: flagged ones, and one that reads like another market's asset, carry the mint
    const name = token ? userLabel(tickerOf(token.displaySymbol, token.unitExp), token.mint, token.flags) : null;
    const unitExp = token ? token.unitExp : !source || sym ? -6 : feedUnit(await ctx.conn.getAccountInfo(new PublicKey(source), "confirmed").catch(() => null));
    const asset = sym ? sym.replace(/-?PERP$/i, "") || sym : name ?? assetOf(k);
    // the setup state matters for markets with no setup of ours to wait for only when they carry a risk cfg; a failed cfg read leaves it unknown (the chain still decides)
    const trading = sym && !rcAddr ? undefined : rcAddr && !lim ? undefined : tradingStateOf({ cfg: lim?.cfg ?? null, lpEquity: lim?.lpEquity ?? 0n, lpGain: lim?.lpGain });
    let margins: MarketMargins | undefined;
    let coreState: Market | undefined;
    try { const mi = await ctx.conn.getAccountInfo(address, "confirmed"); const m = parseMarket(Buffer.from(mi!.data)); margins = { imBps: m.imBps, mmBps: m.mmBps, tradeFeeBps: m.tradeFeeBps, minMm: m.minMm, markPrice: m.markPrice, maxMoveBps: m.maxMoveBps }; coreState = m; } catch { margins = undefined; coreState = undefined; }
    // nor is one that costs more than any market made here, whoever gives its price, nor (also of the deployment's own) one whose funding never fades; what could not be read is not said to be dear
    const dear = !!coreState && (fundingStays(coreState) || (!sym && marketCostsMore(coreState, rcParsed.get(k)?.cfg ?? null))), unlisted = (!!r && !r.verified && !sym && !user) || dear;
    const halted = relayCfgHalted(relayBy.get(k)?.cfg ?? null, address);
    const priced = u && coreState ? tokenPrice({ markPrice: coreState.markPrice, maxMoveBps: coreState.maxMoveBps, lastOracleSlot: coreState.lastOracleSlot, oi: coreState.oiLong > coreState.oiShort ? coreState.oiLong : coreState.oiShort, spreadBps: lim?.cfg.spreadBps ?? BigInt(MIN_SPREAD_BPS), halted, signed: seat !== undefined }, await ctx.conn.getAccountInfo(new PublicKey(u.feed.feed), "confirmed"), u.program, f.nowSlot) : undefined;
    if (lim) lim = withCap(lim, priced);
    out.push({
      address, label: (sym ? asset : name) ?? `Market ${k.slice(0, 4)}…${k.slice(-4)}`, markPrice: f.market.markPrice,
      funding: fundingView(f.relay, f.market, f.nowSlot), relayCfg: relayBy.get(k)?.address ?? null, halted,
      limits: lim ? limitsView(lim) : null, limitsInput: lim, riskCfg: rcAddr, lpAuth: rcParsed.get(k)?.cfg.lpAuth ?? null,
      position: pos, walletUnknown: seat === undefined ? walletUnknown || posUnread : seatsUnknown, ...(seat === undefined ? {} : { bySeat: true as const, ...(seatsUnknown ? {} : { seat }) }), nowSlot: f.nowSlot, creator: creators.get(k) ?? null, record: records.get(k)?.record ?? null, launchSlot: records.get(k)?.rec.launchSlot ?? null, trading, baseListed: !!sym && !rcAddr ? true : undefined, official: !!sym || undefined, margins, coreState, status: f.market.status,
      ...(unlisted ? { unlisted, ...(dear ? { dear } : {}), held: held.has(k), positionUnknown: !!acct?.address && !!rcAddr && !lim } : {}),
      ...(priced ? { tokenPrice: priced, ...(priced.check ? { priceCheck: priced.check } : {}) } : {}),
      asset, unitExp, smoothed: !!u || BigInt(relayBy.get(k)?.cfg.ewmaAlphaBps ?? 0n) > 0n,
      ...(token ? { displaySymbol: token.displaySymbol, mint: token.mint, tier: token.tier, flags: token.flags } : {}),
      ...(user ? {
        priceSource: USER_PRICE_SOURCE,
        oracle: coreState ? { dtSlots: f.nowSlot > f.market.lastOracleSlot ? f.nowSlot - f.market.lastOracleSlot : 0n, maxStalenessSlots: f.market.maxStaleness } : undefined,
      } : {}),
    });
  }
  // a user token whose label equals another market's asset (a bridged "SOL", "BTC"...) carries its mint too
  const taken = new Set(out.filter((x) => !x.mint).map((x) => x.asset?.toUpperCase()));
  for (const x of out) if (x.mint && x.asset && taken.has(x.asset.toUpperCase())) x.asset = x.label = `${x.asset} (${x.mint.slice(0, 4)})`;
  if (owner) closed.push(...(await earlierOf(ctx, owner, rcs, () => { incomplete = true; }).catch(() => { incomplete = true; return []; })));
  closedBy.set(out, closed);
  if (incomplete) incompleteBy.add(out);
  if (unchecked) uncheckedBy.set(out, unchecked);
  return out;
}
/** the owner's markets from before the markets moved to another dex that still hold money of theirs: a pool's liquidity, or fees that wait */
async function earlierOf(ctx: AddonsContext, owner: PublicKey, cfgs: Awaited<ReturnType<typeof riskCfgs>>, unread: () => void): Promise<ClosedMarket[]> {
  const l = ctx.dep.launcher, out = new Map<string, ClosedMarket>();
  for (const p of await poolsElsewhere(ctx, owner, unread, cfgs)) out.set(p.market.toBase58(), { market: p.market, creator: null, riskCfg: p.cfg, lpAuth: p.lpAuth, holds: !p.empty, earlier: true });
  const records = !l ? [] : (await launcherRecordRows(ctx.conn, l.program)).flatMap((r) => { try { const rec = L.parseMarketRecord(Buffer.from(r.account.data)); return rec.creator.equals(owner) && !ownCfgs(l).some((k) => k.equals(rec.cfg)) ? [r.pubkey] : []; } catch { return []; } });
  for (const [k, e] of records.length ? await readEarnings(ctx, records) : []) {
    const had = out.get(k); if (!had && e.claimable === 0n) continue;
    out.set(k, { market: e.market, riskCfg: null, lpAuth: null, earlier: true, ...had, holds: !!had?.holds || e.claimable > 0n, creator: e.creator, record: e.record });
  }
  return [...out.values()];
}
/** a market that was listed (launcher record / cfg) whose account is gone or no longer a market, with the cfg that may still hold the wallet's liquidity */
export interface ClosedMarket { market: PublicKey; creator: PublicKey | null; riskCfg: PublicKey | null; lpAuth: PublicKey | null; /** it still holds money (true when that could not be read) */ holds: boolean; /** it is there, in a dex that the markets have moved away from */ earlier?: true; /** its launch record, for the fees */ record?: PublicKey }
const closedBy = new WeakMap<MarketItem[], ClosedMarket[]>();
/** lists whose read of the market list or the launcher records FAILED (swallowed so the page still shows what it could read): an empty or short list of such a read proves nothing */
const incompleteBy = new WeakSet<MarketItem[]>();
/** lists read while the feed list was unreadable: the markets, and their creators, that may be user markets missing from the list */
const uncheckedBy = new WeakMap<MarketItem[], Set<string>>();
export const feedUnchecked = (items: readonly MarketItem[] | undefined, marketOrCreator: string | null | undefined): boolean => !!items && !!marketOrCreator && !!uncheckedBy.get(items as MarketItem[])?.has(marketOrCreator);
/** the markets (and creators) of this list that could not be checked, as one string: SWR must see a read that differs only in this (useMarketLimits) */
export const uncheckedKey = (items: MarketItem[]): string => [...(uncheckedBy.get(items) ?? [])].join(",");
/**
 * What this wallet is shown: an unlisted market, or one that is not open (any more), only when the wallet has an account in it (a position to close, or money that lies there) or its liquidity (to withdraw). It is left out as "not
 * yours" only when the reads SHOW no position: with the account or the taker record unread it is recorded as unchecked, so a page never says "not found".
 */
export function visibleItems(items: MarketItem[], owner: PublicKey | null): MarketItem[] {
  // a market that is not open is its creator's business only: nobody else is shown one they cannot trade
  const hidden = (x: MarketItem) => x.unlisted || (!!x.trading && x.trading.stage !== "ready" && !(owner && x.creator?.equals(owner)));
  const seen = items.filter((x) => !hidden(x) || !!x.position || !!x.held || !!x.seat || (!!owner && !!x.lpAuth?.equals(owner)));
  if (seen.length === items.length) return items;
  const out = sameRead(items, seen);
  asideBy.set(out, [...(asideBy.get(items) ?? []), ...items.filter((x) => !seen.includes(x))]);
  const unread = items.filter((x) => (x.positionUnknown || (x.bySeat && x.walletUnknown)) && !seen.includes(x)).map((x) => x.address.toBase58());
  if (unread.length) uncheckedBy.set(out, new Set([...(uncheckedBy.get(out) ?? []), ...unread]));
  return out;
}
/** the markets that were read and are on no list: only for whoever comes with the address of one, which must open and say that it only closes */
const asideBy = new WeakMap<MarketItem[], MarketItem[]>();
export const asideOf = (items: readonly MarketItem[] | undefined, market: string | null | undefined): MarketItem | undefined => (items && market ? asideBy.get(items as MarketItem[])?.find((x) => x.address.toBase58() === market) : undefined);
/** the same markets, each as `f` makes it */
export const mapAside = (to: MarketItem[], f: (it: MarketItem) => MarketItem): MarketItem[] => { const a = asideBy.get(to); if (a) asideBy.set(to, a.map(f)); return to; };
/** as one string, for SWR: a read that differs only in the markets off the list */
export const asideKey = (items: readonly MarketItem[]): string => (asideBy.get(items as MarketItem[]) ?? []).map((x) => `${x.address.toBase58()}:${x.markPrice}:${x.status}:${x.nowSlot}`).join(",");
/** a reordered or edited copy of a list keeps what was recorded about the read it came from (both are keyed by the array itself) */
export function sameRead(from: MarketItem[], to: MarketItem[]): MarketItem[] {
  const c = closedBy.get(from);
  if (c) closedBy.set(to, c);
  if (incompleteBy.has(from)) incompleteBy.add(to);
  const u = uncheckedBy.get(from);
  if (u) uncheckedBy.set(to, u);
  const a = asideBy.get(from);
  if (a) asideBy.set(to, a);
  return to;
}
export const listIncomplete = (items: readonly MarketItem[] | undefined): boolean => !!items && incompleteBy.has(items as MarketItem[]);
/** something could be missing from this list (a failed read, or markets that could not be checked): an empty one must not be called "none" */
export const listPartial = (items: readonly MarketItem[] | undefined): boolean => listIncomplete(items) || (!!items && uncheckedKey(items as MarketItem[]) !== "");
export const closedMarketsOf = (items: readonly MarketItem[] | undefined): ClosedMarket[] => (items ? closedBy.get(items as MarketItem[]) ?? [] : []);

/** the market holds liquidity: it must stay listed (and open) whatever its state. Unknown (a failed read) counts as holding. */
export const holdsLiquidity = (it: Pick<MarketItem, "trading" | "riskCfg">): boolean => !!it.riskCfg && (!it.trading || it.trading.lpEquity > 0n || !!it.trading.lpGain);
export { previewOrder, maxOrderQty };
