/**
 * Closing on a price older than the market allows. Core refuses everything that needs a fresh price then (106), but not a trade that makes BOTH sides smaller: the pool still takes
 * back what it holds on the other side of a position, at the last price, and the market stays open. `readOldPrice` is the only place in the app that decides how much that is.
 */
import type { PublicKey } from "@solana/web3.js";
import { companions, type parseMarket, type parsePortfolio } from "@percolator/lean";
import { LIMIT_TOLERANCE_BPS } from "./quote";
import { unitsText } from "./limits";
import { formatUnits } from "../../units";

const { riskPlan: RP, riskController: RC } = companions;
const BPS = 10_000n;

export interface OldPrice {
  /** the last price, and how many slots ago it landed */
  mark: bigint; ageSlots: bigint;
  long: boolean;
  /** what the position closes for (0 = nothing left of it but dust, which Core clears at any price age), and how much of that the pool takes now */
  held: bigint; takes: bigint;
  /** the pool's spread on this close, bps: 0 for what was opened through the pool (its record), which goes at exactly the last price */
  spreadBps: bigint;
}

/** null = this market's price is not too old, the market is not open, or there is no position on it */
export function readOldPrice(m: ReturnType<typeof parseMarket>, market: PublicKey, holder: ReturnType<typeof parsePortfolio>, pool: ReturnType<typeof parsePortfolio>, slot: bigint, rc: { spreadBps: bigint; rec: Uint8Array | null | undefined }): OldPrice | null {
  if (m.status !== 0 || slot <= m.lastOracleSlot || slot - m.lastOracleSlot <= m.maxStaleness) return null;
  const legIn = (p: typeof holder) => p.legs.find((l) => l.market.equals(market) && l.sideName !== "flat" && l.rawBasis > 0n);
  const s = RP.simFrom(m, legIn(holder), legIn(pool)), side = s.t.side;
  if (side === 0) return null;
  const long = side === 1, other = long ? 2 : 1, held = RP.simCap(s, "t", side), has = RP.simCap(s, "lp", other); // 0 on the same side
  // Core also refuses a trade that would leave either side less than one unit after auto-deleveraging: then a little less goes
  let takes = held < has ? held : has;
  for (let i = 0; takes > 0n && RP.m1({ ...s, t: { ...s.t }, lp: { ...s.lp } }, long ? "t" : "lp", long ? "lp" : "t", takes) !== null; i++) takes = i < 8 ? takes - 1n : 0n;
  // the pool's own rule for "exactly at the mark" (RiskController quoteExit): the record covers the whole position, or what goes
  let rec: ReturnType<typeof RC.parseTakerRec> | null = null;
  if (rc.rec?.length === RC.REC_SIZE) { try { rec = RC.parseTakerRec(Buffer.from(rc.rec)); } catch { /* not a record */ } }
  const covered = !!rec && rec.isLong === long && (rec.mag >= s.t.raw || (rec.version === 2 && RP.simCapRed(long ? s.oiL : s.oiS, long ? s.rawL : s.rawS, s.t.raw, takes) <= rec.mag));
  return { mark: m.markPrice, ageSlots: slot - m.lastOracleSlot, long, held, takes, spreadBps: covered ? 0n : rc.spreadBps };
}

const against = (o: Pick<OldPrice, "mark" | "long">, bps: bigint): bigint => (o.long ? (o.mark * (BPS - bps)) / BPS : (o.mark * (BPS + bps) + BPS - 1n) / BPS);
/** what such a close fills at */
export const fillPrice = (o: OldPrice): bigint => against(o, o.spreadBps);
/** the worst price it may fill at, sent with it: a new price that lands first and is worse than this refuses it (1027) */
export const worstPrice = (o: OldPrice): bigint => against(o, o.spreadBps + LIMIT_TOLERANCE_BPS);

/** what the person agreed to: this last price, and this much of the position (all of it when `qty` is absent) */
export interface OldPriceYes { mark: bigint; qty?: bigint }
export const yesTo = (o: OldPrice): OldPriceYes => ({ mark: o.mark, ...(o.takes < o.held ? { qty: o.takes } : {}) });
export const agreedTo = (yes: OldPriceYes | undefined, o: OldPrice): boolean => !!yes && yes.mark === o.mark && (yes.qty === undefined ? o.takes === o.held : yes.qty > 0n && yes.qty <= o.takes);

export const priceText = (px: bigint): string => `$${formatUnits(px, 6, px >= 1_000_000n ? 4 : 6)}`;
/** the pool takes (a part of) the position at the last price: nothing is sent before the person has seen that price and its age. As a message: an order that asked for more than that */
export class OldPriceError extends Error {
  constructor(readonly old: OldPrice) {
    super(old.takes > 0n ? `There is no fresh price. At the last one the pool can take ${unitsText(old.takes)} of your ${unitsText(old.held)} now.` : "There is no fresh price, and the pool cannot take this at the last one. Wait for a price.");
    this.name = "OldPriceError";
  }
}
