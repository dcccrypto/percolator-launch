import { isDevnetCluster } from "./cluster";
import { NO_MONEY, programRefusal } from "./program-errors";
/**
 * What a user sees for a failed read or send. A rate-limited public RPC answers with JSON-RPC text ("429 : {\"jsonrpc\":...,\"message\":\"Too many requests: the RPC is rate limited...\"}"
 * or "Rate limited after retries"): that is the network being busy, not something the user did, and nothing was changed.
 */
export const RATE_LIMITED_TEXT = "The network is busy. Wait a moment and try again. If you had just sent something, check the page first.";
// "429" only as an HTTP/JSON-RPC status ("429 :", "responded with 429", "status 429", -32429), never as a bare number: an amount or a program code can contain 429
const RATE = /(?:^|status(?: code)?:? |responded with |http )429\b(?! ?(?:\.|,)?\d)|-32429|too many requests|rate[ -]limited|rate[ -]limit(?:s|ing)? (?:exceeded|reached|hit)|rate limited after retries|upstream rpc request failed|rpc upstream unavailable/i;
/** the RPC is rate limited or not reachable for a moment (never a program's refusal) */
export const isBusyError = (e: unknown): boolean => { const m = e instanceof Error ? e.message : String(e); return !UNCONFIRMED.test(m) && RATE.test(m); };
/** a sent transaction whose confirmation did not come in time. "may still land" stays in the text: callers match on it before they offer another try */
export const UNCONFIRMED_TEXT = "Not confirmed yet: it may still land. Check the page before you try again.";
const UNCONFIRMED = /^confirmation timeout \(\d+s\)/i;
/** the first read of a session (which network is this?) got no answer: the free RPC is busy or down */
const NO_CLUSTER_ANSWER = /did not answer the cluster check/i;
/** lib/tx.ts's own check before the wallet opens. The full arithmetic stays in the error; a user needs the two numbers and where to get SOL */
const SHORT_SOL = /Insufficient SOL for transaction fees.*?Balance: ([\d.]+) SOL, Required: ~([\d.]+) SOL/;
/** the token program's own "insufficient funds" */
const SHORT_TOKEN = /token refused: custom 1 \(1\)/;
/** Core's margin and free-funds refusals (107 / 108), as the trade and withdraw flows word them */
const NO_MARGIN = /not enough (?:margin|free funds) on one side of this trade/, NO_FREE = /^withdraw: .*\(108\)/;
/** the request never got an answer: offline, or the node is not reachable (Chrome, Firefox and Safari word it differently). It may have been a send, so it says to look */
export const NO_NETWORK_TEXT = "Network error — cannot reach Solana RPC. Check your internet connection and try again. If you had just sent something, check the page first.";
const NO_NETWORK = /failed to fetch|fetch failed|networkerror when attempting|TypeError: (?:load failed|network ?error)|^load failed$/i;
const sol = (s: string, up = false): string => { const n = Number(s) * 1e4; return ((up ? Math.ceil(n) : Math.floor(n)) / 1e4).toFixed(4); };
/** the node's own words for a transaction it did not take, with no number of ours in them: raw JSON and a program's address */
const RAW_FAILURE = /InstructionError|Error processing Instruction \d/;
/** what wallets say when the person closes or refuses their window */
const DECLINED = /^\s*(?:(?:the )?user rejected the request|user denied|user exited the modal before submitting|transaction (?:cancell?ed|was rejected)|rejected by user)/i;
/** The whole of what Solflare, and wallets like it, say for a request that was refused, and for one it never showed because another window of it is still open (lib/v22/sign-guard.ts). No "may" in our sentence: the trade page reads that word as "not known whether money moved" (terminal/order-toast.ts), and a cancelled press moved none */
const CANCELLED = /^\s*cancell?ed\.?\s*$/i;
export const CANCELLED_TEXT = "Cancelled in your wallet. If it showed you nothing, look for another open window of it.";

export function friendlyRpcError(e: unknown): string {
  const m = e instanceof Error ? e.message : String(e);
  if (DECLINED.test(m)) return "You declined in your wallet.";
  if (CANCELLED.test(m)) return CANCELLED_TEXT;
  if (NO_CLUSTER_ANSWER.test(m)) return "The network is busy.";
  const s = SHORT_SOL.exec(m);
  if (s) return `Not enough SOL for the network fee: you have ${sol(s[1])}, this needs about ${sol(s[2], true)}.${isDevnetCluster() ? " Get free test SOL on the Faucet page." : ""}`;
  if (SHORT_TOKEN.test(m)) return "Not enough USDC for this amount.";
  if (NO_MARGIN.test(m)) return `There is not enough margin for this size. ${NO_MONEY} Try a smaller one, or add collateral.`;
  if (NO_FREE.test(m)) return `Not enough free collateral for this amount. ${NO_MONEY} Try a smaller amount.`;
  if (UNCONFIRMED.test(m)) return UNCONFIRMED_TEXT;
  // a send that may still land is never told "no money moved"
  const refusal = /may still land|did not say whether/i.test(m) ? null : programRefusal(m);
  if (refusal) return refusal;
  if (RATE.test(m)) return RATE_LIMITED_TEXT;
  if (NO_NETWORK.test(m) && !/may still land|did not say whether/i.test(m)) return NO_NETWORK_TEXT;
  return RAW_FAILURE.test(m) && !/may still land|did not say whether/i.test(m) ? `The network did not accept this. ${NO_MONEY} Reload the page and try again.` : m;
}
