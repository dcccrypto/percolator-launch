/** Raw account bytes at the SDK's offsets (RiskCfg 472 B v7, Core portfolio 904 B and market 424 B) for tests that need the real parsers. */
import { Keypair, PublicKey } from "@solana/web3.js";
import { companions, LegOff, MktOff, PflOff, MAGIC, PORTFOLIO_SIZE, PORTFOLIO_HEADER_SIZE, LEG_SIZE, MARKET_SIZE } from "@percolator/lean";

export function rcCfgBytes(a: { percolator: PublicKey; dex: PublicKey; market: PublicKey; lpPortfolio: PublicKey; lpAuth?: PublicKey; marketId?: bigint }): Buffer {
  const b = Buffer.alloc(companions.riskController.RC_CFG_SIZE);
  b.writeUInt32LE(0x43524c50, 0); b[7] = 8; // a pool of signed orders (ORDERS_VERSION), the only kind the app lists
  a.percolator.toBuffer().copy(b, 8); a.dex.toBuffer().copy(b, 40); a.market.toBuffer().copy(b, 72); a.lpPortfolio.toBuffer().copy(b, 104);
  if (a.lpAuth) for (const o of [136, 168, 200]) a.lpAuth.toBuffer().copy(b, o);
  b.writeBigUInt64LE(a.marketId ?? 1n, 232);
  return b;
}

/** a place in a portfolio: side 0 = flat (still in use while it holds an unpaid gain) */
export interface Place { market: PublicKey; marketId: bigint; side?: number; rawBasis?: bigint; posPnl?: bigint }
export function portfolioBytes(a: { dex: PublicKey; owner: PublicKey; capital?: bigint; places?: Place[] }): Buffer {
  const b = Buffer.alloc(PORTFOLIO_SIZE);
  b.writeUInt32LE(MAGIC.PORTFOLIO, 0); a.dex.toBuffer().copy(b, PflOff.dex); a.owner.toBuffer().copy(b, PflOff.owner);
  b.writeBigUInt64LE(a.capital ?? 0n, PflOff.capital);
  (a.places ?? []).forEach((p, i) => {
    const l = PORTFOLIO_HEADER_SIZE + i * LEG_SIZE;
    b[l + LegOff.active] = 1; b[l + LegOff.side] = p.side ?? 1; b.writeBigUInt64LE(p.marketId, l + LegOff.marketId); p.market.toBuffer().copy(b, l + LegOff.market);
    b.writeBigUInt64LE(p.rawBasis ?? 5n, l + LegOff.rawBasis); b.writeBigUInt64LE(p.posPnl ?? 0n, l + LegOff.posPnl);
  });
  return b;
}

export function marketBytes(a: { marketId: bigint; status?: number; dex?: PublicKey; oracleAuth?: PublicKey }): Buffer {
  const b = Buffer.alloc(MARKET_SIZE);
  b.writeUInt32LE(MAGIC.MARKET, 0); b[MktOff.status] = a.status ?? 0; b.writeBigUInt64LE(a.marketId, MktOff.marketId);
  a.dex?.toBuffer().copy(b, MktOff.dex); a.oracleAuth?.toBuffer().copy(b, MktOff.oracleAuth);
  return b;
}

/**
 * The FeedRelay cfg of a market (on a Pyth source, so an order gets no price update in front): `oracleAuth` goes into the market's bytes, `list` answers
 * getProgramAccounts of the relay program, `proof` is what an order has to show.
 */
export function relayOf(relayProgram: PublicKey, market: PublicKey) {
  const cfg = Keypair.generate().publicKey, feed = Keypair.generate().publicKey;
  const data = Buffer.alloc(companions.feedRelay.RELAY_CFG_SIZE);
  data.writeUInt32LE(0x594c5246, 0); data[4] = companions.feedRelay.RELAY_VERSION; data[5] = companions.feedRelay.SOURCE_PYTH_V2; data[6] = 1; feed.toBuffer().copy(data, 72); market.toBuffer().copy(data, 232);
  return { oracleAuth: companions.feedRelay.deriveRelayPda(relayProgram, cfg)[0], proof: { relayCfg: cfg, feed }, list: async () => [{ pubkey: cfg, account: { data, owner: relayProgram } }] };
}
