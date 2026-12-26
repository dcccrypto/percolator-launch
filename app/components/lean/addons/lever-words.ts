/**
 * Why the leverage slider stops where it does, in a few words, beside the number. Read off the long sentence of seat/leverage.ts, so that the two can never say different things; the long
 * sentence stays one press away. A sentence not known here gives no short form, and the long one is then shown as it is.
 */
const SHORT: [RegExp, (m: RegExpExecArray) => string][] = [
  [/^New positions open in about (.+)\.$/, (m) => `opens in about ${m[1]}`],
  [/^This side of the market is full/, () => "this side is full"],
  [/can only take about (\$[\d,]+) more/, (m) => `pool has room for ${m[1]}`],
  [/already uses all the leverage/, () => "add money for more"],
  [/too little money/, () => "add money for more"],
  [/large for the pool/, () => "large for this pool"],
  [/is the most this market allows|is this market's maximum/, () => "this market's limit"],
  [/recovers from losses/, () => "market recovering from losses"],
  [/rises 1x at a time/, () => "rising 1x at a time"],
  [/needs about \$[\d,]+ of liquidity/, () => "needs more liquidity"],
  [/depends on the market's liquidity/, () => "thin liquidity right now"],
];

export function shortWhy(long: string): string | null {
  for (const [re, say] of SHORT) { const m = re.exec(long); if (m) return say(m); }
  return null;
}
