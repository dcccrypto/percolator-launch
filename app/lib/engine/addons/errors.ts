/**
 * Companion program error bands (specs/README.md): launcher 900-919, beta-gate 920-939 (+ 141-153 app copy), stake-buffer 940-959,
 * feed-relay 960-979, nft-custody 980-999, earn-tranche 1000-1019, risk-controller 1020-1039. Names come from the vendored clients' tables.
 */
import { LERR } from "./vendor/launcher";
import { TERR } from "./vendor/tranche";
import { CERR } from "./vendor/custody";
import { RERR as RELAY_ERR } from "./vendor/feedrelay";
import { RERR as RISK_ERR } from "./vendor/risk";

const invert = (prefix: string, t: Record<string, number>): [number, string][] => Object.entries(t).map(([k, v]) => [v, `${prefix}.${k}`]);
const TABLE = new Map<number, string>([
  ...invert("launcher", LERR as unknown as Record<string, number>).reverse(), // 913 is both badAdapter and badRelay: the first name wins
  ...invert("relay", RELAY_ERR as unknown as Record<string, number>),
  ...invert("custody", CERR as unknown as Record<string, number>),
  ...invert("tranche", TERR as unknown as Record<string, number>),
  ...invert("risk", RISK_ERR as unknown as Record<string, number>),
]);
export const ADDON_ERROR_MIN = 900, ADDON_ERROR_MAX = 1039;
export const isAddonErrorCode = (c: number | null): c is number => c !== null && c >= ADDON_ERROR_MIN && c <= ADDON_ERROR_MAX;
/** "tranche.impaired (1006)" for a companion code, null for anything else */
export function addonErrorName(code: number): string | null {
  const n = TABLE.get(code);
  return n ? `${n} (${code})` : isAddonErrorCode(code) ? `companion error ${code}` : null;
}
