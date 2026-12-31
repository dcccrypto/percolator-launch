/**
 * Which build of two programs is on the chain: the RiskController (does a new pool of a user's market get the creator's lock) and the Launcher (2,000 or 20,000 shares before the insurance fund
 * is paid). Told by the length of the program's data account, read at the chain (no bytes come back). What is not known reads as the answer that promises less: locked, and 20,000.
 * The lengths are devnet's before the program update; 198,437 is what the RiskController's account has for some seconds while it is changed. A pool that exists speaks for itself (`lockOf`).
 */
import { PublicKey } from "@solana/web3.js";
import type { AddonsContext } from "../context";

export const PROGRAM_LOADER = new PublicKey("BPFLoaderUpgradeab1e11111111111111111111111");
export const NO_LOCK_SPACES: readonly number[] = [188_197, 198_437];
export const OLD_LAUNCHER_SPACE = 72_373;
/** an answer is kept this long at most (the hook asks again), and a read is waited for this long */
export const RULES_KEPT_MS = 30_000, RULES_WAIT_MS = 4_000;
export interface ProgramRules { lock: boolean; newShares: boolean }
export const UNKNOWN_RULES: ProgramRules = { lock: true, newShares: false };
/** said when a press was made under the words of before the change */
export const RULE_CHANGED = "The program changed after this page was read: the money in a new vault now stays in until 7 days after a public notice. The vault was not made. Read the lines about it again, then press once more.";
/** the same press when the chain gave no answer: nothing is claimed about the program */
export const RULE_UNREAD = "It could not be read whether a new vault is locked now, so the vault was not made. Press again in a moment.";

export const programDataOf = (program: PublicKey): PublicKey => PublicKey.findProgramAddressSync([program.toBuffer()], PROGRAM_LOADER)[0];

/** web3.js drops `space` from an account read, so the answer is taken as the node gave it */
type Rpc = { _rpcRequest(method: string, args: unknown[]): Promise<{ result?: { value?: { owner?: unknown; space?: unknown } | null } }> };
/** the length of the program's data account; null = not known (no answer, no such account, not the loader's, or a length no program has) */
async function spaceOf(ctx: AddonsContext, program: PublicKey | undefined): Promise<number | null> {
  if (!program) return null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const asked = (ctx.conn as unknown as Rpc)._rpcRequest("getAccountInfo", [programDataOf(program).toBase58(), { encoding: "base64", commitment: "confirmed", dataSlice: { offset: 0, length: 0 } }]);
    const res = await Promise.race([asked, new Promise<never>((_, no) => { timer = setTimeout(() => no(new Error("no answer")), RULES_WAIT_MS); })]);
    const v = res.result?.value, space = v?.space;
    return v && v.owner === PROGRAM_LOADER.toBase58() && typeof space === "number" && Number.isSafeInteger(space) && space > 1_000 ? space : null;
  } catch { return null; } finally { clearTimeout(timer); }
}
export const lockThere = async (ctx: AddonsContext): Promise<boolean> => { const n = await spaceOf(ctx, ctx.dep.risk?.program); return n === null || !NO_LOCK_SPACES.includes(n); };
/** asked for a press that showed the words of a vault without the lock: null = they still hold, else what to say instead */
export const stillUnlocked = async (ctx: AddonsContext): Promise<string | null> => { const n = await spaceOf(ctx, ctx.dep.risk?.program); return n === null ? RULE_UNREAD : NO_LOCK_SPACES.includes(n) ? null : RULE_CHANGED; };
export const newSharesThere = async (ctx: AddonsContext): Promise<boolean> => { const n = await spaceOf(ctx, ctx.dep.launcher?.program); return n !== null && n !== OLD_LAUNCHER_SPACE; };
export async function readProgramRules(ctx: AddonsContext): Promise<ProgramRules> {
  const [lock, newShares] = await Promise.all([lockThere(ctx), newSharesThere(ctx)]);
  return { lock, newShares };
}
