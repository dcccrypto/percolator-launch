/**
 * Launcher add-on (Launcher v10): plans = unsigned instruction bundles for "create a market through our launcher".
 * Sequence = companions e2e/launcher-e2e.ts + launcher-relay-e2e.ts at the v10 head, creator-paid, TWO wallet prompts:
 *   1/2 create record + market (+ the oracle cfg is only NAMED here, it is pinned at birth), LaunchMarket      (signers: record, market)
 *   2/2 ONE atomic transaction: create the oracle cfg, Toly OracleAdapter InitAdapter (class 0) or FeedRelay InitRelay (class 1, root + rootIdx),
 *       Toly InsuranceModule InitPool (buffer pool), the oracle's Crank (the mark must be on the feed when Activate runs: 1130 markOffFeed
 *       otherwise), Activate(registry, legs)                                                                      (signer: oracle cfg)
 * Canonical terms (CANON_MARK / CANON of the client) are the defaults and are checked in the form; the program stays the authority.
 * A launcher cfg that pins a BetaGate needs the creator's permit (launchMarket gets the 3 gate accounts).
 */
import { writeU64LE } from "@/lib/u64le";
import { Keypair, PublicKey, SystemProgram, TransactionInstruction } from "@solana/web3.js";
import { MARKET_SIZE, ADAPTER_CFG_SIZE, FEED_TYPE, adapterInit, adapterCrank, deriveOracleAuth, deriveInsPool, insInitPool, companions } from "@percolator/lean";
import type { EnginePlan } from "../../types";
import type { PythFeed } from "../deployment";
import type { AddonsContext } from "../context";
import { rentFor } from "../../rent";
import { maxTradeFeeFor } from "../views/enable";
import { FEED_MAX_AGE_SLOTS, FEED_MAX_CONF_BPS, type Flag, type Tier } from "@/lib/feeds/client";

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
  initPrice: bigint; imBps: bigint; mmBps: bigint; liqFeeBps: bigint; tradeFeeBps: bigint; maxMoveBps: bigint;
  maxOi: bigint; maxStaleness: bigint; minMm: bigint;
  /** 0 (default) = price only through Toly's OracleAdapter (verified 1); 1 = "real funding" through our FeedRelay in mode 1 (verified 2) */
  oracleClass?: 0 | 1;
}
/** launcher-e2e.ts `params` with a staleness inside CANON_MARK (300..1500 slots) */
/** Core Layout MAX_OI (POS_SCALE units). */
export const CORE_MAX_OI = 10_000_000_000_000n;
export const DEFAULT_LAUNCH = { imBps: 1000n, mmBps: 500n, liqFeeBps: 50n, tradeFeeBps: 10n, maxMoveBps: 50n, maxOi: 10_000_000_000n, maxStaleness: 1500n, minMm: 1000n } as const; // 1500 slots (about 10 min, the top of the canon range 300-1500): the keeper gets time before anyone can start a wind-down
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
/** the adapter's own smoothing for a user token: it has no verification behind it, so the mark moves half way per update and a spike is held within 5% */
export const USER_ADAPTER = { maxFeedAge: FEED_MAX_AGE_SLOTS, maxConfBps: FEED_MAX_CONF_BPS, fundingBpsPerStep: 0n, ewmaAlphaBps: 5000n, ewmaMaxDevBps: 500n } as const;

/**
 * OracleAdapter InitAdapter with the EWMA block (ix.len >= 117), which the vendored SDK's adapterInit cannot encode: its 28 base bytes and accounts, then
 * bytes 28..92 zero (no feed id, no quote leg), hybrid u8 @92 = 0, alpha u64 @93, maxDev u64 @101, initEwma u64 @109 = 0 (seeded by the first crank).
 */
export function adapterInitSmoothed(prog: PublicKey, a: { cfg: PublicKey; payer: PublicKey; percolator: PublicKey; market: PublicKey; feed: PublicKey }): TransactionInstruction {
  const base = adapterInit(prog, { ...a, feedType: FEED_TYPE.CUSTOM, maxFeedAge: USER_ADAPTER.maxFeedAge, maxConfBps: USER_ADAPTER.maxConfBps, fundingBpsPerStep: USER_ADAPTER.fundingBpsPerStep });
  const data = Buffer.alloc(117);
  base.data.copy(data, 0, 0, 28);
  writeU64LE(data, USER_ADAPTER.ewmaAlphaBps, 93);
  writeU64LE(data, USER_ADAPTER.ewmaMaxDevBps, 101);
  return new TransactionInstruction({ programId: base.programId, keys: base.keys, data });
}

/** canonical adapter terms (CANON): source age <= 60 s, confidence in [50, 200] bps */
/**
 * The launcher's `maxOi` is a BASE-asset quantity in POS_SCALE (1e6) units: Core checks `oi <= maxOi` and derives the market's notional
 * as maxOi * price / POS_SCALE. A cap typed as USDC must be converted at the starting price, rounded DOWN so the notional never
 * exceeds what the creator typed. undefined when either input is missing or the price is 0.
 */
export function maxOiFromNotional(notionalAtoms: bigint | null | undefined, initPrice: bigint | null | undefined): bigint | undefined {
  if (notionalAtoms == null || initPrice == null || initPrice <= 0n || notionalAtoms < 0n) return undefined;
  return (notionalAtoms * 1_000_000n) / initPrice;
}

export const ADAPTER_DEFAULTS = { maxFeedAge: L.CANON.maxAgeSecs, maxConfBps: L.CANON.minConfBps, fundingBpsPerStep: 0n } as const;
/** launcher-relay-e2e.ts: deadband 1 bps, base 0, cap 1% per 8 h; packed as base | dead<<16 | cap<<32 */
export const RELAY_FUNDING_CFG = 0n | (100n << 16n) | (100n << 32n);
/** canonical InitRelay terms (CANON_RELAY of launcher-relay-e2e.ts) */
export const RELAY_DEFAULTS = { maxSourceAge: L.CANON.maxAgeSecs, maxConfBps: L.CANON.minConfBps, ewmaAlphaBps: 0n, ewmaMaxDevBps: 500n, multBps: 10_000n } as const;
/** InitRelay refuses minFundDt > maxStaleness / 2; the spec default is 10 slots */
export const relayMinFundDt = (maxStaleness: bigint): bigint => { const cap = F.maxMinFundDt(maxStaleness); return cap < F.DEFAULT_MIN_FUND_DT ? cap : F.DEFAULT_MIN_FUND_DT; };

/** The fee split the launcher applies to every trade fee of a launched market (cfg snapshot -> record). Remainder goes to the creator. */
export function feeSplit(cfg: Pick<LauncherCfg, "protocolBps" | "bufferBps" | "lpBps">) {
  const creatorBps = 10_000n - cfg.protocolBps - cfg.bufferBps - cfg.lpBps;
  return { protocolBps: cfg.protocolBps, bufferBps: cfg.bufferBps, lpBps: cfg.lpBps, creatorBps };
}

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
  pos(i.initPrice, "Starting price"); pos(i.maxOi, "Open interest cap");
  // Core refuses a cap above MAX_OI (1e13 = 10M units) after the wallet prompt; with the cap now derived from the price a very cheap feed can reach it
  if (i.maxOi !== undefined && i.maxOi > CORE_MAX_OI) e.push("Open interest cap is above what the market can hold (10,000,000 units of the asset); lower the cap or raise the starting price"); pos(i.maxStaleness, "Price max age");
  for (const [k, n] of [["imBps", "Initial margin"], ["mmBps", "Maintenance margin"], ["maxMoveBps", "Max price move"]] as const) pos(i[k], n);
  for (const [k, n] of [["imBps", "Initial margin"], ["mmBps", "Maintenance margin"], ["liqFeeBps", "Liquidation fee"], ["tradeFeeBps", "Trading fee"], ["maxMoveBps", "Max price move"]] as const) {
    const v = i[k]; if (v !== undefined && v > 10_000n) e.push(`${n} cannot exceed 100%`);
  }
  if (i.imBps !== undefined && i.mmBps !== undefined && i.mmBps >= i.imBps) e.push("Maintenance margin must be below initial margin");
  if (i.tradeFeeBps !== undefined && i.tradeFeeBps < cfg.minTradeFeeBps) e.push(`Trading fee must be at least ${Number(cfg.minTradeFeeBps) / 100}%`);
  const M = L.CANON_MARK;
  if (i.maxStaleness !== undefined && i.maxStaleness > 0n && (i.maxStaleness < M.minStaleness || i.maxStaleness > M.maxStaleness)) e.push(`Price max age must be ${M.minStaleness}-${M.maxStaleness} slots (about ${Number(M.minStaleness) * 0.4}-${Number(M.maxStaleness) * 0.4} seconds)`);
  if (i.maxMoveBps !== undefined && i.maxMoveBps > 0n && (i.maxMoveBps < M.minMoveBps || i.maxMoveBps > M.maxMoveBps)) e.push(`Max price move must be ${Number(M.minMoveBps) / 100}%-${Number(M.maxMoveBps) / 100}% per update`);
  if (i.initPrice !== undefined && i.initPrice > L.MAX_PRICE) e.push("Starting price is above the maximum price");
  if (i.initPrice !== undefined && i.maxMoveBps !== undefined && i.initPrice > 0n && i.maxMoveBps > 0n && !L.markHeadroomOk(i.initPrice, i.maxMoveBps)) e.push("The starting price is too small for this max price move (the mark needs room to move)");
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
  if (i.feed?.kind === "pushfeed") {
    // outside these the keeper does not serve the market: nobody would update its price
    if (i.oracleClass === 1) e.push("A user token's market uses the price-only oracle");
    if (i.maxMoveBps !== undefined && i.maxMoveBps > USER_LIMITS.maxMoveBps) e.push(`Max price move must be at most ${Number(USER_LIMITS.maxMoveBps) / 100}% per update for this token`);
    if (i.maxMoveBps !== undefined && i.maxMoveBps > 0n && i.maxMoveBps < USER_LIMITS.minMoveBps) e.push(`Max price move must be at least ${Number(USER_LIMITS.minMoveBps) / 100}% per update for this token`);
    if (i.maxStaleness !== undefined && i.maxStaleness < USER_LIMITS.staleMin) e.push("Price max age must be at least 127 seconds for this token");
    if (i.imBps !== undefined && i.imBps < USER_LIMITS.imMinBps) e.push(`Initial margin must be at least ${Number(USER_LIMITS.imMinBps) / 100}% for this token`);
    if (i.mmBps !== undefined && i.mmBps < USER_LIMITS.mmMinBps) e.push(`Maintenance margin must be at least ${Number(USER_LIMITS.mmMinBps) / 100}% for this token`);
    const cap = i.feed.token?.oiCapUsd;
    if (cap !== undefined && i.maxOi !== undefined && i.initPrice !== undefined && i.maxOi * i.initPrice > BigInt(Math.floor(cap * 1e6)) * 1_000_000n) e.push(`Open interest cap cannot be above $${cap.toLocaleString("en-US")} for this token (its pools are too thin for more)`);
  }
  const g = gateRefusal(gate, i); if (g) e.push(g);
  return e;
}

/** accounts + keys of one launch; created once so a re-planned / resumed send reuses the same accounts */
export interface LaunchSession {
  inputs: LaunchInputs; creator: PublicKey;
  record: Keypair; market: Keypair;
  /** the oracle cfg account: Toly OracleAdapter cfg (class 0) or the FeedRelay cfg (class 1) */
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
  percolator: PublicKey; dex: PublicKey; quoteMint: PublicKey; oracleAdapter: PublicKey; insuranceModule: PublicKey;
  /** the FeedRelay program the deployment lists (class 1); the launcher cfg must pin the same one or the program refuses 913 */
  feedRelay?: PublicKey;
  /** the cfg's FeedRegistry account and its data (leg index for Activate) */
  registry: PublicKey; registryData: Buffer;
  /** FeedRelay root PDA + data (class 1: the source's rootIdx) */
  relayRoot?: PublicKey; relayRootData?: Buffer;
  gate: GateEnv | null;
  rent: { record: number; market: number; adapter: number; relay: number };
}

/** the registry index of the source feed (Activate legs) and, for class 1, its relay-root index (InitRelay rootIdx); throws with the reason when not registered */
export function feedIndexes(env: Pick<LaunchEnv, "registryData" | "relayRootData">, feed: PublicKey, relay: boolean): { regIdx: number; rootIdx: number } {
  const regIdx = L.registryIndex(env.registryData, feed);
  if (regIdx < 0) throw new Error("this price feed is not registered with the launcher");
  let rootIdx = 0;
  if (relay) {
    if (!env.relayRootData) throw new Error("the FeedRelay root is not available for this deployment");
    const e = F.parseRelayRoot(env.relayRootData).entries.findIndex((x) => x.feedAccount.equals(feed));
    if (e < 0) throw new Error("this price feed is not registered with the FeedRelay root");
    rootIdx = e;
  }
  return { regIdx, rootIdx };
}

/** the two step plans (pure: no RPC) */
export function buildLaunchPlans(s: LaunchSession, env: LaunchEnv): [EnginePlan, EnginePlan] {
  const i = s.inputs, rec = s.record.publicKey, mkt = s.market.publicKey, adp = s.adapter.publicKey;
  const relay = i.oracleClass === 1, push = i.feed.kind === "pushfeed";
  if (relay && !env.feedRelay) throw new Error("this deployment has no FeedRelay program");
  if (relay && push) throw new Error("a user token's market uses the price-only oracle");
  // a PushFeed feed is in no registry: its market is never Activated (the program refuses it there)
  const { regIdx, rootIdx } = push ? { regIdx: -1, rootIdx: 0 } : feedIndexes(env, i.feed.feed, relay);
  const [split, bump] = L.deriveSplitPda(env.launcher, rec);
  const [bufPool, bufBump] = deriveInsPool(env.insuranceModule, mkt, env.cfg.bufCooldown, env.cfg.bufDelay, 1);
  const [oracleAuth, oracleBump] = relay ? F.deriveRelayPda(env.feedRelay!, adp) : deriveOracleAuth(env.oracleAdapter, adp);
  const params: companions.launcher.LaunchParams = {
    initPrice: i.initPrice, imBps: i.imBps, mmBps: i.mmBps, liqFeeBps: i.liqFeeBps, tradeFeeBps: i.tradeFeeBps, maxMoveBps: i.maxMoveBps,
    maxOi: i.maxOi, maxStaleness: i.maxStaleness, minMm: i.minMm, bufferAuth: bufPool, // insuranceAuth stays zero (fronting off)
    fundingCfg: relay ? RELAY_FUNDING_CFG : undefined,
  };
  const create = (k: PublicKey, space: number, lamports: number, owner: PublicKey) =>
    SystemProgram.createAccount({ fromPubkey: s.creator, newAccountPubkey: k, lamports, space, programId: owner });
  let launchIx = L.launchMarket(env.launcher, { cfg: env.cfgKey, record: rec, creator: s.creator, percolator: env.percolator, dex: env.dex, market: mkt, mint: env.quoteMint,
    oracleAuth, splitPda: split, bump, bufBump, params, oracleCfg: adp, oracleBump, oracleClass: relay ? L.ORACLE_CLASS.feedRelay : L.ORACLE_CLASS.oracleAdapter });
  if (env.gate) {
    const why = gateRefusal(env.gate, i); if (why) throw new Error(why);
    launchIx = G.withGate(launchIx, { gateProg: env.gate.prog!, gateCfg: env.gate.cfg, permit: env.gate.permit! });
  }
  const launch: TransactionInstruction[] = [create(rec, L.MARKET_RECORD_SIZE, env.rent.record, env.launcher), create(mkt, MARKET_SIZE, env.rent.market, env.percolator), launchIx];
  const pool = insInitPool(env.insuranceModule, { payer: s.creator, market: mkt, dex: env.dex, quoteMint: env.quoteMint, percolatorProgram: env.percolator, cooldownSlots: env.cfg.bufCooldown, withdrawDelaySlots: env.cfg.bufDelay, poolKind: 1 });
  const act = push ? null : L.activate(env.launcher, { cfg: env.cfgKey, record: rec, market: mkt, adapterCfg: adp, bufPool, registry: env.registry, legs: [{ feed: i.feed.feed, idx: regIdx }] });
  const atomic: TransactionInstruction[] = relay ? [
    create(adp, F.RELAY_CFG_SIZE, env.rent.relay, env.feedRelay!),
    // guardian = the launcher's protocolOwner (Activate refuses another one); source = the registered push feed; root + rootIdx pin it in the relay root
    F.initRelay(env.feedRelay!, { cfg: adp, percolator: env.percolator, source: i.feed.feed, guardian: env.cfg.protocolOwner, feedOrMarket: mkt, root: env.relayRoot,
      params: { sourceType: F.SOURCE_PYTH_V2, mode: 1, feedId: i.feed.feedId, pdaBump: oracleBump, ...RELAY_DEFAULTS, minFundDt: relayMinFundDt(i.maxStaleness), rootIdx } }),
    pool,
    F.crank(env.feedRelay!, { cfg: adp, market: mkt, source: i.feed.feed, relayPda: oracleAuth, percolator: env.percolator, root: env.relayRoot }),
    act!,
  ] : [
    create(adp, ADAPTER_CFG_SIZE, env.rent.adapter, env.oracleAdapter),
    push ? adapterInitSmoothed(env.oracleAdapter, { cfg: adp, payer: s.creator, percolator: env.percolator, market: mkt, feed: i.feed.feed })
      : adapterInit(env.oracleAdapter, { cfg: adp, payer: s.creator, percolator: env.percolator, market: mkt, feed: i.feed.feed, feedType: i.feed.feedType, feedId: i.feed.feedId, ...ADAPTER_DEFAULTS }),
    pool,
    adapterCrank(env.oracleAdapter, { cfg: adp, market: mkt, feed: i.feed.feed, percolator: env.percolator }),
    ...(act ? [act] : []),
  ];
  return [
    { label: "create market", instructions: launch, signers: [s.record, s.market], created: mkt },
    { label: relay ? "set up funding feed, price and activate" : push ? "set up price feed and price" : "set up price feed, price and activate", instructions: atomic, signers: [s.adapter], created: adp },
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
  const p = ctx.lean.deployment.programs;
  const rootKey = ctx.dep.relayRoot ?? (ctx.dep.feedRelay ? F.deriveRelayRoot(ctx.dep.feedRelay)[0] : undefined);
  const [record, market, adapter, relay] = await Promise.all([L.MARKET_RECORD_SIZE, MARKET_SIZE, ADAPTER_CFG_SIZE, F.RELAY_CFG_SIZE].map((n) => rentFor(ctx.conn, n)));
  const [reg, root] = await ctx.conn.getMultipleAccountsInfo([cfg.feedRegistry, ...(rootKey ? [rootKey] : [])], "confirmed");
  let gate: GateEnv | null = null;
  if (!cfg.betaGate.equals(PublicKey.default)) {
    const prog = ctx.dep.betaGate?.program ?? null;
    const permit = prog && creator ? G.derivePermit(prog, cfg.betaGate, creator)[0] : null;
    const [gi, pi] = await ctx.conn.getMultipleAccountsInfo([cfg.betaGate, ...(permit ? [permit] : [])], "confirmed");
    const tryParse = <T,>(f: () => T): T | null => { try { return f(); } catch { return null; } };
    gate = { prog, cfg: cfg.betaGate, permit, gateCfg: gi ? tryParse(() => G.parseGateCfg(gi.data as Buffer)) : null, permitData: pi ? tryParse(() => G.parsePermit(pi.data as Buffer)) : null };
  }
  return {
    launcher: l.program, cfgKey: l.cfg, cfg, percolator: p.percolator, dex: ctx.lean.deployment.dex, quoteMint: ctx.lean.deployment.quoteMint, oracleAdapter: p.oracleAdapter, insuranceModule: p.insuranceModule,
    feedRelay: ctx.dep.feedRelay, registry: cfg.feedRegistry, registryData: Buffer.from(need(reg, "the launcher's feed registry account is missing").data),
    relayRoot: rootKey, relayRootData: root ? Buffer.from(root.data) : undefined, gate, rent: { record, market, adapter, relay },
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
