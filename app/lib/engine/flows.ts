/**
 * Engine-agnostic user flows: written against EngineAdapter only (never against Lean or Rust types), so the same
 * code drives whichever adapter is active. Each flow plans, signs through the app wallet (sendPlan) and re-reads
 * chain state; none keeps local state of its own.
 */
import type { Connection, PublicKey } from "@solana/web3.js";
import type { WalletLike } from "@/lib/tx";
import type { EngineAccount, EngineAdapter, EnginePlan } from "./types";
import { PressChanged, positionChanged, sameSize, type Press } from "./press";
import { sendWithRetry, sendPlan } from "./send";
import { invalidateReads } from "./poll";
import { SEATS_ONLY } from "./closed-dex";

export interface FlowDeps {
  adapter: EngineAdapter;
  connection: Connection;
  /** connected wallet; `publicKey` is required, signing goes through sendTx */
  wallet: WalletLike & { publicKey: PublicKey };
  onStatus?: (message: string) => void;
  sender?: typeof sendPlan;
  sleep?: (ms: number) => Promise<void>;
  /** the press this flow was started by (./press.ts); its wallet is `wallet` */
  press?: Press;
}

const say = (d: FlowDeps, m: string) => d.onStatus?.(m);
const run = (d: FlowDeps, label: string, plan: () => Promise<EnginePlan>) => {
  say(d, label);
  return sendWithRetry({ adapter: d.adapter, connection: d.connection, wallet: d.wallet, plan, sender: d.sender, sleep: d.sleep, check: d.press ? () => d.press!.check() : undefined });
};
const merge = (label: string, ...ps: EnginePlan[]): EnginePlan => ({
  label, instructions: ps.flatMap((p) => p.instructions), signers: ps.flatMap((p) => p.signers), created: ps.find((p) => p.created)?.created,
});

/** one read of the account that takes 2.5 s at most: on a busy RPC a single read can wait for minutes, and the page would stay locked on an action that is done */
const LOOK_MS = 2_500;
async function look(d: FlowDeps, address: PublicKey): Promise<EngineAccount | null> {
  let t: ReturnType<typeof setTimeout> | undefined;
  try { return await Promise.race([d.adapter.getAccount(address).catch(() => null), new Promise<null>((r) => { t = setTimeout(() => r(null), LOOK_MS); })]); } finally { clearTimeout(t); }
}
/**
 * The account as it stands after a transaction that is CONFIRMED. The action is done whatever this read says: a busy RPC here must never read as "try again" (the
 * next press would do it twice). null = not known; the page's own poll shows it.
 */
async function readAfter(d: FlowDeps, address: PublicKey): Promise<EngineAccount | null> {
  for (let i = 0; i < 4; i++) {
    if (i > 0) await (d.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms))))(500);
    const a = await look(d, address); if (a) return a;
  }
  return null;
}
export const CLOSE_NOT_SHOWN = "Your close went through, but the network has not shown your account yet. Check your positions before you press again.";

/** longer than the RPC proxy keeps an answer */
const ASK_AGAIN_MS = 1_600;
export interface DepositResult { account: PublicKey; signature: string; created: boolean }

/** Deposit into the wallet's trading account; creates the account in the SAME transaction when it has none (one wallet prompt). */
export async function depositFlow(d: FlowDeps, amount: bigint): Promise<DepositResult> {
  if (amount <= 0n) throw new Error("deposit amount must be > 0");
  if (d.adapter.seatsOnly) throw new Error(SEATS_ONLY);
  const owner = d.wallet.publicKey;
  invalidateReads(); // an action: look for the account afresh, a shared "no account" answer (30 s) must not make this create a second one
  let existing = await d.adapter.findAccount(owner);
  // the list it is looked up in can come back short without an error (scan.ts), and a second account would hide the first: asked twice before one is made
  if (!existing) { await (d.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms))))(ASK_AGAIN_MS); invalidateReads(); existing = await d.adapter.findAccount(owner); }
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


const signedOf = (p?: { side: string; size: bigint }): bigint => (!p ? 0n : p.side === "long" ? p.size : -p.size);

/** Close the whole position on a market (several fills if the matcher clamps), then settle any flat-leg PnL so the capital is withdrawable. */
export async function closeFlow(d: FlowDeps, a: { marketId: string; maxSlippageBps?: bigint; maxFills?: number }): Promise<{ signatures: string[]; account: EngineAccount | null }> {
  const owner = d.wallet.publicKey;
  let acct = await d.adapter.findAccount(owner);
  if (!acct) throw new Error("no trading account");
  const signatures: string[] = [];
  for (let i = 0; i < (a.maxFills ?? 16); i++) {
    const held = acct.positions.find((p) => p.marketId === a.marketId && p.rawSize > 0n);
    if (!signatures.length) d.press?.holds(signedOf(held)); // what was on the screen at the press
    if (!held) break;
    // Core's NETTED trade works in EFFECTIVE (ADL-scaled) units and opens any surplus over the leg's close cap as a fresh opposite position:
    // send the close cap (closeSize), never the raw basis. A leg with cap 0 (ADL dust) cannot be reduced by a trade.
    // `size` is the CEIL of the effective quantity and can be 1 above the cap (even when size === rawSize), so it is never a stand-in: no closeSize, no close.
    const closeSize = held.closeSize;
    if (closeSize === undefined) throw new Error(`cannot work out a safe size to close ${a.marketId}: this engine did not report the position's close cap`);
    if (closeSize <= 0n) throw new Error(`the ${a.marketId} position cannot be closed with a trade: after auto-deleveraging its effective size rounds to 0`);
    let tried = 0;
    const { signature } = await run(d, `Closing ${a.marketId} (fill ${i + 1})…`, async () => {
      // a repeated send goes only for the very position the first was made for
      if (tried++ > 0 && d.press) {
        const now = (await d.adapter.findAccount(owner))?.positions.find((p) => p.marketId === a.marketId && p.rawSize > 0n);
        if (now?.rawSize !== held.rawSize || now.side !== held.side || !sameSize(signedOf(now), signedOf(held))) throw new PressChanged(positionChanged(signedOf(held), signedOf(now)), signedOf(now));
      }
      return d.adapter.planClose({ owner, account: acct!.address, marketId: a.marketId, size: closeSize, maxSlippageBps: a.maxSlippageBps });
    });
    signatures.push(signature);
    const now = await readAfter(d, acct.address);
    if (!now) throw new Error(CLOSE_NOT_SHOWN);
    acct = now;
    if (acct.positions.find((p) => p.marketId === a.marketId && p.rawSize >= held.rawSize)) throw new Error(`close on ${a.marketId} did not reduce the position`);
  }
  if (acct.positions.some((p) => p.marketId === a.marketId)) throw new Error(`${a.marketId} is still open after ${a.maxFills ?? 16} fills`);
  const settle = await d.adapter.planRealizeFlat({ owner, account: acct.address });
  if (settle) {
    const { signature } = await run(d, "Settling closed position…", async () => (await d.adapter.planRealizeFlat({ owner, account: acct!.address })) ?? settle);
    signatures.push(signature);
  }
  return { signatures, account: await readAfter(d, acct.address) };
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
