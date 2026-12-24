/**
 * UX WP-1: ONE resolver from any failure (a thrown Error, a wallet error, or a
 * SimulationRefusal from sendTx's pre-sign gate) to the one line a user sees
 * (ux-audit-2026-09-30.md §5.3). Protocol vocabulary, codes, program ids and logs never
 * appear in `title` / `body` / `action`; they live in `details`, which the StatusLine shows
 * collapsed ("Details") with a Copy button.
 *
 * Earn, creator stake, create, close-market, NFT and faucet messages route through here
 * (earnErrors.ts, useJuniorTranche, parseMarketError, …). Every wrapper code comes from the
 * generated WRAPPER_ERR table (lib/wrapper-errors.ts), never a literal.
 */
import { WRAPPER_ERR } from "../wrapper-errors";
import { NETWORK_BUSY_MESSAGE, PRICES_OUT_OF_SYNC_COPY, TICKET_FUNDS_LINE } from "./copy";
import { V21_COPY } from "../v21/copy";
import { V22_COPY } from "../v22/copy";
import { isDevnetV21Enabled } from "../v21/flag";
import { WRAPPER_ERR_V21 } from "../v21/wrapper-errors";
import { isDevnetV22Enabled } from "../v22/flag";
import { V22_NAME_BY_CODE } from "../v22/wrapper-errors";
import { v22StakeMessage, v22WrapperMessage } from "../v22/error-message";
import { resolveDevnetProgramIds } from "../program-ids";
import { isLongStale, PRICE_CATCHING_UP, PRICE_STALLED } from "./price-stall";
import { MAX_WAIT_BUDGET_MS, catchUpAvailableLine } from "./catchup-estimate";
import { WALLET_REQUEST_CLOSED_COPY } from "../wallet-request-copy";

export type StatusVariant = "info" | "wait" | "paused" | "error";

export type MessageSurface =
  | "trade"
  | "close"
  | "withdraw"
  | "earn-deposit"
  | "earn-withdraw"
  | "creator-stake"
  | "create"
  | "close-market"
  | "nft"
  | "faucet"
  | "stake"
  | "any";

export interface MessageContext {
  surface: MessageSurface;
  /** The failed instruction was a user close/reduce ("close") or an open. Lets a code that reads differently on a close (162) say so from a surface that is not "close". */
  kind?: "open" | "close";
  /** The market has an active spot-gate pin (reference pool). Only then does the close 104 line name the pool. */
  pinned?: boolean;
  /** Selected side, for side-specific lines ("New longs paused"). */
  side?: "long" | "short";
  /** Token symbol of the market ("SOL"), never "SOL-PERP". */
  symbol?: string;
  /** The most the user can open / withdraw now, already formatted ("41.88"), for "Use {max}". */
  maxNow?: string;
  /** The market's `max_portfolio_assets` (positions one account can hold here), for the 126 line. */
  maxPositions?: number;
  /** Leverage cap for new positions on the busy side (78 step-down). */
  maxLeverage?: number;
  /** Earn cooldown remaining, seconds (36). */
  cooldownSecs?: number;
  /** Live market state, when the caller has it. */
  health?: { resolved?: boolean; adlReduceOnly?: boolean; lpDepleted?: boolean; lpIsVault?: boolean; lossStale?: boolean };
  /** Earn: the vault owns its market's liquidity (P3); changes what 21 on a withdrawal means. */
  p3Bound?: boolean;
  /** Wallet display name for the locked-wallet line. */
  walletName?: string;
  /**
   * GH#2953: this call does NOT wait and resend (fund-and-trade signs once). A waitable refusal
   * must then say nothing was sent and to try again, never promise that the order "goes through
   * automatically".
   */
  oneShot?: boolean;
  /**
   * GH#2959: the order opens a NEW position below the market's minimum initial margin
   * (min_nonzero_im_req), already formatted ("$2"). A Custom(49) is then the floor, and
   * "lower the size" is the wrong advice: a smaller order is refused the same way.
   */
  imFloorLabel?: string;
  /**
   * Beta gate deposit refusals (141 / 142 / 143 / 145): the account's margin shortfall the app already shows, already
   * formatted ("$12.50"). Optional; absent, the copy says "send at most what restores your margin" with no number.
   */
  marginShortfallLabel?: string;
  /** v2.2 band market: the minimum position size, already formatted ("100 TOKEN"), for the 113 line. */
  minPositionLabel?: string;
  /** v2.2 QA Q-3: seconds since the market's last on-chain price. Past LONG_STALE_SECS a stale refusal is not "a few seconds". */
  priceAgeSecs?: number | null;
  /** How long the price catch-up is estimated to last (ms; lib/limits/catchup-estimate.ts). Null/absent: no estimate, the copy says "usually a few minutes". */
  catchUpMs?: number | null;
}

export interface UserMessageAction {
  id: "use-max" | "get-funds" | "try-again" | "refresh" | "stop" | "try-size" | "improve-pricing";
  label: string;
}

export interface UserMessageDetails {
  code: number | null;
  /** Wrapper error name, only when the wrapper program raised the code. */
  name: string | null;
  programId: string | null;
  logs: string[];
  raw: string;
}

export interface UserMessage {
  /** Stable handle (`status-line[data-kind]`). */
  kind: string;
  variant: StatusVariant;
  title: string;
  body: string;
  why?: string;
  action?: UserMessageAction;
  /** The app retries on its own (wait loop / repair); the UI shows a calm waiting state. */
  autoRetry?: boolean;
  /** v2.2: the quote the user signed against moved (117 / 124); re-quote and show the new minimum. */
  requote?: boolean;
  /** Nothing to show (the user cancelled): the caller just restores the button. */
  quiet?: boolean;
  details: UserMessageDetails;
}

/**
 * Wrapper 21 (the price is still catching up): no seconds promise. With an estimate it says when the action is available; without one,
 * that this usually takes a few minutes. The ticket (which waits and resends) adds that the trade goes through by itself, but only when
 * the wait fits what the app is willing to hold (10 minutes).
 */
function engineCatchUpBody(ctx: MessageContext, waits: boolean): string {
  const what = ctx.surface === "trade" ? "open" : ctx.surface === "close" ? "close" : "any";
  const ms = ctx.catchUpMs;
  const base = catchUpAvailableLine(ms, what);
  const fitsTheWait = ms === null || ms === undefined || ms <= 0 || ms <= MAX_WAIT_BUDGET_MS / 1.5;
  return waits && fitsTheWait ? `${base} Your trade goes through automatically when it's ready.` : base;
}

/** The v2.1 growth / lock codes (92–103, 120–122) are also v2.2 codes: v2.2 builds on v2.1, so a v2.2-only build reads them too. */
const growthCodesEnabled = (): boolean => isDevnetV21Enabled() || isDevnetV22Enabled();
const V21_NAME_BY_CODE: Record<number, string> = Object.fromEntries(Object.entries(WRAPPER_ERR_V21).map(([n, c]) => [c, n]));
const NAME_BY_CODE: Record<number, string> = Object.fromEntries(Object.entries(WRAPPER_ERR).map(([n, c]) => [c, n]));

/** Matcher (P2 vAMM) error numbers the resolver knows. */
const MATCHER_STALE = new Set([8002, 8003]);
const MATCHER_UNAVAILABLE = 8004;

interface Parsed {
  raw: string;
  code: number | null;
  programId: string | null;
  logs: string[];
}

function asRecord(e: unknown): Record<string, unknown> | null {
  return e && typeof e === "object" ? (e as Record<string, unknown>) : null;
}

/** Pull code / failing program / logs out of any error shape (Phantom hex, Solflare JSON, SimulationRefusal). */
export function parseFailure(err: unknown): Parsed {
  const r = asRecord(err);
  const raw = err instanceof Error ? err.message : typeof err === "string" ? err : r && typeof r.message === "string" ? r.message : safeJson(err);
  const logs = Array.isArray(r?.logs) ? (r!.logs as unknown[]).map(String) : [];
  let code: number | null = typeof r?.code === "number" && r?.name === "SimulationRefusal" ? (r.code as number) : null;
  let programId: string | null = typeof r?.programId === "string" ? (r.programId as string) : null;
  if (code === null) {
    const hex = raw.match(/custom program error:\s*0x([0-9a-fA-F]+)/i);
    const json = raw.match(/"Custom"\s*:\s*(\d+)/);
    const paren = raw.match(/Custom\((\d+)\)/);
    if (hex) code = parseInt(hex[1], 16);
    else if (json) code = parseInt(json[1], 10);
    else if (paren) code = parseInt(paren[1], 10);
  }
  if (!programId) {
    const all = [raw, ...logs].join("\n");
    const m = all.match(/Program ([1-9A-HJ-NP-Za-km-z]{32,44}) failed/);
    if (m) programId = m[1];
  }
  return { raw, code, programId, logs };
}

function safeJson(v: unknown): string {
  try {
    return JSON.stringify(v) ?? String(v);
  } catch {
    return String(v);
  }
}

type Origin = "wrapper" | "matcher" | "stake" | "other" | "unknown";
function originOf(programId: string | null): Origin {
  if (!programId) return "unknown";
  const ids = resolveDevnetProgramIds();
  if (programId === ids.wrapper) return "wrapper";
  if (programId === ids.matcher) return "matcher";
  if (isDevnetV22Enabled() && programId === ids.stake) return "stake";
  return "other";
}

const cap = (s: string) => (s ? s[0].toUpperCase() + s.slice(1) : s);
function sides(side: "long" | "short" | undefined): { one: string; many: string; other: string } {
  return side === "short" ? { one: "short", many: "shorts", other: "longs" } : { one: "long", many: "longs", other: "shorts" };
}
function mmss(secs: number): string {
  const s = Math.max(0, Math.ceil(secs));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}

/** GH#2953: the one-shot form of a waitable line (see MessageContext.oneShot). */
const ONE_SHOT_BODY: Record<string, string> = {
  "engine-catching-up": "The price is still catching up after a big move. Nothing was sent. This usually takes a few minutes; try again then.",
  "price-wait": "Waiting for a fresh price. Nothing was sent. Try again in a few seconds.",
};

/** Earn deposit paused (Custom 91 / planEarnDeposit). Calm, one line, no mechanics. */
export const EARN_DEPOSITS_PAUSED_BODY = "Earn deposits are paused while this vault settles. Nothing was sent.";
/**
 * Custom 91 on a WITHDRAWAL (77): only reachable when a stale-version tx carried the 91 repair the
 * upgraded wrapper refuses, and `sendWithUpgradeRetry` has already rebuilt once. Never deposit copy.
 */
export const EARN_WITHDRAW_RETRY_BODY = "This withdrawal couldn't go through just now. Nothing was sent. Please try again in a moment.";

/** The one resolver (§5.3). Never throws. */
export function resolveUserMessage(err: unknown, ctx: MessageContext): UserMessage {
  const u = resolveUserMessageInner(err, ctx);
  // Only the PRE-SEND waits have a one-shot form. Anything else (notably "still-confirming": the tx
  // WAS broadcast and may still land) keeps its own line — "Nothing was sent. Try again" there would
  // invite a second deposit+trade while the first can still land.
  const body = ctx.oneShot && u.autoRetry ? ONE_SHOT_BODY[u.kind] : undefined;
  return body ? { ...u, autoRetry: false, body } : u;
}

/**
 * Devnet v2.1 (flag-gated by the caller): growth-v19 92..99, P2b Earn 100..103, P2b lock exits
 * 120..122. The live wrapper never raises these; null = not one of them.
 */
function v21WrapperMessage(
  code: number,
  ctx: MessageContext,
  m: (kind: string, variant: StatusVariant, title: string, body: string, extra?: Partial<UserMessage>) => UserMessage,
): UserMessage | null {
  const V = WRAPPER_ERR_V21;
  switch (code) {
    case V.GrowthLeverageExceeded:
      return m("growth-leverage", "paused", "Leverage too high here", ctx.maxLeverage !== undefined
        ? `The most available at this size right now is ${ctx.maxLeverage}x. Lower the leverage or the size and try again. Closing is never blocked.`
        : "That much leverage isn't available at this size right now. Lower the leverage or the size and try again. Closing is never blocked.");
    case V.GrowthCapacityFull:
      return m("growth-capacity-full", "paused", "This side is full", V21_COPY.growthClosed(ctx.side ?? "this side", "capacity-full"));
    case V.GrowthInvalidConfig:
      return m("growth-invalid-config", "error", "Settings not valid", "This market's growth settings aren't valid, so it can't be set up this way. Check the leverage, risk gap and funding limit and try again. Nothing was sent.");
    case V.GrowthNeedsLpCounterparty:
      return m("growth-needs-lp", "paused", "Use a market order", "New positions on this market trade against its liquidity vault. Place a market order instead; closing still works.");
    case V.GrowthBatchTooManyLegs:
      return m("growth-batch", "error", "Too many at once", "That's too many positions for one transaction. Send fewer at a time. Nothing was sent.");
    case V.GrowthRequiresBoundVaultLp:
      return m("growth-not-ready", "paused", "Not ready yet", V21_COPY.growthClosed(ctx.side ?? "this side", "not-bound"));
    case V.GrowthUtilisationFeeNotCovered:
      return m("growth-busy-fee", "wait", "Fee updated", "This side is busy, so a small extra fee applies and the price moved a little. Try again; the new fee is included automatically. Nothing was sent.", { action: { id: "try-again", label: "Try again" } });
    case V.GrowthUtilisationFeeRequiresTradeCpi:
      return m("growth-batch-fee", "error", "Place it as one order", "A busy side can't be traded as part of a batch. Place this one as a single order. Nothing was sent.");
    case V.VaultLpAllocateRefused:
      return m("earn-allocate-skipped", "info", "Nothing to move", "Earn capital can't be moved into the market right now. Your trade doesn't need it; try again in a moment.");
    case V.VaultLpCapacityLocked:
      return m("earn-capital-locked", "paused", "Capital in use", V21_COPY.earn.capitalLocked);
    case V.VaultLpCreatorFeeVesting:
      return m("creator-fee-vesting", "paused", "Still vesting", "Creator fees unlock once the market's first-loss cushion reaches its target. Try again later.");
    case V.VaultLpSeniorCapitalHalt:
      return m("growth-senior-halt", "paused", "Paused while it rebuilds", "This side is paused while the market's first-loss capital is rebuilt. Closing is always allowed.");
    case V.EngineAdlReduceOnly:
      // v2.2 band markets: a partial band liquidation is the usual cause (L7 D1); say what happens next and roughly when.
      return m("adl-reduce-only", "paused", "Close-only for now", isDevnetV22Enabled() ? V22_COPY.band.closeOnlyAfterLiquidation : `${V21_COPY.lock.closeOnly} ${V21_COPY.lock.closeOnlySub}`);
    case V.EngineLossStale:
      return m("loss-stale", "wait", "Refreshing positions", "Positions are being refreshed after a price move. Opening is paused for a moment; closing still works. Try again shortly.", { autoRetry: ctx.surface === "trade" });
    case V.EarnExitWouldUnderBackClaims:
      return m("earn-exit-underbacked", "paused", "Try a smaller amount", "This withdrawal would leave open winning positions under-backed. Try a smaller amount, or try again after they settle. Nothing moved.");
    default:
    return null;
  }
}

function resolveUserMessageInner(err: unknown, ctx: MessageContext): UserMessage {
  const p = parseFailure(err);
  const origin = originOf(p.programId);
  // A Custom(n) is decoded by the program that RAISED it (error-codes-4b1a5d30.md: CPI callees —
  // SPL Token, the matcher, stake, NFT — reuse the same numbers). No attribution => no guess.
  const wrapperish = origin === "wrapper";
  const name = p.code !== null && wrapperish ? NAME_BY_CODE[p.code] ?? (growthCodesEnabled() ? V21_NAME_BY_CODE[p.code] : undefined) ?? (isDevnetV22Enabled() ? V22_NAME_BY_CODE[p.code] : undefined) ?? null : null;
  const details: UserMessageDetails = { code: p.code, name, programId: p.programId, logs: p.logs, raw: p.raw };
  const m = (kind: string, variant: StatusVariant, title: string, body: string, extra: Partial<UserMessage> = {}): UserMessage => ({
    kind,
    variant,
    title,
    body,
    details,
    ...extra,
  });
  const lpDepletedMsg = (vault?: boolean) =>
    m("lp-depleted", "paused", "New positions paused", `${TICKET_FUNDS_LINE(vault === true)} Closing works normally.`);
  const sym = ctx.symbol ?? "";
  const s = sides(ctx.side);
  const useMax = ctx.maxNow ? { action: { id: "use-max" as const, label: `Use ${ctx.maxNow}` } } : {};
  const lower = p.raw.toLowerCase();

  // ── Wallet / network conditions (no program code) ──────────────────────────
  if (/user rejected|transaction cancell?ed|signing cancell?ed by user|rejected the request|user declined|transaction rejected|request rejected|\b4001\b/i.test(p.raw)) {
    return m("cancelled", "info", "Cancelled", "Cancelled.", { quiet: true });
  }
  // v22dev item 15: the app's maintenance pause refused a risk-increasing action before the wallet opened (lib/maintenance.ts).
  if ((err as { name?: string } | null)?.name === "MaintenanceError" && err instanceof Error) {
    return m("maintenance", "paused", "Paused for maintenance", err.message);
  }
  // Earn deposit refused BEFORE the wallet opened (earn-split-pot planEarnDeposit): a pot is
  // over-impaired or the share price collapsed. Same line the program's Custom 91 gets.
  if ((err as { name?: string } | null)?.name === "EarnDepositsPausedError") {
    return m("earn-pot-impaired", "paused", "Deposits paused", EARN_DEPOSITS_PAUSED_BODY);
  }
  // v2.2: a builder and the wrapper's tail layout disagree (lib/v22/market-tails.ts); raised before the wallet prompt.
  if ((err as { name?: string } | null)?.name === "MarketTailMismatchError") {
    return m("market-tail", "paused", "Not available yet", "This action isn't available for this market yet. Nothing was sent.");
  }
  // v2.2 QA RT5-2: the wallet popup expired or was closed without a signature (lib/v22/sign-guard.ts).
  if ((err as { name?: string } | null)?.name === "WalletRequestClosedError" || p.raw.includes(WALLET_REQUEST_CLOSED_COPY)) {
    return m("wallet-request-closed", "info", "Try again", WALLET_REQUEST_CLOSED_COPY);
  }
  // v2.2 QA NB-2: the connection is not devnet (lib/v22/devnet-guard.ts); refused before any blockhash or prompt.
  if ((err as { name?: string } | null)?.name === "WrongClusterError") {
    return m("wrong-cluster", "error", "Wrong network", (err as Error).message, { action: { id: "refresh", label: "Refresh" } });
  }
  // v2.2 QA U-2 / P-3b: base + matcher + utilisation fee is over the market's maximum for this size (a second 98 after
  // the cap was raised): one true line, no "Try again" loop.
  // Council r9 Attacker A: the order was confirmed at one busy-side fee and the engine now asks for more: review again, never a silent raise.
  if ((err as { name?: string } | null)?.name === "FeeChangedAfterReviewError") {
    return m("fee-changed-after-review", "paused", "Fee changed", (err as Error).message);
  }
  // Delta review MED-A: a fresh read right before signing showed the busy-side rate above the confirmed one (nothing was sent).
  if ((err as { name?: string } | null)?.name === "BusyFeeRoseError") {
    return m("busy-fee-rose", "paused", "Fee changed", (err as Error).message);
  }
  // Owner decision 3 (round 10): the busy-side fee could not be checked, so the order was not sent (nothing signed).
  if ((err as { name?: string } | null)?.name === "BusyFeeUnreadableError") {
    return m("busy-fee-unreadable", "paused", "Not sent", (err as Error).message, { action: { id: "try-again", label: "Try again" } });
  }
  if ((err as { name?: string } | null)?.name === "UtilFeeOverMaxError") {
    return m("side-too-busy", "paused", "Side too busy", (err as Error).message);
  }
  // v2.2 QA Q-7b: the multi-asset refresh shape still returned 19 after every refinement (lib/v22/trade-refresh.ts).
  // Never the waiting copy: this one does not "go through automatically".
  if ((err as { name?: string } | null)?.name === "HealthCheckStaleError") {
    return m("health-check-stale", "paused", "Not sent", (err as Error).message, { action: { id: "try-again", label: "Try again" } });
  }
  // v2.2 QA Q-7: the wait loop gave up (lib/tx.ts WaitExhaustedError): the refusal did not clear in the bounded time.
  if ((err as { name?: string } | null)?.name === "WaitExhaustedError") {
    return m("wait-exhausted", "paused", "Not sent", "This order still can't go through after waiting, so nothing was sent. Try again later.", { action: { id: "try-again", label: "Try again" } });
  }
  // UX WP-3: the user pressed Stop on a long wait (lib/tx.ts WaitStoppedError): nothing was sent.
  if ((err as { name?: string } | null)?.name === "WaitStoppedError") {
    return m("stopped", "info", "Stopped", "Stopped. Nothing was sent.", { quiet: true });
  }
  if (/has not been authori[sz]ed by the user|wallet is locked|locked wallet|walletnotconnected|wallet not connected|please unlock/i.test(p.raw)) {
    return m("wallet-locked", "error", "Wallet locked", `Unlock ${ctx.walletName ?? "your wallet"} and try again.`);
  }
  if (/insufficient lamports|insufficient sol|not enough sol|attempt to debit an account but found no record of a prior credit/i.test(p.raw)) {
    // lib/tx.ts's pre-flight for a tx that creates accounts (a first trade's portfolio, a market's
    // slab) names their rent and the shortfall; that is not "a little SOL for fees". Both figures
    // come from the message, so the line is right for whichever flow it was.
    const rent = Number(/~([\d.]+) SOL account rent/i.exec(p.raw)?.[1]);
    const short = Number(/add at least ([\d.]+) SOL/i.exec(p.raw)?.[1]);
    if (rent > 0 && short > 0) {
      const rentLabel = rent >= 0.01 ? rent.toFixed(2) : rent.toFixed(4);
      const addLabel = Math.max(0.001, Math.ceil(short * 1000) / 1000).toFixed(3); // rounded up, never 0.000
      return m("insufficient-sol", "error", "Need SOL for account rent", `This creates an on-chain account: ~${rentLabel} SOL of one-time rent plus network fees. Add at least ${addLabel} SOL.`, {
        action: { id: "get-funds", label: "Get test funds" },
      });
    }
    return m("insufficient-sol", "error", "Need network fees", "You need a little SOL for network fees.", {
      action: { id: "get-funds", label: "Get test funds" },
    });
  }
  if (/notenoughaccountkeys|insufficient account keys/i.test(p.raw)) {
    return m("out-of-date", "error", "Page out of date", "This page is out of date. Refresh to continue. Nothing was sent.", {
      action: { id: "refresh", label: "Refresh" },
    });
  }
  if (/blockhash not found|block height exceeded|blockhashnotfound|transactionexpiredblockheightexceeded/i.test(p.raw)) {
    return m("network-slow", "error", "Network was slow", "The network was slow. Nothing was sent.", {
      action: { id: "try-again", label: "Try again" },
    });
  }
  // The wallet sent atomically and gave no signature (lib/tx.ts, signAndSendTransaction failed ambiguously): nothing can
  // watch it, so never promise an update and never auto-retry. Tell the user to check before trying again.
  if (/did not say whether this transaction was sent/i.test(lower)) {
    return m("still-confirming", "info", "Check before retrying", "This may still have gone through. Check your wallet activity or positions before trying again.");
  }
  if (/confirmation timeout|was not confirmed in|timed out waiting for confirmation/i.test(lower)) {
    return m("still-confirming", "wait", "Still confirming", "Still confirming. We'll update this when it lands.", { autoRetry: true });
  }
  // #3459: the live price and the trading price disagree (lib/slippage.ts FeedDisagreementError).
  // Before the network check below: its raw text carries the deviation in bps, and 429 of them
  // read as an HTTP 429 ("Couldn't reach Solana"); after it, the slippage check below read it as
  // "the price moved while you were confirming", which is not what happened.
  if ((err as { name?: string } | null)?.name === "FeedDisagreementError") {
    return m("prices-out-of-sync", "wait", PRICES_OUT_OF_SYNC_COPY.title, PRICES_OUT_OF_SYNC_COPY.body);
  }
  // C4: a rate-limited RPC has its own calm line (the tx was never accepted); a bare 429 digit run is not enough, so it needs rate-limit wording.
  if (/too many requests|rate.?limits? exceeded|rate.?limited|-32429|\b429\b.{0,80}rate.?limit|rate.?limit.{0,80}\b429\b/i.test(p.raw) && p.code === null) {
    return m("network-busy", "error", "Network busy", NETWORK_BUSY_MESSAGE, { action: { id: "try-again", label: "Try again" } });
  }
  if (/\b429\b|too many requests|-32005|-32603|failed to fetch|network request failed|econnreset/i.test(p.raw) && p.code === null) {
    return m("rpc-unreachable", "error", "Couldn't reach Solana", "Couldn't reach Solana. Nothing was sent.", {
      action: { id: "try-again", label: "Try again" },
    });
  }
  if (/slippage|price moved past|exceeds? (your )?limit price/i.test(p.raw) && !/live mark price unavailable/i.test(p.raw) && p.code === null) {
    return m("price-moved", "error", "Price moved", "The price moved while you were confirming. Review and confirm again.");
  }

  // ── The app's own pre-sign refusals (thrown before the wallet opens) ─────────
  // These used to fall through to "Something went wrong", hiding a cause the app knew.
  if (p.code === null) {
    if (/no lp portfolio with an active matcher config/i.test(p.raw)) {
      return m("market-not-ready", "paused", "Market not ready", "This market isn't taking trades yet. Nothing was sent.", {
        action: { id: "refresh", label: "Refresh" },
      });
    }
    if (/couldn't reach solana to check this order/i.test(p.raw)) {
      return m("rpc-unreachable", "error", "Couldn't reach Solana", "Couldn't reach Solana to check this order. Nothing was sent.", {
        action: { id: "try-again", label: "Try again" },
      });
    }
    if (/no portfolio account found for your wallet/i.test(p.raw)) {
      return m("no-account", "info", "Add funds first", "Deposit once to open an account, then trade. Nothing was sent.");
    }
    if (/failed to scan lp portfolio/i.test(p.raw)) {
      return m("rpc-unreachable", "error", "Couldn't reach Solana", "Couldn't read the market from Solana. Nothing was sent.", {
        action: { id: "try-again", label: "Try again" },
      });
    }
    // Real base58 (no 0 O I l, case-sensitive); under /i the old lowercase class dropped every address containing an i or o.
    if (/[Aa]ccount [Nn]ot [Ff]ound: [1-9A-HJ-NP-Za-km-z]{32,44}/.test(p.raw)) {
      return m("out-of-date", "error", "Page out of date", "Part of this market couldn't be read. Refresh to continue. Nothing was sent.", {
        action: { id: "refresh", label: "Refresh" },
      });
    }
    if (/^trade already in progress$/i.test(p.raw.trim())) {
      return m("in-progress", "info", "Already sending", "Your last order is still being sent. Nothing new was sent.");
    }
    if (/not the recognized percolator matcher|not owned by a recognized percolator program/i.test(p.raw)) {
      return m("unsupported-market", "error", "Not supported here", "This market isn't supported by this app. Nothing was sent.");
    }
    if (/does not support signalltransactions or signtransaction/i.test(p.raw)) {
      return m("wallet-unsupported", "error", "Wallet can't sign", "This wallet can't sign this order. Try another wallet. Nothing was sent.");
    }
    if (/market not loaded|wallet not connected or market not loaded/i.test(p.raw)) {
      return m("market-loading", "info", "Still loading", "The market is still loading. Try again in a moment. Nothing was sent.", {
        action: { id: "try-again", label: "Try again" },
      });
    }
    if (/deposit amount exceeds your wallet balance/i.test(p.raw)) {
      return m("amount-too-large", "error", "More than your balance", "That's more than your wallet holds. Lower the size or leverage, or get test funds.", {
        action: { id: "get-funds", label: "Get test funds" },
      });
    }
    if (/earn payout above what the vault can pay now/i.test(p.raw)) {
      return m("earn-max-now", "paused", "Partly available now", "The full amount can't be paid in one go right now. Nothing moved. Withdraw the max available now; the rest stays in the vault.", {
        action: { id: "use-max", label: "Use max available" },
      });
    }
    if (/live mark price unavailable/i.test(p.raw)) {
      return m("price-wait", "wait", "Waiting for price", "Waiting for a live price. Try again in a few seconds. Nothing was sent.");
    }
  }

  // ── Matcher (P2) ───────────────────────────────────────────────────────────
  if (p.code !== null && origin === "matcher" && MATCHER_STALE.has(p.code)) {
    return m("price-wait", "wait", "Waiting for price", "Updating to the latest price, usually a few seconds.", { autoRetry: true });
  }
  if (p.code === MATCHER_UNAVAILABLE && origin === "matcher") {
    return m("market-unavailable", "paused", "Temporarily unavailable", "This market is temporarily unavailable. We've been notified.");
  }

  // ── Devnet v2.2 (flag-gated): stake v5 33..48, wrapper 104..119 / 123 / 124 ─────────────
  if (p.code !== null && isDevnetV22Enabled()) {
    if (origin === "stake") {
      const sv = v22StakeMessage(p.code, m);
      if (sv) return sv;
    }
    if (wrapperish) {
      const wv = v22WrapperMessage(p.code, { ...ctx, levGuardLogs: [p.raw, ...p.logs] }, m);
      if (wv) return wv;
    }
  }

  // ── Wrapper codes ───────────────────────────────────────────────────────────
  if (p.code !== null && wrapperish && growthCodesEnabled()) {
    const v = v21WrapperMessage(p.code, ctx, m);
    if (v) return v;
  }
  if (p.code !== null && wrapperish) {
    const W = WRAPPER_ERR;
    // v2.2 QA Q-3: on a settled market these refusals are permanent; with no price for minutes nobody is pushing it.
    // Neither waits, and neither says "a few seconds" or "goes through automatically".
    const staleFamily = p.code === W.EngineStale || p.code === W.EngineBStale || p.code === W.EngineLockActive || p.code === W.OracleStale || p.code === W.OracleInvalid;
    if (staleFamily && ctx.health?.resolved) return m("market-settled", "info", "Market settled", "Close any position and withdraw. There's nothing else to do.");
    if (staleFamily && isLongStale(ctx.priceAgeSecs) && !(p.code === W.EngineLockActive && (ctx.surface === "earn-withdraw" || ctx.surface === "earn-deposit"))) {
      return m("price-stalled", "paused", PRICE_STALLED.title, PRICE_STALLED.body(ctx.priceAgeSecs as number));
    }
    switch (p.code) {
      case W.EngineStale:
      case W.EngineBStale:
        return ctx.surface === "trade"
          // Only the trade ticket waits through this and resends (sendTxWaiting); nothing reads
          // autoRetry elsewhere, and Earn, close, deposit and withdraw do not resend.
          ? m("engine-catching-up", "wait", "Catching up", engineCatchUpBody(ctx, true), { autoRetry: true })
          : m("engine-catching-up", "wait", "Catching up", engineCatchUpBody(ctx, false));
      case W.OracleStale:
      case W.OracleInvalid:
        return m("price-wait", "wait", PRICE_CATCHING_UP.title, PRICE_CATCHING_UP.body, { autoRetry: true });
      case W.EngineLockActive: {
        const h = ctx.health ?? {};
        if (h.resolved) return m("market-settled", "info", "Market settled", "Close any position and withdraw. There's nothing else to do.");
        if (ctx.surface === "earn-withdraw" && ctx.p3Bound)
          return m("earn-payout-wait", "wait", "Payout waiting", "This withdrawal can't be paid out this moment. Nothing moved; your withdrawal stays ready to collect. Try again in a moment.");
        if (ctx.surface === "earn-withdraw")
          return m("earn-in-use", "paused", "Partly in use", "Part of this vault's money is in use by open trades right now. It becomes available as those trades close; your withdrawal stays ready to collect.");
        if (ctx.surface === "earn-deposit")
          return m("earn-deposit-wait", "wait", "Vault updating", "This vault is updating after a market move. Nothing was deposited. Try again in a moment.");
        if (h.adlReduceOnly && ctx.surface === "trade")
          return m("adl-reduce-only", "paused", "Close-only for now", "Closing works normally. New positions reopen once the positions on one side have closed, which depends on those traders and can take a while.");
        if (h.lpDepleted && ctx.surface === "trade") return lpDepletedMsg(h.lpIsVault);
        if (h.lossStale) return m("loss-stale", "wait", "Refreshing positions", "Positions on this market are being refreshed after a price move. New trades wait until that finishes.", { autoRetry: true });
        return ctx.surface === "trade"
          // Only the trade ticket waits through this and resends (sendTxWaiting); nothing reads
          // autoRetry elsewhere, and Earn, close, deposit and withdraw do not resend.
          ? m("engine-catching-up", "wait", "Catching up", engineCatchUpBody(ctx, true), { autoRetry: true })
          : m("engine-catching-up", "wait", "Catching up", engineCatchUpBody(ctx, false));
      }
      case W.EngineNonProgress:
        // v2.2 QA copy round: the engine had nothing to do for this request (already up to date / nothing to settle).
        return m("nothing-to-do", "info", "Nothing to do", "Nothing to do right now: this is already up to date. Nothing was sent.");
      case W.LpVaultNoFeesToCrank:
        // v2.2 QA Q-4: the Earn payout's fee collection (tag 78) found nothing left: the keeper collected the fees
        // between the app's check and the send. Nothing moved; the next attempt goes without it.
        return m("earn-fees-collected", "wait", "Try again", "Fees were just collected for this vault. Nothing moved. Try again.", { action: { id: "try-again", label: "Try again" } });
      case W.EngineInsufficientInitialMargin:
        // The IM gate runs on the LP side of the fill too: with the counterparty below the floor every
        // open is 49 whatever the trader deposits (STONK 2026-10-07), so "add collateral" is the wrong
        // advice. Outranks the trader's own floor label, which the trader can act on. OrderTicket resolves
        // here before safeExplainMarketTxError, so market-error's refinement never sees a 49.
        if (ctx.health?.lpDepleted && ctx.surface === "trade") return lpDepletedMsg(ctx.health.lpIsVault);
        if (ctx.imFloorLabel) {
          return m("insufficient-margin", "error", "Not enough margin", `New positions on this market need at least ${ctx.imFloorLabel} of margin.`);
        }
        return m("insufficient-margin", "error", "Not enough margin", "Add collateral or lower the size or leverage.");
      case W.ExecPriceOutsideOracleBand:
        return m("price-moved", "error", "Price moved", ctx.maxNow ? `The price moved too far for this size. Most you can open now: ${ctx.maxNow}${sym ? ` ${sym}` : ""}.` : "The price moved too far for this size. Try a smaller size.", useMax);
      case W.SameOwnerTrade:
        return m("same-owner", "paused", "Close-only for this wallet", "You created this market, so this wallet can only close positions here.");
      case W.LpExposureCapExceeded:
      case W.ProtocolSideOiCapExceeded:
      case W.VaultLpExposureCapExceeded:
        return m("too-large", "error", "Too large right now", ctx.maxNow ? `Most you can open now: ${ctx.maxNow}${sym ? ` ${sym}` : ""}.` : "This size is too large right now. Try a smaller size.", useMax);
      case W.LpFloorHalt:
        return ctx.surface === "close"
          ? m("close-paused", "paused", "Closing paused briefly", ctx.maxNow ? `This side reopens as other positions close. You can close ${ctx.maxNow} now.` : "This side reopens as other positions close.", useMax)
          : m("side-paused", "paused", `New ${s.many} paused`, `The market has no room for more ${s.one} exposure. ${cap(s.other)} and closes work.`);
      case W.CloseSlabFeesOutstanding:
        return m("fees-collecting", "info", "One more step", "The market's last fees are being collected. Close again in a minute.");
      case W.VaultLpAlreadyBound:
      case W.VaultLpNotBound:
      case W.VaultLpBoundCannotClose:
      case W.VaultLpMatcherNotApproved:
      case W.VaultLpUseSettleResolved:
      case W.VaultLpMultiAssetMarket:
        return m("setup-not-allowed", "error", "Not available here", "This market's setup doesn't allow that.");
      case W.VaultLpSeniorImpaired:
        return m("earn-deposits-paused", "paused", "Deposits paused", "This vault is covering a loss. Withdrawals still work.");
      case W.VaultLpJuniorWithdrawRefused:
        return m("stake-locked", "paused", "Not withdrawable yet", "Locked while traders have open positions on your market, or it would drop below the minimum you must keep.");
      case W.VaultLpRecallRefused:
        return m("try-later", "info", "Not right now", "This can't go through right now. Nothing was sent.");
      case W.VaultLpExclusiveCounterparty:
        return m("route-unavailable", "info", "Route unavailable", "This trade route isn't available on this market.");
      case W.VaultLpLeverageStepDown:
        return m("lower-leverage", "info", "Lower leverage", ctx.maxLeverage ? `Up to ${ctx.maxLeverage}× for new ${s.many} right now.` : `Leverage for new ${s.many} is lower right now.`);
      case W.VaultLpReleaseRefused:
        return m("stake-nothing", "info", "Nothing to withdraw yet", "Nothing to withdraw above what Earn depositors are owed yet.");
      case W.VaultLpHarvestPending:
        return m("earn-fees-collecting", "wait", "Collecting fees", "Collecting the vault's latest fees. Try again in a moment.");
      case W.VaultLpValuationStale:
        return m("earn-value-updating", "wait", "Updating value", "Updating the vault's value. Try again in a moment.");
      case W.VaultLpSeniorDrawRequired:
        return m("earn-booking-move", "wait", "Booking a market move", "The vault is booking a recent market move. Try again in a moment.");
      case W.VaultLpRedeemNeedsRecall:
        return m("earn-in-use", "paused", "Partly in use", ctx.maxNow ? `Part of this vault's money is in use by open trades right now. You can withdraw up to ${ctx.maxNow} now, or the rest once those trades close.` : "Part of this vault's money is in use by open trades right now. The rest is available once those trades close.", ctx.maxNow ? { action: { id: "use-max", label: `Withdraw ${ctx.maxNow}` } } : {});
      case W.EngineCounterUnderflow:
        // Unbound Earn vault, redemption split across pots. The payout is PRICED on
        // the vault's combined backing across BOTH of the market's sides (domains)
        // but is physically DRAWN from one side's pot, so a redemption whose share
        // of combined principal exceeds that one pot is refused in
        // percolator-prog handle_execute_redemption with the engine's generic
        // `EngineCounterUnderflow` (the `principal_portion > ledger.total_principal_atoms`
        // gate, v16_program.rs). A BOUND vault names this VaultLpRedeemNeedsRecall and
        // auto-repairs (senior-draw-repair.ts); an UNBOUND vault has no recall path, so
        // without this case it falls through to "Something went wrong" — alarming on a
        // money path where nothing was actually sent. Scope STRICTLY to the withdraw
        // surface: everywhere else Custom(25) is a genuine internal-accounting fault and
        // must stay generic. Funds are safe either way (a failed tx moves nothing).
        if (ctx.surface === "earn-withdraw")
          return m("earn-payout-split", "paused", "Can't pay out in full", "Part of this vault's backing is on the market's other side right now. Nothing was sent and your withdrawal stays ready to collect.");
        // Unbound Earn vault DEPOSIT: one backing pot has taken more trading loss than its
        // principal, and the program refuses to price new shares (lp_vault_domain_nav_atoms
        // fails closed, 2026-10-02 live on OTC). It clears by itself as the market moves.
        // Nothing was sent.
        if (ctx.surface === "earn-deposit")
          return m("earn-deposit-settling", "wait", "Vault is settling", "This vault can't take new deposits for a moment while its recent trades settle. Nothing was sent. Please try again shortly.");
        break;
      case W.LpVaultTargetPotImpaired:
        // Wrapper 7a3ac04c+ (non-bound NAV floor, H-1): a 75 while a pot's net impairment exceeds
        // its principal, or while the share price has collapsed, is refused. The app checks the
        // same state before sending (earn-split-pot `planEarnDeposit`), so this only shows when
        // the vault moved between the read and the send.
        if (ctx.surface === "earn-withdraw")
          return m("earn-withdraw-retry", "wait", "Try again", EARN_WITHDRAW_RETRY_BODY);
        return m("earn-pot-impaired", "paused", "Deposits paused", EARN_DEPOSITS_PAUSED_BODY);
      case W.VaultLpBindRequiresFlatAsset:
        return m("setup-not-allowed", "error", "Not available here", "This market already has open positions, so the Earn vault can't take over its liquidity. Create a new market to use it.");
      case W.VaultLpPausedForSeniorDraw:
        return m("paused-earn-covers-loss", "paused", "Paused briefly", "Paused while Earn covers a loss. It reopens when that is done.");
      case W.LpVaultCooldownActive:
        return m("earn-cooldown", "wait", "Almost ready", ctx.cooldownSecs !== undefined ? `Ready in ${mmss(ctx.cooldownSecs)}.` : "Ready in a moment.", { autoRetry: true });
      case W.LpVaultOiReservationViolated:
        return m("earn-partial-now", "paused", "Partly available", ctx.maxNow ? `You can withdraw up to ${ctx.maxNow} now; the rest as open trades close.` : "Part of this is available now; the rest as open trades close.", ctx.maxNow ? { action: { id: "use-max", label: `Withdraw ${ctx.maxNow}` } } : {});
      case W.LpVaultZeroAmount:
        return m("amount-zero", "error", "Enter an amount", "Enter an amount greater than zero.");
      case W.LpVaultInsufficientShares:
        return m("amount-too-large", "error", "More than your balance", "That's more than your Earn balance.");
      case W.LpVaultZeroSharesMinted:
      case W.LpVaultDepositBelowMinimumLiquidity:
        return m("amount-too-small", "error", "Amount too small", "This deposit is too small. Deposit a larger amount.");
      case W.CreatorFeeOverClaim:
        return m("claim-too-much", "error", "Too much", "That's more than the fees available to claim right now.");
      case W.Unauthorized:
        return m("wrong-wallet", "error", "Wrong wallet", "This wallet can't do that on this market. Switch to the wallet that can.");
      default:
        break;
    }
  }

  return m("unmapped", "error", "Something went wrong", "Something went wrong. It may still have gone through, so check your positions and balances before you try again.");
}

/**
 * The resolver's line, or — when it has no mapping — `fallback(raw)` for program-specific
 * tables the resolver does not own (the NFT program's codes, the stake program's). The raw
 * message stays reachable through `resolveUserMessage(...).details`.
 */
export function plainMessage(err: unknown, ctx: MessageContext, fallback?: (raw: string) => string): string {
  const u = resolveUserMessage(err, ctx);
  if (u.kind !== "unmapped" || !fallback) return u.body;
  return fallback(u.details.raw);
}

const RAW_CHAIN_TEXT = /custom program error|InstructionError|Program [1-9A-HJ-NP-Za-km-z]{32,44}|Transaction (simulation )?failed|\b0x[0-9a-f]+\b|Custom\(\d+\)|"Custom"/i;

/**
 * Fallback for app surfaces whose own thrown messages are already plain ("Enter an amount
 * greater than zero."): keep those verbatim, but never pass raw chain text to the user.
 */
export function keepAppMessage(raw: string): string {
  return raw && !RAW_CHAIN_TEXT.test(raw) ? raw : "Something went wrong. It may still have gone through, so check your positions and balances before you try again.";
}

