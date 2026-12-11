/**
 * ux-1209 (AUDIT.md F1, F4): first-run funding copy and placement.
 *
 * F1: the public devnet faucet (`requestAirdrop` on api.devnet.solana.com) now answers 410 "The RPC faucet is closed
 * on this cluster" to every request, and that raw JSON reached the Fund modal. A fresh wallet then has no SOL for fees
 * or rent and no idea what to do. The SOL step's failure is mapped here to plain language that names the one thing
 * that works (the web faucet) and what to paste into it. Raw RPC text never reaches the user.
 *
 * F4: the Fund modal opened on its own on every route, including /create mid-typing (a launch adds its own test
 * USDC, so a creator never needs it) and /faucet (which is the same thing as a page). It now opens on its own only
 * where a first trade starts.
 */
import { errorText } from "@/lib/error-text";

export const SOL_WEB_FAUCET_URL = "https://faucet.solana.com";

/** The client-side wait for the faucet ran out. The request may still land, so this is "pending", never a plain failure. */
export const FAUCET_TIMEOUT_COPY = "The faucet didn't answer in time. Check your balance in a minute, then try again.";

export type SolAirdropFailureKind = "closed" | "limited" | "pending" | "failed";

export interface SolAirdropFailureCopy {
  kind: SolAirdropFailureKind;
  message: string;
}

const WEB_FAUCET_STEP =
  "Get free devnet SOL at faucet.solana.com instead: copy your address below, paste it there, then come back. This window updates by itself when the SOL lands.";

/** Plain-language copy for a failed SOL airdrop. Never returns raw RPC / JSON text. */
export function solAirdropFailureCopy(err: unknown): SolAirdropFailureCopy {
  const raw = errorText(err);
  // The app's own server-side "sent, not confirmed yet" message is already plain: keep it word for word.
  if (/on its way but not confirmed yet/i.test(raw)) return { kind: "pending", message: raw };
  // Council r2 #7: the client's own timeout / "not confirmed in a minute" keep their specific copy (the airdrop may still land).
  if (raw.includes(FAUCET_TIMEOUT_COPY)) return { kind: "pending", message: FAUCET_TIMEOUT_COPY };
  if (/SOL airdrop not confirmed/i.test(raw)) return { kind: "pending", message: FAUCET_TIMEOUT_COPY };
  if (/\b410\b|faucet is closed|faucet has been closed/i.test(raw)) {
    return { kind: "closed", message: `Solana's built-in devnet SOL faucet is closed. ${WEB_FAUCET_STEP}` };
  }
  if (/\b429\b|too many requests|rate.?limit|airdrop limit/i.test(raw)) {
    return { kind: "limited", message: `Devnet's SOL faucet is busy or has hit its daily limit for this wallet. ${WEB_FAUCET_STEP}` };
  }
  return { kind: "failed", message: `We couldn't get devnet SOL for this wallet right now. ${WEB_FAUCET_STEP}` };
}

/** Routes where the Fund modal may open on its own (a first trade starts here). Everywhere else the user opens it. */
export function faucetModalAutoOpenRoute(pathname: string | null | undefined): boolean {
  if (!pathname) return false;
  const path = pathname.split(/[?#]/)[0].replace(/\/+$/, "") || "/";
  return path === "/" || path === "/markets" || path === "/portfolio" || path === "/trade" || path.startsWith("/trade/");
}
