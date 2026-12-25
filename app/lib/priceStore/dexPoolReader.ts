/**
 * dexPoolReader.ts — reads a mainnet DEX pool's spot price for the local
 * dev price-WS server (scripts/local-price-ws-server.ts).
 *
 * This is a deliberate, cited PORT of
 * `~/percolator-oracle-keeper/src/cross-cluster/price-reader.ts`'s
 * `readPoolPriceE6` — function-for-function identical dispatch logic,
 * copied rather than imported because percolator-oracle-keeper is a
 * separate repo/package with no workspace link into percolator-launch.
 * Both call sites (the real cross-cluster keeper, and this local dev
 * server) delegate the actual price math to the SAME `@percolatorct/sdk`
 * primitives (`detectDexType` / `parseDexPool` / `computeDexSpotPriceE6` /
 * `fetchMintDecimals`) — that SDK module is the true single source of
 * truth for "how do we compute a spot price from raw pool bytes"; this
 * file and price-reader.ts are both thin, identical dispatch wrappers
 * around it, not two independent implementations.
 *
 * Node-only (uses @solana/web3.js `Connection` for direct RPC reads) — not
 * imported by any Next.js route or client component, only by the
 * standalone `scripts/local-price-ws-server.ts` entrypoint.
 */
import { Connection, PublicKey } from "@solana/web3.js";
import {
  detectDexType,
  parseDexPool,
  computeDexSpotPriceE6,
  fetchMintDecimals,
  WSOL_MINT,
  type DexType,
} from "@percolatorct/sdk";

/** Per-pool cached mint decimals (keyed by pool address string) — Meteora DLMM + PumpSwap. */
export type DecimalsCache = Map<string, { base: number; quote: number }>;

export interface PoolReadEntry {
  poolAddress: string;
  dexType: DexType;
  /** a name for the log; the token's mint when the price of that token is wanted, whichever side of the pool it is */
  label: string;
}

export interface PriceReadResult {
  priceE6: bigint;
  source: string;
  skipped?: boolean;
  skipReason?: string;
  /** the same price in USD for one whole token, not cut to millionths: also there when `priceE6` is too coarse to say it (0) */
  usd?: number;
}

const MAX_RETRIES = 4;

/**
 * Mainnet USD-stable mints. Same list as the keeper's price-reader.ts: a price
 * is USD only when the pool's QUOTE side is one of these, or WSOL where the
 * branch converts it with solPriceE6.
 */
const USD_STABLE_MINTS: ReadonlySet<string> = new Set([
  "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v", // USDC
  "Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB", // USDT
]);

/**
 * A pool gives the price in its other token and only WSOL is
 * converted to USD. Any other non-stable quote (COLLECT/CARDS, Murphy/DOGE)
 * would be shown as USD in quote-token units (keeper: quoteIsNotUsdOrWsol).
 */
export function quoteIsNotUsdOrWsol(quoteMint: PublicKey): boolean {
  return !quoteMint.equals(WSOL_MINT) && !USD_STABLE_MINTS.has(quoteMint.toBase58());
}

function notUsdSkip(dex: string, quoteMint: PublicKey, source: string): PriceReadResult {
  return {
    priceE6: 0n,
    source,
    skipped: true,
    skipReason: `${dex}: quote mint ${quoteMint.toBase58()} is not WSOL or a USD stable, so this pool's price is not USD`,
  };
}

/** PumpSwap `virtual_quote_reserves` (signed, not in the vault): the pool prices against the vault plus this. Pools that were never extended have none (keeper: decodePumpSwap) */
function virtualQuote(d: Uint8Array): bigint {
  if (d.length < 261) return 0n;
  const v = new DataView(d.buffer, d.byteOffset, d.byteLength);
  return v.getBigUint64(245, true) | (v.getBigInt64(253, true) << 64n);
}
const u128At = (d: Uint8Array, at: number): bigint => { const v = new DataView(d.buffer, d.byteOffset, d.byteLength); return v.getBigUint64(at, true) | (v.getBigUint64(at + 8, true) << 64n); };

/**
 * Raydium CLMM. The two tokens lie in the order of their addresses, so the one that is wanted can be either, and what it is priced in is the other. A pool that is closed for swaps, or has
 * nothing at its price, has none: anybody can move it for nothing (keeper: decodeClmm, poolSpot).
 */
function clmmPrice(d: Uint8Array, entry: PoolReadEntry, source: string, solPriceE6: bigint | undefined): PriceReadResult {
  const { baseMint: a, quoteMint: b } = parseDexPool("raydium-clmm", new PublicKey(entry.poolAddress), d), turned = entry.label === b.toBase58(), quote = turned ? a : b;
  const skip = (skipReason: string): PriceReadResult => ({ priceE6: 0n, source, skipped: true, skipReason: `Raydium CLMM: ${skipReason}` });
  if (quoteIsNotUsdOrWsol(quote)) return notUsdSkip("Raydium CLMM", quote, source);
  const root = u128At(d, 253); if (root === 0n) return skip("sqrtPriceX64=0 (pool not initialised or live)");
  if (u128At(d, 237) === 0n) return skip("no liquidity at its price");
  if (d.length > 389 && d[389]! & 16) return skip("swaps are disabled");
  const sol = quote.equals(WSOL_MINT); if (sol && solPriceE6 === undefined) return skip("pool is WSOL-quoted but no SOL/USD price was available");
  const bPerA = (Number(root) / 2 ** 64) ** 2 * 10 ** (d[233]! - d[234]!), usd = (turned ? 1 / bPerA : bPerA) * (sol ? Number(solPriceE6) / 1e6 : 1);
  const priceE6 = !sol && !turned ? computeDexSpotPriceE6("raydium-clmm", d) : BigInt(Math.floor(usd * 1e6));
  return { priceE6, source, usd, ...(priceE6 === 0n ? { skipped: true, skipReason: "Raydium CLMM: less than a millionth of a dollar" } : {}) };
}

function is429(err: unknown): boolean {
  const msg = (err instanceof Error ? err.message : String(err)).toLowerCase();
  return msg.includes("429") || msg.includes("too many requests");
}

export async function withRpcBackoff<T>(fn: () => Promise<T>): Promise<T> {
  let delayMs = 500;
  for (let attempt = 0; attempt < MAX_RETRIES; attempt++) {
    try {
      return await fn();
    } catch (err) {
      if (is429(err) && attempt < MAX_RETRIES - 1) {
        const jitter = Math.floor(Math.random() * 0.2 * delayMs);
        const wait = delayMs + jitter;
        console.warn(`[dexPoolReader] RPC 429 — backoff ${wait}ms (attempt ${attempt + 1}/${MAX_RETRIES})`);
        await new Promise((r) => setTimeout(r, wait));
        delayMs = Math.min(delayMs * 2, 8_000);
      } else {
        throw err;
      }
    }
  }
  throw new Error("unreachable");
}

/** Minimal account shape the price math needs (a web3.js AccountInfo satisfies it). */
export interface AccountData {
  data: Buffer | Uint8Array;
  owner: PublicKey;
}

/** Supplies an account's bytes (null = not found). Lets the same price code run over a
 *  single-account RPC read (readPoolPriceE6) or over prefetched getMultipleAccountsInfo results. */
export type AccountReader = (pk: PublicKey) => Promise<AccountData | null>;

/**
 * Read the spot price (in e6) from a mainnet DEX pool. Identical behaviour
 * to `percolator-oracle-keeper`'s `readPoolPriceE6` — see file header.
 *
 * `solPriceE6` (current SOL/USD price, e6) is REQUIRED to produce a USD
 * price for PumpSwap pools quoted in native WSOL (the vast majority of
 * pump.fun pools) — callers should resolve it from a SOL/USD reference
 * market (e.g. the SOL raydium-clmm entry) before calling this for a
 * pumpswap entry. A WSOL-quoted pool with no `solPriceE6` supplied is
 * skipped (not thrown). Ignored for pools quoted in a USD stable.
 */
export async function readPoolPriceE6(
  mainnetConn: Connection,
  entry: PoolReadEntry,
  decimalsCache: DecimalsCache,
  solPriceE6?: bigint,
): Promise<PriceReadResult> {
  return priceFromAccounts(
    mainnetConn,
    entry,
    decimalsCache,
    solPriceE6,
    (pk) => withRpcBackoff(() => mainnetConn.getAccountInfo(pk, "confirmed")),
  );
}

/**
 * The price dispatch behind readPoolPriceE6, with the account reads injected. The batched reader
 * (dexPoolBatchReader.ts) feeds it accounts prefetched with getMultipleAccountsInfo, so there is
 * exactly one copy of the pricing logic. `mainnetConn` is only used for the one-time mint-decimals
 * fetch (cached in `decimalsCache`).
 */
export async function priceFromAccounts(
  mainnetConn: Connection,
  entry: PoolReadEntry,
  decimalsCache: DecimalsCache,
  solPriceE6: bigint | undefined,
  readAccount: AccountReader,
): Promise<PriceReadResult> {
  const poolPk = new PublicKey(entry.poolAddress);
  const shortPool = entry.poolAddress.slice(0, 8) + "…";
  const source = `${entry.dexType}:${shortPool}`;

  const poolInfo = await readAccount(poolPk);
  if (!poolInfo) {
    return { priceE6: 0n, source, skipped: true, skipReason: "pool account not found on mainnet" };
  }
  if (poolInfo.data.length === 0) {
    return { priceE6: 0n, source, skipped: true, skipReason: "pool account has empty data" };
  }
  const data = new Uint8Array(poolInfo.data);

  const detectedDex = detectDexType(poolInfo.owner);
  if (detectedDex !== entry.dexType) {
    return {
      priceE6: 0n,
      source,
      skipped: true,
      skipReason: `pool owner ${poolInfo.owner.toBase58()} does not match dexType=${entry.dexType} (detected: ${detectedDex ?? "unknown"})`,
    };
  }

  if (entry.dexType === "raydium-clmm") {
    return clmmPrice(data, entry, source, solPriceE6);
  }

  if (entry.dexType === "meteora-dlmm") {
    // Parsed unconditionally (pure byte parsing, no RPC): the quote mint is what
    // decides whether this pool prices in USD or in SOL.
    const poolParsed = parseDexPool("meteora-dlmm", poolPk, data);
    if (quoteIsNotUsdOrWsol(poolParsed.quoteMint)) return notUsdSkip("Meteora DLMM", poolParsed.quoteMint, source);
    if (!decimalsCache.has(entry.poolAddress)) {
      const [baseDecimals, quoteDecimals] = await Promise.all([
        withRpcBackoff(() => fetchMintDecimals(mainnetConn, poolParsed.baseMint)),
        withRpcBackoff(() => fetchMintDecimals(mainnetConn, poolParsed.quoteMint)),
      ]);
      decimalsCache.set(entry.poolAddress, { base: baseDecimals, quote: quoteDecimals });
      console.log(
        `[dexPoolReader] Meteora ${shortPool} decimals cached: base=${baseDecimals} quote=${quoteDecimals}`,
      );
    }
    const dec = decimalsCache.get(entry.poolAddress)!;

    // A WSOL-quoted Meteora pool prices in SOL, not USD. computeDexSpotPriceE6
    // applies the WSOL->USD conversion for `pumpswap` ONLY, so without this the
    // DISPLAY price for such a market is low by the whole SOL/USD rate (~80x) —
    // the same bug fixed on the on-chain side in percolator-oracle-keeper's
    // price-reader (2026-07-29, market 5sDvEs2…: $0.000011 vs a real $0.000943).
    //
    // Precision: converting from the e6 SOL price is 5-17% off for cheap tokens,
    // whose SOL price is a 1-2 digit integer in e6. Meteora's price scales as
    // 10^(baseDecimals - quoteDecimals), so asking for 6 EXTRA base decimals
    // returns the same price at e12 and the conversion is exact. `base` is
    // inflated rather than `quote` deflated so the argument can never go
    // negative for a low-decimal quote mint.
    if (poolParsed.quoteMint.equals(WSOL_MINT)) {
      if (solPriceE6 === undefined) {
        return {
          priceE6: 0n,
          source,
          skipped: true,
          skipReason: "Meteora DLMM: pool is WSOL-quoted but no SOL/USD price was available",
        };
      }
      const nativeE12 = computeDexSpotPriceE6("meteora-dlmm", data, undefined, {
        base: dec.base + 6,
        quote: dec.quote,
      });
      if (nativeE12 <= 0n) {
        return { priceE6: 0n, source, skipped: true, skipReason: "Meteora DLMM: binStep=0 (pool not initialised or live)" };
      }
      return { priceE6: (nativeE12 * solPriceE6) / 1_000_000_000_000n, source };
    }

    const priceE6 = computeDexSpotPriceE6("meteora-dlmm", data, undefined, dec);
    if (priceE6 === 0n) {
      return { priceE6: 0n, source, skipped: true, skipReason: "Meteora DLMM: binStep=0 (pool not initialised or live)" };
    }
    return { priceE6, source };
  }

  if (entry.dexType === "pumpswap") {
    const poolParsed = parseDexPool("pumpswap", poolPk, data);
    if (quoteIsNotUsdOrWsol(poolParsed.quoteMint)) return notUsdSkip("PumpSwap", poolParsed.quoteMint, source);
    if (!poolParsed.baseVault || !poolParsed.quoteVault) {
      return { priceE6: 0n, source, skipped: true, skipReason: "PumpSwap: vault addresses missing from pool data" };
    }
    const [baseVaultInfo, quoteVaultInfo] = await Promise.all([
      readAccount(poolParsed.baseVault!),
      readAccount(poolParsed.quoteVault!),
    ]);
    if (!baseVaultInfo || !quoteVaultInfo) {
      return { priceE6: 0n, source, skipped: true, skipReason: "PumpSwap: vault account(s) not found on mainnet" };
    }
    const baseVaultData = new Uint8Array(baseVaultInfo.data);
    const quoteVaultData = new Uint8Array(quoteVaultInfo.data);
    const MIN_VAULT_LEN = 72;
    if (baseVaultData.length < MIN_VAULT_LEN || quoteVaultData.length < MIN_VAULT_LEN) {
      return {
        priceE6: 0n,
        source,
        skipped: true,
        skipReason: `PumpSwap: vault data too short (base=${baseVaultData.length}, quote=${quoteVaultData.length})`,
      };
    }
    const baseDv = new DataView(baseVaultData.buffer, baseVaultData.byteOffset, baseVaultData.byteLength);
    const baseAmount = BigInt(baseDv.getUint32(64, true)) | (BigInt(baseDv.getUint32(68, true)) << 32n);
    if (baseAmount === 0n) {
      return { priceE6: 0n, source, skipped: true, skipReason: "PumpSwap: base vault amount=0 (pool not seeded / not live)" };
    }
    // the SDK divides what lies in the vaults: it is given the reserve that the pool itself prices with
    const quoteAmount = new DataView(quoteVaultData.buffer).getBigUint64(64, true) + virtualQuote(data);
    if (quoteAmount <= 0n || quoteAmount >= 1n << 64n) {
      return { priceE6: 0n, source, skipped: true, skipReason: "PumpSwap: no quote reserve (pool not seeded / not live)" };
    }
    new DataView(quoteVaultData.buffer).setBigUint64(64, quoteAmount, true);

    // Cache mint decimals after the first successful read (same pattern as
    // Meteora above) — pump.fun base tokens are almost always 6dp and WSOL is
    // 9dp, but decimals are fetched from the real mints rather than assumed.
    if (!decimalsCache.has(entry.poolAddress)) {
      const [baseDecimals, quoteDecimals] = await Promise.all([
        withRpcBackoff(() => fetchMintDecimals(mainnetConn, poolParsed.baseMint)),
        withRpcBackoff(() => fetchMintDecimals(mainnetConn, poolParsed.quoteMint)),
      ]);
      decimalsCache.set(entry.poolAddress, { base: baseDecimals, quote: quoteDecimals });
      console.log(
        `[dexPoolReader] PumpSwap ${shortPool} decimals cached: base=${baseDecimals} quote=${quoteDecimals}`,
      );
    }
    const dec = decimalsCache.get(entry.poolAddress)!;

    const isWsolQuoted = poolParsed.quoteMint.equals(WSOL_MINT);
    if (isWsolQuoted && solPriceE6 === undefined) {
      return {
        priceE6: 0n,
        source,
        skipped: true,
        skipReason: "PumpSwap: pool is WSOL-quoted but no SOL/USD price was available this cycle",
      };
    }

    // Precision: the SDK floors quote-per-base to whole micro-units BEFORE the
    // SOL/USD multiply, so a token at 1.8e-6 SOL read as exactly 1 x SOL/USD
    // (-45%) and one under 1e-6 SOL read 0. Same fix as the Meteora branch
    // above (and percolator-oracle-keeper #114): ask for 6 EXTRA base decimals
    // so the price comes back at e12, then divide once at the end. Capped so
    // base never exceeds the SDK's 24-decimal limit (it would throw).
    const extra = Math.max(0, Math.min(6, 24 - dec.base));
    let priceE6: bigint;
    try {
      priceE6 =
        computeDexSpotPriceE6(
          "pumpswap",
          data,
          { base: baseVaultData, quote: quoteVaultData },
          { base: dec.base + extra, quote: dec.quote },
          solPriceE6,
        ) /
        10n ** BigInt(extra);
    } catch (err) {
      return { priceE6: 0n, source, skipped: true, skipReason: `PumpSwap: ${err instanceof Error ? err.message : String(err)}` };
    }
    const usd = (Number(quoteAmount) / 10 ** dec.quote / (Number(baseAmount) / 10 ** dec.base)) * (isWsolQuoted ? Number(solPriceE6) / 1e6 : 1);
    if (priceE6 === 0n) {
      return { priceE6: 0n, source, usd, skipped: true, skipReason: "PumpSwap: computed price=0n" };
    }
    return { priceE6, source, usd };
  }

  return { priceE6: 0n, source, skipped: true, skipReason: `unsupported dexType: ${String(entry.dexType)}` };
}
