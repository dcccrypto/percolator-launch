/**
 * Shared helpers for the add-on journey tests (local validator, Toly's d8dee78 stack + our companion ELFs).
 * Started by ~/leanmig/work/lean-app-it/addons-stack.sh, which sets LEAN_IT_RPC / LEAN_IT_MANIFEST / LEAN_IT_FUNDER / LEAN_IT_ADDONS.
 * Admin ("deployment") steps (InitLauncher, InitTranche, custody InitConfig, InitRisk) run through `admin` here, signed by the funder
 * = the upgrade authority of every companion; USER steps in the tests go through the app's adapter + flows only.
 */
import { readFileSync, appendFileSync } from "node:fs";
import {
  Connection, Keypair, LAMPORTS_PER_SOL, PublicKey, SystemProgram, Transaction, TransactionInstruction, sendAndConfirmTransaction,
} from "@solana/web3.js";
import { getOrCreateAssociatedTokenAccount, mintTo, createAccount as createTokAccount } from "@solana/spl-token";
import { rateLimitRetryFetch } from "@/lib/engine/rpc";

export const RPC = process.env.LEAN_IT_RPC, MANIFEST = process.env.LEAN_IT_MANIFEST, FUNDER = process.env.LEAN_IT_FUNDER, ADDONS = process.env.LEAN_IT_ADDONS;
export const enabled = !!(RPC && MANIFEST && FUNDER && ADDONS);
export const usd = (n: number) => BigInt(Math.round(n * 1e6));
export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const OBS = process.env.LEAN_IT_OBS;
export const note = (s: string) => { if (OBS) appendFileSync(OBS, `${s}\n`); };

export const retry = async <T,>(fn: () => Promise<T>, n = 6): Promise<T> => {
  for (let i = 1; ; i++) { try { return await fn(); } catch (e) { if (i >= n || !/blockhash|fetch failed|429|timed? ?out|socket/i.test(String(e))) throw e; await sleep(2000 * i); } }
};

export interface Stack {
  conn: Connection; funder: Keypair; leanManifest: Record<string, any>;
  programs: Record<"launcher" | "earn_tranche" | "custody" | "feed_relay" | "risk_controller", { programId: PublicKey; elfSha256: string; elfLen: number }>;
}
export function loadStack(): Stack {
  const conn = new Connection(RPC!, { commitment: "confirmed", fetch: rateLimitRetryFetch() });
  const funder = Keypair.fromSecretKey(Uint8Array.from(JSON.parse(readFileSync(FUNDER!, "utf8"))));
  const raw = JSON.parse(readFileSync(ADDONS!, "utf8"));
  const programs = Object.fromEntries(Object.entries(raw).map(([k, v]: [string, any]) => [k, { programId: new PublicKey(v.programId), elfSha256: v.elfSha256, elfLen: Number(v.elfLen) }])) as Stack["programs"];
  return { conn, funder, leanManifest: JSON.parse(readFileSync(MANIFEST!, "utf8")), programs };
}

/** admin / deployment transactions: funder pays and signs; extra signers are the fresh accounts */
export function adminSender(conn: Connection, funder: Keypair) {
  return async (ixs: TransactionInstruction[], signers: Keypair[] = []) =>
    retry(() => sendAndConfirmTransaction(conn, new Transaction().add(...ixs), [funder, ...signers.filter((s) => !s.publicKey.equals(funder.publicKey))], { commitment: "confirmed" }));
}
/** a program-owned fresh account (create instruction + keypair) */
export async function newProgAcct(conn: Connection, funder: Keypair, owner: PublicKey, size: number) {
  const kp = Keypair.generate();
  return { kp, key: kp.publicKey, ix: SystemProgram.createAccount({ fromPubkey: funder.publicKey, newAccountPubkey: kp.publicKey, lamports: await conn.getMinimumBalanceForRentExemption(size), space: size, programId: owner }) };
}

/** a user: SOL + quote tokens, and a wallet object shaped like the app's WalletApi (sign -> partialSign; flows add fresh-account keypairs) */
export async function makeUser(s: Stack, quoteMint: PublicKey, o: { sol?: number; usdc?: number } = {}) {
  const kp = Keypair.generate();
  await retry(() => sendAndConfirmTransaction(s.conn, new Transaction().add(SystemProgram.transfer({ fromPubkey: s.funder.publicKey, toPubkey: kp.publicKey, lamports: Math.round((o.sol ?? 1) * LAMPORTS_PER_SOL) })), [s.funder], { commitment: "confirmed" }));
  const tok = (await retry(() => getOrCreateAssociatedTokenAccount(s.conn, s.funder, quoteMint, kp.publicKey))).address;
  if ((o.usdc ?? 500) > 0) await retry(() => mintTo(s.conn, s.funder, quoteMint, tok, s.funder, usd(o.usdc ?? 500)));
  const prompts: string[] = [];
  const wallet = {
    publicKey: kp.publicKey,
    signTransaction: async (tx: Transaction) => { tx.partialSign(kp); prompts.push(tx.instructions.map((i) => i.programId.toBase58().slice(0, 4)).join(",")); return tx; },
  };
  const balance = async () => BigInt((await s.conn.getTokenAccountBalance(tok, "confirmed")).value.amount);
  return { kp, tok, wallet, prompts, balance };
}

export async function tokenAccountFor(s: Stack, mint: PublicKey, owner: PublicKey) {
  return createTokAccount(s.conn, s.funder, mint, owner, Keypair.generate(), { commitment: "confirmed" });
}

/** expect a flow to be refused by program error `code` (EngineRefusal.code) */
export async function expectRefusal(p: Promise<unknown>, code: number) {
  try { await p; } catch (e: any) { const c = e?.code ?? null; if (c !== code) throw new Error(`expected program error ${code}, got ${c ?? e?.message}`); return; }
  throw new Error(`expected program error ${code} but the call succeeded`);
}
