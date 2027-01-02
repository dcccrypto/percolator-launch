// @vitest-environment node
/**
 * The faucet's three limits when claims overlap on servers that share nothing but the chain. Every claim has read the chain before any grant lands
 * (the worst order there is), then all of them are sent.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { Keypair, PublicKey, SystemProgram, type Connection, type Transaction } from "@solana/web3.js";
import { ACCOUNT_SIZE, AccountLayout, getAssociatedTokenAddressSync, TOKEN_PROGRAM_ID } from "@solana/spl-token";
import { DEVNET_GENESIS_HASH } from "@/lib/server-sol-faucet";

type Core = typeof import("@/app/api/lean/faucet/core");
const key = Keypair.generate(), mint = Keypair.generate().publicKey, HOUR = 3_600_000, DAY = 24 * HOUR, NOW = 20_833 * DAY + 10.5 * HOUR, GIVE = 250_000_000;
const mintData = () => { const b = Buffer.alloc(82); b.writeUInt32LE(1, 0); key.publicKey.toBuffer().copy(b, 4); b[44] = 6; b[45] = 1; return b; };
const fresh = () => Keypair.generate().publicKey.toBase58();
let taken: Set<string>, tokens: Map<string, bigint>, sol: Map<string, number>, landed: Transaction[], ticketsDown: boolean, rentSaid: number | null;
beforeEach(() => {
  vi.spyOn(console, "error").mockImplementation(() => {}); vi.stubEnv("LEAN_FAUCET_MINT", mint.toBase58()); vi.stubEnv("LEAN_FAUCET_MAX_PER_HOUR", "60");
  taken = new Set(); tokens = new Map(); sol = new Map([[key.publicKey.toBase58(), 1e12]]); landed = []; ticketsDown = false; rentSaid = null;
});
const account = (data: Buffer, owner = TOKEN_PROGRAM_ID) => ({ data, owner, lamports: 1, executable: false });
/** the chain as every server reads it: what has landed shows at once. (The history stays empty, as it does for grants that are on their way.) */
const conn = {
  getGenesisHash: async () => DEVNET_GENESIS_HASH, getSignaturesForAddress: async () => [], getMinimumBalanceForRentExemption: async (n: number) => rentSaid ?? (n + 128) * 6_960,
  getAccountInfo: async (k: PublicKey) => {
    if (k.equals(mint)) return account(mintData());
    const amount = tokens.get(k.toBase58()); if (amount === undefined) return null;
    const b = Buffer.alloc(ACCOUNT_SIZE);
    AccountLayout.encode({ mint, owner: key.publicKey, amount, delegateOption: 0, delegate: PublicKey.default, state: 1, isNativeOption: 0, isNative: 0n, delegatedAmount: 0n, closeAuthorityOption: 0, closeAuthority: PublicKey.default }, b);
    return account(b);
  },
  getBalance: async (k: PublicKey) => sol.get(k.toBase58()) ?? 0,
  getMultipleAccountsInfo: async (ks: PublicKey[]) => { if (ticketsDown) throw new Error("rpc"); return ks.map((k) => (taken.has(k.toBase58()) ? account(Buffer.alloc(1), SystemProgram.programId) : null)); },
} as unknown as Connection;
/** what a transaction pays to an address */
const paidTo = (tx: Transaction, at: string): number => tx.instructions.filter((i) => i.programId.equals(SystemProgram.programId) && i.data.readUInt32LE(0) === 2 && i.keys[1]!.pubkey.toBase58() === at).reduce((n, i) => n + Number(i.data.readBigUInt64LE(4)), 0);
/** one transaction: all of it or nothing, and the System program allocates an address once */
function land(tx: Transaction): string {
  tx.recentBlockhash = PublicKey.default.toBase58(); tx.sign(key); tx.serialize(); // throws when it is too large for the wire
  const system = tx.instructions.filter((i) => i.programId.equals(SystemProgram.programId)), at = system.filter((i) => i.data.readUInt32LE(0) === 9).map((i) => i.keys[0]!.pubkey.toBase58());
  if (at.some((a) => taken.has(a))) throw new Error("already in use");
  at.filter((a) => paidTo(tx, a) > 0).forEach((a) => taken.add(a)); landed.push(tx); // the chain keeps no account that holds nothing
  for (const i of system) if (i.data.readUInt32LE(0) === 2) { const to = i.keys[1]!.pubkey.toBase58(); sol.set(to, (sol.get(to) ?? 0) + Number(i.data.readBigUInt64LE(4))); }
  const give = tx.instructions.find((i) => i.programId.equals(TOKEN_PROGRAM_ID))!, ata = give.keys[1]!.pubkey.toBase58(); tokens.set(ata, (tokens.get(ata) ?? 0n) + give.data.readBigUInt64LE(1));
  return `sig${landed.length}`;
}
/** `n` claims, each on a server of its own; the first send waits until every claim is at its send or has ended */
async function overlap(claims: { wallet: string; ip: string | null; now?: number }[]) {
  let waiting = claims.length, open = () => {}; const all = new Promise<void>((r) => { open = r; }), arrived = () => { if (--waiting === 0) open(); };
  const servers: { m: Core; Failed: new (s: string, e: unknown) => Error }[] = [];
  for (let i = 0; i < claims.length; i++) { vi.resetModules(); servers.push({ m: await import("@/app/api/lean/faucet/core"), Failed: (await import("@/lib/server-rpc")).ServerSignatureExecutionError }); }
  return Promise.all(claims.map(async ({ wallet, ip, now = NOW }, i) => {
    let first = true; const once = () => { if (first) { first = false; arrived(); } };
    const send = async (_: Connection, tx: Transaction) => { once(); await all; try { return land(tx); } catch (e) { throw new servers[i]!.Failed("sig", (e as Error).message); } };
    const r = await servers[i]!.m.claim(conn, key, wallet, mint.toBase58(), send, now, { durable: true, ip }); once(); return r;
  }));
}
const usdc = (wallet: string) => Number(tokens.get(getAssociatedTokenAddressSync(mint, new PublicKey(wallet)).toBase58()) ?? 0n) / 1e6;
const ok = (r: { ok: boolean }[]) => r.filter((x) => x.ok).length;

describe("claims that overlap on many servers", () => {
  it("one wallet from one address is served once", async () => {
    const w = fresh(), r = await overlap(Array.from({ length: 12 }, () => ({ wallet: w, ip: "198.51.100.7" })));
    expect({ grants: ok(r), usdc: usdc(w), sol: sol.get(w) }).toEqual({ grants: 1, usdc: 1000, sol: GIVE });
    expect(r.filter((x) => !x.ok).every((x) => !x.ok && x.status === 429 && /Already claimed/.test(x.error))).toBe(true);
  });
  it("one wallet from many addresses is served once", async () => {
    const w = fresh(), r = await overlap(Array.from({ length: 24 }, (_, i) => ({ wallet: w, ip: `198.51.100.${i}` })));
    expect({ grants: ok(r), usdc: usdc(w), sol: sol.get(w) }).toEqual({ grants: 1, usdc: 1000, sol: GIVE });
  });
  it("one address gets 5 a day, for whichever wallets", async () => {
    const r = await overlap(Array.from({ length: 12 }, () => ({ wallet: fresh(), ip: "198.51.100.7" }))); expect([ok(r), landed.length]).toEqual([5, 5]);
  });
  it("everybody together gets the hour's number", async () => {
    vi.stubEnv("LEAN_FAUCET_MAX_PER_HOUR", "7"); const r = await overlap(Array.from({ length: 24 }, (_, i) => ({ wallet: fresh(), ip: `198.51.100.${i}` }))); expect(landed.length).toBeLessThanOrEqual(7); expect(ok(r)).toBe(landed.length);
  });
  it("tickets that cannot be read: nothing goes out that the chain does not count", async () => {
    ticketsDown = true; const w = fresh(), r = await overlap(Array.from({ length: 12 }, () => ({ wallet: w, ip: "198.51.100.7" })));
    expect([ok(r), landed.length]).toEqual([0, 0]); expect(r[0]).toMatchObject({ ok: false, status: 503 });
  });
  it.each([["nothing", 0], ["a huge figure", 1e11]])("the node answers the rent question with %s: one grant for a wallet, and every ticket gets the app's own rate", async (_, said) => {
    rentSaid = said; const w = fresh(), r = await overlap(Array.from({ length: 5 }, (_, i) => ({ wallet: w, ip: `198.51.100.${i}` })));
    expect([ok(r), landed.length]).toEqual([1, 1]);
    const tickets = landed[0]!.instructions.filter((i) => i.programId.equals(SystemProgram.programId) && i.data.readUInt32LE(0) === 9).map((i) => i.keys[0]!.pubkey.toBase58());
    expect(tickets.map((a) => paidTo(landed[0]!, a))).toEqual([129 * 5_080, 129 * 5_080, 129 * 5_080]);
  });
  it("a balance below nothing: nothing is sent", async () => {
    const w = fresh(); sol.set(w, -5_000_000_000); const r = await overlap([{ wallet: w, ip: "198.51.100.1" }]);
    expect(r[0]).toMatchObject({ ok: false, status: 503 }); expect(landed).toHaveLength(0);
  });
  it("the claim that loses takes no ticket: one grant, three tickets", async () => {
    const w = fresh(); await overlap([{ wallet: w, ip: "198.51.100.1" }, { wallet: w, ip: "198.51.100.2" }]); const before = taken.size; expect(landed).toHaveLength(1); expect(before).toBe(3);
  });
  it("every transaction gives once, to the wallet that claimed, and takes that wallet's ticket, one of the hour's and one of the address's, each below its limit", async () => {
    vi.stubEnv("LEAN_FAUCET_MAX_PER_HOUR", "9"); const wallets = Array.from({ length: 30 }, fresh);
    await overlap(wallets.map((wallet, i) => ({ wallet, ip: i % 5 ? `198.51.100.${i % 4}` : null, now: NOW + (i % 3) * HOUR }))); expect(landed.length).toBeGreaterThan(10);
    const names = new Map<string, string>(); // the wallet's ticket -> the wallet
    for (const tx of landed) {
      const seeds = tx.instructions.filter((i) => i.programId.equals(SystemProgram.programId) && i.data.readUInt32LE(0) === 9).map((i) => i.data.subarray(44, 44 + Number(i.data.readBigUInt64LE(36))).toString());
      const gives = tx.instructions.filter((i) => i.programId.equals(TOKEN_PROGRAM_ID)), to = wallets.filter((w) => gives.some((g) => g.keys[1]!.pubkey.equals(getAssociatedTokenAddressSync(mint, new PublicKey(w)))));
      expect([gives.length, to.length]).toEqual([1, 1]);
      const [w, h, c] = seeds.map((x) => x.split(":")); expect(seeds.length === 2 || seeds.length === 3).toBe(true); // no address known: two
      expect(w![0]).toBe("fw"); expect(Number(w![2])).toBe(Math.floor(NOW / DAY)); expect(names.get(seeds[0]!)).toBeUndefined(); names.set(seeds[0]!, to[0]!);
      expect(h![0]).toBe("fh"); expect(Number(h![2])).toBeLessThan(9); if (c) { expect(c[0]).toBe("fc"); expect(Number(c[3])).toBeLessThan(5); }
    }
  });
  it("the clock hour: claims on both sides of a full hour can be twice the number within one hour (known, not repaired)", async () => {
    vi.stubEnv("LEAN_FAUCET_MAX_PER_HOUR", "3"); const edge = Math.ceil(NOW / HOUR) * HOUR;
    await overlap(Array.from({ length: 12 }, (_, i) => ({ wallet: fresh(), ip: `198.51.100.${i}`, now: i % 2 ? edge : edge - 1 }))); expect(landed.length).toBeLessThanOrEqual(6); expect(landed.length).toBeGreaterThan(3);
  });
});
