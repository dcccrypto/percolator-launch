// @vitest-environment node
/** What a visitor is told, and what they hold, when the faucet's send is unclear or a balance cannot be read. */
import { beforeEach, expect, it, vi } from "vitest";
import { Keypair, PublicKey, SystemProgram, type Connection, type Transaction } from "@solana/web3.js";
import { ACCOUNT_SIZE, MINT_SIZE, TOKEN_PROGRAM_ID, getAssociatedTokenAddressSync } from "@solana/spl-token";
import { FAUCET_UNCLEAR, UNCONFIRMED_HOLD_MS, claim, resetFaucetLimiter, resetGlobalCap, resetIpCap } from "@/app/api/lean/faucet/core";
import { ServerTxNotSentError } from "@/lib/server-rpc";
import { DEVNET_GENESIS_HASH } from "@/lib/server-sol-faucet";
const key = Keypair.generate(), mint = Keypair.generate().publicKey;
const mintAcc = () => { const b = Buffer.alloc(MINT_SIZE); b.writeUInt32LE(1, 0); key.publicKey.toBuffer().copy(b, 4); b[44] = 6; b[45] = 1; return { data: b, owner: TOKEN_PROGRAM_ID, lamports: 1, executable: false }; };
const acc = (o: PublicKey, n: bigint) => { const b = Buffer.alloc(ACCOUNT_SIZE); mint.toBuffer().copy(b, 0); o.toBuffer().copy(b, 32); b.writeBigUInt64LE(n, 64); b[108] = 1; return { data: b, owner: TOKEN_PROGRAM_ID, lamports: 1, executable: false }; };
beforeEach(() => { vi.spyOn(console, "error").mockImplementation(() => {}); resetFaucetLimiter(); resetGlobalCap(); resetIpCap(); process.env.NEXT_PUBLIC_LEAN_CLUSTER = "devnet"; process.env.NEXT_PUBLIC_DEFAULT_NETWORK = "devnet"; process.env.LEAN_FAUCET_MINT = mint.toBase58(); });
function world(who: PublicKey) {
  const s = { usdc: 0n, sol: 0, balanceDown: false }, ata = getAssociatedTokenAddressSync(mint, who);
  const conn = { getGenesisHash: async () => DEVNET_GENESIS_HASH, getAccountInfo: async (a: PublicKey) => a.equals(mint) ? mintAcc() : a.equals(ata) && s.usdc ? acc(who, s.usdc) : null, getBalance: async (a: PublicKey) => { if (s.balanceDown) throw new Error("429"); return a.equals(who) ? s.sol : 50_000_000_000; },
    getSignaturesForAddress: async () => [], getMinimumBalanceForRentExemption: async () => 890_880, getMultipleAccountsInfo: async (k: unknown[]) => k.map(() => null) } as unknown as Connection;
  const land = (t: Transaction) => { for (const i of t.instructions) { if (i.programId.equals(TOKEN_PROGRAM_ID)) s.usdc += i.data.readBigUInt64LE(1); if (i.programId.equals(SystemProgram.programId) && i.data.readUInt32LE(0) === 2 && i.keys[1]!.pubkey.equals(who)) s.sol += Number(i.data.readBigUInt64LE(4)); } };
  return { s, conn, land };
}
it("sent, and the confirmation does not come: the page does not say that it failed", async () => {
  const who = Keypair.generate().publicKey, { s, conn, land } = world(who), r = await claim(conn, key, who.toBase58(), mint.toBase58(), (async (_: unknown, t: Transaction) => { land(t); throw new Error("Confirmation timeout"); }) as never, 1_000, { durable: true });
  expect(s.usdc).toBeGreaterThan(0n); expect(r).toMatchObject({ ok: false, status: 502, error: FAUCET_UNCLEAR }); expect(FAUCET_UNCLEAR).not.toMatch(/fail/i); expect(FAUCET_UNCLEAR).toContain(`${UNCONFIRMED_HOLD_MS / 60_000} minutes`);
});
it.each([true, false])("the wallet's SOL cannot be read: nothing is sent, and the next press gives both (durable %s)", async (durable) => {
  const who = Keypair.generate().publicKey, { s, conn, land } = world(who), send = vi.fn(async (_: unknown, t: Transaction) => { land(t); return "sig"; }), go = (at: number) => claim(conn, key, who.toBase58(), mint.toBase58(), send as never, at, { durable });
  s.balanceDown = true; expect(await go(1_000)).toMatchObject({ ok: false, status: 503 }); expect(send).not.toHaveBeenCalled(); expect(s.usdc).toBe(0n);
  s.balanceDown = false; expect((await go(6_000)).ok).toBe(true); expect(s.usdc).toBeGreaterThan(0n); expect(s.sol).toBeGreaterThan(0);
});
it("control: a send that never left this server is still a plain failure, and the next press works", async () => {
  const who = Keypair.generate().publicKey, { conn } = world(who), go = (send: unknown, at: number) => claim(conn, key, who.toBase58(), mint.toBase58(), send as never, at, { durable: true });
  expect(await go(async () => { throw new ServerTxNotSentError(new Error("no")); }, 1_000)).toMatchObject({ ok: false, error: "the faucet transaction failed; try again" }); expect((await go(async () => "sig", 2_000)).ok).toBe(true);
});
