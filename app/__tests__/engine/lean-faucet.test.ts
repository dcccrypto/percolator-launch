// @vitest-environment node
import { describe, it, expect, vi, beforeEach, afterAll } from "vitest";
import { Keypair, type Connection } from "@solana/web3.js";
import { TOKEN_PROGRAM_ID, getAssociatedTokenAddressSync } from "@solana/spl-token";
import type { Transaction } from "@solana/web3.js";
import { DEVNET_GENESIS_HASH } from "@/lib/server-sol-faucet";
import { faucetOkMessage } from "@/hooks/lean/useLeanFaucet";
import { faucetUnits, claim, faucetEnabled, readFaucetKey, resetFaucetLimiter, resetGlobalCap, sameOrigin, solTargetLamports, solTopUp, FAUCET_ENV, FAUCET_KEY_ENV } from "@/app/api/lean/faucet/core";

const key = Keypair.generate();
const wallet = Keypair.generate().publicKey.toBase58();
const mint = Keypair.generate().publicKey;

// a mint account: 82 bytes, mint authority option (u32=1 + 32 bytes), supply, decimals=6, initialized=1
function mintData(authority: Keypair["publicKey"]): Buffer {
  const b = Buffer.alloc(82);
  b.writeUInt32LE(1, 0); authority.toBuffer().copy(b, 4); b.writeUInt8(6, 44); b.writeUInt8(1, 45);
  return b;
}
function tokenData(m: Keypair["publicKey"], owner: Keypair["publicKey"], amount: bigint): Buffer {
  const b = Buffer.alloc(165);
  m.toBuffer().copy(b, 0); owner.toBuffer().copy(b, 32); b.writeBigUInt64LE(amount, 64); b.writeUInt8(1, 108);
  return b;
}
process.env.LEAN_FAUCET_MINT = mint.toBase58(); // the one token this faucet gives (audit wave: exp10-faucet-evil-mint.test.ts)
const faucetAta = getAssociatedTokenAddressSync(mint, key.publicKey);
interface Opts { genesis?: string; authority?: Keypair["publicKey"]; faucetTokens?: bigint | null; recipientSol?: number; faucetSol?: number }
const conn = (genesis: string | Opts = DEVNET_GENESIS_HASH, authority = key.publicKey) => {
  const o: Opts = typeof genesis === "string" ? { genesis, authority } : genesis;
  return {
    getGenesisHash: async () => o.genesis ?? DEVNET_GENESIS_HASH,
    getAccountInfo: async (a: Keypair["publicKey"]) => {
      if (a.equals(faucetAta)) return o.faucetTokens == null ? null : { data: tokenData(mint, key.publicKey, o.faucetTokens), owner: TOKEN_PROGRAM_ID, lamports: 1, executable: false };
      return { data: mintData(o.authority ?? key.publicKey), owner: TOKEN_PROGRAM_ID, lamports: 1, executable: false };
    },
    getBalance: async (a: Keypair["publicKey"]) => (a.equals(key.publicKey) ? o.faucetSol ?? 10_000_000_000 : o.recipientSol ?? 0),
  } as unknown as Connection;
};
const other = Keypair.generate();
const programs = (tx: Transaction) => tx.instructions.map((i) => i.programId.toBase58() + ":" + i.data[0]);
const SYS = "11111111111111111111111111111111";
const TOK = TOKEN_PROGRAM_ID.toBase58();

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
  it("refuses a mint the key neither controls nor holds (empty faucet) and non-devnet", async () => {
    const send = vi.fn(async () => "sig");
    expect(await claim(conn(DEVNET_GENESIS_HASH, Keypair.generate().publicKey), key, wallet, mint.toBase58(), send)).toMatchObject({ ok: false, status: 503 });
    expect(await claim(conn(), key, wallet, other.publicKey.toBase58(), send)).toMatchObject({ ok: false, status: 400 }); // its minter, but not the faucet's token
    expect(await claim(conn("other"), key, wallet, mint.toBase58(), send)).toMatchObject({ ok: false, status: 503 });
    expect(send).not.toHaveBeenCalled();
  });
  it("frees the slot after a short hold when the send fails (see the hardening tests below for the hold itself)", async () => {
    const bad = vi.fn(async () => { throw new Error("rpc"); });
    expect(await claim(conn(), key, wallet, mint.toBase58(), bad, 5_000_000)).toMatchObject({ ok: false, status: 502 });
    expect((await claim(conn(), key, wallet, mint.toBase58(), async () => "s", 5_000_000 + 610_000)).ok).toBe(true);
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
    const r2b = await claim(c, key, w, mint.toBase58(), async () => "sig", 1_000_000 + 130_000);
    expect(r2b.ok).toBe(false); // still inside the blockhash-expiry hold (was 120 s; a late landing then allowed a second grant)
    const r3 = await claim(c, key, w, mint.toBase58(), async () => "sig", 1_000_000 + 610_000);
    expect(r3.ok).toBe(true);
  });
});


describe("dedicated faucet wallet (env key, transfer mode, SOL top-up)", () => {
  beforeEach(() => { resetFaucetLimiter(); resetGlobalCap(); delete process.env.LEAN_FAUCET_SOL_TARGET_LAMPORTS; process.env.LEAN_FAUCET_MINT = mint.toBase58(); });
  afterAll(() => { delete process.env.LEAN_FAUCET_MINT; });

  it("transfer mode without LEAN_FAUCET_MINT serves nothing (the client names the mint): 400, nothing sent", async () => {
    delete process.env.LEAN_FAUCET_MINT;
    const m = capture();
    expect(await claim(conn({ authority: other.publicKey, faucetTokens: 5_000_000_000n }), key, w(), mint.toBase58(), m.send)).toMatchObject({ ok: false, status: 400 });
    expect(m.send).not.toHaveBeenCalled();
  });
  const w = () => Keypair.generate().publicKey.toBase58();
  const capture = () => { const txs: Transaction[] = []; return { txs, send: vi.fn(async (_c: Connection, tx: Transaction) => { txs.push(tx); return "sig"; }) }; };

  it("reads LEAN_FAUCET_KEYPAIR from the env; the file wins; bad length and garbage give null and a fixed log", () => {
    const good = JSON.stringify(Array.from(key.secretKey));
    expect(readFaucetKey({ [FAUCET_KEY_ENV]: good } as unknown as NodeJS.ProcessEnv)?.publicKey.equals(key.publicKey)).toBe(true);
    const f = readFaucetKey({ [FAUCET_ENV]: "/x", [FAUCET_KEY_ENV]: good } as unknown as NodeJS.ProcessEnv, () => JSON.stringify(Array.from(other.secretKey)));
    expect(f?.publicKey.equals(other.publicKey)).toBe(true);
    const err = vi.spyOn(console, "error").mockImplementation(() => {});
    const short = JSON.stringify(Array.from(key.secretKey).slice(0, 63));
    expect(readFaucetKey({ [FAUCET_KEY_ENV]: short } as unknown as NodeJS.ProcessEnv)).toBeNull();
    expect(readFaucetKey({ [FAUCET_KEY_ENV]: "not json {{ 12,34" } as unknown as NodeJS.ProcessEnv)).toBeNull();
    const logged = JSON.stringify(err.mock.calls);
    expect(err).toHaveBeenCalledTimes(2);
    expect(logged).not.toContain("12,34"); expect(logged).not.toContain("JSON"); expect(logged).not.toContain("Unexpected");
    expect(logged).not.toContain(String(key.secretKey[0]) + "," + String(key.secretKey[1]));
    err.mockRestore();
  });

  it("mint authority: MintTo; otherwise TransferChecked from the faucet ATA", async () => {
    const m = capture();
    expect((await claim(conn({ faucetTokens: 0n }), key, w(), mint.toBase58(), m.send)).ok).toBe(true);
    expect(programs(m.txs[0]!).filter((p) => p.startsWith(TOK))).toEqual([TOK + ":7"]); // MintTo
    const t = capture();
    const r = await claim(conn({ authority: other.publicKey, faucetTokens: 5_000_000_000n }), key, w(), mint.toBase58(), t.send);
    expect(r).toMatchObject({ ok: true, usdc: "1000000000" });
    expect(programs(t.txs[0]!).filter((p) => p.startsWith(TOK))).toEqual([TOK + ":12"]); // TransferChecked (ATA create is the ATA program)
  });

  it("empty faucet in transfer mode: refuses with a clear message, sends nothing, releases the slot", async () => {
    const wallet2 = w(); const m = capture();
    for (const bal of [null, 999_999_999n] as const) {
      const r = await claim(conn({ authority: other.publicKey, faucetTokens: bal }), key, wallet2, mint.toBase58(), m.send, 1000);
      expect(r).toMatchObject({ ok: false, error: "The faucet is empty right now; try later" });
    }
    expect(m.send).not.toHaveBeenCalled();
    expect((await claim(conn({ authority: other.publicKey, faucetTokens: 2_000_000_000n }), key, wallet2, mint.toBase58(), m.send, 1001)).ok).toBe(true);
  });

  it("LEAN_FAUCET_MINT restricts transfer mode to one mint", async () => {
    process.env.LEAN_FAUCET_MINT = other.publicKey.toBase58();
    const m = capture();
    expect(await claim(conn({ authority: other.publicKey, faucetTokens: 5_000_000_000n }), key, w(), mint.toBase58(), m.send)).toMatchObject({ ok: false, status: 400 });
    expect(m.send).not.toHaveBeenCalled();
  });

  it("SOL top-up: shortfall below target, none at/above target", async () => {
    const a = capture();
    const r = await claim(conn({ recipientSol: 100_000_000 }), key, w(), mint.toBase58(), a.send);
    expect(r).toMatchObject({ ok: true, solLamports: "150000000" });
    const xfer = a.txs[0]!.instructions.find((i) => i.programId.toBase58() === SYS)!;
    expect(xfer.data.readBigUInt64LE(4)).toBe(150_000_000n);
    const b = capture();
    expect(await claim(conn({ recipientSol: 250_000_000 }), key, w(), mint.toBase58(), b.send)).toMatchObject({ ok: true, solLamports: "0" });
    expect(programs(b.txs[0]!).some((p) => p.startsWith(SYS))).toBe(false);
  });

  it("SOL top-up math: floor skip, clamp, disable, default", () => {
    expect(solTopUp(0n, 10_000_000_000n, 250_000_000n)).toEqual({ lamports: 250_000_000n, skipped: false });
    expect(solTopUp(0n, 300_000_000n, 250_000_000n)).toEqual({ lamports: 0n, skipped: true }); // 0.3 - 0.25 - costs < 0.05
    expect(solTopUp(0n, 400_000_000n, 250_000_000n)).toEqual({ lamports: 250_000_000n, skipped: false });
    expect(solTopUp(250_000_000n, 0n, 250_000_000n)).toEqual({ lamports: 0n, skipped: false });
    const e = (v?: string) => solTargetLamports(v === undefined ? {} : { LEAN_FAUCET_SOL_TARGET_LAMPORTS: v } as unknown as NodeJS.ProcessEnv);
    expect(e()).toBe(250_000_000n); expect(e("abc")).toBe(250_000_000n);
    expect(e("0")).toBe(0n); expect(e("-5")).toBe(0n);
    expect(e("5000000000")).toBe(1_000_000_000n); expect(e("500000000")).toBe(500_000_000n);
  });

  it("faucet below the SOL floor still grants USDC and says SOL was skipped; target 0 disables", async () => {
    const a = capture();
    const r = await claim(conn({ faucetSol: 200_000_000 }), key, w(), mint.toBase58(), a.send);
    expect(r).toMatchObject({ ok: true, solLamports: "0" });
    if (r.ok) expect(r.solNote).toMatch(/low on SOL/);
    expect(programs(a.txs[0]!).some((p) => p.startsWith(SYS))).toBe(false);
    process.env.LEAN_FAUCET_SOL_TARGET_LAMPORTS = "0";
    const b = capture();
    const r2 = await claim(conn(), key, w(), mint.toBase58(), b.send);
    expect(r2).toMatchObject({ ok: true, solLamports: "0" });
    if (r2.ok) expect(r2.solNote).toBeUndefined();
  });

  it("no response or log contains key bytes", async () => {
    const err = vi.spyOn(console, "error").mockImplementation(() => {});
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    const r = await claim(conn(), key, w(), mint.toBase58(), async () => "sig");
    const bad = await claim(conn(), key, w(), mint.toBase58(), async () => { throw new Error(Buffer.from(key.secretKey).toString("hex")); });
    const all = JSON.stringify([r, bad, err.mock.calls, log.mock.calls]);
    for (const needle of [Buffer.from(key.secretKey).toString("hex"), Array.from(key.secretKey).join(","), Buffer.from(key.secretKey).toString("base64")]) expect(all).not.toContain(needle);
    err.mockRestore(); log.mockRestore();
  });
});

describe("faucet UI message", () => {
  it("mentions SOL only when granted", () => {
    expect(faucetOkMessage({ solLamports: "250000000" })).toBe("Test USDC sent, plus 0.25 SOL for fees.");
    expect(faucetOkMessage({ solLamports: "0" })).toBe("Test USDC sent.");
    expect(faucetOkMessage({ solLamports: "0", solNote: "The faucet is low on SOL, so no SOL was sent this time." })).toContain("low on SOL");
  });
});

describe("faucet amount (LEAN_FAUCET_USDC_UNITS)", () => {
  afterAll(() => { delete process.env.LEAN_FAUCET_USDC_UNITS; });
  it("default 1000, env override, clamp 10000, garbage and 0 fall back", () => {
    expect(faucetUnits({} as NodeJS.ProcessEnv)).toBe(1000n);
    expect(faucetUnits({ LEAN_FAUCET_USDC_UNITS: "2500" } as unknown as NodeJS.ProcessEnv)).toBe(2500n);
    expect(faucetUnits({ LEAN_FAUCET_USDC_UNITS: "9999999" } as unknown as NodeJS.ProcessEnv)).toBe(10000n);
    for (const v of ["0", "-5", "12abc", "1e9", " "]) expect(faucetUnits({ LEAN_FAUCET_USDC_UNITS: v } as unknown as NodeJS.ProcessEnv)).toBe(1000n);
  });
  it("a grant sends the configured amount (2500 covers a creator's 1010 to enable trading)", async () => {
    resetFaucetLimiter(); resetGlobalCap(); process.env.LEAN_FAUCET_USDC_UNITS = "2500"; process.env.LEAN_FAUCET_MINT = mint.toBase58();
    const r = await claim(conn(), key, Keypair.generate().publicKey.toBase58(), mint.toBase58(), async () => "sig");
    expect(r).toMatchObject({ ok: true, usdc: "2500000000" });
  });
});

