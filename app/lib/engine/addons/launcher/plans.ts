/**
 * Launcher add-on: plans = unsigned instruction bundles for "create a market through our launcher".
 * Sequence copied from companions/e2e/launcher-e2e.ts (mkLaunch, adapterIxs, poolIx, actIx), creator-paid:
 *   1/3 create record + market accounts, LaunchMarket        (signers: record, market)
 *   2/3 create the oracle cfg account, Toly OracleAdapter InitAdapter, Toly InsuranceModule InitPool (buffer pool)   (signer: adapter cfg)
 *   3/3 Activate (permissionless; the program checks the feed owner allow-list and the buffer pool; record.verified becomes 1)
 */
import { Keypair, PublicKey, SystemProgram, TransactionInstruction } from "@solana/web3.js";
import { MARKET_SIZE, ADAPTER_CFG_SIZE, adapterInit, deriveOracleAuth, deriveInsPool, insInitPool } from "@percolator/lean";
import type { EnginePlan } from "../../types";
import { MARKET_RECORD_SIZE, ORACLE_CLASS, activate, deriveSplitPda, launchMarket, type LaunchParams, parseLauncherCfg } from "../vendor/launcher";
import { DEFAULT_MIN_FUND_DT, RELAY_CFG_SIZE, SOURCE_PYTH_V2, deriveRelayPda, initRelay, maxMinFundDt } from "../vendor/feedrelay";
import type { AddonsContext } from "../context";

/** A feed a creator can pick: read from the Toly OracleAdapter cfg of an existing market of the deployment (e2e: launcher-e2e.ts TOLY_BTC_ADP). */
export interface KnownFeed { label: string; symbol: string; feed: PublicKey; feedType: number; owner: PublicKey; feedId: Buffer; adapterCfg: PublicKey }

/** Oracle adapter cfg layout offsets (launcher-e2e.ts: type [5], feed [72..104), feed owner [128..160), feed id [160..192)) */
export function parseAdapterFeed(data: Buffer): { feedType: number; feed: PublicKey; owner: PublicKey; feedId: Buffer } {
  if (data.length !== ADAPTER_CFG_SIZE) throw new Error("not an oracle adapter cfg");
  return { feedType: data[5], feed: new PublicKey(data.subarray(72, 104)), owner: new PublicKey(data.subarray(128, 160)), feedId: Buffer.from(data.subarray(160, 192)) };
}

export type LauncherCfg = ReturnType<typeof parseLauncherCfg>;

/** what the creator chooses (quote atoms per whole base unit for prices; bps for rates) */
export interface LaunchInputs {
  feed: KnownFeed;
  initPrice: bigint; imBps: bigint; mmBps: bigint; liqFeeBps: bigint; tradeFeeBps: bigint; maxMoveBps: bigint;
  maxOi: bigint; maxStaleness: bigint; minMm: bigint;
  /** 0 (default) = price only through Toly's OracleAdapter (verified 1); 1 = "real funding" through our FeedRelay in mode 1 (verified 2) */
  oracleClass?: 0 | 1;
}
/** launcher-e2e.ts `params` (initPrice is chosen from the feed's live market) */
export const DEFAULT_LAUNCH = { imBps: 1000n, mmBps: 500n, liqFeeBps: 50n, tradeFeeBps: 10n, maxMoveBps: 50n, maxOi: 10_000_000_000n, maxStaleness: 9000n, minMm: 1000n } as const;
/** adapter feed limits used by the e2e (maxFeedAge <= 9000, maxConfBps 500) */
export const ADAPTER_DEFAULTS = { maxFeedAge: 9000n, maxConfBps: 500n, fundingBpsPerStep: 0n } as const;

/** launcher-relay-e2e.ts: deadband 1 bps, base 0, cap 1% per 8 h; packed as base | dead<<16 | cap<<32 */
export const RELAY_FUNDING_CFG = 0n | (100n << 16n) | (100n << 32n);
/** InitRelay params of launcher-relay-e2e.ts mkRelayMarket (source age is the feed's own unit: seconds for Pyth) */
export const RELAY_DEFAULTS = { maxSourceAge: 9000n, maxConfBps: 50n, ewmaAlphaBps: 0n, ewmaMaxDevBps: 500n, multBps: 10_000n } as const;
/** FeedRelay r1: InitRelay refuses minFundDt > maxStaleness / 2; the spec default is 10 slots */
export const relayMinFundDt = (maxStaleness: bigint): bigint => { const cap = maxMinFundDt(maxStaleness); return cap < DEFAULT_MIN_FUND_DT ? cap : DEFAULT_MIN_FUND_DT; };

/** The fee split the launcher applies to every trade fee of a launched market (cfg snapshot -> record). Remainder goes to the creator. */
export function feeSplit(cfg: Pick<LauncherCfg, "protocolBps" | "bufferBps" | "lpBps">) {
  const creatorBps = 10_000n - cfg.protocolBps - cfg.bufferBps - cfg.lpBps;
  return { protocolBps: cfg.protocolBps, bufferBps: cfg.bufferBps, lpBps: cfg.lpBps, creatorBps };
}

/** Client-side checks for the form. The PROGRAM is the authority (flows send even when these would fail, so refusals surface decoded). */
export function validateLaunch(i: Partial<LaunchInputs>, cfg: Pick<LauncherCfg, "minTradeFeeBps">): string[] {
  const e: string[] = [];
  const pos = (v: bigint | undefined, n: string) => { if (v === undefined || v <= 0n) e.push(`${n} must be above zero`); };
  if (!i.feed) e.push("Pick a price feed");
  pos(i.initPrice, "Starting price"); pos(i.maxOi, "Open interest cap"); pos(i.maxStaleness, "Price max age");
  for (const [k, n] of [["imBps", "Initial margin"], ["mmBps", "Maintenance margin"], ["maxMoveBps", "Max price move"]] as const) pos(i[k], n);
  for (const [k, n] of [["imBps", "Initial margin"], ["mmBps", "Maintenance margin"], ["liqFeeBps", "Liquidation fee"], ["tradeFeeBps", "Trading fee"], ["maxMoveBps", "Max price move"]] as const) {
    const v = i[k]; if (v !== undefined && v > 10_000n) e.push(`${n} cannot exceed 100%`);
  }
  if (i.imBps !== undefined && i.mmBps !== undefined && i.mmBps >= i.imBps) e.push("Maintenance margin must be below initial margin");
  if (i.tradeFeeBps !== undefined && i.tradeFeeBps < cfg.minTradeFeeBps) e.push(`Trading fee must be at least ${Number(cfg.minTradeFeeBps) / 100}%`);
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
}
export function newLaunchSession(inputs: LaunchInputs, creator: PublicKey): LaunchSession {
  return { inputs, creator, record: Keypair.generate(), market: Keypair.generate(), adapter: Keypair.generate(), done: [false, false, false], signatures: [] };
}

export interface LaunchEnv {
  launcher: PublicKey; cfgKey: PublicKey; cfg: LauncherCfg;
  percolator: PublicKey; dex: PublicKey; quoteMint: PublicKey; oracleAdapter: PublicKey; insuranceModule: PublicKey;
  /** the FeedRelay program the deployment lists (class 1); the launcher cfg must pin the same one or the program refuses 913 */
  feedRelay?: PublicKey;
  rent: { record: number; market: number; adapter: number; relay: number };
}

/** the three step plans (pure: no RPC) */
export function buildLaunchPlans(s: LaunchSession, env: LaunchEnv): [EnginePlan, EnginePlan, EnginePlan] {
  const i = s.inputs, rec = s.record.publicKey, mkt = s.market.publicKey, adp = s.adapter.publicKey;
  const relay = i.oracleClass === 1;
  if (relay && !env.feedRelay) throw new Error("this deployment has no FeedRelay program");
  const [split, bump] = deriveSplitPda(env.launcher, rec);
  const [bufPool, bufBump] = deriveInsPool(env.insuranceModule, mkt, env.cfg.bufCooldown, env.cfg.bufDelay, 1);
  const [oracleAuth, oracleBump] = relay ? deriveRelayPda(env.feedRelay!, adp) : deriveOracleAuth(env.oracleAdapter, adp);
  const params: LaunchParams = {
    initPrice: i.initPrice, imBps: i.imBps, mmBps: i.mmBps, liqFeeBps: i.liqFeeBps, tradeFeeBps: i.tradeFeeBps, maxMoveBps: i.maxMoveBps,
    maxOi: i.maxOi, maxStaleness: i.maxStaleness, minMm: i.minMm, bufferAuth: bufPool, // insuranceAuth stays zero (fronting off)
    fundingCfg: relay ? RELAY_FUNDING_CFG : undefined,
  };
  const create = (k: PublicKey, space: number, lamports: number, owner: PublicKey) =>
    SystemProgram.createAccount({ fromPubkey: s.creator, newAccountPubkey: k, lamports, space, programId: owner });
  const launch: TransactionInstruction[] = [
    create(rec, MARKET_RECORD_SIZE, env.rent.record, env.launcher), create(mkt, MARKET_SIZE, env.rent.market, env.percolator),
    launchMarket(env.launcher, { cfg: env.cfgKey, record: rec, creator: s.creator, percolator: env.percolator, dex: env.dex, market: mkt, mint: env.quoteMint,
      oracleAuth, splitPda: split, bump, bufBump, params, oracleCfg: adp, oracleBump, oracleClass: relay ? ORACLE_CLASS.feedRelay : ORACLE_CLASS.oracleAdapter }),
  ];
  const pool = insInitPool(env.insuranceModule, { payer: s.creator, market: mkt, dex: env.dex, quoteMint: env.quoteMint, percolatorProgram: env.percolator, cooldownSlots: env.cfg.bufCooldown, withdrawDelaySlots: env.cfg.bufDelay, poolKind: 1 });
  const setup: TransactionInstruction[] = relay ? [
    // (launcher-relay-e2e creates the relay cfg with the launch; here it moves to step 2 so step 1 fits one transaction)
    create(adp, RELAY_CFG_SIZE, env.rent.relay, env.feedRelay!),
    // guardian = the launcher's protocolOwner (Activate refuses another one); source = the feed account Toly's own market reads
    initRelay(env.feedRelay!, { cfg: adp, percolator: env.percolator, source: i.feed.feed, guardian: env.cfg.protocolOwner, feedOrMarket: mkt,
      params: { sourceType: SOURCE_PYTH_V2, mode: 1, feedId: i.feed.feedId, pdaBump: oracleBump, ...RELAY_DEFAULTS, minFundDt: relayMinFundDt(i.maxStaleness) } }),
    pool,
  ] : [
    create(adp, ADAPTER_CFG_SIZE, env.rent.adapter, env.oracleAdapter),
    adapterInit(env.oracleAdapter, { cfg: adp, payer: s.creator, percolator: env.percolator, market: mkt, feed: i.feed.feed, feedType: i.feed.feedType, feedId: i.feed.feedId, ...ADAPTER_DEFAULTS }),
    pool,
  ];
  const act = activate(env.launcher, { cfg: env.cfgKey, record: rec, market: mkt, adapterCfg: adp, bufPool });
  return [
    { label: "create market", instructions: launch, signers: [s.record, s.market], created: mkt },
    { label: relay ? "set up funding feed and staker pool" : "set up price feed and staker pool", instructions: setup, signers: [s.adapter], created: adp },
    { label: "activate market", instructions: [act], signers: [] },
  ];
}

export async function launchEnv(ctx: AddonsContext): Promise<LaunchEnv> {
  const l = ctx.dep.launcher;
  if (!l) throw new Error("no launcher is configured for this deployment");
  const info = await ctx.conn.getAccountInfo(l.cfg, "confirmed");
  if (!info || !info.owner.equals(l.program)) throw new Error("the launcher config account is missing or not owned by the launcher program");
  const p = ctx.lean.deployment.programs;
  const [record, market, adapter, relay] = await Promise.all([MARKET_RECORD_SIZE, MARKET_SIZE, ADAPTER_CFG_SIZE, RELAY_CFG_SIZE].map((n) => ctx.conn.getMinimumBalanceForRentExemption(n)));
  return {
    launcher: l.program, cfgKey: l.cfg, cfg: parseLauncherCfg(info.data as Buffer),
    percolator: p.percolator, dex: ctx.lean.deployment.dex, quoteMint: ctx.lean.deployment.quoteMint, oracleAdapter: p.oracleAdapter, insuranceModule: p.insuranceModule,
    feedRelay: ctx.dep.feedRelay, rent: { record, market, adapter, relay },
  };
}

/** the feeds of the deployment's existing markets (one per distinct feed account) */
export async function listKnownFeeds(ctx: AddonsContext): Promise<KnownFeed[]> {
  const refs = Object.values(ctx.lean.deployment.markets);
  const infos = await ctx.conn.getMultipleAccountsInfo(refs.map((r) => r.adapterCfg), "confirmed");
  const out: KnownFeed[] = [];
  refs.forEach((r, k) => {
    const d = infos[k]?.data as Buffer | undefined;
    if (!d) return;
    try { const f = parseAdapterFeed(d); if (!out.some((x) => x.feed.equals(f.feed))) out.push({ label: `${r.symbol} price feed`, symbol: r.symbol, adapterCfg: r.adapterCfg, ...f }); } catch { /* not an adapter cfg: skip */ }
  });
  return out;
}
