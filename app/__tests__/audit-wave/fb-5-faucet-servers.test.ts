// @vitest-environment node
/** Final review, pack B, 5: the faucet's limits hold for several servers together while their grants are still on the way. The chain keeps them: an address is allocated once. */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { Keypair, PublicKey, SystemProgram, type Connection, type Transaction } from "@solana/web3.js";
import { TOKEN_PROGRAM_ID } from "@solana/spl-token";
import { DEVNET_GENESIS_HASH } from "@/lib/server-sol-faucet";

type Core = typeof import("@/app/api/lean/faucet/core");
const key = Keypair.generate(), mint = Keypair.generate().publicKey, NOW = 1_800_000_000_000, HOUR = 3_600_000;
const mintData = () => { const b = Buffer.alloc(82); b.writeUInt32LE(1, 0); key.publicKey.toBuffer().copy(b, 4); b[44] = 6; b[45] = 1; return b; };
let taken: Set<string>, grants: Transaction[], reads: "ok" | "down", balance: number, moved: number;
beforeEach(() => { vi.spyOn(console, "error").mockImplementation(() => {}); process.env.LEAN_FAUCET_MINT = mint.toBase58(); taken = new Set(); grants = []; reads = "ok"; balance = 1e12; moved = 0; });
/** what every server sees. The history stays empty: no grant shows there yet */
const conn = {
  getGenesisHash: async () => DEVNET_GENESIS_HASH, getSignaturesForAddress: async () => [], getMinimumBalanceForRentExemption: async (n: number) => (n + 128) * 6_960,
  getAccountInfo: async () => ({ data: mintData(), owner: TOKEN_PROGRAM_ID, lamports: 1, executable: false }),
  getBalance: async (k: PublicKey) => (k.equals(key.publicKey) ? balance : 0),
  getMultipleAccountsInfo: async (ks: PublicKey[]) => { if (reads === "down") throw new Error("rpc"); return ks.map((k) => (taken.has(k.toBase58()) ? { data: Buffer.alloc(1), owner: SystemProgram.programId, lamports: 1, executable: false } : null)); },
} as unknown as Connection;
/** the System program: all or nothing, and an address that is allocated is not allocated again */
const land = (tx: Transaction, refused: (e: Error) => Error) => {
  const at = tx.instructions.filter((i) => i.programId.equals(SystemProgram.programId) && i.data.readUInt32LE(0) === 9).map((i) => i.keys[0]!.pubkey.toBase58());
  if (at.some((a) => taken.has(a))) throw refused(new Error("already in use"));
  at.forEach((a) => taken.add(a)); grants.push(tx);
  for (const i of tx.instructions) if (i.programId.equals(SystemProgram.programId) && i.data.readUInt32LE(0) === 2) moved += Number(i.data.readBigUInt64LE(4));
  return `sig${grants.length}`;
};
async function server() {
  vi.resetModules(); const m: Core = await import("@/app/api/lean/faucet/core"), { ServerSignatureExecutionError } = await import("@/lib/server-rpc");
  const send = async (_c: Connection, tx: Transaction) => { await new Promise((r) => setTimeout(r, 1)); return land(tx, (e) => Object.assign(Object.create(ServerSignatureExecutionError.prototype) as Error, { message: e.message })); };
  return (ip: string | null, now = NOW, wallet = Keypair.generate().publicKey.toBase58()) => m.claim(conn, key, wallet, mint.toBase58(), send, now, { durable: true, ip });
}

describe("two servers, nothing in the history yet", () => {
  it("one caller gets 5 a day from both together, at the same moment too; another caller is served", async () => {
    const s = [await server(), await server()];
    const r = await Promise.all(Array.from({ length: 12 }, (_, i) => s[i % 2]!("198.51.100.7")));
    expect(r.filter((x) => x.ok)).toHaveLength(5); expect(grants).toHaveLength(5);
    expect(r.filter((x) => !x.ok).every((x) => !x.ok && x.status === 429 && /network address/.test(x.error))).toBe(true);
    expect((await s[1]!("203.0.113.9")).ok).toBe(true);
    expect((await s[0]!("198.51.100.7", NOW + 25 * HOUR)).ok).toBe(true); // the next day
  });
  it("all callers together get 60 an hour from both; the next hour starts again", async () => {
    const s = [await server(), await server()]; let ok = 0;
    for (let i = 0; i < 140; i += 10) ok += (await Promise.all(Array.from({ length: 10 }, (_, j) => s[j % 2]!(`198.51.${i}.${j}`)))).filter((x) => x.ok).length;
    expect(ok).toBe(60); expect(grants).toHaveLength(60);
    expect(await s[0]!("192.0.2.1")).toMatchObject({ ok: false, status: 429, error: "the faucet is busy; try again later" });
    expect((await s[0]!("192.0.2.1", NOW + HOUR)).ok).toBe(true);
  }, 30_000);
  it("a claim refused for its tickets frees the wallet, and costs its caller nothing", async () => {
    const s = await server(), other = await server(), w = Keypair.generate().publicKey.toBase58();
    process.env.LEAN_FAUCET_MAX_PER_HOUR = "1";
    try {
      await other("192.0.2.9"); expect(await s("192.0.2.1", NOW, w)).toMatchObject({ ok: false, status: 429 });
      expect((await s("192.0.2.1", NOW + HOUR, w)).ok).toBe(true);
    } finally { delete process.env.LEAN_FAUCET_MAX_PER_HOUR; }
  });
  it("tickets that cannot be read give nothing out, and cost the caller nothing: it is served once they can be read", async () => {
    const s = await server(), w = Keypair.generate().publicKey.toBase58(); reads = "down"; for (let i = 0; i < 7; i++) expect(await s("198.51.100.7", NOW, w)).toMatchObject({ ok: false, status: 503 });
    expect(grants).toHaveLength(0); reads = "ok"; expect((await s("198.51.100.7", NOW, w)).ok).toBe(true);
  });
  it("the tickets' rent is inside the SOL floor: with SOL to give, the key never ends under it", async () => {
    const s = await server(), rent = 3 * 129 * 6_960, floor = 50_000_000, give = 250_000_000, margin = 5_000 + 2_039_280;
    balance = floor + give + margin + rent - 1; expect(await s("192.0.2.1")).toMatchObject({ ok: true, solLamports: "0" });
    balance++; moved = 0; expect(await (await server())("192.0.2.2")).toMatchObject({ ok: true, solLamports: String(give) }); expect(moved).toBe(give + rent);
  });
});
