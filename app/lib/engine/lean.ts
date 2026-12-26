/**
 * LeanAdapter: EngineAdapter over @percolator/lean (the rewritten Core and its programs).
 *
 * No encoder, account parser or money math lives here: instructions come from `LeanClient`, sizes, PnL and margins from the SDK. This file only maps Lean
 * accounts onto the engine-neutral view types and turns a Lean market (a symbol of the deployment) into the adapter's market id.
 */
import { noteCore } from "./send";
import { Keypair, PublicKey, type Connection, type TransactionInstruction } from "@solana/web3.js";
import { getAssociatedTokenAddress, getMint } from "@solana/spl-token";
import {
  LeanClient, deploymentFromManifest, legCloseCapU64, signersOf, unsettledPnl, legEffQty, legNotional, leanErrorName, explainLeanError, SIDE,
  type LeanProgramKind, type LeanDeployment, type LeanPrograms, type Market, type Portfolio,
} from "@percolator/lean";
import { sharedRead } from "./poll";
import { SEATS_ONLY } from "./closed-dex";
import { makeUsdcAccount } from "./usdc-account";
import { prefetchedConnection } from "./addons/views/batch";
import { portfolioHealth, type HealthInput } from "./leg-health";
import {
  EngineUnsupportedError,
  type CloseArgs, type EngineAccount, type EngineAdapter, type EngineCapabilities, type EngineInfo, type EngineMarket,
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

/** longer than the RPC proxy keeps an answer, so that the second list is a new one */
const LIST_AGAIN_MS = 1_600;
const STATUS: EngineMarket["status"][] = ["active", "winddown", "resolved", "tombstoned"];

/** label of a market that is not one of the deployment's symbols (a launcher market): the same short form the market card shows */
export const foreignMarketLabel = (market: PublicKey): string => { const a = market.toBase58(); return `Market ${a.slice(0, 4)}…${a.slice(-4)}`; };

export const LEAN_CAPABILITIES: EngineCapabilities = {
  listMarkets: true, account: true, depositWithdraw: true, trade: true,
  createMarket: false, // per deployment: true only when the add-on manifest lists the launcher (see lib/engine/addons/deployment.ts addonCapabilities)
  legacyHooks: false,
};

/** owner -> portfolio address memory (see EngineAdapter.rememberAccount). Browser: localStorage; elsewhere: in memory. */
export interface AccountHints { get(key: string): string | null; set(key: string, value: string): void }
export const memoryHints = (): AccountHints => { const m = new Map<string, string>(); return { get: (k) => m.get(k) ?? null, set: (k, v) => void m.set(k, v) }; };
export const browserHints = (): AccountHints => {
  const fallback = memoryHints();
  const ls = (): Storage | null => { try { return typeof window !== "undefined" && typeof window.localStorage?.getItem === "function" ? window.localStorage : null; } catch { return null; } };
  return {
    get: (k) => { try { return ls()?.getItem(k) ?? fallback.get(k); } catch { return fallback.get(k); } },
    set: (k, v) => { fallback.set(k, v); try { ls()?.setItem(k, v); } catch { /* private mode / quota: the in-memory copy still serves this session */ } },
  };
};

export class LeanAdapter implements EngineAdapter {
  readonly kind = "lean" as const;
  readonly capabilities = LEAN_CAPABILITIES;
  readonly client: LeanClient;
  private infoCache: EngineInfo | null = null;

  constructor(readonly conn: Connection, readonly deployment: AppDeployment, private readonly hints: AccountHints = browserHints(), /** a closed dex: no wallet has a trading account of its own (closed-dex.ts) */ readonly seatsOnly = false) {
    noteCore(deployment.programs.percolator); // the send step knows Core by it
    this.client = new LeanClient(conn, deployment as LeanDeployment); // the client reads the optional ids only to trade against the matcher
  }
  private hintKey(owner: PublicKey) { return `percolator:lean:account:${this.deployment.dex.toBase58()}:${owner.toBase58()}`; }
  rememberAccount(owner: PublicKey, address: PublicKey): void { this.hints.set(this.hintKey(owner), address.toBase58()); }
  /** the trading-account address this wallet used last time (no read: the caller verifies it against the chain with a read it makes anyway), or null */
  accountHint(owner: PublicKey): PublicKey | null {
    const h = this.hints.get(this.hintKey(owner));
    if (!h) return null;
    try { return new PublicKey(h); } catch { return null; }
  }

  async info(): Promise<EngineInfo> {
    if (this.infoCache) return this.infoCache;
    const mint = await getMint(this.conn, this.deployment.quoteMint, "confirmed");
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

  private async view(address: PublicKey, p: Portfolio): Promise<EngineAccount> {
    // every market the account has a place in, the deployment's and launched ones alike; the slot decides whether a price is still young
    if (!p.legs.length) return this.accountOf(address, p, new Map(), 0n);
    const s = await this.client.snapshot([address]); // the account again, with its markets and the slot: all of one moment
    return this.accountOf(address, s.portfolio(address), s.markets, s.slot);
  }
  /** the account view of state that was read already (or worked out from a fill): no request. `closedAt`: the maintenance margin that counts for this account, when it is not the market's own (a seat, seat/read.ts) */
  accountOf(address: PublicKey, p: Portfolio, markets: ReadonlyMap<string, Market>, slot: bigint, closedAt?: (m: Market) => bigint): EngineAccount {
    let health: { state: HealthInput; out: ReturnType<typeof portfolioHealth> } | null = null;
    // a failure leaves the positions without `health`: the table then shows no liquidation price rather than a wrong one
    if (p.legs.length) { try { const state: HealthInput = { slot, portfolio: p, markets: closedAt ? new Map([...markets].map(([k, m]) => [k, { ...m, mmBps: closedAt(m) }])) : markets }; health = { state, out: portfolioHealth(state) }; } catch { health = null; } }
    const positions: EnginePosition[] = [];
    let bookedFlat = 0n;
    for (const l of p.legs) {
      if (l.side === SIDE.FLAT || l.rawBasis === 0n) { bookedFlat += l.posPnl; continue; }
      const key = l.market.toBase58(), m = markets.get(key)!, sym = this.client.symbolOf(l.market, m.marketId), long = l.side === SIDE.LONG;
      const pnl = unsettledPnl(m, l), label = sym ?? foreignMarketLabel(l.market);
      positions.push({
        marketId: label, symbol: label, side: long ? "long" : "short", size: legEffQty(m, l), rawSize: l.rawBasis,
        closeSize: legCloseCapU64(l.rawBasis, long ? m.oiLong : m.oiShort, long ? m.rawBasisLong : m.rawBasisShort),
        notional: legNotional(m, l), unsettledPnl: pnl, bookedPnl: l.posPnl, pnl: pnl + l.posPnl, maintenanceMargin: l.cachedMm, marketAddress: key,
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

  async getAccount(address: PublicKey): Promise<EngineAccount | null> {
    const p = await this.client.getPortfolio(address);
    return p ? this.view(address, p) : null;
  }
  /**
   * Every portfolio of a wallet this browser knows nothing about. The list can come back short without an error (scan.ts), and there is no address to read instead: the first time it is
   * asked for twice, from what is likely another node, and both answers count. So "no account", or an old empty one in place of the real one, is never said from a single list.
   */
  private async discover(owner: PublicKey) {
    const first = await this.client.findPortfolios({ owner }), id = owner.toBase58();
    if (this.askedTwice.has(id)) return first;
    await new Promise((r) => setTimeout(r, LIST_AGAIN_MS));
    const again = await this.client.findPortfolios({ owner }); this.askedTwice.add(id);
    return [...new Map([...first, ...again].map((r) => [r.address.toBase58(), r])).values()];
  }
  private readonly askedTwice = new Set<string>();
  async findAccount(owner: PublicKey): Promise<EngineAccount | null> {
    if (this.seatsOnly) return null; // there can be none: nothing to look for
    // 1. the address we created / found last time: a plain account read (consistent, cheap)
    const hinted = this.hints.get(this.hintKey(owner));
    if (hinted) {
      try {
        const p = await this.client.getPortfolio(new PublicKey(hinted));
        if (p && p.owner.equals(owner) && p.dex.equals(this.deployment.dex)) return this.view(new PublicKey(hinted), p);
      } catch { /* closed / replaced / not a portfolio any more: fall through to a scan */ }
    }
    // 2. discovery: every portfolio of this Dex owned by `owner` (getProgramAccounts with memcmp filters)
    // A wallet with no account yet is scanned for on every poll (marks every 10 s, limits every 30 s): an EMPTY answer is shared for 30 s (a create or any send clears it via
    // invalidateReads, and the created address is remembered as a hint). A non-empty answer is not cached: it sets the hint, so later reads are plain account reads.
    const rows = await sharedRead(`owner-scan:${this.deployment.dex.toBase58()}:${owner.toBase58()}`, 30_000, () => this.discover(owner), (r) => r.length === 0);
    if (!rows.length) return null;
    // deterministic pick: the richest portfolio (the app creates exactly one per wallet; an older empty one must not shadow it)
    const best = rows.reduce((a, b) => (b.data.capital > a.data.capital || (b.data.capital === a.data.capital && b.data.legs.length > a.data.legs.length) ? b : a));
    this.rememberAccount(owner, best.address);
    return this.view(best.address, best.data);
  }
  quoteTokenAccount(owner: PublicKey): Promise<PublicKey> {
    return getAssociatedTokenAddress(this.deployment.quoteMint, owner);
  }

  // ------------------------------------------------------------------ plans
  /**
   * A client for building ONE transaction: the accounts its builder reads in turn (dex, the taker's portfolio, the maker, the markets) are read in one batched
   * call first, instead of one request after another. Same data, same freshness (read at plan start, used by this plan only).
   */
  private async planClient(account: PublicKey, marketId?: string): Promise<LeanClient> {
    const d = this.deployment, ref = marketId ? d.markets[marketId] : undefined, maker = ref ? ref.maker ?? d.maker : null;
    const keys = [d.dex, account, ...(maker ? [maker.portfolio, maker.ctx] : []), ...Object.values(d.markets).map((m) => m.market)];
    return new LeanClient(await prefetchedConnection(this.conn, keys), d as LeanDeployment);
  }
  async planCreateAccount({ owner }: { owner: PublicKey }): Promise<EnginePlan> {
    if (this.seatsOnly) throw new Error(SEATS_ONLY);
    const kp = Keypair.generate();
    return { label: "create account", instructions: await this.client.createPortfolio({ owner, portfolio: kp.publicKey }), signers: [kp], created: kp.publicKey };
  }
  async planDeposit(a: { owner: PublicKey; account: PublicKey; sourceToken: PublicKey; amount: bigint }): Promise<EnginePlan> {
    return { label: "deposit", instructions: await (await this.planClient(a.account)).deposit({ portfolio: a.account, depositor: a.owner, sourceToken: a.sourceToken, amount: a.amount }), signers: [] };
  }
  async planWithdraw(a: { owner: PublicKey; account: PublicKey; destToken: PublicKey; amount?: bigint }): Promise<EnginePlan> {
    return { label: "withdraw", instructions: [...makeUsdcAccount(a.owner, a.destToken, this.deployment.quoteMint), ...await (await this.planClient(a.account)).withdraw({ portfolio: a.account, owner: a.owner, destToken: a.destToken, amount: a.amount })], signers: [] };
  }
  async planClose(a: CloseArgs): Promise<EnginePlan> {
    if (!this.deployment.programs.propAmm) throw new EngineUnsupportedError("lean", "close", "this deployment has no matcher");
    return {
      label: `close ${a.marketId}`, signers: [],
      instructions: await (await this.planClient(a.account, a.marketId)).closePosition({ portfolio: a.account, taker: a.owner, symbol: a.marketId, qty: a.size, maxSlippageBps: a.maxSlippageBps }),
    };
  }
  async planRealizeFlat({ account }: { owner: PublicKey; account: PublicKey }): Promise<EnginePlan | null> {
    const ixs = await this.client.realizeFlat({ portfolio: account });
    return ixs.length ? { label: "settle closed legs", instructions: ixs, signers: [] } : null;
  }
  async planCloseAccount(a: { owner: PublicKey; account: PublicKey }): Promise<EnginePlan> {
    return { label: "close account", instructions: await this.client.closePortfolio({ portfolio: a.account, owner: a.owner }), signers: [] };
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

/** the signing keys a plan needs beyond the wallet (fresh accounts): sanity check used by the sender */
export const planSignerKeys = (p: EnginePlan): PublicKey[] => signersOf(p.instructions);
export { EngineUnsupportedError };
