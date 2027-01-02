/**
 * A small chain in the rewritten Core's account layouts (bytes written at the SDK's own offsets), as a FixtureConnection fixture:
 * a Dex, two markets (BTC, ETH), a holder (ETH long + BTC short), a second trader with no position, and the PropAmm maker with its settings.
 */
import { createHash } from "node:crypto";
import { PublicKey } from "@solana/web3.js";
import { DexOff, DEX_SIZE, K_SCALE, K_ZERO, LegOff, MAGIC, MARKET_SIZE, MktOff, PORTFOLIO_HEADER_SIZE, LEG_SIZE, PORTFOLIO_SIZE, PflOff, PROPAMM_CTX_SIZE, deploymentFromManifest } from "@percolator/lean";
import type { Fixture } from "./fixture-connection";

export const key = (name: string): PublicKey => new PublicKey(createHash("sha256").update(`rewrite-chain:${name}`).digest());
const U = 1_000_000n;
export const SLOT = 1_000n;
const u64 = (b: Buffer, o: number, v: bigint) => b.writeBigUInt64LE(v, o);
const put = (b: Buffer, o: number, k: PublicKey) => k.toBuffer().copy(b, o);

export interface MarketSpec { marketId: bigint; mark: bigint; status?: number; kLong?: bigint; kShort?: bigint; oiLong?: bigint; oiShort?: bigint; rawBasisLong?: bigint; rawBasisShort?: bigint; lastOracleSlot?: bigint; maxStaleness?: bigint; imBps?: bigint; mmBps?: bigint; realizedPool?: bigint; totalPosPnl?: bigint; activeLegs?: bigint }
export function marketBytes(m: MarketSpec): Buffer {
  const b = Buffer.alloc(MARKET_SIZE), O = MktOff, oi = 1_000n * U;
  b.writeUInt32LE(MAGIC.MARKET, O.magic); b[O.status] = m.status ?? 0;
  put(b, O.dex, key("dex"));
  const set: [number, bigint][] = [[O.marketId, m.marketId], [O.markPrice, m.mark], [O.lastOracleSlot, m.lastOracleSlot ?? SLOT], [O.maxStaleness, m.maxStaleness ?? 100n],
    [O.imBps, m.imBps ?? 1000n], [O.mmBps, m.mmBps ?? 500n], [O.liqFeeBps, 50n], [O.maxMoveBps, 100n], [O.maxOi, 1_000_000n * U],
    [O.kLong, m.kLong ?? K_ZERO], [O.kShort, m.kShort ?? K_ZERO], [O.oiLong, m.oiLong ?? oi], [O.oiShort, m.oiShort ?? oi], [O.rawBasisLong, m.rawBasisLong ?? m.oiLong ?? oi], [O.rawBasisShort, m.rawBasisShort ?? m.oiShort ?? oi],
    [O.realizedPool, m.realizedPool ?? 0n], [O.totalPosPnl, m.totalPosPnl ?? 0n], [O.activeLegs, m.activeLegs ?? 2n]];
  for (const [o, v] of set) u64(b, o, v);
  return b;
}

export interface LegSpec { market: PublicKey; marketId: bigint; side: 0 | 1 | 2; rawBasis: bigint; entryK?: bigint; posPnl?: bigint; mm: bigint; im: bigint; locked?: bigint }
export function portfolioBytes(p: { owner: PublicKey; capital: bigint; legs?: LegSpec[]; matcherCtx?: PublicKey }): Buffer {
  const b = Buffer.alloc(PORTFOLIO_SIZE), legs = p.legs ?? [];
  b.writeUInt32LE(MAGIC.PORTFOLIO, 0); put(b, PflOff.dex, key("dex")); put(b, PflOff.owner, p.owner);
  if (p.matcherCtx) put(b, PflOff.matcherCtx, p.matcherCtx); // a maker names the settings it takes orders through
  u64(b, PflOff.capital, p.capital);
  u64(b, PflOff.totalLockedMm, legs.reduce((s, l) => s + (l.locked ?? l.mm), 0n));
  u64(b, PflOff.totalMm, legs.reduce((s, l) => s + l.mm, 0n));
  u64(b, PflOff.totalIm, legs.reduce((s, l) => s + l.im, 0n));
  legs.forEach((l, i) => {
    const at = PORTFOLIO_HEADER_SIZE + i * LEG_SIZE;
    b[at + LegOff.active] = 1; b[at + LegOff.side] = l.side; put(b, at + LegOff.market, l.market);
    for (const [o, v] of [[LegOff.marketId, l.marketId], [LegOff.rawBasis, l.rawBasis], [LegOff.entryK, l.entryK ?? K_ZERO], [LegOff.posPnl, l.posPnl ?? 0n], [LegOff.cachedMm, l.mm], [LegOff.cachedIm, l.im], [LegOff.lockedMm, l.locked ?? l.mm]] as [number, bigint][]) u64(b, at + o, v);
  });
  return b;
}

export const BTC_MARK = 60_000n * U, ETH_MARK = 3_000n * U;
/** the holder's ETH long was opened $100 below today's mark: +$100 not yet booked */
export const ETH_ENTRY_K = K_ZERO - 100n * U * K_SCALE;

const programNames = ["percolator", "oracleAdapter", "rewardModule", "insuranceModule", "propAmm"] as const;
export const rewriteManifest = (): Record<string, any> => ({
  coreRules: "rewrite-v1", cluster: "devnet",
  ...Object.fromEntries(programNames.map((n) => [n, key(n).toBase58()])),
  usdc: key("usdc").toBase58(), dex: key("dex").toBase58(),
  markets: Object.fromEntries((["BTC", "ETH"] as const).map((s, i) => [s, { market: key(s).toBase58(), marketId: String(i + 1) }])),
  maker: { portfolio: key("maker-portfolio").toBase58(), ctx: key("maker-ctx").toBase58() },
});
export const rewriteDeployment = () => deploymentFromManifest(rewriteManifest());

/** a fresh, independent copy every call: a test may rewrite account bytes */
export function rewriteFixture(): Fixture {
  const core = key("percolator"), ammProg = key("propAmm"), accounts: Fixture["accounts"] = [];
  const add = (address: PublicKey, owner: PublicKey, program: string, data: Buffer) => accounts.push({ address: address.toBase58(), owner: owner.toBase58(), program, lamports: 10_000_000, b64: data.toString("base64") });
  const dex = Buffer.alloc(DEX_SIZE);
  dex.writeUInt32LE(MAGIC.DEX, 0); dex[DexOff.decimals] = 6; put(dex, DexOff.quoteMint, key("usdc")); put(dex, DexOff.vaultPda, key("dex-vault")); u64(dex, DexOff.nextMarketId, 3n);
  add(key("dex"), core, "percolator", dex);
  add(key("BTC"), core, "percolator", marketBytes({ marketId: 1n, mark: BTC_MARK }));
  add(key("ETH"), core, "percolator", marketBytes({ marketId: 2n, mark: ETH_MARK }));
  const eth = { market: key("ETH"), marketId: 2n, rawBasis: U, mm: 150n * U, im: 300n * U }, btc = { market: key("BTC"), marketId: 1n, rawBasis: U / 100n, mm: 30n * U, im: 60n * U };
  add(key("holder-portfolio"), core, "percolator", portfolioBytes({ owner: key("holder"), capital: 1_000n * U, legs: [{ ...eth, side: 1, entryK: ETH_ENTRY_K }, { ...btc, side: 2 }] }));
  add(key("idle-portfolio"), core, "percolator", portfolioBytes({ owner: key("idle"), capital: 50n * U }));
  add(key("maker-portfolio"), core, "percolator", portfolioBytes({ owner: key("maker"), matcherCtx: key("maker-ctx"), capital: 100_000n * U, legs: [{ ...eth, side: 2 }, { ...btc, side: 1 }] }));
  const ctx = Buffer.alloc(PROPAMM_CTX_SIZE);
  ctx.writeUInt32LE(MAGIC.MRET, 0); put(ctx, 144, key("maker")); u64(ctx, 192, 1_000n * U); ctx[201] = 2; u64(ctx, 208, 1n); u64(ctx, 216, 2n); // no spread, no impact
  add(key("maker-ctx"), ammProg, "propAmm", ctx);
  return {
    label: "rewrite", slot: Number(SLOT), programs: Object.fromEntries(programNames.map((n) => [n, key(n).toBase58()])), dex: key("dex").toBase58(), usdcMint: key("usdc").toBase58(),
    markets: {}, ammCtx: key("maker-ctx").toBase58(), ammLpPortfolio: key("maker-portfolio").toBase58(), feeds: {}, dexVaultToken: { address: key("dex-vault").toBase58(), amount: "0" }, accounts,
  };
}
