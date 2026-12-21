/**
 * Devnet "Get test USDC" faucet logic (route.ts is the thin HTTP wrapper). OFF unless LEAN_FAUCET_KEYPAIR_FILE points at a key file
 * (the quote mint's authority) AND the connection's genesis hash is devnet's. Mints a fixed amount per wallet per 24 h
 * (in-memory limiter: per server instance). The key is never logged or returned; a bad file logs a fixed string.
 */
import { Keypair, PublicKey, Transaction, type Connection } from "@solana/web3.js";
import { createAssociatedTokenAccountIdempotentInstruction, createMintToInstruction, getAssociatedTokenAddress, getMint } from "@solana/spl-token";
import { readFileSync } from "node:fs";
import { DEVNET_GENESIS_HASH } from "@/lib/server-sol-faucet";
import { LEAN_GENESIS, isDevnetCluster, leanCluster, normalizeLeanCluster } from "@/lib/engine/cluster";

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

/**
 * The faucet belongs to a DEVNET deployment only, whatever else is configured: the build's cluster (NEXT_PUBLIC_LEAN_CLUSTER / _DEFAULT_NETWORK) must be devnet,
 * and an inlined manifest (NEXT_PUBLIC_LEAN_DEPLOYMENT) must not name another cluster or genesis hash. A mainnet manifest therefore never enables it, even with a key file and a devnet RPC.
 * (A manifest served from NEXT_PUBLIC_LEAN_DEPLOYMENT_URL is not fetched here; the app refuses it on a devnet build in lib/engine/cluster.ts, and the RPC genesis check below stays.)
 */
export function clusterAllowsFaucet(env: NodeJS.ProcessEnv = process.env): boolean {
  try {
    if (!isDevnetCluster(leanCluster({ lean: env.NEXT_PUBLIC_LEAN_CLUSTER, net: env.NEXT_PUBLIC_DEFAULT_NETWORK }))) return false;
    const inline = env.NEXT_PUBLIC_LEAN_DEPLOYMENT?.trim();
    if (inline) {
      const m = JSON.parse(inline) as Record<string, unknown>;
      const named = m.network ?? m.cluster;
      if (named !== undefined && named !== null && normalizeLeanCluster(named) !== "devnet") return false;
      if (m.genesisHash !== undefined && m.genesisHash !== null && m.genesisHash !== LEAN_GENESIS.devnet) return false;
    }
    return true;
  } catch { return false; }
}

export async function isDevnet(conn: Connection): Promise<boolean> {
  try { return (await conn.getGenesisHash()) === DEVNET_GENESIS_HASH; } catch { return false; }
}

export async function faucetEnabled(conn: Connection, key: Keypair | null): Promise<boolean> {
  return key !== null && clusterAllowsFaucet() && (await isDevnet(conn));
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
/** a failed or unconfirmed send may still have landed: keep the wallet from claiming again for `ms` instead of freeing the slot (no double mint on a confirm timeout) */
export function hold(wallet: string, ms: number, now = Date.now()): void { last.set(wallet, now - FAUCET_WINDOW_MS + ms); }

/** all wallets together: at most `max` mints per hour (a loop over fresh wallets must not drain the authority's SOL; default 60, env LEAN_FAUCET_MAX_PER_HOUR) */
const recent: number[] = [];
export function resetGlobalCap(): void { recent.length = 0; }
export function globalCapOk(now = Date.now(), max = Number(process.env.LEAN_FAUCET_MAX_PER_HOUR ?? 60)): boolean {
  while (recent.length && now - recent[0]! >= 3_600_000) recent.shift();
  if (recent.length >= (Number.isFinite(max) && max > 0 ? max : 60)) return false;
  recent.push(now); return true;
}

/** same-origin only: a browser page of another site cannot make a visitor's browser call the faucet (Origin / Referer host must be this host) */
export function sameOrigin(origin: string | null, referer: string | null, host: string | null): boolean {
  const src = origin ?? referer; if (!src || !host) return false;
  try { return new URL(src).host.toLowerCase() === host.toLowerCase(); } catch { return false; }
}

export type FaucetResult =
  | { ok: true; signature: string; amount: string }
  | { ok: false; status: number; error: string };

export async function claim(
  conn: Connection, key: Keypair, walletStr: string, mintStr: string,
  send: (conn: Connection, tx: Transaction, key: Keypair) => Promise<string>, now = Date.now(),
): Promise<FaucetResult> {
  let wallet: PublicKey, mint: PublicKey;
  try { wallet = new PublicKey(walletStr); mint = new PublicKey(mintStr); } catch { return { ok: false, status: 400, error: "bad wallet or mint address" }; }
  if (!clusterAllowsFaucet() || !(await isDevnet(conn))) return { ok: false, status: 503, error: "faucet is off" };
  const m = await getMint(conn, mint, "confirmed").catch(() => null);
  if (!m || !m.mintAuthority || !m.mintAuthority.equals(key.publicKey)) return { ok: false, status: 400, error: "this faucet does not mint that token" };
  if (!reserve(wallet.toBase58(), now)) return { ok: false, status: 429, error: "already claimed in the last 24 hours" };
  if (!globalCapOk(now)) { release(wallet.toBase58()); return { ok: false, status: 429, error: "the faucet is busy; try again later" }; }
  let built = false;
  try {
    const amount = FAUCET_WHOLE_UNITS * 10n ** BigInt(m.decimals);
    const ata = await getAssociatedTokenAddress(mint, wallet);
    const tx = new Transaction().add(
      createAssociatedTokenAccountIdempotentInstruction(key.publicKey, ata, wallet, mint),
      createMintToInstruction(mint, ata, key.publicKey, amount),
    );
    tx.feePayer = key.publicKey;
    built = true;
    const signature = await send(conn, tx, key);
    return { ok: true, signature, amount: amount.toString() };
  } catch {
    if (built) hold(wallet.toBase58(), 120_000, now); else release(wallet.toBase58()); // sent but not confirmed: it may have landed, so only a short wait before a retry
    return { ok: false, status: 502, error: "the mint transaction failed; try again" };
  }
}
