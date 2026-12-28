/**
 * Made-up markets by the thousand, for /dev-preview/markets and the tests of the list: what a list of 6, 200 or 2,400 markets looks and feels like before there are that many.
 * Not in the product: nothing but those two imports it. The same seed gives the same markets.
 */
import { PublicKey } from "@solana/web3.js";
import type { MarketItem } from "@/lib/engine/addons/views/read";
import type { LimitsInput } from "@/lib/engine/addons/views/limits";
import type { OwnDay } from "@/lib/engine/index/day";

const U = 1_000_000n, Z = PublicKey.default;
const cfg: LimitsInput["cfg"] = {
  bump: 255, venueMode: 0, attMaxTier: 1, version: 1, percolator: Z, dex: Z, market: Z, lpPortfolio: Z, riskAuth: Z, lpAuth: Z, riskKey: Z, marketId: 0n, lambdaBps: 10_000n, kinkBps: 5_000n,
  utilMaxBps: 200n, spreadBps: 20n, lLaunch: 200n, lTier: 2000n, thr: [5_000_000_000n, 20_000_000_000n, 100_000_000_000n], lev: [500n, 1000n, 2000n], epochSlots: 12n, minAgeSlots: 0n,
  t0Slot: 100n, ceilX100: 200n, ceilSlot: 100n, bufferSeen: 0n, badDebtSlot: 0n, repLCap: 0n, repNMult: 0n, repDepth: 0n, repSlot: 0n, reportTtl: 216_000n, nFloorAtoms: 200_000_000n, rcLong: 0n, rcShort: 0n, lastTarget: 500n, padBps: 2000n,
};
const address = (n: number): PublicKey => { const b = new Uint8Array(32); new DataView(b.buffer).setUint32(0, n + 1); b[31] = 7; return new PublicKey(b); };
const HEAD = ["WIF", "BONK", "POP", "MEW", "PEN", "FART", "GIGA", "MOO", "DOG", "CAT", "PEPE", "CHAD", "NEET", "TROLL", "GOAT", "PONK"], TAIL = ["", "AI", "INU", "COIN", "CAT", "X", "WOJAK", "LORD", "OZZ"];
export const NOW_SLOT = 400_000_000n;

export interface Fake { items: MarketItem[]; names: Map<string, string>; day: Record<string, OwnDay>; volume: Record<string, number> }
/** `n` markets. Among the first: a name of 32 letters, as long as a token's can be, with a short position held in it, two markets on one token, one without a price, one launched a few minutes ago */
export function fakeMarkets(n: number, seed = 7): Fake {
  let s = seed;
  const rnd = () => ((s = (Math.imul(s, 48_271) >>> 0) % 2_147_483_647) / 2_147_483_647);
  const items: MarketItem[] = [], names = new Map<string, string>(), day: Record<string, OwnDay> = {}, volume: Record<string, number> = {};
  for (let i = 0; i < n; i++) {
    const at = address(i), k = at.toBase58(), mark = BigInt(Math.max(3, Math.round(10 ** (1 + rnd() * 7.5)))), money = BigInt(Math.round(10 ** (2.7 + rnd() * 2.6))) * U;
    // contracts held a side: none, some, or all the pool gives
    const full = (money * U) / mark, held = () => (rnd() < 0.08 ? full * 2n : (full * BigInt(Math.floor(rnd() * 60))) / 100n);
    const oiLong = held(), oiShort = held(), noPrice = i === 3, fresh = i === 4, mint = address(1_000_000 + (i === 2 ? 1 : i)).toBase58();
    const name = i === 0 ? "SupercalifragilisticWifHatInuMoo" : i === 1 || i === 2 ? "TWIN" : `${HEAD[Math.floor(rnd() * HEAD.length)]}${TAIL[Math.floor(rnd() * TAIL.length)]}${i > 140 ? i % 97 : ""}`;
    const limitsInput: LimitsInput = { cfg, lpEquity: money, lpSigned: 0n, nowSlot: NOW_SLOT, market: { markPrice: mark, imBps: 500n, mmBps: 250n, minMm: 1_000n, tradeFeeBps: 10n, liqFeeBps: 50n, fundingCfg: (3_600n << 48n) | (5n << 32n), status: 0, oiLong, oiShort, rawBasisLong: oiLong, rawBasisShort: oiShort } };
    names.set(k, name);
    items.push({
      address: at, label: name, mint, markPrice: mark, limitsInput, limits: null, riskCfg: address(2_000_000 + i), position: null, creator: address(3_000_000 + (i % 40)), relayCfg: null, status: 0, nowSlot: NOW_SLOT, ...(i === 0 ? { position: { side: "short", notional: 25_000_000n } } : {}),
      launchSlot: NOW_SLOT - BigInt(fresh ? 7_500 : Math.floor(rnd() * 30_000_000) + 5_000), margins: { imBps: rnd() < 0.3 ? 2000n : 5000n, mmBps: 500n, tradeFeeBps: 10n },
      funding: rnd() < 0.7 ? { kind: "relay", rateE6: BigInt(Math.floor(rnd() * 200) - 90) } : { kind: "none", rule: "" }, ...(noPrice ? { priceCheck: "old" } : {}), ...(i % 23 === 5 ? { flags: ["mint_authority"] } : {}),
    } as unknown as MarketItem);
    volume[k] = Math.round(10 ** (1 + rnd() * 6));
    if (noPrice || fresh || i % 11 === 6) continue;
    const move = Math.sinh((rnd() - 0.5) * 6) * 2.2, open = Number(mark) / (1 + move / 100), wide = 1 + rnd() * 0.04;
    day[k] = { change24h: Math.round(move * 100) / 100, since: null, hours: 24, line: [], open, low: Math.min(open, Number(mark)) / wide, high: Math.max(open, Number(mark)) * wide };
  }
  return { items, names, day, volume };
}
