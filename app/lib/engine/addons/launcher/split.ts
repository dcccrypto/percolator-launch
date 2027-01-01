/**
 * The one split of the trading fee, as the launcher program writes it into a market's record and pays it: protocol, loss buffer, the creator's own liquidity, and the rest to the creator.
 * What the vendored SDK does not know yet of the program that brought the liquidity's part (percolator-lean companions/client/launcher.ts at b1b6196ae): the same functions, to be taken from there
 * once the SDK has them. A record or a config of the program before it has 0 in the new fields, and everything here gives its numbers then.
 */
import { PublicKey } from "@solana/web3.js";
import { companions } from "@percolator/lean";

const { launcher: L } = companions;
const pk = (b: Buffer, at: number) => new PublicKey(b.subarray(at, at + 32)), BPS = 10_000n;

export interface Split { protocolBps: bigint; bufferBps: bigint; liquidityBps: bigint }
/** a DataView: a browser's Buffer has no BigInt reads */
const u64 = (b: Uint8Array, o: number): bigint => new DataView(b.buffer, b.byteOffset, b.byteLength).getBigUint64(o, true);
/** `kept`: the stakers' part of the fees that the Launcher holds for an ended market, in `keptAt` (at-end.ts); 0 in a record of a config from before */
export const parseRecord = (b: Buffer) => ({ ...L.parseMarketRecord(b), liquidityBps: u64(b, 208), cumLiquidity: u64(b, 216), kept: u64(b, 224), keptAt: pk(b, 232) });
export const parseCfg = (b: Buffer) => ({ ...L.parseLauncherCfg(b), riskController: pk(b, 408), liquidityBps: u64(b, 440), keepsAtEnd: b[448] === 1 });
export type LauncherCfg = ReturnType<typeof parseCfg>;

/** what is left for the creator's wallet, bps */
export const creatorBps = (s: Split): bigint => BPS - s.protocolBps - s.bufferBps - s.liquidityBps;

/** the shares a loss buffer needs before the program pays it a part of the fees: 2,000 with the launcher of the update, 20,000 before it */
export const minPoolShares = (newShares: boolean): bigint => (newShares ? 2_000n : 20_000n);
/** who gets what of `fees`. `buffer`: the loss buffer can be paid; `pool`: the creator's liquidity is there. A part that cannot be paid goes to the liquidity, without a pool to the creator (in a record without a part for the liquidity: to the protocol) */
export function feeParts(rec: Split, fees: bigint, x: { buffer: boolean; pool: boolean }): { protocol: bigint; buffer: bigint; liquidity: bigint; creator: bigint } {
  const part = (bps: bigint) => (fees * bps) / BPS, lb = rec.liquidityBps, buffer = x.buffer ? part(rec.bufferBps) : 0n;
  const protocol = part(rec.protocolBps) + (lb === 0n && !x.buffer ? part(rec.bufferBps) : 0n);
  const liquidity = lb === 0n || !x.pool ? 0n : fees - protocol - buffer - part(creatorBps(rec));
  return { protocol, buffer, liquidity, creator: fees - protocol - buffer - liquidity };
}

/** the InsuranceModule's pool account (`InsuranceModule.Rec.Pool`) */
const IM_POOL = { size: 168, magic: 0x50534e49, kind: 5, percolator: 24, dex: 56, market: 88, mint: 120, marketId: 160 } as const;
type Account = { owner: PublicKey; data: Uint8Array } | null | undefined;
/** Is this account the loss buffer of this market? The address alone does not say it: a market's key can have been used before, on another dex or for an older market, and what is paid into that one is lost */
export function isOurBufferPool(cfg: Pick<LauncherCfg, "insuranceModule" | "percolator" | "dex" | "quoteMint">, market: { key: PublicKey; data: Uint8Array }, pool: Account): boolean {
  if (!pool || !pool.owner.equals(cfg.insuranceModule) || pool.data.length !== IM_POOL.size) return false;
  const p = Buffer.from(pool.data);
  return p.readUInt32LE(0) === IM_POOL.magic && p[IM_POOL.kind] === 1 && pk(p, IM_POOL.market).equals(market.key) && u64(p, IM_POOL.marketId) === u64(market.data, 8)
    && pk(p, IM_POOL.percolator).equals(cfg.percolator) && pk(p, IM_POOL.dex).equals(cfg.dex) && pk(p, IM_POOL.mint).equals(cfg.quoteMint);
}
