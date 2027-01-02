/**
 * Which build of two programs is on the chain: the RiskController (does a new pool of a user's market get the creator's lock) and the Launcher (2,000 or 20,000 shares before the insurance fund
 * is paid). And whether OpeningStake can take a creator's stake: that one is asked for its bytes, because money goes in on its word (`stakeLockThere`). Told by the length of the program's data account, read at the chain (no bytes come back). What is not known reads as the answer that promises less: locked, and 20,000.
 * The lengths are devnet's before the program update; 198,437 is what the RiskController's account has for some seconds while it is changed. A pool that exists speaks for itself (`lockOf`).
 */
import { PublicKey } from "@solana/web3.js";
import type { AddonsContext } from "../context";
import { within } from "../../within";

export const PROGRAM_LOADER = new PublicKey("BPFLoaderUpgradeab1e11111111111111111111111");
export const NO_LOCK_SPACES: readonly number[] = [188_197, 198_437];
export const OLD_LAUNCHER_SPACE = 72_373;
/** an answer is kept this long at most (the hook asks again), and a read is waited for this long */
export const RULES_KEPT_MS = 30_000, RULES_WAIT_MS = 4_000;
export interface ProgramRules { lock: boolean; newShares: boolean; /** a launch puts the opening insurance stake into the program's lock */ stakeLock: boolean }
export const UNKNOWN_RULES: ProgramRules = { lock: true, newShares: false, stakeLock: false };
/** said when a press was made under the words of before the change */
export const RULE_CHANGED = "The program changed after this page was read: the money in a new vault now stays in until 7 days after a public notice. The vault was not made. Read the lines about it again, then press once more.";
/** the same press when the chain gave no answer: nothing is claimed about the program */
export const RULE_UNREAD = "It could not be read whether a new vault is locked now, so the vault was not made. Press again in a moment.";

export const programDataOf = (program: PublicKey): PublicKey => PublicKey.findProgramAddressSync([program.toBuffer()], PROGRAM_LOADER)[0];

/** web3.js drops `space` from an account read, so the answer is taken as the node gave it */
type Rpc = { _rpcRequest(method: string, args: unknown[]): Promise<{ result?: { value?: { owner?: unknown; space?: unknown; data?: unknown } | null } }> };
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
/** which Launcher is there: true = the one that pays a fund of 2,000 shares, false = the one of before (or this site has none), null = not read */
export const launcherVersion = async (ctx: AddonsContext): Promise<boolean | null> => { if (!ctx.dep.launcher?.program) return false; const n = await spaceOf(ctx, ctx.dep.launcher.program); return n === null ? null : n !== OLD_LAUNCHER_SPACE; };
export const newSharesThere = async (ctx: AddonsContext): Promise<boolean> => (await launcherVersion(ctx)) === true;
/** the OpeningStake build that this site was written for: percolator-lean companions, reproduced from its source by two builds. Any other one is not used, whatever it can do */
export const STAKE_LOCK_BUILD = { bytes: 28_672, sha256: "e0e3b826ca7d9dfbcf8b0e8454d79362bc88192a68146cb3f0dfbf3f9c09f0b6" };
/** what stands in front of a program's bytes in its data account: the kind (3), the slot it was put in, and who may change it */
const HEADER = 45;
/** the hash of a program's bytes, by program and the slot they were put in: they change only together with that slot */
const hashes = new Map<string, string>();
async function dataOf(ctx: AddonsContext, program: PublicKey, dataSlice?: { offset: number; length: number }): Promise<{ space: number; data: Buffer; slot: bigint } | null> {
  const res = await (ctx.conn as unknown as Rpc)._rpcRequest("getAccountInfo", [programDataOf(program).toBase58(), { encoding: "base64", commitment: "confirmed", ...(dataSlice ? { dataSlice } : {}) }]), v = res.result?.value;
  if (!v || v.owner !== PROGRAM_LOADER.toBase58() || typeof v.space !== "number" || !Array.isArray(v.data) || typeof v.data[0] !== "string") return null;
  const data = Buffer.from(v.data[0], "base64"); if (data.length < HEADER || data.readUInt32LE(0) !== 3) return null;
  return { space: v.space, data, slot: new DataView(data.buffer, data.byteOffset, data.byteLength).getBigUint64(4, true) };
}
/**
 * May a launch put the creator's stake into the lock? Yes only when all of it was read just now and is as it has to be: the program is in the manifest and its bytes on the chain are the known ones, the
 * dex takes no strangers' money (`closed`), and the RiskController gives notices, which free the stake later. Anything else, also no answer in time, is a no: then a launch whose page had said the lock asks before it makes a plain deposit.
 */
export async function stakeLockThere(ctx: AddonsContext, known: { bytes: number; sha256: string } = STAKE_LOCK_BUILD): Promise<boolean> {
  const program = ctx.dep?.openingStake?.program, risk = ctx.dep?.risk?.program; if (!program || !risk) return false;
  const sameBytes = async (): Promise<boolean> => {
    const head = await dataOf(ctx, program, { offset: 0, length: HEADER }); if (!head || head.space !== HEADER + known.bytes) return false;
    const key = `${program.toBase58()}:${head.slot}`; let hash = hashes.get(key);
    if (!hash) {
      const all = await dataOf(ctx, program); if (!all || all.slot !== head.slot || all.data.length !== HEADER + known.bytes) return false;
      hash = Buffer.from(await crypto.subtle.digest("SHA-256", Uint8Array.from(all.data.subarray(HEADER)))).toString("hex"); hashes.set(key, hash);
    }
    return hash === known.sha256;
  };
  const closed = async (): Promise<boolean> => { const a = await ctx.conn.getAccountInfo(ctx.lean.deployment.dex, "confirmed"); return !!a?.owner.equals(ctx.lean.deployment.programs.percolator) && a.data.length > 7 && a.data[7] !== 0; };
  const notices = async (): Promise<boolean> => { const n = await spaceOf(ctx, risk); return n !== null && !NO_LOCK_SPACES.includes(n); };
  try { return (await within(Promise.all([sameBytes(), closed(), notices()]), RULES_WAIT_MS)).every(Boolean); } catch { return false; }
}
export async function readProgramRules(ctx: AddonsContext): Promise<ProgramRules> {
  const [lock, newShares, stakeLock] = await Promise.all([lockThere(ctx), newSharesThere(ctx), stakeLockThere(ctx)]);
  return { lock, newShares, stakeLock };
}
