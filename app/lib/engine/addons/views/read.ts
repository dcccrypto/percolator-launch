/** Everything the Market limits panel shows, read from chain: one item per market that has a funding or leverage story. */
import { PublicKey, SYSVAR_CLOCK_PUBKEY } from "@solana/web3.js";
import type { AddonsContext } from "../context";
import { bySeat, closeLine, readSeats, type SeatView } from "../seat/read";
import { companions, parseMarket, parsePortfolio, type Market } from "@percolator/lean";
import { tokenPrice, type PriceCheck, type TokenPrice } from "./user-price";
import { cycleConnection } from "./batch";
import { isOurs, launcherRecordRows, mayBeUserMarket, ourCfgs, recordOfNow, userMarketsOf } from "../launcher/reads";
import { lockedIn, readLock, stakeLockOf } from "../launcher/lock";
import { fundingStays, marketCostsMore } from "../launcher/token-costs";
import { MIN_BUFFER } from "../token-launch/terms";
import { feedsFor, feedUnit, userLabel, type Flag, type Tier } from "@/lib/feeds/client";
import { tickerOf } from "../../per-token";
import { MIN_SPREAD_BPS } from "@/lib/feeds/rules";
import { readsOf, sharedRead, LEAN_SLOW_POLL_MS } from "../../poll";
import { scanAccounts } from "../../scan";
import { tradingStateOf, type TradingState, type MarketMargins } from "./enable";
import { fundingView, type FundingView } from "./funding";
import { limitsView, withCap, previewOrder, maxOrderQty, type LimitsInput, type LimitsView } from "./limits";
import { readFundingInput, MarketGone, readLimitsInput, relayCfgHalted, RELAY_CFG_SIZE, RC_CFG_SIZE } from "./rc";

const { feedRelay: F, riskController: RC, launcher: L } = companions;
import type { RelayCfg } from "./types";
import { clockKept, clockSecs, lockOf } from "./lock";
import { isOver } from "./market-order";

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
  /** the program's lock on that pool (lock.ts); absent = none. `now`: the chain's clock of this read, where a notice was given; null = not read (lock.ts closingOf) */
  lock?: { end: bigint | null; now?: bigint | null };
  /** the wallet's position on this market: the one of its seat in the market's pool */
  position: { side: "long" | "short"; notional: bigint } | null;
  /** the wallet's seats could not be read: its position is unknown, so nothing may guess whether an order reduces or opens */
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
  /** the ticker of the market's token; null = not known */
  asset?: string | null;
  /** the relay (EWMA on) or, on a user token's market, its feed (at most 10 % a minute) smooths the price: the long-tail market class */
  smoothed?: boolean;
  /** a launcher market that is neither activated nor on a listed feed: shown only to a wallet with a position or liquidity in it (visibleItems) */
  unlisted?: boolean;
  /** ... because its terms cost traders more than ours may (launcher/token-costs.ts); without it and `unlocked`, because it could not be checked */
  dear?: boolean;
  /** ... because its creator's opening stake is not in a lock, or is less than a launch here puts in, and it was launched after that became the rule (deployment.ts openingStake.fromSlot) */
  unlocked?: boolean;
  /** orders here are signed in the browser and filled by the price servers (lib/engine/addons/seat); absent = its pool is not there yet, and it takes no orders */
  bySeat?: true;
  /** with `bySeat`: the wallet's seat in this pool (its collateral and position here); null = none yet, undefined = could not be read */
  seat?: SeatView | null;
  /** user-token markets: why a new position would be refused now (openBlockLine) */
  priceCheck?: PriceCheck;
  /** user-token markets: what the pushers agree on, its age and the token's cap */
  tokenPrice?: TokenPrice;
  /** user-token markets only (its relay reads a listed PushFeed feed; never "verified"): what the token is, as the feed list says */
  displaySymbol?: string; mint?: string; tier?: Tier; flags?: Flag[]; priceSource?: string;
  /** one owner, or three, can empty the pools of its price feed: no new positions through this page (feeds/owners-watch.ts) */
  held?: true;
  /** one owner holds most of the pools of its price feed, and it was let in by name (feeds/by-name.ts) */
  oneOwner?: true;
  /** how many tokens one unit of the market counts (per-token.ts), whether the market is listed or not: -6 = one; null = it could not be read, and no price, size or entry is shown */
  unitExp: number | null;
  /** nobody read `unitExp`: no price relay of this market was in what the chain gave, so it stands for the usual one. Never remembered (known-names.ts) */
  unitGuess?: true;
  /** this device's time at which the read behind this began */
  readAt?: number;
  /** made on this page a moment ago, or only its address is known so far: nothing of it was read yet, so nothing is said about what it is or lacks (launcher/just-launched.ts) */
  opening?: true;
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
/** the markets at these addresses now; one that is gone or no market is left out */
async function marketsNow(ctx: AddonsContext, keys: readonly string[]): Promise<Map<string, Market>> {
  const out = new Map<string, Market>(); if (!keys.length) return out;
  const core = ctx.lean.deployment.programs.percolator;
  for (let i = 0; i < keys.length; i += 100) {
    const part = keys.slice(i, i + 100), infos = await ctx.conn.getMultipleAccountsInfo(part.map((k) => new PublicKey(k)), "confirmed");
    part.forEach((k, j) => { try { if (infos[j]?.owner.equals(core)) out.set(k, parseMarket(Buffer.from(infos[j]!.data))); } catch { /* closed in place */ } });
  }
  return out;
}
async function launcherCreators(ctx: AddonsContext): Promise<Map<string, LaunchRecord>> {
  const l = ctx.dep.launcher;
  const out = new Map<string, LaunchRecord>();
  if (!l) return out;
  const [rows, cfgs] = await Promise.all([launcherRecordRows(ctx.conn, l.program), ourCfgs(ctx)]), by = new Map<string, LaunchRecord[]>();
  for (const r of rows) {
    try { const rec = L.parseMarketRecord(Buffer.from(r.account.data)); if (isOurs(cfgs, rec)) { const k = rec.market.toBase58(); by.set(k, [...(by.get(k) ?? []), { creator: rec.creator, verified: rec.verified > 0, record: r.pubkey, rec }]); } } catch { /* not a record */ }
  }
  // two records of one address: the market was closed and made again. The number of the market that is there now says whose it is
  const twice = [...by].filter(([, v]) => v.length > 1).map(([k]) => k), now = await marketsNow(ctx, twice);
  for (const [k, v] of by) { const it = v.length > 1 ? recordOfNow(v, now.get(k)?.marketId ?? null) : v[0]; if (it) out.set(k, it); }
  return out;
}

export async function readMarketItems(ctx0: AddonsContext, owner: PublicKey | null): Promise<MarketItem[]> {
  // ONE batching connection for the whole cycle: programs read once, then every account of every market in one getMultipleAccounts (see batch.ts)
  const cycle = cycleConnection(ctx0.conn), ctx: AddonsContext = { ...ctx0, conn: cycle }, readAt = Date.now();
  let incomplete = false;
  const [base, relays, rcs, records] = await Promise.all([
    ctx.lean.getMarkets().catch(() => { incomplete = true; return []; }), relayCfgs(ctx), riskCfgs(ctx),
    launcherCreators(ctx).catch(() => { incomplete = true; return new Map<string, LaunchRecord>(); }),
  ]);
  const noWord: string[] = []; // user markets on a feed the list of feeds cannot say anything about yet, and their creators
  const users = await userMarketsOf(ctx, [...records.values()], (r) => noWord.push(r.rec.market.toBase58(), r.creator.toBase58())).catch(() => { incomplete = true; return new Map<string, never>(); });
  // records on a relay that are not activated: user markets only the list of feeds can name. When that list could not be read (or only an older copy, which may lack
  // their feed), the markets it did not name and their creators are kept so a page can say "could not be checked" instead of "not found".
  const maybe = [...records].filter(([m, r]) => (mayBeUserMarket(r.rec) || (r.rec.oracleClass === 0 && !r.verified)) && !users.has(m));
  const list = maybe.length ? await feedsFor(ctx.conn) : null;
  const unknown = maybe.length && (!list || list.stale) ? maybe.flatMap(([m, r]) => [m, r.creator.toBase58()]) : noWord;
  const unchecked = unknown.length ? new Set(unknown) : null;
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
  // one that a market closed at this address left behind, or that a stranger made, names the market too: the launch record says which one is the market's, and without a record its oracle authority
  const relaysOf = new Map<string, typeof relays>(); for (const r of relays) { const k = r.cfg.market.toBase58(); relaysOf.set(k, [...(relaysOf.get(k) ?? []), r]); }
  const byRecord = (k: string) => { const r = records.get(k)?.rec; return r?.oracleClass === L.ORACLE_CLASS.feedRelay ? r.adapterCfg : null; };
  const unsure = await marketsNow(ctx, [...relaysOf].filter(([k, v]) => v.length > 1 && !byRecord(k)).map(([k]) => k));
  const relayBy = new Map([...relaysOf].flatMap(([k, v]) => { const named = byRecord(k), m = unsure.get(k), r = named ? v.find((x) => x.address.equals(named)) : v.length > 1 ? v.find((x) => m?.oracleAuth.equals(F.deriveRelayPda(ctx.dep.feedRelay!, x.address)[0])) : v[0]; return r ? [[k, r] as const] : []; }));
  // which token a market is on, and in what unit it counts, is a matter of its price feed and not of whether it is listed: a market that is taken off keeps both.
  // The relay is the one the launch record names; anybody can make another one that names the market
  const sourceOf = (k: string) => { const rec = records.get(k)?.rec, r = rec?.adapterCfg ? relays.find((x) => x.address.equals(rec.adapterCfg) && x.cfg.market.toBase58() === k) : relayBy.get(k); return r && r.cfg.sourceType === F.USER_MARKET.relay.sourceType ? r.cfg.sourceAccount.toBase58() : null; };
  const feedOf = (k: string) => { const at = sourceOf(k); return at ? list?.feeds.find((x) => x.feed === at) ?? null : null; };
  // the one controller a market can have: made by its creator, at the address of (market, creator). Anything else that names the market is not looked at
  const rcBy = new Map<string, PublicKey>();
  const rcParsed = new Map<string, { address: PublicKey; cfg: ReturnType<typeof RC.parseRiskCfg>; lock: ReturnType<typeof lockOf> }>();
  const listed = ctx.dep.risk?.cfgs ?? [];
  for (const a of rcs) {
    try {
      const c = RC.parseRiskCfg(a.data!), m = c.market.toBase58(), creator = records.get(m)?.creator;
      RC.assertCfgBound(c, { percolator: ctx.lean.deployment.programs.percolator, dex: ctx.lean.deployment.dex, market: c.market, marketId: c.marketId }); // the market's number of now is compared where its limits are read
      if (!(creator && RC.deriveRiskCfg(ctx.dep.risk!.program, c.market, creator)[0].equals(a.address)) && !listed.some((x) => x.equals(a.address))) continue;
      if (!bySeat(c)) continue; // a pool from before signed orders: nothing here can trade with it
      rcBy.set(m, a.address); rcParsed.set(m, { address: a.address, cfg: c, lock: lockOf(a.data!) });
    } catch { /* not a cfg of this deployment (or prepared and not set up yet) */ }
  }
  const keys = [...new Set([...labels.keys(), ...relayBy.keys(), ...rcBy.keys(), ...creators.keys()])];
  // everything the per-market reads below will ask for, in one batched read
  const want: PublicKey[] = [...keys, ...[...users.values()].map((u) => u.feed.feed), ...keys.flatMap((k) => { const at = users.has(k) || feedOf(k) ? null : sourceOf(k); return at ? [at] : []; })].map((k) => new PublicKey(k));
  // a token's market launched since the lock is the rule: where its creator's stake has to be
  const { program: locker, fromSlot } = ctx.dep.openingStake ?? {}, locks = new Map<string, PublicKey>();
  if (locker && fromSlot !== undefined) for (const [k, u] of users) if (!labels.has(k) && u.rec.launchSlot >= fromSlot) { const at = stakeLockOf(locker, u.rec.market, u.rec.creator); locks.set(k, at); want.push(at); }
  for (const { address, cfg } of rcParsed.values()) {
    // again, with the market and the pool's portfolio: the scan is shared for a minute, and what a pool lost is counted from a price and a position of one moment (lossBook)
    want.push(address, cfg.lpPortfolio);
  }
  // the wallet's position is the one of its seat in the market's pool
  let seats = new Map<string, SeatView>(), seatsUnknown = false;
  const seated = [...rcParsed.values()].map((x) => ({ cfg: x.address, market: x.cfg.market }));
  if (seated.length) {
    if (owner) { try { seats = await readSeats(ctx0, seated, owner); } catch { seatsUnknown = true; } }
    for (const [cfg, v] of seats) want.push(v.seat.portfolio, RC.deriveTakerRec(ctx.dep.risk!.program, new PublicKey(cfg), v.seat.portfolio)[0]);
  }
  const noticed = [...rcParsed.values()].some((x) => x.lock && x.lock.end !== null); if (noticed) want.push(SYSVAR_CLOCK_PUBKEY); // only where a closing date asks for it
  await cycle.prefetch(want); // a failed batch fails the read (retried with backoff), never one request per account
  const chainNow = noticed ? clockKept(ctx0.conn, clockSecs((await ctx.conn.getAccountInfo(SYSVAR_CLOCK_PUBKEY, "confirmed").catch(() => null))?.data)) : null;
  const lockNow = (l: { end: bigint | null }) => (l.end === null ? l : { ...l, now: chainNow });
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
        closed.push({ market: address, creator: creators.get(k) ?? records.get(k)?.creator ?? null, riskCfg: sel?.address ?? null, lpAuth: sel?.cfg.lpAuth ?? null, holds, ...(sel?.lock ? { lock: sel.lock } : {}) });
        continue;
      }
      throw e;
    }
    const rcAddr = rcBy.get(k) ?? null;
    let lim: LimitsInput | null = null;
    const seat = rcAddr ? seats.get(rcAddr.toBase58()) ?? null : undefined;
    if (rcAddr) { try { lim = (await readLimitsInput(ctx, rcAddr, seat?.seat.portfolio ?? null)).input; } catch { lim = null; } }
    const sym = labels.get(k);
    const inSeat = seat?.account.positions[0]; // the seat itself says what it holds, also when the pool behind it could not be read
    const pos = inSeat ? { side: inSeat.side, notional: inSeat.notional } : null;
    // any other record that is not activated is a stranger's market (or one whose feed is not listed), even with a risk controller on it: see visibleItems
    const r = records.get(k), u = users.get(k), user = u?.feed, token = user ?? (sym ? null : feedOf(k)), source = sourceOf(k);
    // never a bare well-known name for a user token: flagged ones, and one that reads like another market's asset, carry the mint
    const name = token ? userLabel(tickerOf(token.displaySymbol, token.unitExp), token.mint, token.flags) : null;
    const unitExp = token ? token.unitExp : !source || sym ? -6 : feedUnit(await ctx.conn.getAccountInfo(new PublicKey(source), "confirmed").catch(() => null));
    const asset = sym ? sym.replace(/-?PERP$/i, "") || sym : name;
    // the setup state matters for markets with no setup of ours to wait for only when they carry a risk cfg; a failed cfg read leaves it unknown (the chain still decides)
    const trading = sym && !rcAddr ? undefined : rcAddr && !lim ? undefined : tradingStateOf({ cfg: lim?.cfg ?? null, lpEquity: lim?.lpEquity ?? 0n, lpGain: lim?.lpGain });
    let margins: MarketMargins | undefined;
    let coreState: Market | undefined;
    try { const mi = await ctx.conn.getAccountInfo(address, "confirmed"); const m = parseMarket(Buffer.from(mi!.data)); margins = { imBps: m.imBps, mmBps: m.mmBps, tradeFeeBps: m.tradeFeeBps, minMm: m.minMm, markPrice: m.markPrice, maxMoveBps: m.maxMoveBps }; coreState = m; } catch { margins = undefined; coreState = undefined; }
    // nor is one that costs more than any market made here, whoever gives its price, nor (also of the deployment's own) one whose funding never fades; what could not be read is not said to be dear
    const dear = !!coreState && (fundingStays(coreState) || (!sym && marketCostsMore(coreState, rcParsed.get(k)?.cfg ?? null)));
    const at = locks.get(k), unlocked = !!at && !!coreState && lockedIn(readLock(ctx, at, await ctx.conn.getAccountInfo(at, "confirmed")), { key: address, marketId: coreState.marketId, bufferAuth: coreState.bufferAuth }, r!.creator) < MIN_BUFFER;
    const unlisted = (!!r && !r.verified && !sym && !user) || dear || unlocked;
    const halted = relayCfgHalted(relayBy.get(k)?.cfg ?? null, address);
    const priced = u && coreState ? tokenPrice({ markPrice: coreState.markPrice, maxMoveBps: coreState.maxMoveBps, lastOracleSlot: coreState.lastOracleSlot, oi: coreState.oiLong > coreState.oiShort ? coreState.oiLong : coreState.oiShort, spreadBps: lim?.cfg.spreadBps ?? BigInt(MIN_SPREAD_BPS), halted, signed: seat !== undefined }, await ctx.conn.getAccountInfo(new PublicKey(u.feed.feed), "confirmed"), u.program, f.nowSlot) : undefined;
    if (lim) lim = withCap(lim, priced);
    out.push({
      address, label: (sym ? asset : name) ?? `Market ${k.slice(0, 4)}…${k.slice(-4)}`, markPrice: f.market.markPrice,
      funding: fundingView(f.relay, f.market, f.nowSlot), relayCfg: relayBy.get(k)?.address ?? null, halted,
      limits: lim ? limitsView(lim) : null, limitsInput: lim, riskCfg: rcAddr, lpAuth: rcParsed.get(k)?.cfg.lpAuth ?? null, ...(rcParsed.get(k)?.lock ? { lock: lockNow(rcParsed.get(k)!.lock!) } : {}),
      position: pos, walletUnknown: seat !== undefined && seatsUnknown, ...(seat === undefined ? {} : { bySeat: true as const, ...(seatsUnknown ? {} : { seat }) }), nowSlot: f.nowSlot, creator: creators.get(k) ?? null, record: records.get(k)?.record ?? null, launchSlot: records.get(k)?.rec.launchSlot ?? null, trading, baseListed: !!sym && !rcAddr ? true : undefined, official: !!sym || undefined, margins, coreState, status: f.market.status,
      ...(unlisted ? { unlisted, ...(dear ? { dear } : {}), ...(unlocked ? { unlocked } : {}) } : {}),
      ...(priced ? { tokenPrice: priced, ...(priced.check ? { priceCheck: priced.check } : {}) } : {}),
      asset, unitExp, ...(source || sym ? {} : { unitGuess: true as const }), readAt, smoothed: !!u || BigInt(relayBy.get(k)?.cfg.ewmaAlphaBps ?? 0n) > 0n,
      ...(token ? { displaySymbol: token.displaySymbol, mint: token.mint, tier: token.tier, flags: token.flags, ...(token.held ? { held: true as const } : {}), ...(token.oneOwner ? { oneOwner: true as const } : {}) } : {}),
      ...(user ? {
        priceSource: USER_PRICE_SOURCE,
        oracle: coreState ? { dtSlots: f.nowSlot > f.market.lastOracleSlot ? f.nowSlot - f.market.lastOracleSlot : 0n, maxStalenessSlots: f.market.maxStaleness } : undefined,
      } : {}),
    });
  }
  // a user token whose label equals another market's asset (a bridged "SOL", "BTC"...) carries its mint too
  const taken = new Set(out.filter((x) => !x.mint).map((x) => x.asset?.toUpperCase()));
  for (const x of out) if (x.mint && x.asset && taken.has(x.asset.toUpperCase())) x.asset = x.label = `${x.asset} (${x.mint.slice(0, 4)})`;
  closedBy.set(out, closed);
  if (incomplete) incompleteBy.add(out);
  if (unchecked) uncheckedBy.set(out, unchecked);
  return out;
}
/** a market that was listed (launcher record / cfg) whose account is gone or no longer a market, with the cfg that may still hold the wallet's liquidity */
export interface ClosedMarket { market: PublicKey; creator: PublicKey | null; riskCfg: PublicKey | null; lpAuth: PublicKey | null; /** it still holds money (true when that could not be read) */ holds: boolean; lock?: { end: bigint | null }; }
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
 * yours" only when the reads SHOW no position: with the seats unread it is recorded as unchecked, so a page never says "not found".
 */
export function visibleItems(items: MarketItem[], owner: PublicKey | null): MarketItem[] {
  // a market that is not open is its creator's business only: nobody else is shown one they cannot trade
  const hidden = (x: MarketItem) => x.unlisted || (!!x.trading && x.trading.stage !== "ready" && !(owner && x.creator?.equals(owner)));
  const seen = items.filter((x) => !hidden(x) || !!x.position || !!x.seat || (!!owner && !!x.lpAuth?.equals(owner)));
  if (seen.length === items.length) return items;
  const out = sameRead(items, seen);
  asideBy.set(out, [...(asideBy.get(items) ?? []), ...items.filter((x) => !seen.includes(x))]);
  const unread = items.filter((x) => x.bySeat && x.walletUnknown && !seen.includes(x)).map((x) => x.address.toBase58());
  if (unread.length) uncheckedBy.set(out, new Set([...(uncheckedBy.get(out) ?? []), ...unread]));
  return out;
}
/** the markets that were read and are on no list: only for whoever comes with the address of one, which must open and say that it only closes */
const asideBy = new WeakMap<MarketItem[], MarketItem[]>();
export const asideOf = (items: readonly MarketItem[] | undefined, market: string | null | undefined): MarketItem | undefined => (items && market ? asideBy.get(items as MarketItem[])?.find((x) => x.address.toBase58() === market) : undefined);
/** nobody opens in this market again (market-order.ts isOver); also one that is on no list, as one whose vault its creator has emptied */
export const isOverAt = (items: readonly MarketItem[] | undefined, market: string): boolean => { const it = items?.find((x) => x.address.toBase58() === market) ?? asideOf(items, market); return !!it && isOver(it); };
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

/** the margin under which a position here is liquidated. A market of a token closes before Core's own line, and its own numbers say whether it is one: also while its pool is not read. null = not known */
export function closeLineOf(it: Pick<MarketItem, "margins" | "bySeat" | "limitsInput">): bigint | null {
  const m = it.margins; if (!m) return null; if (!it.bySeat) return m.mmBps;
  return closeLine(m, m.maxMoveBps !== undefined ? RC.isUserMarket({ maxMoveBps: m.maxMoveBps }) : !!it.limitsInput?.book);
}

/** the market holds liquidity: it must stay listed (and open) whatever its state. Unknown (a failed read) counts as holding. */
export const holdsLiquidity = (it: Pick<MarketItem, "trading" | "riskCfg">): boolean => !!it.riskCfg && (!it.trading || it.trading.lpEquity > 0n || !!it.trading.lpGain);
export { previewOrder, maxOrderQty };
