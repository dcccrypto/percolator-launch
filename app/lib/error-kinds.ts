/**
 * What KIND of error it is, without the sentences: the signing guard needs these on every page, and lib/errorMessages with the older engine's tables of texts is 60 KB (18 KB on the wire).
 * Moved here word for word; lib/errorMessages exports them as before.
 */
import { WRAPPER_ERR } from "@/lib/wrapper-errors";
import { isRateLimitText } from "@/lib/rate-limit-text";

// ── Wallet-side errors (Phantom / Solflare / Privy) ─────────────────────────
// A wallet that is LOCKED or has not authorised this site is not a program
// "Unauthorized". Shapes observed/documented:
//   Phantom  : {code: 4100, message: "The requested method and/or account has not been authorized by the user."}
//              {code: 4001, message: "User rejected the request."}
//   Solflare : "Wallet is locked" / "WalletNotConnectedError" / "User rejected the request"
//   Privy    : "User rejected request" / "User exited the modal before submitting the transaction"
//   adapters : WalletNotConnectedError, WalletSignTransactionError: "Wallet not connected"
export const WALLET_LOCKED_MESSAGE =
  "Your wallet is locked or hasn't authorised this site. Unlock Phantom / Solflare, reconnect it from the header, and try again. Nothing was sent.";
export type WalletErrorKind = "locked" | "rejected";

/**
 * Text that means the USER declined a wallet prompt. Deliberately narrow: it does not match a policy or
 * rate-limit refusal ("Transaction rejected by policy", "429 ... request rejected") or a bare "4001"
 * inside another message ("Custom(4001)"); the numeric `code === 4001` is checked on the error object
 * by `isWalletRejection` (lib/privy-batch-sign.ts) instead. 0x6985 is a Ledger "denied by the user".
 */
export const USER_DECLINED_RE =
  /user rejected|rejected the request|rejected by the user|user declined|user denied|user disapproved|request declined|signing cancell?ed by user|transaction cancell?ed|user exited the modal|\b0x6985\b/i;

export function detectWalletError(msg: string): WalletErrorKind | null {
  if (/has not been authori[sz]ed by the user|\b4100\b.*authori[sz]|wallet is locked|locked wallet|WalletNotConnected|wallet not connected|please unlock/i.test(msg)) {
    return "locked";
  }
  if (USER_DECLINED_RE.test(msg) || /transaction rejected|request rejected|\b4001\b/i.test(msg)) {
    return "rejected";
  }
  return null;
}

export function extractErrorCode(msg: string): number | null {
  const m = msg.match(/(?:custom program error|Error Code)[:\s]+0x([0-9a-fA-F]+)/i);
  if (m) return parseInt(m[1], 16);
  // Match JSON format from getSignatureStatuses: {"Custom":14}
  const mJson = msg.match(/"Custom"\s*:\s*(\d+)/);
  if (mJson) return parseInt(mJson[1], 10);
  // Percolator is NOT Anchor — no +6000 offset. Custom(N) maps directly to ERROR_CODE_MAP.
  const m2 = msg.match(/Custom\((\d+)\)/);
  if (m2) return parseInt(m2[1], 10);
  const m3 = msg.match(/\b0x([0-9a-fA-F]+)\b/);
  if (m3) return parseInt(m3[1], 16);
  return null;
}

// Transient = worth auto-retrying (a fresh price push / crank clears it).
// v17 codes: EngineBStale=20, OracleInvalid=26, OracleStale=27.
// LF1 (2026-07-08): EngineStale=19 and EngineLockActive=21 used to be listed
// here too, on the theory (BUG 16) that 21 self-clears via the keeper's ~20s
// Refresh crank. Live-devnet verification disproved that: SOL/JUP/TRUMP sat
// 273k-283k slots past the ~500-slot accrue cliff, permanently reverting
// EngineStale(19)/EngineLockActive(21) on every trade/close - no amount of
// retrying clears them, only a market re-seed does. Removed both from this
// set (and 21 from LONG_WINDOW_RETRY below) so withTransientRetry stops
// silently retrying a dead market 8x before finally telling the user. See
// ERROR_CODE_MAP[19]/[21] and useEngineFreshness.ts for the corrected model.
const TRANSIENT_CODES = new Set<number>([WRAPPER_ERR.EngineBStale, WRAPPER_ERR.OracleInvalid, WRAPPER_ERR.OracleStale]);

export function isTransientError(msg: string): boolean {
  // A confirmation timeout must NEVER classify as transient: the tx may have
  // already landed, and withTransientRetry callers (OrderTicket handleTrade,
  // useClosePosition) REBUILD AND RESEND the transaction — retrying a landed
  // trade double-fills. pollConfirmation's message also embeds a base58
  // signature whose digit runs ("429") used to false-positive the old
  // substring rate-limit check. Guard first, before any other match.
  if (/confirmation timeout|may still land/i.test(msg)) return false;
  const code = extractErrorCode(msg);
  if (code !== null && TRANSIENT_CODES.has(code)) return true;
  if (msg.includes("Blockhash not found")) return true;
  if (msg.includes("block height exceeded")) return true;
  if (msg.includes("has expired")) return true;
  // HTTP 429 rate limit → safe to retry (the tx was never accepted). A bare
  // "429" substring is NOT enough — base58 signatures and arbitrary numbers
  // can contain it — so require explicit rate-limit phrasing, optionally
  // alongside a word-bounded 429 status code.
  if (/too many requests/i.test(msg)) return true;
  if (isRateLimitText(msg)) return true;
  if (/\b429\b/.test(msg) && /rate.?limit/i.test(msg)) return true;
  return false;
}

/**
 * An error whose message was written for the user: plain, actionable, no raw codes. Hooks throw
 * it for their own explanations (an open position blocks a withdrawal, the market can only absorb
 * N% of a close); `userFacingMessage` passes it through where humanizeError would show the
 * unmapped line. Runtime / RPC / wallet text is never one of these, so it stays unmapped (18f85ba9).
 */
export class UserFacingError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "UserFacingError";
  }
}
