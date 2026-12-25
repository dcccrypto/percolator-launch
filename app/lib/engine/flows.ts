/**
 * Engine-agnostic user flows: written against EngineAdapter only (never against Lean or Rust types), so the same
 * code drives whichever adapter is active. Each flow plans, signs through the app wallet (sendPlan) and re-reads
 * chain state; none keeps local state of its own.
 */
import type { Connection, PublicKey } from "@solana/web3.js";
import type { WalletLike } from "@/lib/tx";
import type { EngineAccount, EngineAdapter, EnginePlan, Side } from "./types";
import { sendWithRetry, sendPlan, EngineRefusal } from "./send";
import { invalidateReads } from "./poll";
import { friendlyRpcError } from "./friendly-error";
import { formatUnits } from "./units";

export const POS_SCALE = 1_000_000n;

export interface FlowDeps {
  adapter: EngineAdapter;
  connection: Connection;
  /** connected wallet; `publicKey` is required, signing goes through sendTx */
  wallet: WalletLike & { publicKey: PublicKey };
  onStatus?: (message: string) => void;
  sender?: typeof sendPlan;
  sleep?: (ms: number) => Promise<void>;
}

const say = (d: FlowDeps, m: string) => d.onStatus?.(m);
const run = (d: FlowDeps, label: string, plan: () => Promise<EnginePlan>) => {
  say(d, label);
  return sendWithRetry({ adapter: d.adapter, connection: d.connection, wallet: d.wallet, plan, sender: d.sender, sleep: d.sleep });
};
const merge = (label: string, ...ps: EnginePlan[]): EnginePlan => ({
  label, instructions: ps.flatMap((p) => p.instructions), signers: ps.flatMap((p) => p.signers), created: ps.find((p) => p.created)?.created,
});

/** base-asset size (POS_SCALE units) worth `quoteAtoms` of notional at `markPrice` (quote atoms per whole base unit) */
export const sizeForNotional = (quoteAtoms: bigint, markPrice: bigint): bigint => (markPrice > 0n ? (quoteAtoms * POS_SCALE) / markPrice : 0n);

/** the slippage allowance of an open when the caller gives none (the Lean client's own default: 50 bps) */
export const DEFAULT_OPEN_SLIPPAGE_BPS = 50n;
/** the worst price an open accepts at `mark`: mark +/- bps, the same rule the client applies (a long pays up to it, a short sells down to it) */
export const openLimitPrice = (mark: bigint, side: Side, bps: bigint = DEFAULT_OPEN_SLIPPAGE_BPS): bigint => {
  const slip = (mark * bps) / 10_000n;
  return side === "long" ? mark + slip : mark - slip;
};

export const signedSize = (acct: EngineAccount | null, marketId: string): bigint => {
  const p = acct?.positions.find((x) => x.marketId === marketId);
  return !p ? 0n : p.side === "long" ? p.size : -p.size;
};

export interface DepositResult { account: PublicKey; signature: string; created: boolean }

/** Deposit into the wallet's trading account; creates the account in the SAME transaction when it has none (one wallet prompt). */
export async function depositFlow(d: FlowDeps, amount: bigint): Promise<DepositResult> {
  if (amount <= 0n) throw new Error("deposit amount must be > 0");
  const owner = d.wallet.publicKey;
  invalidateReads(); // an action: look for the account afresh, a shared "no account" answer (30 s) must not make this create a second one
  const existing = await d.adapter.findAccount(owner);
  const source = await d.adapter.quoteTokenAccount(owner);
  if (existing) {
    const { signature } = await run(d, "Depositing…", () => d.adapter.planDeposit({ owner, account: existing.address, sourceToken: source, amount }));
    return { account: existing.address, signature, created: false };
  }
  const { signature, plan } = await run(d, "Creating your account and depositing…", async () => {
    const create = await d.adapter.planCreateAccount({ owner });
    const dep = await d.adapter.planDeposit({ owner, account: create.created!, sourceToken: source, amount });
    return merge("create account + deposit", create, dep);
  });
  d.adapter.rememberAccount?.(owner, plan.created!);
  return { account: plan.created!, signature, created: true };
}

/**
 * After an open whose landed fill never showed in the position (an RPC that lags), a retry would start from the same stale read and could open the
 * full size again. So for UNSTALE_MS the same market refuses a new open while the read still shows the position the stalled open started from.
 */
const UNSTALE_MS = 120_000;
const stalled = new WeakMap<object, Map<string, { before: bigint; at: number; signature: string }>>();

/** part of the order is open although the action failed: a second press with the same typed size would add all of it again */
export const partlyFilled = (e: unknown): boolean => /The order stopped after \d+ fill|did not move after a landed fill/.test(e instanceof Error ? e.message : String(e));
export interface OpenResult { signatures: string[]; filled: bigint; wanted: bigint; account: EngineAccount }

/**
 * Open (or add to) a position of `size` POS_SCALE units. The matcher clamps each fill, so this loops: plan one fill ->
 * send -> read the account -> repeat until >= `tolerancePct`% of the wanted change is filled. Stops with an error if a
 * fill lands but the position does not move (nothing is retried blindly).
 */
export async function openFlow(d: FlowDeps, a: { marketId: string; side: Side; size: bigint; maxSlippageBps?: bigint; tolerancePct?: bigint; maxFills?: number }): Promise<OpenResult> {
  if (a.size <= 0n) throw new Error("size must be > 0");
  const owner = d.wallet.publicKey;
  let acct = await d.adapter.findAccount(owner);
  if (!acct) throw new Error("no trading account: deposit first");
  const dir = a.side === "long" ? 1n : -1n, start = signedSize(acct, a.marketId), target = start + dir * a.size;
  const key = `${acct.address.toBase58()}:${a.marketId}`, prior = stalled.get(d.adapter)?.get(key);
  if (prior) {
    if (Date.now() - prior.at < UNSTALE_MS && start === prior.before) {
      throw new Error(`your last open on ${a.marketId} landed (${prior.signature}) but the position does not show it yet; wait a moment and refresh before opening again`);
    }
    stalled.get(d.adapter)!.delete(key);
  }
  const tol = a.tolerancePct ?? 97n, signatures: string[] = [];
  let anchor: bigint | undefined;
  for (let i = 0; i < (a.maxFills ?? 16); i++) {
    const have = signedSize(acct, a.marketId), left = (target - have) * dir;
    if (left <= 0n || ((have - start) * dir * 100n >= a.size * tol)) break;
    // The limit is a bound on the WHOLE order: the first fill's limit (mark +/- slippage at that moment) is carried to every later fill. Re-deriving it from the live
    // mark on each of up to 16 fills would let a drifting market walk the limit with it (audit M-3).
    let signature: string;
    try {
      ({ signature } = await run(d, `Opening ${a.side} ${a.marketId} (fill ${i + 1})…`, async () => {
        const plan = await d.adapter.planOpen({ owner, account: acct!.address, marketId: a.marketId, side: a.side, size: left, maxSlippageBps: a.maxSlippageBps, limitPrice: anchor });
        if (anchor === undefined && plan.limitPrice !== undefined) anchor = plan.limitPrice;
        return plan;
      }));
    } catch (e) {
      // an earlier fill already landed: say how much of the order is open, so a refusal past the pinned limit does not read as "nothing happened"
      const done = (signedSize(acct, a.marketId) - start) * dir;
      if (signatures.length === 0 || done <= 0n) throw e;
      const note = `The order stopped after ${signatures.length} fill(s): ${formatUnits(done, 6, 6)} of ${formatUnits(a.size, 6, 6)} is open, ${/may still land|did not say whether/i.test(e instanceof Error ? e.message : String(e)) ? "the rest may still open: look at your position before you order again" : "the rest was not opened"}.`;
      if (e instanceof EngineRefusal) throw new EngineRefusal(e.code, `${e.name_}. ${note}`, e.flow, e); // keeps the program code for callers that read it
      throw new Error(`${friendlyRpcError(e)} ${note}`, { cause: e });
    }
    signatures.push(signature);
    // A public RPC can serve the account from before the landed fill. Planning the next fill from that stale read would
    // ask for the already-filled size again (up to ~2x the wanted position), so the next fill is only planned once the read
    // shows the position has moved. If it never does, stop: nothing is re-sent on a stale read.
    let moved = false;
    for (let r = 0; r < 12 && !moved; r++) {
      if (r > 0) await (d.sleep ?? ((ms: number) => new Promise<void>((res) => setTimeout(res, ms))))(500);
      acct = (await look(d, acct.address)) ?? acct; // a failed read is a late one
      moved = signedSize(acct, a.marketId) !== have;
    }
    if (!moved) {
      if (!stalled.has(d.adapter)) stalled.set(d.adapter, new Map());
      stalled.get(d.adapter)!.set(key, { before: have, at: Date.now(), signature });
      throw new Error(`position on ${a.marketId} did not move after a landed fill (${signature}); not sending another until it shows. Check your position, then retry`);
    }
  }
  return { signatures, filled: (signedSize(acct, a.marketId) - start) * dir, wanted: a.size, account: acct };
}

/** Close the whole position on a market (several fills if the matcher clamps), then settle any flat-leg PnL so the capital is withdrawable. */
export async function closeFlow(d: FlowDeps, a: { marketId: string; maxSlippageBps?: bigint; maxFills?: number }): Promise<{ signatures: string[]; account: EngineAccount }> {
  const owner = d.wallet.publicKey;
  let acct = await d.adapter.findAccount(owner);
  if (!acct) throw new Error("no trading account");
  const signatures: string[] = [];
  // the user is closing: whatever an earlier stalled open left behind no longer describes this position (a later open must not be refused on it)
  stalled.get(d.adapter)?.delete(`${acct.address.toBase58()}:${a.marketId}`);
  for (let i = 0; i < (a.maxFills ?? 16); i++) {
    const held = acct.positions.find((p) => p.marketId === a.marketId && p.rawSize > 0n);
    if (!held) break;
    // Core's NETTED trade works in EFFECTIVE (ADL-scaled) units and opens any surplus over the leg's close cap as a fresh opposite position:
    // send the close cap (closeSize), never the raw basis. A leg with cap 0 (ADL dust) cannot be reduced by a trade.
    // `size` is the CEIL of the effective quantity and can be 1 above the cap (even when size === rawSize), so it is never a stand-in: no closeSize, no close.
    const closeSize = held.closeSize;
    if (closeSize === undefined) throw new Error(`cannot work out a safe size to close ${a.marketId}: this engine did not report the position's close cap`);
    if (closeSize <= 0n) throw new Error(`the ${a.marketId} position cannot be closed with a trade: after auto-deleveraging its effective size rounds to 0`);
    const { signature } = await run(d, `Closing ${a.marketId} (fill ${i + 1})…`, () => d.adapter.planClose({ owner, account: acct!.address, marketId: a.marketId, size: closeSize, maxSlippageBps: a.maxSlippageBps }));
    signatures.push(signature);
    acct = (await d.adapter.getAccount(acct.address))!;
    if (acct.positions.find((p) => p.marketId === a.marketId && p.rawSize >= held.rawSize)) throw new Error(`close on ${a.marketId} did not reduce the position`);
  }
  if (acct.positions.some((p) => p.marketId === a.marketId)) throw new Error(`${a.marketId} is still open after ${a.maxFills ?? 16} fills`);
  const settle = await d.adapter.planRealizeFlat({ owner, account: acct.address });
  if (settle) {
    const { signature } = await run(d, "Settling closed position…", async () => (await d.adapter.planRealizeFlat({ owner, account: acct!.address })) ?? settle);
    signatures.push(signature);
  }
  return { signatures, account: (await d.adapter.getAccount(acct.address))! };
}

/** one read of the account that takes 2.5 s at most: on a busy RPC a single read can wait for minutes, and the page would stay locked on an action that is done */
const LOOK_MS = 2_500;
async function look(d: FlowDeps, address: PublicKey): Promise<EngineAccount | null> {
  let t: ReturnType<typeof setTimeout> | undefined;
  try { return await Promise.race([d.adapter.getAccount(address).catch(() => null), new Promise<null>((r) => { t = setTimeout(() => r(null), LOOK_MS); })]); } finally { clearTimeout(t); }
}
/** The account after a CONFIRMED transaction. The action is done whatever this read says, so a busy RPC here is null (not known), never an error that reads as "try again". */
async function readAfter(d: FlowDeps, address: PublicKey): Promise<EngineAccount | null> {
  for (let i = 0; i < 4; i++) {
    if (i > 0) await (d.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms))))(500);
    const a = await look(d, address); if (a) return a;
  }
  return null;
}

/** Withdraw `amount` (default: everything free) to the wallet's quote token account. */
export async function withdrawFlow(d: FlowDeps, amount?: bigint): Promise<{ signature: string; account: EngineAccount | null }> {
  const owner = d.wallet.publicKey;
  const acct = await d.adapter.findAccount(owner);
  if (!acct) throw new Error("no trading account");
  const dest = await d.adapter.quoteTokenAccount(owner);
  const settle = await d.adapter.planRealizeFlat({ owner, account: acct.address });
  if (settle) await run(d, "Settling closed position…", async () => (await d.adapter.planRealizeFlat({ owner, account: acct.address })) ?? settle);
  const { signature } = await run(d, "Withdrawing…", () => d.adapter.planWithdraw({ owner, account: acct.address, destToken: dest, amount }));
  return { signature, account: await readAfter(d, acct.address) };
}

export async function closeAccountFlow(d: FlowDeps): Promise<{ signature: string }> {
  const owner = d.wallet.publicKey;
  const acct = await d.adapter.findAccount(owner);
  if (!acct) throw new Error("no trading account");
  if (acct.capital > 0n || acct.positions.length) throw new Error("withdraw everything and close all positions first");
  const { signature } = await run(d, "Closing account…", () => d.adapter.planCloseAccount({ owner, account: acct.address }));
  return { signature };
}

// ---------------------------------------------------------------- LP vault
export async function vaultDepositFlow(d: FlowDeps, amount: bigint): Promise<{ signature: string }> {
  const owner = d.wallet.publicKey;
  const source = await d.adapter.quoteTokenAccount(owner);
  const { signature } = await run(d, "Depositing to the LP vault…", () => d.adapter.planVaultDeposit({ owner, sourceToken: source, amount }));
  return { signature };
}
export async function vaultRequestWithdrawFlow(d: FlowDeps, shares?: bigint): Promise<{ signature: string }> {
  const owner = d.wallet.publicKey;
  const { signature } = await run(d, "Requesting LP withdrawal…", () => d.adapter.planVaultRequestWithdraw({ owner, shares }));
  return { signature };
}
export async function vaultWithdrawFlow(d: FlowDeps, shares?: bigint): Promise<{ signature: string }> {
  const owner = d.wallet.publicKey;
  const dest = await d.adapter.quoteTokenAccount(owner);
  const { signature } = await run(d, "Withdrawing from the LP vault…", () => d.adapter.planVaultWithdraw({ owner, destToken: dest, shares }));
  return { signature };
}
