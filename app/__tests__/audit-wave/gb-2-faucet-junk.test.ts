// @vitest-environment node
/**
 * gb-2 (review B, round 2): 3,000 cheap transactions an hour that name the faucet's address (0.015 SOL) shut it for everybody, with all of the hour's tickets free. Nothing a stranger writes
 * counts now: when the history is full of it, the tickets (our own grants, one address each, allocated once) decide alone. And they must be readable then: no grant goes out uncounted.
 */
import { beforeEach, expect, it, vi } from "vitest";
import { Keypair, SystemProgram, type Connection, type PublicKey, type Transaction } from "@solana/web3.js";
import { TOKEN_PROGRAM_ID } from "@solana/spl-token";
import { DEVNET_GENESIS_HASH } from "@/lib/server-sol-faucet";
import { ServerSignatureExecutionError } from "@/lib/server-rpc";
import { claim, resetFaucetLimiter, resetGlobalCap, resetIpCap } from "@/app/api/lean/faucet/core";

const key = Keypair.generate(), mint = Keypair.generate().publicKey, NOW = 1_800_000_000_000, MIN = 60_000;
const mintData = () => { const b = Buffer.alloc(82); b.writeUInt32LE(1, 0); key.publicKey.toBuffer().copy(b, 4); b[44] = 6; b[45] = 1; return b; };
/** another server: nothing of what this one remembers */
const server = () => { resetFaucetLimiter(); resetGlobalCap(); resetIpCap(); };
beforeEach(() => { vi.spyOn(console, "error").mockImplementation(() => {}); process.env.LEAN_FAUCET_MINT = mint.toBase58(); server(); });
/** `junk` transactions of a stranger in the last `span`, newest first */
function chain(junk: number, span: number, tickets = true) {
  const made = new Set<string>(); let grants = 0;
  const sigs = Array.from({ length: junk }, (_, i) => ({ err: null, memo: null, signature: `j${i}`, blockTime: Math.floor((NOW - (i * span) / junk) / 1000) }));
  const conn = {
    getGenesisHash: async () => DEVNET_GENESIS_HASH, getMinimumBalanceForRentExemption: async () => 890_880, getBalance: async () => 1e10,
    getAccountInfo: async (a: PublicKey) => (a.equals(mint) ? { data: mintData(), owner: TOKEN_PROGRAM_ID, lamports: 1, executable: false } : null),
    getMultipleAccountsInfo: async (ks: PublicKey[]) => { if (!tickets) throw new Error("rpc"); return ks.map((k) => (made.has(k.toBase58()) ? { data: Buffer.alloc(1) } : null)); },
    getSignaturesForAddress: async (_: PublicKey, o: { limit: number; before?: string }) => { const at = o.before ? sigs.findIndex((s) => s.signature === o.before) + 1 : 0; return sigs.slice(at, at + o.limit); },
  } as unknown as Connection;
  const send = async (_c: Connection, tx: Transaction) => {
    const at = tx.instructions.filter((i) => i.programId.equals(SystemProgram.programId) && i.data.readUInt32LE(0) === 9).map((i) => i.keys[0]!.pubkey.toBase58());
    if (at.some((x) => made.has(x))) throw new ServerSignatureExecutionError("sig", {} as never);
    at.forEach((x) => made.add(x)); return `sig${++grants}`;
  };
  return { ask: (ip: string) => claim(conn, key, Keypair.generate().publicKey.toBase58(), mint.toBase58(), send as never, NOW, { durable: true, ip }), grants: () => grants };
}
it.each([[2_999, 59 * MIN], [3_000, 59 * MIN], [3_000, MIN], [30_000, 59 * MIN]])("%s cheap transactions in %s ms: a new caller is served", async (junk, span) => {
  const c = chain(junk, span); for (let i = 0; i < 3; i++) expect((await c.ask(`203.0.113.${i}`)).ok).toBe(true);
});
it("the limits hold all the same, over several servers: 5 a day for one caller, 60 an hour for all", async () => {
  const c = chain(3_000, 59 * MIN); let one = 0;
  for (let s = 0; s < 4; s++) { server(); one += (await Promise.all(Array.from({ length: 4 }, () => c.ask("203.0.113.9")))).filter((x) => x.ok).length; }
  expect(one).toBe(5);
  for (let s = 0; s < 4; s++) { server(); await Promise.all(Array.from({ length: 25 }, (_, i) => c.ask(`198.51.${s}.${i}`))); }
  expect(c.grants()).toBe(60); expect(await c.ask("192.0.2.1")).toMatchObject({ ok: false, status: 429 });
});
it("a full history and tickets that cannot be read: nothing is given, and the wallet can ask again", async () => {
  expect(await chain(3_000, 59 * MIN, false).ask("192.0.2.1")).toMatchObject({ ok: false, status: 503 });
  expect((await chain(3_000, 59 * MIN).ask("192.0.2.1")).ok).toBe(true);
});
