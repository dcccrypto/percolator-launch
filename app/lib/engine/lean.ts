/**
 * LeanAdapter: EngineAdapter over @percolator/lean (the rewritten Core and its programs).
 *
 * No encoder, account parser or money math lives here: instructions come from `LeanClient`, sizes, PnL and margins from the SDK. This file only maps Lean
 * accounts onto the engine-neutral view types and turns a Lean market (a symbol of the deployment) into the adapter's market id.
 */
import { noteCore } from "./send";
import { PublicKey, type AccountInfo, type Connection } from "@solana/web3.js";
import { getAssociatedTokenAddress, getMint, unpackMint } from "@solana/spl-token";
import {
  LeanClient, deploymentFromManifest, legCloseCapU64, unsettledPnl, legEffQty, legNotional, leanErrorName, explainLeanError, claimable, SIDE, STATUS as CORE,
  type LeanProgramKind, type LeanDeployment, type Market, type Portfolio,
} from "@percolator/lean";
import { portfolioHealth, type HealthInput } from "./leg-health";
import {
  EngineUnsupportedError,
  type EngineAccount, type EngineAdapter, type EngineCapabilities, type EngineInfo, type EngineMarket,
  type EnginePlan, type EnginePosition,
} from "./types";

/** transaction logs carried by a thrown error (web3.js SendTransactionError, or an Error whose `cause` chain holds one) */
export function logsOf(e: unknown): string[] | null {
  for (let o: unknown = e, i = 0; o && typeof o === "object" && i < 6; i++, o = (o as { cause?: unknown }).cause) {
    const x = o as { logs?: unknown; transactionLogs?: unknown };
    for (const v of [x.logs, x.transactionLogs]) if (Array.isArray(v) && v.length) return v.map(String);
  }
  return null;
}

/** the deployment as this app needs it: `propAmm` is null where the manifest names no matcher */
export type AppDeployment = LeanDeployment;
export const leanDeploymentOf = (manifest: unknown): AppDeployment => deploymentFromManifest(manifest as Parameters<typeof deploymentFromManifest>[0]);

/** Core / adapter refusals a re-plan + re-send resolves: 126 oracleSameSlot, 106 oracleStale, 122 stalePortfolioLeg (a price came in between). */
export const LEAN_TRANSIENT_ERRORS: readonly number[] = [126, 106, 122];

const STATUS: EngineMarket["status"][] = ["active", "winddown", "resolved", "tombstoned"];

/** what a gain that is not paid out yet is worth: the whole of it while the market runs or winds down, what a claim pays once it is settled, nothing after that. As the SDK's own health counts it */
const gainNow = (m: Market | undefined, face: bigint): bigint => (!m || face <= 0n || m.status <= CORE.WINDDOWN ? face : m.status === CORE.RESOLVED ? claimable(m, face) : 0n);

/** label of a market that is not one of the deployment's symbols (a launcher market): the same short form the market card shows */
export const foreignMarketLabel = (market: PublicKey): string => { const a = market.toBase58(); return `Market ${a.slice(0, 4)}…${a.slice(-4)}`; };

export const LEAN_CAPABILITIES: EngineCapabilities = {
  listMarkets: true, account: true, depositWithdraw: true, trade: true,
  createMarket: false, // per deployment: true only when the add-on manifest lists the launcher (see lib/engine/addons/deployment.ts addonCapabilities)
  legacyHooks: false,
};

export class LeanAdapter implements EngineAdapter {
  readonly kind = "lean" as const;
  readonly capabilities = LEAN_CAPABILITIES;
  readonly client: LeanClient;
  private infoCache: EngineInfo | null = null;

  constructor(readonly conn: Connection, readonly deployment: AppDeployment, /** a read of the dollar token that is out already (loader.ts); used once */ private early?: Promise<{ of: string; info: AccountInfo<Buffer> | null } | null>) {
    noteCore(deployment.programs.percolator); // the send step knows Core by it
    this.client = new LeanClient(conn, deployment as LeanDeployment); // the client reads the optional ids only to trade against the matcher
  }
  async info(): Promise<EngineInfo> {
    if (this.infoCache) return this.infoCache;
    const at = this.deployment.quoteMint, early = await this.early?.catch(() => null); this.early = undefined;
    const mint = early?.info && early.of === at.toBase58() ? unpackMint(at, early.info) : await getMint(this.conn, at, "confirmed");
    this.infoCache = {
      kind: "lean", quoteMint: this.deployment.quoteMint, quoteDecimals: mint.decimals, cluster: this.deployment.cluster,
      programs: (({ percolator, oracleAdapter, insuranceModule }) => ({ percolator, oracleAdapter, insuranceModule }))(this.deployment.programs), dex: this.deployment.dex,
    };
    return this.infoCache;
  }

  // ------------------------------------------------------------------ reads
  async getMarkets(): Promise<EngineMarket[]> {
    const [ms, slot] = await Promise.all([this.client.getMarkets(), this.conn.getSlot("confirmed")]);
    return Object.values(ms).map(({ symbol, address, market: m }) => ({
      id: symbol, symbol, address, status: STATUS[m.status] ?? "unknown", markPrice: m.markPrice,
      oracleAgeSlots: BigInt(slot) >= m.lastOracleSlot ? BigInt(slot) - m.lastOracleSlot : 0n, maxStalenessSlots: m.maxStaleness,
      imBps: m.imBps, mmBps: m.mmBps, tradeFeeBps: m.tradeFeeBps, oiLong: m.oiLong, oiShort: m.oiShort,
    }));
  }

  /** the account view of state that was read already (or worked out from a fill): no request. `closedAt`: the maintenance margin that counts for this account, when it is not the market's own (a seat, seat/read.ts) */
  accountOf(address: PublicKey, p: Portfolio, markets: ReadonlyMap<string, Market>, slot: bigint, closedAt?: (m: Market) => bigint): EngineAccount {
    let health: { state: HealthInput; out: ReturnType<typeof portfolioHealth> } | null = null;
    // a failure leaves the positions without `health`: the table then shows no liquidation price rather than a wrong one
    if (p.legs.length) { try { const state: HealthInput = { slot, portfolio: p, markets: closedAt ? new Map([...markets].map(([k, m]) => [k, { ...m, mmBps: closedAt(m) }])) : markets }; health = { state, out: portfolioHealth(state) }; } catch { health = null; } }
    const positions: EnginePosition[] = [];
    let bookedFlat = 0n;
    for (const l of p.legs) {
      if (l.side === SIDE.FLAT || l.rawBasis === 0n) { bookedFlat += gainNow(markets.get(l.market.toBase58()), l.posPnl); continue; }
      const key = l.market.toBase58(), m = markets.get(key)!, sym = this.client.symbolOf(l.market, m.marketId), long = l.side === SIDE.LONG;
      const pnl = unsettledPnl(m, l), label = sym ?? foreignMarketLabel(l.market);
      positions.push({
        marketId: label, symbol: label, side: long ? "long" : "short", size: legEffQty(m, l), rawSize: l.rawBasis,
        closeSize: legCloseCapU64(l.rawBasis, long ? m.oiLong : m.oiShort, long ? m.rawBasisLong : m.rawBasisShort),
        notional: legNotional(m, l), unsettledPnl: pnl, bookedPnl: l.posPnl, pnl: gainNow(m, pnl + l.posPnl), maintenanceMargin: l.cachedMm, marketAddress: key,
        health: health?.out.legs.find((h) => h.market === key), ...(sym ? {} : { foreign: true }), ...(this.deployment.programs.propAmm ? {} : { noMatcher: true }),
      });
    }
    const pnl = positions.reduce((s, x) => s + x.pnl, 0n) + bookedFlat;
    return {
      address, owner: p.owner, capital: p.capital, lockedMargin: p.totalLockedMm,
      equity: p.capital + p.totalLockedMm + pnl, totalMaintenanceMargin: p.totalMm, totalInitialMargin: p.totalIm, bookedFlat, positions,
      ...(health ? { health: { account: health.out.account, hidden: health.out.hidden }, healthState: health.state } : {}),
    };
  }

  quoteTokenAccount(owner: PublicKey): Promise<PublicKey> {
    return getAssociatedTokenAddress(this.deployment.quoteMint, owner);
  }

  isTransientError(code: number | null): boolean { return code !== null && LEAN_TRANSIENT_ERRORS.includes(code); }
  describeError(code: number): string { return leanErrorName(code); }
  explainError(e: unknown): string {
    const p = this.deployment.programs;
    const kinds: Record<string, LeanProgramKind> = {
      [p.percolator.toBase58()]: "core", [p.oracleAdapter.toBase58()]: "adapter", [p.insuranceModule.toBase58()]: "insurance",
      ...(p.propAmm ? { [p.propAmm.toBase58()]: "matcher" as const } : {}),
    };
    return explainLeanError(kinds, logsOf(e), e).line;
  }
}

export { EngineUnsupportedError };
