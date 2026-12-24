/** Fixed-point helpers for quote atoms and POS_SCALE sizes (no floating point on the money path). */
export function parseUnits(text: string, decimals: number): bigint | null {
  const t = text.trim();
  if (!/^\d*\.?\d*$/.test(t) || t === "" || t === ".") return null;
  const [w, f = ""] = t.split(".");
  if (f.length > decimals) return null;
  return BigInt(w || "0") * 10n ** BigInt(decimals) + BigInt(f.padEnd(decimals, "0") || "0");
}
export function formatUnits(v: bigint, decimals: number, maxFraction = 2): string {
  const neg = v < 0n, a = neg ? -v : v, base = 10n ** BigInt(decimals);
  const frac = (a % base).toString().padStart(decimals, "0").slice(0, maxFraction).replace(/0+$/, "");
  return `${neg ? "-" : ""}${(a / base).toString()}${frac ? `.${frac}` : ""}`;
}
