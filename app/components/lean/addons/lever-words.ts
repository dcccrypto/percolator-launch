/**
 * Why the leverage slider stops where it does, in a few words, beside the number. Read off the long sentence of seat/leverage.ts, so that the two can never say different things; the long
 * sentence stays one press away. A sentence not known here gives no short form, and the long one is then shown as it is.
 */
const SHORT: [RegExp, (m: RegExpExecArray) => string][] = [
  [/^New positions open in about (.+)\.$/, (m) => `opens in about ${m[1]}`],
  [/^This side of the market is full/, () => "this side is full"],
  [/can only take about (\$[\d,]+) more/, (m) => `this side has room for ${m[1]}`],
  [/already uses all the leverage/, () => "add money for more"],
  [/too little money/, () => "add money for more"],
  [/large for the vault/, () => "large for this vault"],
  [/is the most this market allows|is this market's maximum/, () => "this market's limit"],
  [/recovers from losses/, () => "market recovering from losses"],
  [/rises 1x at a time/, () => "rises as people trade"],
  [/needs about \$[\d,]+ in this market's vault/, () => "needs a larger vault"],
  [/depends on the market's vault/, () => "small vault right now"],
];

export function shortWhy(long: string): string | null {
  for (const [re, say] of SHORT) { const m = re.exec(long); if (m) return say(m); }
  return null;
}

/** F40: a market that allows no leverage now says it in one sentence, with the true reason (seat/leverage.ts) and what would change it. `less`: with this much of the money it would be `to` */
export function noLeverage(why: string, o: { less?: string; to?: string } = {}): string {
  const first = (why.charAt(0).toLowerCase() + why.slice(1)).replace(" right now", "");
  return `No leverage here right now: ${first.replace(/\b(\d+(?:\.\d+)?)x\b/g, "$1×")}${o.less && o.to ? ` With ${o.less} of your money it is ${o.to}.` : ""}`;
}
