// @vitest-environment node
// aw2-app-crowd-1225-18 and its siblings: a read that fails is not an answer. No "that token is not served", no "the faucet is empty", no "faucet is off".
// aw2-app-crowd-1225-10 (server half): a chain that does not answer does not take the button away.
import { describe, it, expect, beforeEach } from "vitest";
import { Keypair, PublicKey, type Connection } from "@solana/web3.js";
import { MINT_SIZE, TOKEN_PROGRAM_ID, getAssociatedTokenAddressSync } from "@solana/spl-token";
import { claim, faucetEnabled, hold, reserve, resetFaucetLimiter, resetGlobalCap, resetIpCap } from "@/app/api/lean/faucet/core";
import { DEVNET_GENESIS_HASH } from "@/lib/server-sol-faucet";

const key = Keypair.generate(), mint = Keypair.generate().publicKey, other = Keypair.generate().publicKey;
const down = async () => { throw new Error("503 Service Unavailable"); };
const mintAccount = (authority: PublicKey) => {
  const b = Buffer.alloc(MINT_SIZE);
  b.writeUInt32LE(1, 0); authority.toBuffer().copy(b, 4); b[44] = 6; b[45] = 1;
  return { data: b, owner: TOKEN_PROGRAM_ID, lamports: 1, executable: false };
};
const wallet = () => Keypair.generate().publicKey.toBase58();
const send = async () => "sig";

describe("faucet: a failed read", () => {
  beforeEach(() => {
    resetFaucetLimiter(); resetGlobalCap(); resetIpCap();
    process.env.NEXT_PUBLIC_LEAN_CLUSTER = "devnet";
    process.env.NEXT_PUBLIC_DEFAULT_NETWORK = "devnet";
    process.env.LEAN_FAUCET_MINT = mint.toBase58();
  });
  const claimOn = (conn: object) => claim(conn as Connection, key, wallet(), mint.toBase58(), send);

  it("eyes2 L9: a second claim is refused in a sentence that starts like one", async () => {
    const w = wallet(), conn = { getGenesisHash: async () => DEVNET_GENESIS_HASH, getAccountInfo: async () => mintAccount(key.publicKey) } as unknown as Connection;
    reserve(w, 1000);
    expect(await claim(conn, key, w, mint.toBase58(), send, 2000)).toMatchObject({ status: 429, error: "Already claimed today. You can claim again after 00:00 UTC." });
  });
  it("a wallet's claim is for a UTC day: refused to its end, open from 00:00 on; an unsure send holds for its own time", () => {
    const D = 86_400_000;
    expect(reserve("w", 10 * D - 60_000)).toBe(true);
    expect(reserve("w", 10 * D - 1)).toBe(false);
    expect(reserve("w", 10 * D)).toBe(true);
    hold("v", 600_000, 10 * D - 60_000);
    expect(reserve("v", 10 * D + 1)).toBe(false);
    expect(reserve("v", 10 * D + 540_000)).toBe(true);
  });
  it("while nobody knows whether the claim was given, a second press is not sent to tomorrow", async () => {
    const conn = { getGenesisHash: async () => DEVNET_GENESIS_HASH, getAccountInfo: async () => mintAccount(key.publicKey), getBalance: async () => 10_000_000_000 } as unknown as Connection;
    const unsettled = { status: 429, error: expect.stringMatching(/^An earlier claim of this wallet is not settled yet\./) };
    const w = wallet();
    let end = (_: string) => {}, reached = () => {}; const at = new Promise<void>((r) => { reached = r; });
    const first = claim(conn, key, w, mint.toBase58(), () => new Promise<string>((r) => { end = r; reached(); }), 2000);
    await at;
    expect(await claim(conn, key, w, mint.toBase58(), send, 3000)).toMatchObject(unsettled);
    end("sig"); expect(await first).toMatchObject({ ok: true });
    expect(await claim(conn, key, w, mint.toBase58(), send, 4000)).toMatchObject({ status: 429, error: expect.stringMatching(/^Already claimed today/) });
    const v = wallet();
    expect(await claim(conn, key, v, mint.toBase58(), async () => { throw new Error("timeout"); }, 2000)).toMatchObject({ status: 502 });
    expect(await claim(conn, key, v, mint.toBase58(), send, 62_000)).toMatchObject(unsettled);
  });
  it("control: another token is refused for good (400)", async () => {
    expect(await claim({ getGenesisHash: async () => DEVNET_GENESIS_HASH } as unknown as Connection, key, wallet(), other.toBase58(), send)).toMatchObject({ ok: false, status: 400 });
  });
  it("the mint cannot be read: try again (503), not 'this faucet does not serve that token'", async () => {
    expect(await claimOn({ getGenesisHash: async () => DEVNET_GENESIS_HASH, getAccountInfo: down })).toMatchObject({ ok: false, status: 503, error: expect.stringContaining("could not reach") });
  });
  it("the faucet's own balance cannot be read: not 'the faucet is empty', and the wallet is not held", async () => {
    const theirs = Keypair.generate().publicKey, ata = getAssociatedTokenAddressSync(mint, key.publicKey);
    const conn = {
      getGenesisHash: async () => DEVNET_GENESIS_HASH,
      getAccountInfo: async (a: PublicKey) => { if (a.equals(ata)) throw new Error("429"); return mintAccount(theirs); },
      getBalance: async () => 10_000_000_000,
    } as unknown as Connection;
    const w = wallet();
    const r = await claim(conn, key, w, mint.toBase58(), send, 1000);
    expect(r).toMatchObject({ ok: false, status: 502 });
    expect(JSON.stringify(r)).not.toContain("empty");
    expect(await claim(conn, key, w, mint.toBase58(), send, 2000)).toMatchObject({ ok: false, status: 502 }); // not "already claimed"
  });
  it("the chain does not answer: the claim says try again, not that the faucet is off, and nothing is signed", async () => {
    expect(await claimOn({ getGenesisHash: down })).toMatchObject({ ok: false, status: 503, error: expect.stringContaining("could not reach") });
  });
  it("the button stays while the chain does not answer, and goes for another chain", async () => {
    expect(await faucetEnabled({ getGenesisHash: down } as unknown as Connection, key)).toBe(true);
    expect(await faucetEnabled({ getGenesisHash: async () => "5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d" } as unknown as Connection, key)).toBe(false);
  });
  it("pages that open together ask the chain for its hash once", async () => {
    let asked = 0;
    const conn = { rpcEndpoint: "https://one.example", getGenesisHash: async () => { asked++; return DEVNET_GENESIS_HASH; } } as unknown as Connection;
    await Promise.all(Array.from({ length: 30 }, () => faucetEnabled(conn, key)));
    await faucetEnabled(conn, key);
    expect(asked).toBe(1);
  });
});
