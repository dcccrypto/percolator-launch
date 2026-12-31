/**
 * Which token account takes the creator's part of a payout (`distributeIx`, earnings.ts).
 *
 * The program takes any token account of the classic Token program with the right mint, owned by the recorded creator and not frozen (Launcher.lean `checkDestTok`). A creator can hand their usual
 * (associated) account to another key: it is then refused (908) for as long as it stays so, the fees wait, and whoever leaves the market's loss buffer meanwhile leaves without a share of them. So another account
 * of the creator's is taken then. The payer can make one without the creator, at an address that follows from the payer and the creator and is found again. SOL that somebody sent to such an
 * address is no hindrance.
 *
 * The same rule as `creatorFeeAccount` of @percolator/lean (percolator-sdk); the vendored package is older than it. payout-account.test.ts and the package's test hold the same address.
 */
import { PublicKey, SystemProgram, type Connection, type TransactionInstruction } from "@solana/web3.js";
import { TOKEN_PROGRAM_ID, createAssociatedTokenAccountIdempotentInstruction, createInitializeAccount3Instruction, getAssociatedTokenAddressSync } from "@solana/spl-token";
import { rentAt } from "@percolator/lean";
import { rentFloor } from "../../rent";

const TOKEN_ACCOUNT_SIZE = 165;
/** how many further accounts one payer tries for one creator */
export const OTHER_FEE_ACCOUNTS = 4;
/** so long the list of the creator's accounts is waited for */
const LIST_MS = 5_000;
type Info = { owner: PublicKey; data: Uint8Array; lamports: number } | null | undefined;

/** can the program pay into this account? */
export const canTakeFees = (a: Info, mint: PublicKey, owner: PublicKey): boolean =>
  !!a && a.owner.equals(TOKEN_PROGRAM_ID) && a.data.length >= TOKEN_ACCOUNT_SIZE && mint.equals(new PublicKey(a.data.subarray(0, 32))) && owner.equals(new PublicKey(a.data.subarray(32, 64))) && a.data[108] === 1;
/** no account here yet: it can be made, also when somebody has sent SOL to the address */
export const nothingThere = (a: Info): boolean => !a || (a.owner.equals(SystemProgram.programId) && a.data.length === 0);

/** `setup` goes in front of the payout and makes `account`. `once`: set when it makes a further account, which can be made only once: a second transaction with the same `setup` fails after the first */
export interface CreatorFeeAccount { account: PublicKey; setup: TransactionInstruction[]; once?: PublicKey }

/** may only its owner close it? A stranger can make an account, name themselves as the one who may close it and hand it to the creator: the Token program keeps that, and they could close it under a payout */
const onlyTheOwnerCloses = (d: Uint8Array, owner: PublicKey): boolean => d[129] === 0 || owner.equals(new PublicKey(d.subarray(133, 165)));
/** an account of the creator's that takes the fees already, whoever made it (the helper, another who staked, the creator): the fullest. null also when the node does not list them */
async function held(conn: Pick<Connection, "getTokenAccountsByOwner">, mint: PublicKey, owner: PublicKey): Promise<PublicKey | null> {
  try {
    const amount = (x: { account: { data: Uint8Array } }) => new DataView(x.account.data.buffer, x.account.data.byteOffset + 64, 8).getBigUint64(0, true);
    const asked = conn.getTokenAccountsByOwner(owner, { mint }, "confirmed");
    let late: ReturnType<typeof setTimeout> | undefined;
    const { value } = await Promise.race([asked, new Promise<never>((_, no) => { late = setTimeout(() => no(new Error("no answer")), LIST_MS); })]).finally(() => clearTimeout(late));
    const best = value.filter((x) => canTakeFees(x.account, mint, owner) && onlyTheOwnerCloses(x.account.data, owner)).sort((a, b) => (amount(b) > amount(a) ? 1 : amount(b) < amount(a) ? -1 : a.pubkey.toBase58() < b.pubkey.toBase58() ? -1 : 1))[0];
    return best?.pubkey ?? null;
  } catch { return null; }
}

/** the creator's usual account when it can take the fees or is not there yet, else another of theirs that can take them, else the first of `payer`'s further ones for this creator that can be made. null: none */
export async function creatorFeeAccount(conn: Connection, a: { payer: PublicKey; creator: PublicKey; mint: PublicKey }): Promise<CreatorFeeAccount | null> {
  const usual = getAssociatedTokenAddressSync(a.mint, a.creator, true);
  const [at] = await conn.getMultipleAccountsInfo([usual], "confirmed");
  if (canTakeFees(at, a.mint, a.creator)) return { account: usual, setup: [] };
  if (nothingThere(at)) return { account: usual, setup: [createAssociatedTokenAccountIdempotentInstruction(a.payer, usual, a.creator, a.mint)] };
  const theirs = await held(conn, a.mint, a.creator);
  if (theirs) return { account: theirs, setup: [] };

  const others = await Promise.all(Array.from({ length: OTHER_FEE_ACCOUNTS }, async (_, i) => {
    const seed = `fees${i}:${a.creator.toBase58()}`.slice(0, 32);
    return { seed, address: await PublicKey.createWithSeed(a.payer, seed, TOKEN_PROGRAM_ID) };
  }));
  const there = await conn.getMultipleAccountsInfo(others.map((x) => x.address), "confirmed");
  const ready = others.find((_, i) => canTakeFees(there[i], a.mint, a.creator));
  if (ready) return { account: ready.address, setup: [] };
  const i = there.findIndex(nothingThere);
  if (i < 0) return null;
  const { seed, address } = others[i]!;
  // (`rentAt` refuses a node that names more than twice the known price: what is sent here goes into an account that the creator can close. 0: the node did not say)
  // (the balance is the node's word too: one below nothing is refused as the package's `readSnapshot` does; what is there only makes the sum smaller than the rent)
  const has = there[i]?.lamports ?? 0;
  if (!(has >= 0)) throw new Error(`the node says that ${address.toBase58()} holds ${has} lamports: ask another node`);
  const short = ((await rentAt(conn, TOKEN_ACCOUNT_SIZE)) || rentFloor(TOKEN_ACCOUNT_SIZE)) - Math.max(0, has);
  return {
    account: address, once: address,
    setup: [
      ...(short > 0 ? [SystemProgram.transfer({ fromPubkey: a.payer, toPubkey: address, lamports: short })] : []),
      SystemProgram.allocate({ accountPubkey: address, basePubkey: a.payer, seed, space: TOKEN_ACCOUNT_SIZE, programId: TOKEN_PROGRAM_ID }),
      createInitializeAccount3Instruction(address, a.mint, a.creator, TOKEN_PROGRAM_ID),
    ],
  };
}
