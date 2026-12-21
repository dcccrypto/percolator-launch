/**
 * Devnet "Get test USDC" faucet logic (route.ts is the thin HTTP wrapper). OFF unless LEAN_FAUCET_KEYPAIR_FILE points at a key file
 * (the quote mint's authority) AND the connection's genesis hash is devnet's. Mints a fixed amount per wallet per 24 h
 * (in-memory limiter: per server instance). The key is never logged or returned; a bad file logs a fixed string.
 */
import { Keypair, PublicKey, Transaction, type Connection } from "@solana/web3.js";
import { createAssociatedTokenAccountIdempotentInstruction, createMintToInstruction, getAssociatedTokenAddress, getMint } from "@solana/spl-token";
import { readFileSync } from "node:fs";
import { DEVNET_GENESIS_HASH } from "@/lib/server-sol-faucet";

export const FAUCET_ENV = "LEAN_FAUCET_KEYPAIR_FILE";
export const FAUCET_WHOLE_UNITS = 1_000n;
export const FAUCET_WINDOW_MS = 24 * 60 * 60 * 1000;

export function readFaucetKey(env: NodeJS.ProcessEnv = process.env, read: (p: string) => string = (p) => readFileSync(p, "utf8")): Keypair | null {
  const file = env[FAUCET_ENV]?.trim();
  if (!file) return null;
  try {
    const bytes = Uint8Array.from(JSON.parse(read(file)) as number[]);
    if (bytes.length !== 64) throw new Error("length");
    return Keypair.fromSecretKey(bytes);
  } catch {
    console.error("[lean-faucet] the faucet key file could not be read; the faucet is off");
    return null;
  }
}

export async function isDevnet(conn: Connection): Promise<boolean> {
  try { return (await conn.getGenesisHash()) === DEVNET_GENESIS_HASH; } catch { return false; }
}

export async function faucetEnabled(conn: Connection, key: Keypair | null): Promise<boolean> {
  return key !== null && (await isDevnet(conn));
}

const last = new Map<string, number>();
export function resetFaucetLimiter(): void { last.clear(); }
/** reserve the wallet's slot; false when it already claimed inside the window */
export function reserve(wallet: string, now = Date.now()): boolean {
  const t = last.get(wallet);
  if (t !== undefined && now - t < FAUCET_WINDOW_MS) return false;
  last.set(wallet, now);
  return true;
}
export function release(wallet: string): void { last.delete(wallet); }

export type FaucetResult =
  | { ok: true; signature: string; amount: string }
  | { ok: false; status: number; error: string };

export async function claim(
  conn: Connection, key: Keypair, walletStr: string, mintStr: string,
  send: (conn: Connection, tx: Transaction, key: Keypair) => Promise<string>, now = Date.now(),
): Promise<FaucetResult> {
  let wallet: PublicKey, mint: PublicKey;
  try { wallet = new PublicKey(walletStr); mint = new PublicKey(mintStr); } catch { return { ok: false, status: 400, error: "bad wallet or mint address" }; }
  if (!(await isDevnet(conn))) return { ok: false, status: 503, error: "faucet is off" };
  const m = await getMint(conn, mint, "confirmed").catch(() => null);
  if (!m || !m.mintAuthority || !m.mintAuthority.equals(key.publicKey)) return { ok: false, status: 400, error: "this faucet does not mint that token" };
  if (!reserve(wallet.toBase58(), now)) return { ok: false, status: 429, error: "already claimed in the last 24 hours" };
  try {
    const amount = FAUCET_WHOLE_UNITS * 10n ** BigInt(m.decimals);
    const ata = await getAssociatedTokenAddress(mint, wallet);
    const tx = new Transaction().add(
      createAssociatedTokenAccountIdempotentInstruction(key.publicKey, ata, wallet, mint),
      createMintToInstruction(mint, ata, key.publicKey, amount),
    );
    tx.feePayer = key.publicKey;
    const signature = await send(conn, tx, key);
    return { ok: true, signature, amount: amount.toString() };
  } catch {
    release(wallet.toBase58()); // not sent: let the user retry
    return { ok: false, status: 502, error: "the mint transaction failed; try again" };
  }
}
