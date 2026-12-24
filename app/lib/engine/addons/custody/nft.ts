/**
 * Position NFT helpers the app needs on top of the SDK's PositionCustody client (`companions.positionCustody`): the two mint
 * transactions, the positions a wallet holds, and custody's wrapper around a Core withdraw. Nothing here sends anything.
 * Account layouts: rewrite/IFACE-custody-btranche.md.
 */
import { Keypair, PublicKey, SystemProgram, type Connection, type TransactionInstruction } from "@solana/web3.js";
import { ACCOUNT_SIZE, MINT_SIZE, TOKEN_PROGRAM_ID, createInitializeAccount3Instruction, createInitializeMint2Instruction } from "@solana/spl-token";
import { companions } from "@percolator/lean";
import { readU64LE } from "@/lib/u64le";

const custody = companions.positionCustody;
/** CustodyRec.nftMint */
const NFT_MINT_OFFSET = 104;

export interface MintNftAccounts { rec: Keypair; portfolio: Keypair; nftMint: Keypair; tok: Keypair }
export const freshMintNftAccounts = (): MintNftAccounts => ({ rec: Keypair.generate(), portfolio: Keypair.generate(), nftMint: Keypair.generate(), tok: Keypair.generate() });

export interface TxPart { instructions: TransactionInstruction[]; signers: Keypair[] }
export interface MintNftPlan {
  rec: PublicKey; portfolio: PublicKey; nftMint: PublicKey; holderTok: PublicKey; custodyPda: PublicKey; bump: number;
  /** transaction 1: the record, the NFT mint and the holder's token account (the fresh accounts do not fit in one transaction with Open) */
  prepare: TxPart;
  /** transaction 2: the Core portfolio account and custody Open. A new account signs its init call, so the portfolio key signs here. */
  open: TxPart;
}

/** `rent` = rent-exempt lamports for each account size */
export function planMintNft(a: {
  program: PublicKey; core: PublicKey; dex: PublicKey; owner: PublicKey; accounts: MintNftAccounts;
  rent: { rec: number; portfolio: number; mint: number; token: number };
}): MintNftPlan {
  const { accounts: x, owner } = a;
  const rec = x.rec.publicKey, portfolio = x.portfolio.publicKey, nftMint = x.nftMint.publicKey, tok = x.tok.publicKey;
  const [pda, bump] = custody.deriveCustodyPda(a.program, rec);
  return {
    rec, portfolio, nftMint, holderTok: tok, custodyPda: pda, bump,
    prepare: {
      signers: [x.rec, x.nftMint, x.tok],
      instructions: [
        SystemProgram.createAccount({ fromPubkey: owner, newAccountPubkey: rec, lamports: a.rent.rec, space: custody.CUSTODY_REC_SIZE, programId: a.program }),
        SystemProgram.createAccount({ fromPubkey: owner, newAccountPubkey: nftMint, lamports: a.rent.mint, space: MINT_SIZE, programId: TOKEN_PROGRAM_ID }),
        createInitializeMint2Instruction(nftMint, 0, pda, pda, TOKEN_PROGRAM_ID),
        SystemProgram.createAccount({ fromPubkey: owner, newAccountPubkey: tok, lamports: a.rent.token, space: ACCOUNT_SIZE, programId: TOKEN_PROGRAM_ID }),
        createInitializeAccount3Instruction(tok, nftMint, owner, TOKEN_PROGRAM_ID),
      ],
    },
    open: {
      signers: [x.rec, x.portfolio],
      instructions: [
        SystemProgram.createAccount({ fromPubkey: owner, newAccountPubkey: portfolio, lamports: a.rent.portfolio, space: custody.PORTFOLIO_BYTES, programId: a.core }),
        custody.open(a.program, { rec, opener: owner, percolator: a.core, custodyPda: pda, dex: a.dex, portfolio, nftMint, openerTok: tok, tokenProgram: TOKEN_PROGRAM_ID, bump }),
      ],
    },
  };
}

export interface HeldPosition { rec: PublicKey; record: companions.positionCustody.CustodyRec; nftMint: PublicKey; holderTok: PublicKey }

async function recordsOfMints(conn: Connection, program: PublicKey, mints: PublicKey[]) {
  const size = { dataSize: custody.CUSTODY_REC_SIZE };
  const rows = mints.length <= 8
    ? (await Promise.all(mints.map((m) => conn.getProgramAccounts(program, { commitment: "confirmed", filters: [size, { memcmp: { offset: NFT_MINT_OFFSET, bytes: m.toBase58() } }] })))).flat()
    : await conn.getProgramAccounts(program, { commitment: "confirmed", filters: [size] });
  const want = new Set(mints.map((m) => m.toBase58()));
  return rows.flatMap((r) => {
    let record: companions.positionCustody.CustodyRec;
    try { record = custody.parseCustodyRec(Buffer.from(r.account.data)); } catch { return []; }
    return want.has(record.nftMint.toBase58()) ? [{ rec: r.pubkey, record }] : [];
  });
}

/** Position NFTs `owner` holds now: frozen token accounts (amount 1, 0 decimals) whose mint is the NFT of a custody record of this Core + dex. */
export async function listHeldPositions(conn: Connection, program: PublicKey, owner: PublicKey, pins: { percolator: PublicKey; dex: PublicKey }): Promise<HeldPosition[]> {
  const toks = await conn.getParsedTokenAccountsByOwner(owner, { programId: TOKEN_PROGRAM_ID }, "confirmed");
  const cand = new Map<string, PublicKey>();
  for (const t of toks.value) {
    const i = (t.account.data as { parsed?: { info?: { mint: string; state: string; tokenAmount?: { amount: string; decimals: number } } } }).parsed?.info;
    if (i && i.tokenAmount?.amount === "1" && i.tokenAmount.decimals === 0 && i.state === "frozen") cand.set(i.mint, t.pubkey);
  }
  if (!cand.size) return [];
  const recs = await recordsOfMints(conn, program, [...cand.keys()].map((m) => new PublicKey(m)));
  return recs.filter((r) => r.record.percolator.equals(pins.percolator) && r.record.dex.equals(pins.dex))
    .map((r) => ({ rec: r.rec, record: r.record, nftMint: r.record.nftMint, holderTok: cand.get(r.record.nftMint.toBase58())! }))
    .sort((a, b) => a.rec.toBase58().localeCompare(b.rec.toBase58()));
}

/**
 * The SDK's `LeanClient.withdraw` built for the custody PDA as owner is [RefreshPortfolio?, WithdrawCollateral]. The same list with
 * the Core withdraw replaced by custody's Op 1 (the holder signs). Refuses a Core instruction that is not exactly the one asked for:
 * it decides where the money goes.
 */
export function wrapCoreWithdraw(
  program: PublicKey, holder: companions.positionCustody.Holder, coreIxs: TransactionInstruction[],
  expect: { dex: PublicKey; portfolio: PublicKey; destToken: PublicKey; amount?: bigint },
): TransactionInstruction[] {
  const core = coreIxs[coreIxs.length - 1];
  if (!core || !core.programId.equals(holder.percolator) || core.data[0] !== 7 || core.data.length !== 9 || core.keys.length < 7) throw new Error("withdraw: the last instruction is not a Core withdrawal");
  const k = core.keys.map((x) => x.pubkey);
  if (!k[0].equals(expect.dex) || !k[1].equals(expect.portfolio) || !k[2].equals(holder.custodyPda) || !k[3].equals(expect.destToken)) throw new Error("withdraw: the Core withdrawal is not for this position and this wallet");
  const amount = readU64LE(core.data, 1);
  if (amount <= 0n || (expect.amount !== undefined && amount !== expect.amount)) throw new Error("withdraw: the Core withdrawal is not for the amount asked");
  const w = custody.withdraw(program, holder, { dex: k[0], portfolio: k[1], destTok: k[3], mint: k[4], vault: k[5], tokenProgram: k[6], amount, markets: k.slice(7) });
  return [...coreIxs.slice(0, -1), w];
}
