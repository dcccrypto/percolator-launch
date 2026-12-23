/**
 * LeanAdapter: EngineAdapter over @percolator/lean (Toly's Lean Core + companions).
 *
 * No encoder or account parser lives here: every instruction comes from `LeanClient` (which re-exports the pinned
 * percolator-cli src/lean modules), and PnL/notional math is upstream's `unsettledPnl` / `legEffQty` / `legNotional`.
 * This file only (a) maps Lean accounts onto the engine-neutral view types and (b) turns a Lean "market" (a symbol in
 * the Dex) into the adapter's market id.
 */
import { Keypair, PublicKey, type Connection, type TransactionInstruction } from "@solana/web3.js";
import { getAssociatedTokenAddress, getMint } from "@solana/spl-token";
import {
  LeanClient, IX, legCloseCapU64, parseMarket, pvDepositMint, realizeFlatLegs, signersOf, unsettledPnl, legEffQty, legNotional, leanErrorName, explainLeanError, SIDE,
  type LeanProgramKind, type LeanDeployment, type Market, type Portfolio, type Leg, type MktState,
} from "@percolator/lean";
import { sharedRead } from "./poll";
import { prefetchedConnection } from "./addons/views/batch";
import { portfolioHealth, type HealthInput } from "./leg-health";
import { isPortfolioRules, vaultDepositBlocked, VAULT_DEPOSIT_QUEUED } from "./core-rules";
import {
  EngineUnsupportedError,
  type CloseArgs, type EngineAccount, type EngineAdapter, type EngineCapabilities, type EngineInfo, type EngineMarket,
  type EnginePlan, type EnginePosition, type EngineVault, type OpenArgs,
} from "./types";

/** transaction logs carried by a thrown error (web3.js SendTransactionError, or an Error whose `cause` chain holds one) */
export function logsOf(e: unknown): string[] | null {
  for (let o: unknown = e, i = 0; o && typeof o === "object" && i < 6; i++, o = (o as { cause?: unknown }).cause) {
    const x = o as { logs?: unknown; transactionLogs?: unknown };
    for (const v of [x.logs, x.transactionLogs]) if (Array.isArray(v) && v.length) return v.map(String);
  }
  return null;
}

// the effective close cap of one leg (Core `legCloseCapU64`, audit A-1): the SDK's own function, so the app and the SDK cannot drift apart
export { legCloseCapU64 };

/** the limit price a built TradeWithMatcher (Core op 23) carries: data = [op, legs, mode, takerIsLong, qty u64 @4, limitPrice u64 @12]; undefined when the last instruction is not one */
export function tradeLimitOf(ixs: TransactionInstruction[]): bigint | undefined {
  const d = ixs.at(-1)?.data;
  // DataView, not Buffer.readBigUInt64LE: the browser Buffer polyfill has no BigInt reads (see browser-buffer-bigint-guard)
  return d && d.length >= 20 && d[0] === IX.TradeWithMatcher ? new DataView(d.buffer, d.byteOffset, d.byteLength).getBigUint64(12, true) : undefined;
}

/** Core / OracleAmm / adapter refusals a re-plan + re-send resolves: 126 oracleSameSlot, 106 oracleStale, 122 stalePortfolioLeg. */
export const LEAN_TRANSIENT_ERRORS: readonly number[] = [126, 106, 122];

const STATUS: EngineMarket["status"][] = ["active", "winddown", "resolved", "tombstoned"];

export const toMktState = (key: PublicKey, m: Market): MktState => ({
  key: key.toBase58(), marketId: m.marketId, status: m.status,
  markPrice: m.markPrice, lastOracleSlot: m.lastOracleSlot, maxStaleness: m.maxStaleness,
  imBps: m.imBps, mmBps: m.mmBps, liqFeeBps: m.liqFeeBps, maxMoveBps: m.maxMoveBps, minMm: m.minMm, maxFrontBps: m.maxFrontBps,
  realizedPool: m.realizedPool, insurance: m.insurance, insFronted: m.insFronted, totalPosPnl: m.totalPosPnl,
  oiLong: m.oiLong, oiShort: m.oiShort, rawBasisLong: m.rawBasisLong, rawBasisShort: m.rawBasisShort,
  adlLong: m.adlLong, adlShort: m.adlShort, kLong: m.kLong, kShort: m.kShort,
  activeLegs: m.activeLegs, buffer: m.buffer, cumFronted: m.cumFronted, cumRepaid: m.cumRepaid, cumBadDebtPaid: m.cumBadDebtPaid,
});

/** label of a market that is not one of the deployment's symbols (a launcher market): the same short form the market card shows */
export const foreignMarketLabel = (market: PublicKey): string => { const a = market.toBase58(); return `Market ${a.slice(0, 4)}…${a.slice(-4)}`; };

export const LEAN_CAPABILITIES: EngineCapabilities = {
  listMarkets: true, account: true, depositWithdraw: true, trade: true, lpVault: true,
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

  constructor(readonly conn: Connection, readonly deployment: LeanDeployment, private readonly hints: AccountHints = browserHints()) {
    this.client = new LeanClient(conn, deployment);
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
      programs: { ...this.deployment.programs },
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
    const states = new Map<string, { sym: string; st: MktState; foreign?: boolean }>();
    let slot = 0n;
    if (p.legs.length) {
      // the real slot decides whether a gain on another market still counts (healthOf); without it the newest price's slot is the best there is
      const [infos, now] = await Promise.all([this.client.getMarkets(), (async () => this.conn.getSlot("confirmed"))().catch(() => 0)]);
      slot = BigInt(now);
      for (const { symbol, address: a, market } of Object.values(infos)) states.set(a.toBase58(), { sym: symbol, st: toMktState(a, market) });
      // legs on markets outside the deployment (markets made through the launcher): read the Core market account itself, so the position,
      // its PnL and the account equity are not silently left out. Only accounts owned by this deployment's Core count.
      // portfolio-v1: the unpaid gain of a closed leg counts for the account too, so its market is needed as well
      const foreign = [...new Set(p.legs.filter((l) => ((l.side !== SIDE.FLAT && l.rawBasis !== 0n) || (isPortfolioRules() && l.posPnl > 0n)) && !states.has(l.market.toBase58())).map((l) => l.market.toBase58()))];
      await Promise.all(foreign.map(async (k) => {
        try {
          const info = await this.conn.getAccountInfo(new PublicKey(k), "confirmed");
          if (!info || !info.owner.equals(this.deployment.programs.percolator)) return;
          states.set(k, { sym: foreignMarketLabel(new PublicKey(k)), st: toMktState(new PublicKey(k), parseMarket(Buffer.from(info.data))), foreign: true });
        } catch { /* unreadable: left out as before */ }
      }));
    }
    const positions: EnginePosition[] = [];
    let bookedFlat = 0n;
    for (const l of p.legs) {
      const known = states.get(l.market.toBase58());
      if (l.side === SIDE.FLAT || l.rawBasis === 0n) { bookedFlat += l.posPnl; continue; }
      if (!known) continue; // a leg on a market outside this deployment: not displayable, still counted by the program
      const leg = l as Leg;
      const pnl = unsettledPnl(known.st, leg);
      positions.push({
        marketId: known.sym, symbol: known.sym, side: leg.side === SIDE.LONG ? "long" : "short",
        size: legEffQty(known.st, leg), rawSize: leg.rawBasis,
        closeSize: leg.side === SIDE.LONG ? legCloseCapU64(leg.rawBasis, known.st.oiLong, known.st.rawBasisLong) : legCloseCapU64(leg.rawBasis, known.st.oiShort, known.st.rawBasisShort),
        notional: legNotional(known.st, leg),
        unsettledPnl: pnl, bookedPnl: leg.posPnl, pnl: pnl + leg.posPnl, maintenanceMargin: leg.cachedMm,
        ...(known.foreign ? { foreign: true } : {}),
      });
    }
    const pnl = positions.reduce((s, x) => s + x.pnl, 0n) + bookedFlat;
    const health = this.healthOf(p, address, states, positions, slot);
    return {
      address, owner: p.owner, capital: p.capital, lockedMargin: p.totalLockedMm,
      equity: p.capital + p.totalLockedMm + pnl, totalMaintenanceMargin: p.totalMm, totalInitialMargin: p.totalIm, positions,
      ...(health ? { health: { account: health.out.account, hidden: health.out.hidden }, healthState: health.state } : {}),
    };
  }

  /**
   * Each open leg's own health (lib/engine/leg-health.ts, the program's per-leg rule) and the account figure. Never throws: a failure leaves the
   * positions without `health` (the table then shows no liquidation price rather than a wrong one).
   */
  private healthOf(p: Portfolio, address: PublicKey, states: Map<string, { sym: string; st: MktState; foreign?: boolean }>, positions: EnginePosition[], now: bigint): { state: HealthInput; out: ReturnType<typeof portfolioHealth> } | null {
    try {
      const open = p.legs.filter((l) => l.side !== SIDE.FLAT && l.rawBasis !== 0n);
      if (!open.length) return null;
      const markets = new Map<string, MktState>();
      let slot = now;
      for (const { st } of states.values()) { markets.set(st.key, st); if (st.lastOracleSlot > slot) slot = st.lastOracleSlot; }
      const state: HealthInput = {
        curSlot: slot, markets,
        portfolio: {
          key: address.toBase58(), owner: p.owner.toBase58(), dex: p.dex.toBase58(), capital: p.capital, totalLockedMm: p.totalLockedMm, totalMm: p.totalMm, totalIm: p.totalIm,
          legs: p.legs.map((l) => ({ index: l.index, side: l.side, market: l.market.toBase58(), marketId: l.marketId, rawBasis: l.rawBasis, entryK: l.entryK, posPnl: l.posPnl, cachedMm: l.cachedMm, cachedIm: l.cachedIm, lastRefreshSlot: l.lastRefreshSlot, lockedMm: l.lockedMm, bankruptMark: 0 })),
        },
      };
      const out = portfolioHealth(state);
      for (const h of out.legs) {
        const sym = states.get(h.market)?.sym;
        const pos = positions.find((x) => x.marketId === sym);
        if (pos) { pos.health = h; pos.marketAddress = h.market; }
      }
      return { state, out };
    } catch { return null; }
  }

  async getAccount(address: PublicKey): Promise<EngineAccount | null> {
    const p = await this.client.getPortfolio(address);
    return p ? this.view(address, p) : null;
  }
  async findAccount(owner: PublicKey): Promise<EngineAccount | null> {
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
    const rows = await sharedRead(`owner-scan:${this.deployment.dex.toBase58()}:${owner.toBase58()}`, 30_000, () => this.client.findPortfolios({ owner }), (r) => r.length === 0);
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
  /** the AMM's LP portfolio (named by the matcher ctx, which does not change): known after the first plan, so the next one reads it in the same batch */
  private lpPortfolio: PublicKey | null = null;
  /**
   * A client for building ONE transaction: the accounts its builder reads in turn (dex, the taker's portfolio, the market, the AMM ctx and the AMM's LP portfolio) are read in
   * one batched call first, instead of one request after another (5-7 round trips, 1-2 s before the wallet prompt). Same data, same freshness (read at plan start, used by this plan only).
   */
  private async planClient(account: PublicKey, marketId?: string): Promise<LeanClient> {
    const d = this.deployment, keys: PublicKey[] = [d.dex, account];
    const market = marketId ? d.markets[marketId]?.market : undefined;
    if (market) keys.push(market);
    if (d.ammCtx) keys.push(d.ammCtx);
    if (this.lpPortfolio) keys.push(this.lpPortfolio);
    const conn = await prefetchedConnection(this.conn, keys);
    const client = new LeanClient(conn, d);
    if (d.ammCtx && !this.lpPortfolio) {
      try { const ctx = await client.getOracleAmmCtx(); if (ctx.lpPfl) { this.lpPortfolio = ctx.lpPfl; await conn.prefetch([ctx.lpPfl]).catch(() => {}); } } catch { /* the builder reads it itself */ }
    }
    return client;
  }
  async planCreateAccount({ owner }: { owner: PublicKey }): Promise<EnginePlan> {
    const kp = Keypair.generate();
    return { label: "create account", instructions: await this.client.createPortfolio({ owner, portfolio: kp.publicKey }), signers: [kp], created: kp.publicKey };
  }
  async planDeposit(a: { owner: PublicKey; account: PublicKey; sourceToken: PublicKey; amount: bigint }): Promise<EnginePlan> {
    return { label: "deposit", instructions: await (await this.planClient(a.account)).deposit({ portfolio: a.account, depositor: a.owner, sourceToken: a.sourceToken, amount: a.amount }), signers: [] };
  }
  async planWithdraw(a: { owner: PublicKey; account: PublicKey; destToken: PublicKey; amount?: bigint }): Promise<EnginePlan> {
    return { label: "withdraw", instructions: await (await this.planClient(a.account)).withdraw({ portfolio: a.account, owner: a.owner, destToken: a.destToken, amount: a.amount }), signers: [] };
  }
  async planOpen(a: OpenArgs): Promise<EnginePlan> {
    const instructions = await (await this.planClient(a.account, a.marketId)).openPosition({ portfolio: a.account, taker: a.owner, symbol: a.marketId, side: a.side, qty: a.size, limitPrice: a.limitPrice, maxSlippageBps: a.maxSlippageBps });
    return { label: `open ${a.side} ${a.marketId}`, signers: [], instructions, limitPrice: tradeLimitOf(instructions) };
  }
  async planClose(a: CloseArgs): Promise<EnginePlan> {
    return {
      label: `close ${a.marketId}`, signers: [],
      instructions: await (await this.planClient(a.account, a.marketId)).closePosition({ portfolio: a.account, taker: a.owner, symbol: a.marketId, qty: a.size, maxSlippageBps: a.maxSlippageBps }),
    };
  }
  async planRealizeFlat({ account }: { owner: PublicKey; account: PublicKey }): Promise<EnginePlan | null> {
    const ixs = await realizeFlatLegs(this.conn, account, { percolator: this.deployment.programs.percolator });
    return ixs.length ? { label: "settle closed legs", instructions: ixs, signers: [] } : null;
  }
  async planCloseAccount(a: { owner: PublicKey; account: PublicKey }): Promise<EnginePlan> {
    return { label: "close account", instructions: this.client.closePortfolio({ portfolio: a.account, owner: a.owner, rentDestination: a.owner }), signers: [] };
  }

  // ------------------------------------------------------------------ LP vault
  async getVault(owner?: PublicKey): Promise<EngineVault | null> {
    if (!this.deployment.vault) return null;
    const v = await this.client.getVault();
    const sharePriceE6 = v.state.totalShares > 0n ? (v.nav * 1_000_000n) / v.state.totalShares : 0n;
    let receipt: EngineVault["receipt"] = null;
    if (owner) {
      const rows = await this.client.getVaultReceipts({ owner });
      const r = rows.reduce<(typeof rows)[number] | null>((best, x) => (!best || x.data.shares > best.data.shares ? x : best), null);
      if (r) receipt = {
        address: r.address, shares: r.data.shares, pendingWithdrawShares: r.data.pendingWithdrawShares,
        withdrawUnlockSlot: r.data.withdrawUnlockSlot, value: (r.data.shares * sharePriceE6) / 1_000_000n,
      };
    }
    return { address: v.address, nav: v.nav, totalShares: v.state.totalShares, sharePriceE6, withdrawDelaySlots: v.state.withdrawDelaySlots, receipt };
  }
  private async receiptOf(owner: PublicKey) {
    const rows = await this.client.getVaultReceipts({ owner });
    return rows.reduce<(typeof rows)[number] | null>((best, x) => (!best || x.data.shares > best.data.shares ? x : best), null);
  }
  /**
   * The smallest number of vault shares a deposit of `amount` may mint: what the vault's CURRENT state mints (amount * totalShares / NAV, the price shown as
   * "Share price") less `slippageBps` (default 1%). An empty vault mints `amount` less the dead shares (the program's first-deposit formula, `pvDepositMint`), less the same tolerance. A vault that has shares but no value cannot price
   * a deposit: refused here, nothing is sent unbounded.
   */
  async vaultMinSharesOut(amount: bigint, slippageBps = 100n): Promise<bigint> {
    const v = await this.client.getVault();
    const T = v.state.totalShares;
    if (T === 0n) {
      // first deposit: the program's own formula (it mints amount less the dead shares); the cap / posPnl checks are the chain's
      const q = pvDepositMint({ totalShares: 0n, depositCap: 0n, minDeposit: (v.state as { minDeposit?: bigint }).minDeposit ?? 0n }, { capital: v.nav, totalLockedMm: 0n, totalIm: 0n, posPnlSum: 0n }, amount);
      if (!q.ok) throw new Error(`This amount cannot be deposited into an empty vault (${q.why}): the deposit was not sent.`);
      const f = q.minted - (q.minted * slippageBps) / 10_000n;
      return f > 0n ? f : 1n;
    }
    if (v.nav <= 0n) throw new Error("The vault has no value left, so it cannot price a deposit: the deposit was not sent.");
    const exp = (amount * T) / v.nav, min = exp - (exp * slippageBps) / 10_000n;
    return min > 0n ? min : 1n;
  }
  async planVaultDeposit(a: { owner: PublicKey; sourceToken: PublicKey; amount: bigint; minSharesOut?: bigint }): Promise<EnginePlan> {
    const minSharesOut = a.minSharesOut ?? await this.vaultMinSharesOut(a.amount); // the share-price floor; never an open-ended deposit
    const existing = await this.receiptOf(a.owner);
    if (vaultDepositBlocked(existing?.data.pendingWithdrawShares)) throw new Error(VAULT_DEPOSIT_QUEUED);
    const fresh = existing ? null : Keypair.generate();
    const receipt = existing ? existing.address : fresh!.publicKey;
    return {
      label: "deposit to LP vault", signers: fresh ? [fresh] : [], created: fresh?.publicKey,
      instructions: await this.client.vaultDeposit({ owner: a.owner, receipt, freshReceipt: !existing, sourceToken: a.sourceToken, amount: a.amount, minSharesOut }),
    };
  }
  async planVaultRequestWithdraw(a: { owner: PublicKey; shares?: bigint }): Promise<EnginePlan> {
    const r = await this.receiptOf(a.owner);
    if (!r) throw new Error("no LP vault position for this wallet");
    return { label: "request LP withdrawal", signers: [], instructions: await this.client.vaultRequestWithdraw({ owner: a.owner, receipt: r.address, shares: a.shares ?? r.data.shares }) };
  }
  async planVaultWithdraw(a: { owner: PublicKey; destToken: PublicKey; shares?: bigint }): Promise<EnginePlan> {
    const r = await this.receiptOf(a.owner);
    if (!r) throw new Error("no LP vault position for this wallet");
    const burn = a.shares ?? r.data.pendingWithdrawShares;
    if (burn <= 0n) throw new Error("no queued LP withdrawal: request one first");
    return { label: "withdraw from LP vault", signers: [], instructions: await this.client.vaultWithdraw({ owner: a.owner, receipt: r.address, destToken: a.destToken, burnShares: burn }) };
  }
  async planVaultCancelWithdraw(a: { owner: PublicKey }): Promise<EnginePlan> {
    const r = await this.receiptOf(a.owner);
    if (!r) throw new Error("no LP vault position for this wallet");
    return { label: "cancel LP withdrawal", signers: [], instructions: this.client.vaultCancelWithdraw({ owner: a.owner, receipt: r.address }) };
  }

  isTransientError(code: number | null): boolean { return code !== null && LEAN_TRANSIENT_ERRORS.includes(code); }
  describeError(code: number): string { return leanErrorName(code); }
  explainError(e: unknown): string {
    const p = this.deployment.programs;
    const kinds: Record<string, LeanProgramKind> = {
      [p.percolator.toBase58()]: "core", [p.oracleAdapter.toBase58()]: "adapter", [p.rewardModule.toBase58()]: "reward",
      [p.insuranceModule.toBase58()]: "insurance", [p.oracleAmmMatcher.toBase58()]: "matcher", [p.percolatorVault.toBase58()]: "vault",
    };
    const line = explainLeanError(kinds, logsOf(e), e).line;
    if (isPortfolioRules() && line.includes("withdrawAlreadyPending")) return `${line}. A withdrawal is already queued in the liquidity vault: it has to be completed first (in Earn, wait until the current exit batch closes).`;
    return line;
  }
}

/** the signing keys a plan needs beyond the wallet (fresh accounts): sanity check used by the sender */
export const planSignerKeys = (p: EnginePlan): PublicKey[] => signersOf(p.instructions);
export { EngineUnsupportedError };
