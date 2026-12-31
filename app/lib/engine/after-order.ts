/**
 * What an opening order costs and where the position would be liquidated after it, before it is sent. Display only: the order itself is built elsewhere.
 * The liquidation price solves the program's account test for one position: equity + size x (P - mark) = maintenance margin at P. With a position in another
 * market that test also depends on the other prices, so there is no estimate then. No funding, like the liquidation price in the positions table.
 */
export interface AfterOrderInput {
  /** signed contracts held now, 6 decimals */ held: bigint; buys: boolean; qty: bigint; /** expected fill */ px: bigint; mark: bigint; feeBps: bigint; mmBps: bigint; minMm: bigint; imBps: bigint;
  /** account equity now; null without an account */ equity: bigint | null; /** positions in other markets */ others: boolean;
}
export interface AfterOrder { /** spread against the mark plus the trading fee, which the program counts on the mark */ cost: bigint; /** null: cannot be told; "none": no price does it */ liq: bigint | "none" | null }

const E6 = 1_000_000n, BPS = 10_000n;
const abs = (x: bigint) => (x < 0n ? -x : x);

export function afterOrder(i: AfterOrderInput): AfterOrder {
  const gap = i.buys ? i.px - i.mark : i.mark - i.px;
  const cost = (i.qty * gap) / E6 + (i.qty * i.mark * i.feeBps) / (E6 * BPS);
  const pos = i.held + (i.buys ? i.qty : -i.qty), size = abs(pos);
  if (i.equity === null || i.others || size === 0n) return { cost, liq: null };
  const equity = i.equity - cost, long = pos > 0n;
  // an order the account cannot carry is refused: no liquidation price for it
  const need = (size * i.mark * i.imBps) / (E6 * BPS);
  if (equity <= 0n || equity < (need > i.minMm ? need : i.minMm)) return { cost, liq: null };
  // size x mark -/+ equity over size x (1 -/+ maintenance rate); below the smallest margin of the market the fixed amount counts
  const rate = long ? BPS - i.mmBps : BPS + i.mmBps, worth = size * i.mark;
  let p = ((long ? worth - equity * E6 : worth + equity * E6) * BPS) / (size * rate);
  if ((size * p * i.mmBps) / (E6 * BPS) < i.minMm) p = (long ? worth - (equity - i.minMm) * E6 : worth + (equity - i.minMm) * E6) / size;
  // money that covers the position to the last cent leaves a crumb of rounding here, above zero or below it: under a ten thousandth of the price it is no price (the same line: `noLiq`)
  return { cost, liq: p > i.mark / 10_000n ? p : "none" };
}
