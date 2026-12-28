/**
 * How a number is written, in one place: its digits, its sign and its unit. Every page takes them from here, so one number looks the same everywhere.
 *   price    five digits that count: 795.78, 1.3904, 0.1162; from four zeros after the point they are counted: 0.0₄5835. No unit: it is a price in USDC everywhere
 *   money    $1,234.56, always cents; `short` for lists: $776.7K, $8.1M
 *   percent  two digits after the point
 * Unknown is a dash, never a zero. Nothing is ever shown as "-0.00".
 */
export const NONE = "–";
type Num = number | bigint | null | undefined;
const ok = (v: number | null | undefined): v is number => v !== null && v !== undefined && Number.isFinite(v);
// the formatter is made once for each count of places: making one for every figure was most of what a page of many rows cost to draw
const GROUPS: Intl.NumberFormat[] = [];
const group = (v: number, dp: number): string => (GROUPS[dp] ??= new Intl.NumberFormat("en-US", { minimumFractionDigits: dp, maximumFractionDigits: dp })).format(v);
const sign = (neg: boolean, plus: boolean): string => (neg ? "-" : plus ? "+" : "");
const SUB = "₀₁₂₃₄₅₆₇₈₉";
const small = (n: number): string => String(n).split("").map((d) => SUB[Number(d)]).join("");

/** a number with a size it is safe to abbreviate at: 776.7K, 8.1M, 2.4B */
const compact = (v: number): string => {
  for (const [n, u] of [[1e9, "B"], [1e6, "M"], [1e3, "K"]] as const) if (v >= n * 0.99995) return `${group(v / n, 1).replace(/\.0$/, "")}${u}`;
  return group(v, 2);
};

/** a price in USDC as a number. `unit` puts the $ before it, for a sentence */
export function priceText(v: number | null | undefined, o: { unit?: boolean } = {}): string {
  if (!ok(v) || v <= 0) return NONE;
  const u = o.unit ? "$" : "";
  if (v >= 0.99995) return `${u}${group(v, v >= 99.9995 ? 2 : v >= 9.99995 ? 3 : 4)}`;
  // four digits that count, and as many places as that takes
  const e = Math.floor(Math.log10(Number(v.toPrecision(4)))), zeros = -e - 1;
  const digits = v.toFixed(Math.min(20, zeros + 4));
  return zeros < 4 ? `${u}${digits}` : `${u}0.0${small(zeros)}${digits.slice(2 + zeros)}`;
}
/** the same price without the counted zeros: for a screen reader and for copying */
export const pricePlain = (v: number | null | undefined): string => (!ok(v) || v <= 0 ? "not known" : v >= 1 ? priceText(v) : v.toFixed(Math.min(20, 3 - Math.floor(Math.log10(v)))));

export interface MoneyStyle { /** a gain has its plus */ signed?: boolean; /** for lists: from $1,000 with K, M, B */ short?: boolean; /** whole dollars: a pool, a volume */ whole?: boolean }
/** money: atoms of USDC (bigint, 6 places) or dollars (number). Under a cent a signed figure is zero, any other says so */
export function moneyText(v: Num, o: MoneyStyle = {}): string {
  const d = typeof v === "bigint" ? Number(v) / 1e6 : v;
  if (!ok(d)) return NONE;
  const a = Math.abs(d), cent = typeof v === "bigint" ? 0.01 : 0.005;
  if (a < cent) return o.whole ? "$0" : a === 0 || o.signed ? "$0.00" : "<$0.01";
  const body = o.short && a >= 999.995 ? compact(a) : typeof v === "bigint" ? atomsText(v < 0n ? -v : v, o.whole ? 0 : 2) : group(a, o.whole ? 0 : 2);
  return `${/[1-9]/.test(body) ? sign(d < 0, !!o.signed) : ""}$${body}`;
}
/** money cut, not rounded: a balance never reads as more than it is */
const atomsText = (v: bigint, dp: 0 | 2): string => { const whole = (v / 1_000_000n).toLocaleString("en-US"); return dp ? `${whole}.${String((v / 10_000n) % 100n).padStart(2, "0")}` : whole; };

/** per cent, from per cent: 5.81 is 5.81% */
export function percentText(v: number | null | undefined, o: { signed?: boolean; dp?: number } = {}): string {
  if (!ok(v)) return NONE;
  const dp = o.dp ?? (Math.abs(v) >= 1000 ? 0 : 2), body = group(Math.abs(v), dp), zero = !/[1-9]/.test(body);
  return `${zero ? "" : sign(v < 0, !!o.signed)}${body}%`;
}
/** leverage: 1.4×, 2× */
export const leverText = (v: number | null | undefined): string => (!ok(v) ? NONE : `${group(v, 1).replace(/\.0$/, "")}×`);
/** a number of tokens: as many places as its size needs, at most four digits that count under one */
export function amountText(v: number | null | undefined, o: { short?: boolean } = {}): string {
  if (!ok(v)) return NONE;
  const a = Math.abs(v), s = sign(v < 0, false);
  if (a === 0) return "0";
  if (o.short && a >= 999.995) return s + compact(a);
  if (a >= 1000) return s + group(a, 0);
  if (a >= 1) return s + group(a, a >= 100 ? 1 : 2).replace(/\.?0+$/, "");
  return a < 0.0001 ? `${s}<0.0001` : s + a.toFixed(Math.min(8, 3 - Math.floor(Math.log10(a)))).replace(/0+$/, "");
}

export type FigureKind = "price" | "money" | "percent" | "change" | "lever" | "amount";
export const figureText = (kind: FigureKind, v: Num, o: MoneyStyle & { dp?: number } = {}): string => {
  if (kind === "money") return moneyText(v, o);
  const n = typeof v === "bigint" ? Number(v) / 1e6 : v;
  switch (kind) {
    case "price": return priceText(n);
    case "percent": return percentText(n, o);
    case "change": return percentText(n, { ...o, signed: true });
    case "lever": return leverText(n);
    case "amount": return amountText(n, o);
  }
};
/** gain or loss as it is written: a figure that reads as zero is neither */
export const directionOf = (kind: FigureKind, v: Num, o: MoneyStyle & { dp?: number } = {}): 1 | -1 | 0 => {
  const t = figureText(kind, v, { ...o, signed: true });
  return t.startsWith("+") ? 1 : t.startsWith("-") ? -1 : 0;
};
