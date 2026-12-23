// @vitest-environment node
// Faucet limits that hold across serverless instances (no shared memory): memo-tagged grants on chain + the wallet's own balance.
import { describe, it, expect, beforeEach, vi } from "vitest";
import { Keypair, PublicKey, type Connection, type Transaction } from "@solana/web3.js";
import { TOKEN_PROGRAM_ID, getAssociatedTokenAddressSync } from "@solana/spl-token";
import { DEVNET_GENESIS_HASH } from "@/lib/server-sol-faucet";
import { claim, callerTag, durableVerdict, memoFor, tagOfMemo, resetFaucetLimiter, resetGlobalCap, resetIpCap, MEMO_PROGRAM_ID, type SigInfo } from "@/app/api/lean/faucet/core";

const key = Keypair.generate();
const mint = Keypair.generate().publicKey;
const NOW = 1_800_000_000_000;
const caps = { perHour: 60, perCallerDay: 5 };

function mintData(authority: Keypair["publicKey"]): Buffer { const b = Buffer.alloc(82); b.writeUInt32LE(1, 0); authority.toBuffer().copy(b, 4); b.writeUInt8(6, 44); b.writeUInt8(1, 45); return b; }
function tokenData(owner: Keypair["publicKey"], amount: bigint): Buffer { const b = Buffer.alloc(165); mint.toBuffer().copy(b, 0); owner.toBuffer().copy(b, 32); b.writeBigUInt64LE(amount, 64); b.writeUInt8(1, 108); return b; }

interface World { sigs?: SigInfo[] | "throw"; held?: Map<string, bigint> }
const conn = (w: World = {}) => ({
  getGenesisHash: async () => DEVNET_GENESIS_HASH,
  getAccountInfo: async (a: Keypair["publicKey"]) => {
    for (const [owner, amt] of w.held ?? []) { const o = new PublicKey(owner); if (a.equals(getAssociatedTokenAddressSync(mint, o))) return { data: tokenData(o, amt), owner: TOKEN_PROGRAM_ID, lamports: 1, executable: false }; }
    return { data: mintData(key.publicKey), owner: TOKEN_PROGRAM_ID, lamports: 1, executable: false };
  },
  getBalance: async () => 10_000_000_000,
  getSignaturesForAddress: async () => { if (w.sigs === "throw") throw new Error("rpc"); return w.sigs ?? []; },
}) as unknown as Connection;
const wal = () => Keypair.generate().publicKey.toBase58();
const capture = () => { const txs: Transaction[] = []; return { txs, send: vi.fn(async (_c: Connection, tx: Transaction) => { txs.push(tx); return "sig"; }) }; };
const grant = (tag: string | null, ageMs: number, extra: Partial<SigInfo> = {}): SigInfo => ({ err: null, memo: `[${memoFor(tag).length}] ${memoFor(tag)}`, blockTime: Math.floor((NOW - ageMs) / 1000), ...extra });
const MIN = 60_000, HOUR = 3_600_000;

describe("durable faucet limits", () => {
  beforeEach(() => { resetFaucetLimiter(); resetGlobalCap(); resetIpCap(); delete process.env.LEAN_FAUCET_MAX_PER_HOUR; delete process.env.LEAN_FAUCET_MAX_PER_IP_24H; });

  it("the memo tag is salted by the faucet key and never contains the address", () => {
    const t = callerTag("203.0.113.7", key);
    expect(t).toMatch(/^[A-Za-z0-9_-]{11}$/);
    expect(callerTag("203.0.113.7", key)).toBe(t);
    expect(callerTag("203.0.113.8", key)).not.toBe(t);
    expect(callerTag("203.0.113.7", Keypair.generate())).not.toBe(t);
    expect(memoFor(t)).not.toContain("203.0.113");
    expect(tagOfMemo(`[16] ${memoFor(t)}`)).toBe(t);
    expect(tagOfMemo("[5] hello")).toBeNull();
    expect(tagOfMemo(null)).toBeNull();
  });

  it("verdict: hourly cap counts every grant in the last hour, per-caller cap counts that caller's grants in 24 h, failed and foreign transactions count for nothing", () => {
    const t = callerTag("198.51.100.1", key), o = callerTag("198.51.100.2", key);
    const sigs = (n: number, tag: string | null, age: number) => Array.from({ length: n }, () => grant(tag, age));
    expect(durableVerdict(sigs(59, o, 5 * MIN), t, NOW, caps).ok).toBe(true);
    expect(durableVerdict(sigs(60, o, 5 * MIN), t, NOW, caps)).toMatchObject({ ok: false, status: 429, error: "the faucet is busy; try again later" });
    expect(durableVerdict(sigs(60, o, 61 * MIN), t, NOW, caps).ok).toBe(true); // older than an hour: not counted for the hour
    expect(durableVerdict(sigs(4, t, 20 * HOUR), t, NOW, caps).ok).toBe(true);
    const five = durableVerdict(sigs(5, t, 20 * HOUR), t, NOW, caps);
    expect(five).toMatchObject({ ok: false, status: 429 }); expect(five.error).toMatch(/network address/);
    expect(durableVerdict(sigs(5, t, 25 * HOUR), t, NOW, caps).ok).toBe(true); // outside 24 h
    expect(durableVerdict(sigs(5, t, 2 * MIN).map((s) => ({ ...s, err: { InstructionError: [0, "x"] } })), t, NOW, caps).ok).toBe(true); // failed: granted nothing
    expect(durableVerdict(sigs(70, null, 2 * MIN).map((s) => ({ ...s, memo: null })), t, NOW, caps).ok).toBe(true); // not grants (no memo)
    expect(durableVerdict(sigs(5, t, 2 * MIN), null, NOW, caps).ok).toBe(true); // no caller known: only the hourly cap applies
  });

  it("a grant carries a memo with the caller tag; the response and the memo never contain the address", async () => {
    const m = capture();
    const r = await claim(conn(), key, wal(), mint.toBase58(), m.send, NOW, { durable: true, ip: "203.0.113.7" });
    expect(r.ok).toBe(true);
    const memo = m.txs[0]!.instructions.find((i) => i.programId.equals(MEMO_PROGRAM_ID))!;
    expect(memo.data.toString("utf8")).toBe(memoFor(callerTag("203.0.113.7", key)));
    expect(JSON.stringify([r, memo.data.toString("utf8")])).not.toContain("203.0.113");
  });

  it("another instance (empty memory) still refuses: a full hour of grants on chain says busy, nothing is sent", async () => {
    const m = capture();
    const sigs = Array.from({ length: 60 }, () => grant(callerTag("10.0.0.1", key), 10 * MIN));
    const r = await claim(conn({ sigs }), key, wal(), mint.toBase58(), m.send, NOW, { durable: true, ip: "203.0.113.9" });
    expect(r).toMatchObject({ ok: false, status: 429, error: "the faucet is busy; try again later" });
    expect(m.send).not.toHaveBeenCalled();
  });

  it("one address cannot get more than 5 grants in 24 h, even across instances; another address still can", async () => {
    const mine = callerTag("203.0.113.9", key);
    const sigs = Array.from({ length: 5 }, () => grant(mine, 3 * HOUR));
    const m = capture();
    const r = await claim(conn({ sigs }), key, wal(), mint.toBase58(), m.send, NOW, { durable: true, ip: "203.0.113.9" });
    expect(r).toMatchObject({ ok: false, status: 429 }); if (!r.ok) expect(r.error).toMatch(/network address/);
    expect(m.send).not.toHaveBeenCalled();
    expect((await claim(conn({ sigs }), key, wal(), mint.toBase58(), m.send, NOW, { durable: true, ip: "203.0.113.10" })).ok).toBe(true);
    expect(m.send).toHaveBeenCalledTimes(1);
  });

  it("a burst from one address inside one instance is stopped by the in-memory per-address cap (the chain does not show grants still in flight)", async () => {
    const m = capture(); const c = conn();
    const res = [];
    for (let i = 0; i < 8; i++) res.push(await claim(c, key, wal(), mint.toBase58(), m.send, NOW + i, { durable: true, ip: "198.51.100.77" }));
    expect(res.filter((r) => r.ok).length).toBe(5);
    expect(m.send).toHaveBeenCalledTimes(5);
  });

  it("a wallet that already holds half a grant or more is not granted again, on any instance; below half it can claim", async () => {
    const w = Keypair.generate().publicKey.toBase58();
    const m = capture();
    process.env.LEAN_FAUCET_USDC_UNITS = "1000";
    try {
      const rich = conn({ held: new Map([[w, 2_500_000_000n]]) });
      const r = await claim(rich, key, w, mint.toBase58(), m.send, NOW, { durable: true, ip: null });
      expect(r).toMatchObject({ ok: false, status: 429 }); if (!r.ok) expect(r.error).toMatch(/already holds 2,500 test USDC/);
      expect(m.send).not.toHaveBeenCalled();
      resetFaucetLimiter(); // a fresh instance, same chain
      expect(await claim(conn({ held: new Map([[w, 400_000_000n]]) }), key, w, mint.toBase58(), m.send, NOW + 1, { durable: true, ip: null })).toMatchObject({ ok: true });
    } finally { delete process.env.LEAN_FAUCET_USDC_UNITS; }
  });

  it("a refused claim frees the wallet's slot (it can claim as soon as the reason is gone)", async () => {
    const w = wal(); const m = capture();
    const busy = Array.from({ length: 60 }, () => grant(null, 10 * MIN));
    expect((await claim(conn({ sigs: busy }), key, w, mint.toBase58(), m.send, NOW, { durable: true, ip: null })).ok).toBe(false);
    expect((await claim(conn({ sigs: [] }), key, w, mint.toBase58(), m.send, NOW + 1, { durable: true, ip: null })).ok).toBe(true);
  });

  it("if the history cannot be read the claim goes through on the in-memory limits (a flaky RPC does not lock everybody out)", async () => {
    const err = vi.spyOn(console, "error").mockImplementation(() => {});
    const m = capture();
    expect((await claim(conn({ sigs: "throw" }), key, wal(), mint.toBase58(), m.send, NOW, { durable: true, ip: "203.0.113.5" })).ok).toBe(true);
    expect(err).toHaveBeenCalled(); err.mockRestore();
  });

  it("without the durable option nothing changes (no memo, no history read)", async () => {
    const m = capture(); const c = conn({ sigs: Array.from({ length: 100 }, () => grant(null, MIN)) });
    expect((await claim(c, key, wal(), mint.toBase58(), m.send, NOW)).ok).toBe(true);
    expect(m.txs[0]!.instructions.some((i) => i.programId.equals(MEMO_PROGRAM_ID))).toBe(false);
  });

  it("env: hourly and per-address caps are configurable, garbage falls back", async () => {
    process.env.LEAN_FAUCET_MAX_PER_HOUR = "2"; process.env.LEAN_FAUCET_MAX_PER_IP_24H = "x";
    const sigs = [grant(null, MIN), grant(null, 2 * MIN)];
    const m = capture();
    expect((await claim(conn({ sigs }), key, wal(), mint.toBase58(), m.send, NOW, { durable: true, ip: null })).ok).toBe(false);
    process.env.LEAN_FAUCET_MAX_PER_HOUR = "3";
    expect((await claim(conn({ sigs }), key, wal(), mint.toBase58(), m.send, NOW + 1, { durable: true, ip: null })).ok).toBe(true);
  });
});
