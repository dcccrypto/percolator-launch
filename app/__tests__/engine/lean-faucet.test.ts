// @vitest-environment node
import { describe, it, expect, vi, beforeEach } from "vitest";
import { Keypair, type Connection } from "@solana/web3.js";
import { TOKEN_PROGRAM_ID } from "@solana/spl-token";
import { DEVNET_GENESIS_HASH } from "@/lib/server-sol-faucet";
import { claim, faucetEnabled, readFaucetKey, resetFaucetLimiter, FAUCET_ENV } from "@/app/api/lean/faucet/core";

const key = Keypair.generate();
const wallet = Keypair.generate().publicKey.toBase58();
const mint = Keypair.generate().publicKey;

// a mint account: 82 bytes, mint authority option (u32=1 + 32 bytes), supply, decimals=6, initialized=1
function mintData(authority: Keypair["publicKey"]): Buffer {
  const b = Buffer.alloc(82);
  b.writeUInt32LE(1, 0); authority.toBuffer().copy(b, 4); b.writeUInt8(6, 44); b.writeUInt8(1, 45);
  return b;
}
const conn = (genesis = DEVNET_GENESIS_HASH, authority = key.publicKey) => ({
  getGenesisHash: async () => genesis,
  getAccountInfo: async () => ({ data: mintData(authority), owner: TOKEN_PROGRAM_ID, lamports: 1, executable: false }),
}) as unknown as Connection;

describe("lean faucet", () => {
  beforeEach(() => resetFaucetLimiter());
  it("is off without the key file env, and off when the key file is unreadable", () => {
    expect(readFaucetKey({} as NodeJS.ProcessEnv)).toBeNull();
    const err = vi.spyOn(console, "error").mockImplementation(() => {});
    expect(readFaucetKey({ [FAUCET_ENV]: "/x" } as unknown as NodeJS.ProcessEnv, () => { throw new Error("secret-ish"); })).toBeNull();
    expect(JSON.stringify(err.mock.calls)).not.toContain("secret-ish");
    err.mockRestore();
  });
  it("reads a key file", () => {
    const k = readFaucetKey({ [FAUCET_ENV]: "/x" } as unknown as NodeJS.ProcessEnv, () => JSON.stringify(Array.from(key.secretKey)));
    expect(k?.publicKey.equals(key.publicKey)).toBe(true);
  });
  it("is enabled only on devnet with a key", async () => {
    expect(await faucetEnabled(conn(), key)).toBe(true);
    expect(await faucetEnabled(conn("5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d"), key)).toBe(false);
    expect(await faucetEnabled(conn(), null)).toBe(false);
  });
  it("mints once per wallet per 24 h", async () => {
    const send = vi.fn(async () => "sig");
    const a = await claim(conn(), key, wallet, mint.toBase58(), send, 1000);
    expect(a).toMatchObject({ ok: true, amount: "1000000000" });
    const b = await claim(conn(), key, wallet, mint.toBase58(), send, 2000);
    expect(b).toMatchObject({ ok: false, status: 429 });
    expect(send).toHaveBeenCalledTimes(1);
    const c = await claim(conn(), key, wallet, mint.toBase58(), send, 1000 + 24 * 3600 * 1000 + 1);
    expect(c.ok).toBe(true);
  });
  it("refuses a mint the key does not control and non-devnet", async () => {
    const send = vi.fn(async () => "sig");
    expect(await claim(conn(DEVNET_GENESIS_HASH, Keypair.generate().publicKey), key, wallet, mint.toBase58(), send)).toMatchObject({ ok: false, status: 400 });
    expect(await claim(conn("other"), key, wallet, mint.toBase58(), send)).toMatchObject({ ok: false, status: 503 });
    expect(send).not.toHaveBeenCalled();
  });
  it("releases the slot when the send fails", async () => {
    const bad = vi.fn(async () => { throw new Error("rpc"); });
    expect(await claim(conn(), key, wallet, mint.toBase58(), bad)).toMatchObject({ ok: false, status: 502 });
    expect((await claim(conn(), key, wallet, mint.toBase58(), async () => "s")).ok).toBe(true);
  });
});
