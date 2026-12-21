// @vitest-environment node
import { describe, it, expect, vi, beforeEach } from "vitest";
import { Keypair, type Connection } from "@solana/web3.js";
import { TOKEN_PROGRAM_ID } from "@solana/spl-token";
import { DEVNET_GENESIS_HASH } from "@/lib/server-sol-faucet";
import { claim, faucetEnabled, readFaucetKey, resetFaucetLimiter, resetGlobalCap, sameOrigin, FAUCET_ENV } from "@/app/api/lean/faucet/core";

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
  it("frees the slot after a short hold when the send fails (see the hardening tests below for the hold itself)", async () => {
    const bad = vi.fn(async () => { throw new Error("rpc"); });
    expect(await claim(conn(), key, wallet, mint.toBase58(), bad, 5_000_000)).toMatchObject({ ok: false, status: 502 });
    expect((await claim(conn(), key, wallet, mint.toBase58(), async () => "s", 5_000_000 + 130_000)).ok).toBe(true);
  });
});


describe("faucet hardening (review of #4057)", () => {
  beforeEach(() => { resetFaucetLimiter(); resetGlobalCap(); });
  it("same-origin only: a foreign or missing Origin/Referer is refused", () => {
    expect(sameOrigin("https://app.example", null, "app.example")).toBe(true);
    expect(sameOrigin(null, "https://app.example/lean", "app.example")).toBe(true);
    expect(sameOrigin("https://evil.example", null, "app.example")).toBe(false);
    expect(sameOrigin(null, null, "app.example")).toBe(false);
    expect(sameOrigin("not a url", null, "app.example")).toBe(false);
  });
  it("a global per-hour cap stops a loop over fresh wallets", async () => {
    process.env.LEAN_FAUCET_MAX_PER_HOUR = "2";
    try {
      const c = conn();
      const send = vi.fn(async () => "sig");
      const mk = () => Keypair.generate().publicKey.toBase58();
      expect((await claim(c, key, mk(), mint.toBase58(), send)).ok).toBe(true);
      expect((await claim(c, key, mk(), mint.toBase58(), send)).ok).toBe(true);
      const r = await claim(c, key, mk(), mint.toBase58(), send);
      expect(r.ok).toBe(false); if (!r.ok) expect(r.status).toBe(429);
      expect(send).toHaveBeenCalledTimes(2);
    } finally { delete process.env.LEAN_FAUCET_MAX_PER_HOUR; }
  });
  it("a send that failed after the transaction was built holds the wallet for a while (a confirm timeout may have landed): no instant double mint", async () => {
    const c = conn();
    const w = Keypair.generate().publicKey.toBase58();
    const r1 = await claim(c, key, w, mint.toBase58(), async () => { throw new Error("confirm timeout"); }, 1_000_000);
    expect(r1.ok).toBe(false);
    const r2 = await claim(c, key, w, mint.toBase58(), async () => "sig", 1_000_000 + 10_000);
    expect(r2.ok).toBe(false); if (!r2.ok) expect(r2.status).toBe(429);
    const r3 = await claim(c, key, w, mint.toBase58(), async () => "sig", 1_000_000 + 130_000);
    expect(r3.ok).toBe(true);
  });
});
