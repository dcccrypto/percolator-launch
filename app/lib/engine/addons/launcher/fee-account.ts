/**
 * Which token account takes the creator's part of a payout (`distributeIx`, earnings.ts).
 *
 * The program takes any token account of the classic Token program with the right mint, owned by the recorded creator and not frozen (Launcher.lean `checkDestTok`). A creator can hand their usual
 * (associated) account to another key: it is then refused (908) for as long as it stays so, the fees wait, and whoever leaves the market's loss buffer meanwhile leaves without a share of them. So another account
 * of the creator's is taken then. The payer can make one without the creator, at an address that follows from the payer and the creator and is found again. SOL that somebody sent to such an
 * address is no hindrance.
 *
 * The same choice of account as `creatorFeeAccount` of @percolator/lean (percolator-sdk); the vendored package is older than it. payout-account.test.ts and the package's test hold the same address.
 */
import { PublicKey, SystemProgram, type Connection, type TransactionInstruction } from "@solana/web3.js";
import { TOKEN_PROGRAM_ID, createAssociatedTokenAccountIdempotentInstruction, createInitializeAccount3Instruction, getAssociatedTokenAddressSync } from "@solana/spl-token";
import { rentFor, lamportsSaid } from "../../rent";

const TOKEN_ACCOUNT_SIZE = 165;
/** how many further accounts one payer tries for one creator */
export const OTHER_FEE_ACCOUNTS = 4;
/** so long an answer of the node is waited for: the list of the creator's accounts, and each read of them. A request that is refused for its rate is asked again after 5 s and up to 1.5 s more (batchRpc.ts, /api/rpc): the limit leaves room for that once */
const WAIT_MS = 8_000;
export const FEE_ACCOUNT_SILENT = "The network did not answer about the creator's token account. Press again.";
const inTime = <T>(asked: Promise<T>): Promise<T> => {
  let late: ReturnType<typeof setTimeout> | undefined;
  return Promise.race([asked, new Promise<never>((_, no) => { late = setTimeout(() => no(new Error(FEE_ACCOUNT_SILENT)), WAIT_MS); })]).finally(() => clearTimeout(late));
};
type Info = { owner: PublicKey; data: Uint8Array; lamports: number } | null | undefined;

/** can the program pay into this account? */
export const canTakeFees = (a: Info, mint: PublicKey, owner: PublicKey): boolean =>
  !!a && a.owner.equals(TOKEN_PROGRAM_ID) && a.data.length >= TOKEN_ACCOUNT_SIZE && mint.equals(new PublicKey(a.data.subarray(0, 32))) && owner.equals(new PublicKey(a.data.subarray(32, 64))) && a.data[108] === 1;
/** no account here yet: it can be made, also when somebody has sent SOL to the address */
export const nothingThere = (a: Info): boolean => !a || (a.owner.equals(SystemProgram.programId) && a.data.length === 0);

/** `setup` goes in front of the payout and makes `account`. `once`: set when it makes a further account, which can be made only once: a second transaction with the same `setup` fails after the first */
export interface CreatorFeeAccount { account: PublicKey; setup: TransactionInstruction[]; once?: PublicKey; /** `setup` opens it: it is not there now */ opens?: true }

/** may only its owner close it? A stranger can make an account, name themselves as the one who may close it and hand it to the creator: the Token program keeps that, and they could close it under a payout */
const onlyTheOwnerCloses = (d: Uint8Array, owner: PublicKey): boolean => d[129] === 0 || owner.equals(new PublicKey(d.subarray(133, 165)));
/** an account of the creator's that takes the fees already, whoever made it (the helper, another who staked, the creator): the fullest. null also when the node does not list them */
async function held(conn: Pick<Connection, "getTokenAccountsByOwner">, mint: PublicKey, owner: PublicKey): Promise<PublicKey | null> {
  try {
    const amount = (x: { account: { data: Uint8Array } }) => new DataView(x.account.data.buffer, x.account.data.byteOffset + 64, 8).getBigUint64(0, true);
    const { value } = await inTime(conn.getTokenAccountsByOwner(owner, { mint }, "confirmed"));
    const best = value.filter((x) => canTakeFees(x.account, mint, owner) && onlyTheOwnerCloses(x.account.data, owner)).sort((a, b) => (amount(b) > amount(a) ? 1 : amount(b) < amount(a) ? -1 : a.pubkey.toBase58() < b.pubkey.toBase58() ? -1 : 1))[0];
    return best?.pubkey ?? null;
  } catch { return null; }
}

/** the creator's usual account when it can take the fees or is not there yet, else another of theirs that can take them, else the first of `payer`'s further ones for this creator that can be made. null: none */
export async function creatorFeeAccount(conn: Connection, a: { payer: PublicKey; creator: PublicKey; mint: PublicKey }): Promise<CreatorFeeAccount | null> {
  const usual = getAssociatedTokenAddressSync(a.mint, a.creator, true);
  const [at] = await inTime(conn.getMultipleAccountsInfo([usual], "confirmed"));
  // made in front also when it is there: the creator can close an empty one between this read and the payout, which the program then refuses (908)
  if (canTakeFees(at, a.mint, a.creator) || nothingThere(at)) return { account: usual, ...(nothingThere(at) ? { opens: true as const } : {}), setup: [createAssociatedTokenAccountIdempotentInstruction(a.payer, usual, a.creator, a.mint)] };
  const theirs = await held(conn, a.mint, a.creator);
  if (theirs) return { account: theirs, setup: [] };

  const others = await Promise.all(Array.from({ length: OTHER_FEE_ACCOUNTS }, async (_, i) => {
    const seed = `fees${i}:${a.creator.toBase58()}`.slice(0, 32);
    return { seed, address: await PublicKey.createWithSeed(a.payer, seed, TOKEN_PROGRAM_ID) };
  }));
  const there = await inTime(conn.getMultipleAccountsInfo(others.map((x) => x.address), "confirmed"));
  const ready = others.find((_, i) => canTakeFees(there[i], a.mint, a.creator));
  if (ready) return { account: ready.address, setup: [] };
  const i = there.findIndex(nothingThere);
  if (i < 0) return null;
  const { seed, address } = others[i]!;
  // (the rent as every place here reads it, rent-read.ts: a node that is silent, says 0 or names a price outside the known ones is not waited for and not believed: a stake goes through this too)
  // (the balance is the node's word too; what is there only makes the sum smaller than the rent)
  const has = there[i] ? lamportsSaid(there[i]!.lamports, address) : 0;
  const short = (await rentFor(conn, TOKEN_ACCOUNT_SIZE)) - has;
  return {
    account: address, once: address, opens: true,
    setup: [
      ...(short > 0 ? [SystemProgram.transfer({ fromPubkey: a.payer, toPubkey: address, lamports: short })] : []),
      SystemProgram.allocate({ accountPubkey: address, basePubkey: a.payer, seed, space: TOKEN_ACCOUNT_SIZE, programId: TOKEN_PROGRAM_ID }),
      createInitializeAccount3Instruction(address, a.mint, a.creator, TOKEN_PROGRAM_ID),
    ],
  };
}
