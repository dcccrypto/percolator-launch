/**
 * Layout resolution for the app: the ONE place that decides account geometry.
 *
 * Why: the wrapper hand-lays every account and the engine grows its structs between releases (v2.1 is
 * wrapper VERSION 18, v2.2 default (engine 514e416d variant D) is VERSION 19: market group 758 -> 790 B, asset slot 2,325 -> 2,725 B,
 * portfolio 9,563 -> 10,603 B, leg 152 -> 217 B). A reader that picks its geometry from constants or from
 * the buffer LENGTH reads a v2.2 market with v2.1 offsets and shows plausible, wrong numbers. So geometry
 * is chosen from the account's VERSION through the SDK's table, and an unknown VERSION is refused with the
 * SDK's typed `UnknownLayoutError` (see {@link isUnsupportedLayout}); callers render the calm fallback.
 *
 * Flag off (`NEXT_PUBLIC_V22` unset): every function here returns what the v2.1 constants returned
 * and delegates to the installed SDK 8.0.0 decoders, so behaviour is unchanged (pinned by
 * `__tests__/lib/v22/layout.test.ts`, including a parity run against the old constants).
 */
import { SystemProgram, type PublicKey, type TransactionInstruction } from "@solana/web3.js";
import {
  V17_PORTFOLIO_ACCOUNT_LEN,
  v17MarketAccountLen,
  V17_MARKET_GROUP_OFF,
  V17_MARKET_GROUP_LEN,
  V17_MARKET_ASSET_SLOT_LEN,
  V17_ASSET_ORACLE_WRAPPER_LEN,
  parsePortfolioV17,
  parseMarketGroupV17OI,
  isV17Account,
  isV17MarketAccount,
  type V17MarketGroupOI,
} from "@percolatorct/sdk";
import { isDevnetV22Enabled } from "./flag";
import {
  ACCOUNT_KIND,
  LAYOUT_V21,
  LAYOUT_V22,
  LAYOUT_V22_PRE299,
  UnknownLayoutError,
  LAYOUTS_BY_VERSION,
  LAYOUTS_BY_VERSION_PRE299,
  WRAPPER_ACCOUNT_MAGIC,
  readWrapperHeader,
  buildCreatePortfolioAccountIxV22,
  portfolioFilterForLayout,
  resolveLayout,
  resolvePortfolioLayout,
  knownVersionedMarketLength,
  resolveMarketGeometry,
  v22Slab,
  type LayoutTable,
  type MarketGeometry,
} from "./sdk";
import { V22_COPY } from "./copy";
import { DEVNET_V22_PROGRAM_IDS, resolveDevnetProgramIds } from "@/lib/program-ids";

export { UnknownLayoutError };

/** The layout every NEW account is created with: v2.2 when the flag is on, v2.1 otherwise. */
export function activeLayout(): LayoutTable {
  return isDevnetV22Enabled() ? LAYOUT_V22 : LAYOUT_V21;
}

/**
 * Wrappers whose portfolios are ALL the pre-#299 v2.2 row (10,603 B, engine discriminator 19). Council R2-1: read-only census
 * 2026-11-08 — 6kpg2wi7: 211 portfolios, every one 10,603 B / VERSION 19 / disc 19; 5NGgnU2j: 22, every one 10,607 B / disc 20.
 * Only a build configured for one of these wrappers reads (and creates) the pre-#299 row; every other wrapper keeps the current row.
 */
const PRE299_PORTFOLIO_WRAPPERS: ReadonlySet<string> = new Set([DEVNET_V22_PROGRAM_IDS.wrapper]);

/** Flag on and the configured wrapper holds pre-#299 portfolios ({@link PRE299_PORTFOLIO_WRAPPERS}). */
function pre299PortfolioWrapper(): boolean {
  return isDevnetV22Enabled() && PRE299_PORTFOLIO_WRAPPERS.has(resolveDevnetProgramIds().wrapper);
}

/**
 * The portfolio row of the configured wrapper: v2.1 flag off; the pre-#299 row on the old v2.2 wrapper 6kpg2wi7; the current
 * (#299, disc 20, 10,607 B) row otherwise. The ONE place scans, length checks, account creation and the parser pick it from.
 */
export function activePortfolioLayout(): LayoutTable {
  if (!isDevnetV22Enabled()) return LAYOUT_V21;
  return pre299PortfolioWrapper() ? LAYOUT_V22_PRE299 : LAYOUT_V22;
}

/** Registry for portfolio decodes of the configured wrapper (`undefined` = the SDK default {@link LAYOUTS_BY_VERSION}). */
function portfolioRegistry(): ReadonlyMap<number, LayoutTable> | undefined {
  return pre299PortfolioWrapper() ? LAYOUTS_BY_VERSION_PRE299 : undefined;
}

/** Exact `PORTFOLIO_ACCOUNT_LEN` of the active layout (9,563 flag off; 10,607 flag on since engine #299; 10,603 on 6kpg2wi7). */
export function portfolioAccountLen(): number {
  return isDevnetV22Enabled() ? activePortfolioLayout().portfolio.accountLen : V17_PORTFOLIO_ACCOUNT_LEN;
}

/**
 * `SystemProgram.createAccount` for ANY portfolio (trader, fund-and-trade, isolated, LP, vault LP) at exactly
 * {@link portfolioAccountLen}. v2.2 cannot realloc past 10,240 B, so a wrong length fails on chain.
 * Flag off this is byte-identical to the instruction the call sites built inline before.
 */
export function createPortfolioAccountIx(payer: PublicKey, portfolio: PublicKey, lamports: number, programId: PublicKey): TransactionInstruction {
  if (isDevnetV22Enabled()) return buildCreatePortfolioAccountIxV22(payer, portfolio, lamports, programId, activePortfolioLayout());
  return SystemProgram.createAccount({ fromPubkey: payer, newAccountPubkey: portfolio, lamports, space: V17_PORTFOLIO_ACCOUNT_LEN, programId });
}

/**
 * Exact market-account (slab) length for `n` asset slots in the ACTIVE layout:
 * `marketGroupOff + marketGroupLen + n * assetSlotStride` (v2.2 default D, engine 514e416d: 592 + 790 + n * 2,725; 4,107 for one slot). The wrapper
 * derives the slot capacity from the exact length, so a v2.1-sized slab (3,675 B) is not a whole number of v2.2 strides
 * and InitMarket reverts. Flag off this is the SDK's `v17MarketAccountLen(n)` (3,675 for one slot), unchanged.
 */
export function marketAccountLen(n: number): number {
  if (isDevnetV22Enabled()) return LAYOUT_V22.marketGroupOff + LAYOUT_V22.marketGroupLen + n * LAYOUT_V22.assetSlotStride;
  return v17MarketAccountLen(n);
}

/** `getProgramAccounts` size + VERSION filters for portfolios of the active layout. */
export function portfolioScanFilters(): { dataSize: number; versionMemcmp?: { offset: number; bytes: string } } {
  if (isDevnetV22Enabled()) return portfolioFilterForLayout(activePortfolioLayout());
  return { dataSize: V17_PORTFOLIO_ACCOUNT_LEN };
}

/**
 * Is `data` a whole portfolio account of the active layout? Kind byte + exact length, and (flag on) the VERSION and the engine
 * provenance discriminator of that row, so a disc-19 account padded to 10,607 B (or a disc-20 one on 6kpg2wi7) is not one.
 */
export function isPortfolioOfActiveLayout(data: Uint8Array): boolean {
  if (data.length !== portfolioAccountLen() || data[10] !== ACCOUNT_KIND.Portfolio) return false;
  if (!isDevnetV22Enabled()) return true;
  const L = activePortfolioLayout();
  const dv = new DataView(data.buffer, data.byteOffset, data.byteLength);
  return dv.getUint16(8, true) === L.version && dv.getUint16(L.portfolio.provenanceVersionOff, true) === 1 && dv.getUint16(L.portfolio.provenanceDiscriminatorOff, true) === L.engineDiscriminator;
}

/** Geometry of a market account, resolved from its VERSION (flag on) or the v2.1 constants (flag off). */
export interface AppMarketGeometry {
  layout: LayoutTable;
  /** Absolute offset of the market-group header. */
  groupOff: number;
  /** Absolute offset of asset slot 0. */
  slotsBase: number;
  /** Absolute offset of asset `i`'s wrapper prefix (its oracle profile starts here). */
  slotOff(i: number): number;
  /** Absolute offset of asset `i`'s engine slot. */
  engineOff(i: number): number;
  /** Whole asset slots physically present (flag on only; flag off: floor((len - slotsBase) / stride)). */
  slotCount: number;
}

/**
 * Resolve a market account's geometry.
 * @throws `UnknownLayoutError` (flag on) when the VERSION / magic / kind is not a layout this build decodes.
 */
export function marketGeometry(data: Uint8Array, parser = "marketGeometry"): AppMarketGeometry {
  if (isDevnetV22Enabled()) {
    const g: MarketGeometry = resolveMarketGeometry(data, { parser, strictLength: false });
    return { layout: g.layout, groupOff: g.groupOff, slotsBase: g.slotsBase, slotOff: g.slotOff, engineOff: g.engineOff, slotCount: g.slotCount };
  }
  const slotsBase = V17_MARKET_GROUP_OFF + V17_MARKET_GROUP_LEN;
  return {
    layout: LAYOUT_V21,
    groupOff: V17_MARKET_GROUP_OFF,
    slotsBase,
    slotOff: (i) => slotsBase + i * V17_MARKET_ASSET_SLOT_LEN,
    engineOff: (i) => slotsBase + i * V17_MARKET_ASSET_SLOT_LEN + V17_ASSET_ORACLE_WRAPPER_LEN,
    slotCount: Math.max(0, Math.floor((data.length - slotsBase) / V17_MARKET_ASSET_SLOT_LEN)),
  };
}

/**
 * Table for ANY wrapper account (market, portfolio, ...) by VERSION (flag on) or v2.1 (flag off).
 * Markets length-tile same-VERSION rows (live 4,059 B vs default 4,107 D) so callers such as
 * the bankruptcy h-lock reader do not use variant-D group.mode on a live B account.
 */
export function layoutOf(data: Uint8Array, parser: string, kind?: number): LayoutTable {
  if (!isDevnetV22Enabled()) return LAYOUT_V21;
  if (kind === ACCOUNT_KIND.Portfolio) {
    return resolveLayout(data, { parser, kind, registry: portfolioRegistry() });
  }
  if (kind === ACCOUNT_KIND.Market || kind === undefined) {
    try {
      const layout = resolveMarketGeometry(data, { parser, strictLength: false }).layout;
      if (layout.version === 19 && !knownVersionedMarketLength(19, data.length)) {
        throw new UnknownLayoutError(
          "BAD_LENGTH",
          parser,
          `market length ${data.length} tiles no known VERSION 19 row; refusing to guess`,
          { version: 19, kind: ACCOUNT_KIND.Market },
        );
      }
      return layout;
    } catch (e) {
      if (kind === ACCOUNT_KIND.Market) throw e;
      // A sliced VERSION 19 prefix that tiles no B/C/D row must not fall through to default D.
      if (isUnsupportedLayout(e) && (e.code === "BAD_LENGTH" || e.code === "TOO_SHORT")) throw e;
      // kind omitted on a non-market account: fall through to VERSION-only resolveLayout.
    }
  }
  return resolveLayout(data, { parser, kind, registry: kind === ACCOUNT_KIND.Portfolio ? portfolioRegistry() : undefined });
}

/** Total + per-asset open interest and insurance of a market, by the account's VERSION. */
export function parseMarketOI(data: Uint8Array): V17MarketGroupOI {
  return isDevnetV22Enabled() ? v22Slab.parseMarketGroupV17OI(data) : parseMarketGroupV17OI(data);
}

/** A portfolio decoded by the account's VERSION + engine discriminator. */
export function parsePortfolio(data: Uint8Array): ReturnType<typeof v22Slab.parsePortfolioV17> {
  if (!isDevnetV22Enabled()) return parsePortfolioV17(data);
  // On a pre-#299 wrapper the old row is read only at its exact length; elsewhere the SDK default (current row) as before.
  const registry = portfolioRegistry();
  return registry ? v22Slab.parsePortfolioV17(data, { registry, strictLength: true }) : v22Slab.parsePortfolioV17(data);
}

/** True for the SDK's typed refusal of an unknown VERSION / discriminator / length. */
export function isUnsupportedLayout(e: unknown): e is UnknownLayoutError {
  if (e instanceof UnknownLayoutError) return true;
  // Cross-realm / bundled duplicates: match on the class name the SDK sets.
  return e instanceof Error && e.name === "UnknownLayoutError";
}

/** Calm, one-line text for the fallback UI. Never shows the version numbers or byte offsets. */
export function unsupportedLayoutMessage(): { title: string; body: string } {
  return { title: V22_COPY.layout.title, body: V22_COPY.layout.body };
}

/** JSON body for API routes that meet an unsupported layout (HTTP 422, never a 500 with partial numbers). */
export function unsupportedLayoutBody(e: unknown, foundVersion?: number): { error: "unsupported_layout"; message: string; version: number | null } {
  const version = typeof foundVersion === "number" ? foundVersion : isUnsupportedLayout(e) && typeof (e as UnknownLayoutError).version === "number" ? (e as UnknownLayoutError).version ?? null : null;
  return { error: "unsupported_layout", message: V22_COPY.layout.body, version };
}

/**
 * Is this a wrapper account (any account kind) of a layout this build decodes? Flag off: the installed SDK's
 * `isV17Account` (VERSION 18 only). Flag on: VERSION 18 (v2.1) or 19 (v2.2), by the table registry.
 */
export function isWrapperAccount(data: Uint8Array): boolean {
  if (!isDevnetV22Enabled()) return isV17Account(data);
  if (data.length < 16) return false;
  const h = readWrapperHeader(data);
  return h.magic === WRAPPER_ACCOUNT_MAGIC && LAYOUTS_BY_VERSION.has(h.version);
}

/** As {@link isWrapperAccount}, and the kind byte is MARKET. */
export function isWrapperMarketAccount(data: Uint8Array): boolean {
  if (!isDevnetV22Enabled()) return isV17MarketAccount(data);
  return isWrapperAccount(data) && data[10] === ACCOUNT_KIND.Market;
}

/**
 * Flag on only: the bytes carry the wrapper magic but a VERSION this build does not decode (a newer or older
 * wrapper). Callers render the calm fallback / answer 422 instead of treating it as a legacy slab.
 */
export function isUnknownWrapperVersion(data: Uint8Array): boolean {
  if (!isDevnetV22Enabled() || data.length < 16) return false;
  const h = readWrapperHeader(data);
  return h.magic === WRAPPER_ACCOUNT_MAGIC && !LAYOUTS_BY_VERSION.has(h.version);
}

/**
 * Flag on only: for an {@link isUnknownWrapperVersion} account, whether its VERSION is older or newer than every
 * layout this build decodes; null when it is not an unknown wrapper version. An older one will never become
 * readable here (retrying or an app update won't help), so callers word it differently.
 */
export function unknownWrapperVersionAge(data: Uint8Array): "older" | "newer" | null {
  if (!isUnknownWrapperVersion(data)) return null;
  const v = readWrapperHeader(data).version;
  return v < Math.min(...LAYOUTS_BY_VERSION.keys()) ? "older" : "newer";
}

/** Portfolio leg geometry resolved from an account's VERSION (or the v2.1 constants when the flag is off). */
export interface PortfolioLegGeometry {
  legsOff: number;
  legStride: number;
  legCount: number;
  /** Offsets inside one leg. */
  leg: LayoutTable["portfolio"]["leg"];
  /**
   * Bytes by which every field AFTER the legs (source domains, health cert, stale states, receipt) moved
   * relative to v2.1: `legCount * (legStride - 152)`. 0 on v2.1, 1,040 on v2.2 variant B.
   */
  afterLegsShift: number;
  layout: LayoutTable;
}

/** `null` for an unknown VERSION / discriminator (flag on): callers treat the portfolio as unreadable, never guess. */
export function portfolioLegGeometry(data: Uint8Array): PortfolioLegGeometry | null {
  let L: LayoutTable;
  if (!isDevnetV22Enabled()) L = LAYOUT_V21;
  else {
    try {
      const registry = portfolioRegistry();
      // Pre-#299 wrapper: full guard (VERSION + discriminator + exact length) before any offset is trusted. Elsewhere unchanged.
      L = registry
        ? resolvePortfolioLayout(data, { parser: "portfolioLegGeometry", registry, strictLength: true })
        : resolveLayout(data, { parser: "portfolioLegGeometry", kind: ACCOUNT_KIND.Portfolio });
    } catch (e) {
      if (isUnsupportedLayout(e)) return null;
      throw e;
    }
  }
  const g = L.portfolio;
  return { legsOff: g.legsOff, legStride: g.legStride, legCount: g.legCount, leg: g.leg, afterLegsShift: g.legCount * (g.legStride - LAYOUT_V21.portfolio.legStride), layout: L };
}

/** `getProgramAccounts` filters selecting portfolios of the active layout: the exact length, plus the VERSION when the flag is on. */
export function portfolioGpaFilters(): Array<{ dataSize: number } | { memcmp: { offset: number; bytes: string } }> {
  const f = portfolioScanFilters();
  return f.versionMemcmp ? [{ dataSize: f.dataSize }, { memcmp: f.versionMemcmp }] : [{ dataSize: f.dataSize }];
}
