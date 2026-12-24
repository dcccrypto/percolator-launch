/**
 * Launcher add-on: plans = unsigned instruction bundles for "create a market through our launcher". Creator-paid, two transactions:
 *   1  create record + market, LaunchMarket (the price feed's account is only NAMED here, it is pinned at birth)        (signers: record, market)
 *   2  create the feed account, FeedRelay InitRelay, the stakers' buffer pool, the first price (Crank), Activate, all or nothing (signer: feed account)
 * A market has no price until its feed gives one, in a later slot than its creation: that is why the two cannot be one transaction.
 * Nothing else is needed for the keeper: it finds the market by its launch record. The program is the authority; the form only names a refusal before a prompt.
 */
import { slotsToSecs } from "@/lib/engine/slot-time";
import { Keypair, PublicKey, SystemProgram, type TransactionInstruction } from "@solana/web3.js";
import { MARKET_SIZE, FEED_TYPE, fundingCfg, insInitPool, companions } from "@percolator/lean";
import type { EnginePlan } from "../../types";
import type { PythFeed } from "../deployment";
import type { AddonsContext } from "../context";
import { rentFor } from "../../rent";
import { maxTradeFeeFor } from "../views/enable";
import type { Flag, Tier } from "@/lib/feeds/client";

const { launcher: L, feedRelay: F, betaGate: G } = companions;
export type LauncherCfg = ReturnType<typeof L.parseLauncherCfg>;

/** A feed a creator can pick: one of the deployment's Pyth sponsored push feeds (shard 0), or (kind "pushfeed") a user token's PushFeed feed. */
export interface LaunchFeed {
  label: string; symbol: string; feed: PublicKey; feedType: number; feedId: Buffer; shard: number;
  kind?: "pushfeed";
  /** set with kind "pushfeed": what the token is, as the feed API answered */
  token?: UserToken;
}
export interface UserToken { mint: string; symbol: string; displaySymbol: string; unitExp: number; tier: Tier; flags: Flag[]; oiCapUsd: number }
export const userLaunchFeed = (a: UserToken & { feed: string }): LaunchFeed => ({
  label: `${a.displaySymbol} price feed (PushFeed)`, symbol: a.displaySymbol, feed: new PublicKey(a.feed), feedType: FEED_TYPE.CUSTOM, feedId: Buffer.alloc(32), shard: 0, kind: "pushfeed",
  token: { mint: a.mint, symbol: a.symbol, displaySymbol: a.displaySymbol, unitExp: a.unitExp, tier: a.tier, flags: a.flags, oiCapUsd: a.oiCapUsd },
});

/** what the creator chooses (quote atoms per whole base unit for prices; bps for rates; maxStaleness in slots) */
export interface LaunchInputs {
  feed: LaunchFeed;
  /** the feed's price when the form was filled in: turns the USDC cap into units. The market itself starts on the feed's own price */
  feedPrice: bigint; imBps: bigint; mmBps: bigint; liqFeeBps: bigint; tradeFeeBps: bigint; maxMoveBps: bigint;
  maxOi: bigint; maxStaleness: bigint; minMm: bigint;
}
/** Core Layout MAX_OI (POS_SCALE units). */
export const CORE_MAX_OI = 10_000_000_000_000n;
export const DEFAULT_LAUNCH = { imBps: 1000n, mmBps: 500n, liqFeeBps: 50n, tradeFeeBps: 10n, maxMoveBps: 6n, maxOi: 10_000_000_000n, maxStaleness: 1500n, minMm: 1000n } as const; // move 6 bps per update (even: the first update after another one gets half); 1500 slots (about 10 min): the keeper gets time before anyone can start a wind-down
/** DESIGN "Market terms" for user tokens: the form's defaults (the keeper serves a user market only with maxMoveBps 50..100 and staleness 316..1500) */
export const USER_LAUNCH = { imBps: 2000n, mmBps: 1000n, liqFeeBps: 50n, tradeFeeBps: 10n, maxMoveBps: 100n, maxStaleness: 1500n, minMm: 1000n } as const;
/**
 * The bounds a user-token market must be inside to be listed (and that the form holds a creator to). The same numbers as the keeper's USER_LIMITS and
 * checkUserMarket (percolator-oracle-keeper src/lean/user-market.ts): change them there first. `markGapBps` = how far the mark may be from its feed.
 */
export const USER_LIMITS = {
  minFeedAge: 50n, maxFeedAge: 150n, minConfBps: 50n, maxConfBps: 200n, minMoveBps: 50n, maxMoveBps: 100n, imMinBps: 1_000n, mmMinBps: 500n,
  staleMin: 316n, staleMax: 1_500n, alphaMin: 5_000n, alphaMax: 7_500n, maxDevBps: 1_000n, markGapBps: 1_000n,
} as const;
/**
 * The launcher's `maxOi` is a BASE-asset quantity in POS_SCALE (1e6) units: Core checks `oi <= maxOi` and derives the market's notional
 * as maxOi * price / POS_SCALE. A cap typed as USDC must be converted at the current price, rounded DOWN so the notional never
 * exceeds what the creator typed. undefined when either input is missing or the price is 0.
 */
export function maxOiFromNotional(notionalAtoms: bigint | null | undefined, price: bigint | null | undefined): bigint | undefined {
  if (notionalAtoms == null || price == null || price <= 0n || notionalAtoms < 0n) return undefined;
  return (notionalAtoms * 1_000_000n) / price;
}

/** funding moves at most 5 bps per 8 h from one side to the other */
export const FUNDING_CFG = fundingCfg(5n);
/** the feed's terms: a price up to 60 s old, a confidence up to 0.5% */
export const RELAY_DEFAULTS = { maxSourceAge: L.CANON.maxAgeSecs, maxConfBps: L.CANON.minConfBps, ewmaAlphaBps: 0n, ewmaMaxDevBps: 500n, multBps: 10_000n } as const;
/** InitRelay refuses minFundDt > maxStaleness / 2; the spec default is 10 slots */
export const relayMinFundDt = (maxStaleness: bigint): bigint => { const cap = F.maxMinFundDt(maxStaleness); return cap < F.DEFAULT_MIN_FUND_DT ? cap : F.DEFAULT_MIN_FUND_DT; };

/** The fee split the launcher applies to every trade fee of a launched market (cfg snapshot -> record). Remainder goes to the creator. */
export const feeSplit = (cfg: Pick<LauncherCfg, "protocolBps" | "bufferBps">) => ({ protocolBps: cfg.protocolBps, bufferBps: cfg.bufferBps, creatorBps: 10_000n - cfg.protocolBps - cfg.bufferBps });

/** the BetaGate side of a launch: present when the launcher cfg pins a gate */
export interface GateEnv {
  prog: PublicKey | null; cfg: PublicKey; permit: PublicKey | null;
  gateCfg: ReturnType<typeof G.parseGateCfg> | null; permitData: ReturnType<typeof G.parsePermit> | null;
}
/** why this creator cannot launch under the gate (null = may try; the program stays the authority) */
export function gateRefusal(g: GateEnv | null, i?: Partial<LaunchInputs>): string | null {
  if (!g) return null;
  if (!g.prog) return "This launcher is gated by BetaGate, but the deployment manifest does not name the BetaGate program.";
  if (!g.gateCfg) return "This launcher is gated by BetaGate and its gate config could not be read.";
  if (!g.permitData) return "Market creation is limited to permitted creators (BetaGate beta). This wallet has no permit; ask the gate authority for one.";
  if (g.permitData.revoked) return "This wallet's BetaGate permit was revoked.";
  const c = g.gateCfg.caps, p = g.permitData;
  if (c.maxMarketsPerCreator > 0n && p.marketsLaunched >= c.maxMarketsPerCreator) return `BetaGate allows ${c.maxMarketsPerCreator} market(s) per creator and this wallet has launched ${p.marketsLaunched}.`;
  if (i) {
    if (i.maxOi !== undefined && c.maxOiCap > 0n && i.maxOi > c.maxOiCap) return `The open interest cap is above what BetaGate allows in this beta (${Number(c.maxOiCap) / 1e6} units of the asset at most; yours is ${Number(i.maxOi) / 1e6}).`;
    if (i.imBps !== undefined && i.imBps < c.minImBps) return "The initial margin is below what BetaGate requires in this beta.";
    if (i.maxMoveBps !== undefined && c.maxMoveBpsCap > 0n && i.maxMoveBps > c.maxMoveBpsCap) return "The max price move is above what BetaGate allows in this beta.";
    if (i.maxStaleness !== undefined && c.maxStalenessCap > 0n && i.maxStaleness > c.maxStalenessCap) return "The price max age is above what BetaGate allows in this beta.";
    if (i.tradeFeeBps !== undefined && c.maxTradeFeeBps > 0n && i.tradeFeeBps > c.maxTradeFeeBps) return "The trading fee is above what BetaGate allows in this beta.";
  }
  return null;
}

/** Client-side checks for the form. The PROGRAM is the authority (flows send even when these would fail, so refusals surface decoded). */
export function validateLaunch(i: Partial<LaunchInputs>, cfg: Pick<LauncherCfg, "minTradeFeeBps">, gate: GateEnv | null = null): string[] {
  const e: string[] = [];
  const pos = (v: bigint | undefined, n: string) => { if (v === undefined || v <= 0n) e.push(`${n} must be above zero`); };
  if (!i.feed) e.push("Pick a price feed");
  if (i.feed?.kind === "pushfeed") e.push("Markets run on BTC, SOL and ETH for now. Other tokens are not open yet.");
  if (i.feed && !i.feedPrice) e.push("Waiting for the price"); pos(i.maxOi, "Open interest cap");
  // Core refuses a cap above MAX_OI (1e13 = 10M units) after the wallet prompt; with the cap now derived from the price a very cheap feed can reach it
  if (i.maxOi !== undefined && i.maxOi > CORE_MAX_OI) e.push("Open interest cap is above what the market can hold (10,000,000 units of the asset); lower the cap"); pos(i.maxStaleness, "Price max age");
  for (const [k, n] of [["imBps", "Initial margin"], ["mmBps", "Maintenance margin"], ["maxMoveBps", "Max price move"]] as const) pos(i[k], n);
  for (const [k, n] of [["imBps", "Initial margin"], ["mmBps", "Maintenance margin"], ["liqFeeBps", "Liquidation fee"], ["tradeFeeBps", "Trading fee"], ["maxMoveBps", "Max price move"]] as const) {
    const v = i[k]; if (v !== undefined && v > 10_000n) e.push(`${n} cannot exceed 100%`);
  }
  if (i.imBps !== undefined && i.mmBps !== undefined && i.mmBps >= i.imBps) e.push("Maintenance margin must be below initial margin");
  if (i.tradeFeeBps !== undefined && i.tradeFeeBps < cfg.minTradeFeeBps) e.push(`Trading fee must be at least ${Number(cfg.minTradeFeeBps) / 100}%`);
  const M = L.CANON_MARK;
  if (i.maxStaleness !== undefined && i.maxStaleness > 0n && (i.maxStaleness < M.minStaleness || i.maxStaleness > M.maxStaleness)) e.push(`Price max age must be ${M.minStaleness}-${M.maxStaleness} slots (about ${slotsToSecs(M.minStaleness)}-${slotsToSecs(M.maxStaleness)} seconds)`);
  if (i.maxMoveBps !== undefined && i.maxMoveBps > 0n && (i.maxMoveBps < M.minMoveBps || i.maxMoveBps > M.maxMoveBps)) e.push(`Max price move must be ${Number(M.minMoveBps) / 100}%-${Number(M.maxMoveBps) / 100}% per update`);
  if (i.maxMoveBps !== undefined && i.maxMoveBps % 2n !== 0n) e.push("Max price move must be an even number of hundredths of a percent, such as 0.06%");
  if (i.feedPrice && i.maxMoveBps !== undefined && i.maxMoveBps > 0n && !L.markHeadroomOk(i.feedPrice, i.maxMoveBps)) e.push("This price is too small for this max price move: use a larger one");
  // Core CreateMarket's margin rules (a bare 103 invalidParams after the wallet prompt otherwise; marketParamsProblem of the client): liqFee <= mm, 5-slot move + liquidation fee <= mm, mm + maxMove <= im, trade fee <= 10%
  if (i.liqFeeBps !== undefined && i.mmBps !== undefined && i.liqFeeBps > i.mmBps) e.push("Liquidation fee cannot be above the maintenance margin");
  if (i.maxMoveBps !== undefined && i.liqFeeBps !== undefined && i.mmBps !== undefined && i.maxMoveBps > 0n && i.mmBps > 0n) {
    const k5 = 5n * i.maxMoveBps + (i.maxMoveBps * i.maxMoveBps * 12n + 9999n) / 10000n, liq5 = i.liqFeeBps + (i.liqFeeBps * k5 + 9999n) / 10000n;
    if (k5 + liq5 > i.mmBps) e.push(`Five price updates at the max price move plus the liquidation fee (${Number(k5 + liq5) / 100}%) must fit inside the maintenance margin (${Number(i.mmBps) / 100}%): lower the max price move or the liquidation fee, or raise the maintenance margin`);
  }
  if (i.mmBps !== undefined && i.imBps !== undefined && i.maxMoveBps !== undefined && i.mmBps < i.imBps && i.mmBps + i.maxMoveBps > i.imBps) e.push("Maintenance margin plus the max price move must not be above the initial margin");
  if (i.tradeFeeBps !== undefined && i.tradeFeeBps > 1000n) e.push("Trading fee cannot be above 10%");
  // RC option B: trading can only be enabled when the spread (>= 2 * fee) fits below the margin gap; the fee is fixed here, so check it now
  if (i.tradeFeeBps !== undefined && i.imBps !== undefined && i.mmBps !== undefined && i.mmBps < i.imBps && i.tradeFeeBps > maxTradeFeeFor(i.imBps, i.mmBps)) {
    const mx = maxTradeFeeFor(i.imBps, i.mmBps);
    e.push(`Trading fee is too high for this margin gap: trading could never be enabled on the market, because the spread must be at least twice the fee and stay below the gap between initial and maintenance margin. Use a fee of at most ${Number(mx) / 100}% or widen the gap`);
  }
  const g = gateRefusal(gate, i); if (g) e.push(g);
  return e;
}

/** accounts + keys of one launch; created once so a re-planned / resumed send reuses the same accounts */
export interface LaunchSession {
  inputs: LaunchInputs; creator: PublicKey;
  record: Keypair; market: Keypair;
  /** the price feed account of the market (FeedRelay cfg) */
  adapter: Keypair;
  /** steps already landed (0-based): the flow skips them on resume */
  done: boolean[];
  signatures: string[];
  /** step 1 was sent and the chain has not yet shown whether it landed; `until` = the block height after which it no longer can (null: not read yet) */
  unsettled?: { until: number | null };
}
export const LAUNCH_STEPS = 2;
export function newLaunchSession(inputs: LaunchInputs, creator: PublicKey): LaunchSession {
  return { inputs, creator, record: Keypair.generate(), market: Keypair.generate(), adapter: Keypair.generate(), done: [false, false], signatures: [] };
}

export interface LaunchEnv {
  launcher: PublicKey; cfgKey: PublicKey; cfg: LauncherCfg;
  percolator: PublicKey; dex: PublicKey; quoteMint: PublicKey; insuranceModule: PublicKey;
  /** the launcher cfg must pin the same program (913 otherwise) */
  feedRelay: PublicKey;
  /** the cfg's FeedRegistry account and its data (leg index for Activate) */
  registry: PublicKey; registryData: Buffer;
  /** FeedRelay root PDA + data (the source's rootIdx) */
  relayRoot: PublicKey; relayRootData?: Buffer;
  gate: GateEnv | null;
  rent: { record: number; market: number; relay: number };
}

/** where the source feed stands in the launcher's registry (Activate) and in the relay's root (InitRelay); throws when it is in neither */
export function feedIndexes(env: Pick<LaunchEnv, "registryData" | "relayRootData">, feed: PublicKey): { regIdx: number; rootIdx: number } {
  const regIdx = L.registryIndex(env.registryData, feed);
  if (regIdx < 0) throw new Error("this price feed is not registered with the launcher");
  if (!env.relayRootData) throw new Error("the FeedRelay root is not available for this deployment");
  const rootIdx = F.parseRelayRoot(env.relayRootData).entries.findIndex((x) => x.feedAccount.equals(feed));
  if (rootIdx < 0) throw new Error("this price feed is not registered with the FeedRelay root");
  return { regIdx, rootIdx };
}

/** the two step plans (pure: no RPC) */
export function buildLaunchPlans(s: LaunchSession, env: LaunchEnv): [EnginePlan, EnginePlan] {
  const i = s.inputs, rec = s.record.publicKey, mkt = s.market.publicKey, relay = s.adapter.publicKey;
  if (i.feed.kind === "pushfeed") throw new Error("a market on this token's own price feed is not available yet"); // no keeper would serve it
  const { regIdx, rootIdx } = feedIndexes(env, i.feed.feed);
  const [split, bump] = L.deriveSplitPda(env.launcher, rec);
  const [bufPool, bufBump] = L.deriveBufferPool(env.insuranceModule, mkt, env.cfg.bufCooldown, env.cfg.bufDelay);
  const [oracleAuth, oracleBump] = F.deriveRelayPda(env.feedRelay, relay);
  const params: companions.launcher.LaunchParams = {
    imBps: i.imBps, mmBps: i.mmBps, liqFeeBps: i.liqFeeBps, tradeFeeBps: i.tradeFeeBps, maxMoveBps: i.maxMoveBps,
    maxOi: i.maxOi, maxStaleness: i.maxStaleness, minMm: i.minMm, bufferAuth: bufPool, fundingCfg: FUNDING_CFG, // insuranceAuth stays zero (fronting off)
  };
  const create = (k: PublicKey, space: number, lamports: number, owner: PublicKey) =>
    SystemProgram.createAccount({ fromPubkey: s.creator, newAccountPubkey: k, lamports, space, programId: owner });
  let launchIx = L.launchMarket(env.launcher, { cfg: env.cfgKey, record: rec, creator: s.creator, percolator: env.percolator, dex: env.dex, market: mkt, mint: env.quoteMint,
    oracleAuth, splitPda: split, bump, bufBump, params, oracleCfg: relay, oracleBump, oracleClass: L.ORACLE_CLASS.feedRelay });
  if (env.gate) {
    const why = gateRefusal(env.gate, i); if (why) throw new Error(why);
    launchIx = G.withGate(launchIx, { gateProg: env.gate.prog!, gateCfg: env.gate.cfg, permit: env.gate.permit! });
  }
  const launch: TransactionInstruction[] = [create(rec, L.MARKET_RECORD_SIZE, env.rent.record, env.launcher), create(mkt, MARKET_SIZE, env.rent.market, env.percolator), launchIx];
  const price: TransactionInstruction[] = [
    create(relay, F.RELAY_CFG_SIZE, env.rent.relay, env.feedRelay),
    // guardian = the launcher's protocolOwner: the keeper serves no other one, and Activate asks for it
    F.initRelay(env.feedRelay, { cfg: relay, percolator: env.percolator, source: i.feed.feed, guardian: env.cfg.protocolOwner, feedOrMarket: mkt, root: env.relayRoot,
      params: { sourceType: F.SOURCE_PYTH_V2, mode: 1, feedId: i.feed.feedId, pdaBump: oracleBump, ...RELAY_DEFAULTS, minFundDt: relayMinFundDt(i.maxStaleness), rootIdx } }),
    insInitPool(env.insuranceModule, { payer: s.creator, market: mkt, dex: env.dex, quoteMint: env.quoteMint, percolatorProgram: env.percolator, cooldownSlots: env.cfg.bufCooldown, withdrawDelaySlots: env.cfg.bufDelay, poolKind: 1 }),
    F.crank(env.feedRelay, { cfg: relay, market: mkt, source: i.feed.feed, relayPda: oracleAuth, percolator: env.percolator, root: env.relayRoot }),
    L.activate(env.launcher, { cfg: env.cfgKey, record: rec, market: mkt, adapterCfg: relay, bufPool, registry: env.registry, legs: [{ feed: i.feed.feed, idx: regIdx }] }),
  ];
  return [
    { label: "create market", instructions: launch, signers: [s.record, s.market], created: mkt },
    { label: "set up its price", instructions: price, signers: [s.adapter], created: relay },
  ];
}

const need = <T,>(v: T | null | undefined, msg: string): T => { if (v === null || v === undefined) throw new Error(msg); return v; };

export async function launchEnv(ctx: AddonsContext, creator?: PublicKey | null): Promise<LaunchEnv> {
  const l = ctx.dep.launcher;
  if (!l) throw new Error("no launcher is configured for this deployment");
  const info = await ctx.conn.getAccountInfo(l.cfg, "confirmed");
  if (!info || !info.owner.equals(l.program)) throw new Error("the launcher config account is missing or not owned by the launcher program");
  const cfg = L.parseLauncherCfg(info.data as Buffer);
  if (cfg.feedRegistry.equals(PublicKey.default)) throw new Error("this launcher config has no feed registry (it predates Launcher v7)");
  const p = ctx.lean.deployment.programs, feedRelay = need(ctx.dep.feedRelay, "this deployment has no FeedRelay program");
  const rootKey = ctx.dep.relayRoot ?? F.deriveRelayRoot(feedRelay)[0];
  const [record, market, relay] = await Promise.all([L.MARKET_RECORD_SIZE, MARKET_SIZE, F.RELAY_CFG_SIZE].map((n) => rentFor(ctx.conn, n)));
  const [reg, root] = await ctx.conn.getMultipleAccountsInfo([cfg.feedRegistry, rootKey], "confirmed");
  let gate: GateEnv | null = null;
  if (!cfg.betaGate.equals(PublicKey.default)) {
    const prog = ctx.dep.betaGate?.program ?? null;
    const permit = prog && creator ? G.derivePermit(prog, cfg.betaGate, creator)[0] : null;
    const [gi, pi] = await ctx.conn.getMultipleAccountsInfo([cfg.betaGate, ...(permit ? [permit] : [])], "confirmed");
    const tryParse = <T,>(f: () => T): T | null => { try { return f(); } catch { return null; } };
    gate = { prog, cfg: cfg.betaGate, permit, gateCfg: gi ? tryParse(() => G.parseGateCfg(gi.data as Buffer)) : null, permitData: pi ? tryParse(() => G.parsePermit(pi.data as Buffer)) : null };
  }
  return {
    launcher: l.program, cfgKey: l.cfg, cfg, percolator: p.percolator, dex: ctx.lean.deployment.dex, quoteMint: ctx.lean.deployment.quoteMint, insuranceModule: p.insuranceModule,
    feedRelay, registry: cfg.feedRegistry, registryData: Buffer.from(need(reg, "the launcher's feed registry account is missing").data),
    relayRoot: rootKey, relayRootData: root ? Buffer.from(root.data) : undefined, gate, rent: { record, market, relay },
  };
}

/** the feeds a creator can pick: the deployment's Pyth sponsored push feeds that the launcher registry accepts */
export function listKnownFeeds(ctx: AddonsContext): LaunchFeed[] {
  return Object.entries(ctx.dep.pyth?.feeds ?? {}).map(([symbol, f]: [string, PythFeed]) => ({
    label: `${symbol} price feed (Pyth)`, symbol, feed: f.pda, feedType: FEED_TYPE.PYTH_V2, feedId: Buffer.from(f.feedId, "hex"), shard: f.shard,
  }));
}

/** the live price (E6) of a push feed, null when it is missing or not a Full PriceUpdateV2 */
export async function readFeedPriceE6(ctx: AddonsContext, feed: PublicKey): Promise<bigint | null> {
  const i = await ctx.conn.getAccountInfo(feed, "confirmed");
  return i ? L.pythPriceE6(Buffer.from(i.data)) : null;
}

/** the relay accepts a price only while the feed's publish time is younger than this (the 60 s freshness clause) */
export const RELAY_MAX_FEED_AGE_SECS = 60;
/** a feed that has been older than the relay limit for at least this long is "stale on this network": it cannot back a market that trades */
export const STALE_ON_NETWORK_SECS = 600;

/** publish_time (unix seconds) of a Full Pyth PriceUpdateV2 account (i64 @93), null if it is not a Full update */
export function pythPublishTimeSecs(b: Buffer): number | null {
  if (b.length < 133 || b[40] !== 1) return null;
  const t = Number(new DataView(b.buffer, b.byteOffset, b.byteLength).getBigInt64(93, true));
  return t > 0 ? t : null;
}

/** price (E6) and publish time (unix seconds) of a push feed in ONE read; null fields when the account is missing or not a Full update */
export async function readFeedState(ctx: AddonsContext, feed: PublicKey): Promise<{ price: bigint | null; publishTime: number | null }> {
  const i = await ctx.conn.getAccountInfo(feed, "confirmed");
  if (!i) return { price: null, publishTime: null };
  const b = Buffer.from(i.data);
  return { price: L.pythPriceE6(b), publishTime: pythPublishTimeSecs(b) };
}

export type FeedHealth = "fresh" | "behind" | "stale" | "unknown";
/** fresh: under the relay limit; behind: over it for less than 10 min (a quiet moment); stale: over 10 min (stale on this network); unknown: not read yet */
export function feedHealth(publishTime: number | null | undefined, nowSecs: number): { health: FeedHealth; ageSecs: number | null } {
  if (publishTime == null) return { health: "unknown", ageSecs: null };
  const ageSecs = Math.max(0, Math.floor(nowSecs - publishTime));
  return { ageSecs, health: ageSecs < RELAY_MAX_FEED_AGE_SECS ? "fresh" : ageSecs < STALE_ON_NETWORK_SECS ? "behind" : "stale" };
}
/** "42 s", "7 min", "3 h", "2 d" */
export function formatAge(secs: number): string {
  return secs < 120 ? `${secs} s` : secs < 7200 ? `${Math.floor(secs / 60)} min` : secs < 172800 ? `${Math.floor(secs / 3600)} h` : `${Math.floor(secs / 86400)} d`;
}
/** the symbol to default to: the freshest feed that is not stale on this network (first listed when no age is known) */
export function freshestFeedSymbol(feeds: { symbol: string }[], publishTimes: Record<string, number | null> | undefined, nowSecs: number): string | undefined {
  let best: { symbol: string; age: number } | undefined;
  for (const f of feeds) {
    const h = feedHealth(publishTimes?.[f.symbol], nowSecs);
    if (h.health === "stale") continue;
    const age = h.ageSecs ?? Number.MAX_SAFE_INTEGER;
    if (!best || age < best.age) best = { symbol: f.symbol, age };
  }
  return best?.symbol ?? feeds[0]?.symbol;
}
