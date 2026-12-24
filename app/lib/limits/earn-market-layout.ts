/**
 * Is the Earn vault's market an account the deployed wrapper can still write?
 *
 * VERSION 19 has three market lengths (lib/v22/sdk/layout.ts): variant B (4,059 B cap-1, the pre-migrate devnet
 * markets), variant C (4,043 B, never on chain) and variant D (4,107 B, wrapper 30081c90 and later, the SDK default).
 * Variant B / C still DECODE in the app, but every wrapper since 30081c90 refuses them in
 * `validate_market_dynamic_len` (InvalidAccountData) until tag 126 migrates the account. So Earn 75 / 77 and the
 * tag-5 valuation crank on such a market can never land (devnet smoke 2026-12-10: G2wipz3k / 2298qSZP).
 *
 * Pure. `null` = not decided (no bytes, not a wrapper market, unknown length): nothing is claimed.
 */
import { ACCOUNT_KIND, LAYOUTS_BY_VERSION, WRAPPER_ACCOUNT_MAGIC, knownVersionedMarketLength, marketRowFits, readWrapperHeader } from "@/lib/v22/sdk/layout";

export type EarnMarketLayout = "current" | "retired";

export function earnMarketLayout(data: Uint8Array | null | undefined): EarnMarketLayout | null {
  if (!data || data.length < 16) return null;
  try {
    const { magic, version, kind } = readWrapperHeader(data, "earnMarketLayout");
    if (magic !== WRAPPER_ACCOUNT_MAGIC || kind !== ACCOUNT_KIND.Market) return null;
    const def = LAYOUTS_BY_VERSION.get(version);
    if (!def) return null;
    if (marketRowFits(def, data.length)) return "current";
    return knownVersionedMarketLength(version, data.length) ? "retired" : null;
  } catch {
    return null;
  }
}
