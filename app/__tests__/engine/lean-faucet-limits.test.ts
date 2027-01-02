// @vitest-environment node
// Faucet limits that hold across serverless instances (no shared memory): memo-tagged grants on chain + the wallet's own balance.
import { describe, it, expect, beforeEach, vi } from "vitest";
import { Keypair, PublicKey, SystemProgram, type Connection, type Transaction } from "@solana/web3.js";
import { seedAddress } from "@/lib/feeds/pushfeed";
import { TOKEN_PROGRAM_ID, getAssociatedTokenAddressSync } from "@solana/spl-token";
import { DEVNET_GENESIS_HASH } from "@/lib/server-sol-faucet";
import { claim, callerTag, durableVerdict, memoFor, grantOfMemo, readHistory, resetFaucetLimiter, resetGlobalCap, resetIpCap, MEMO_PROGRAM_ID, type SigInfo } from "@/app/api/lean/faucet/core";

const key = Keypair.generate();
const mint = Keypair.generate().publicKey;
const NOW = 1_800_000_000_000;
const caps = { perHour: 60, perCallerDay: 5 };

function mintData(authority: Keypair["publicKey"]): Buffer { const b = Buffer.alloc(82); b.writeUInt32LE(1, 0); authority.toBuffer().copy(b, 4); b.writeUInt8(6, 44); b.writeUInt8(1, 45); return b; }
function tokenData(owner: Keypair["publicKey"], amount: bigint): Buffer { const b = Buffer.alloc(165); mint.toBuffer().copy(b, 0); owner.toBuffer().copy(b, 32); b.writeBigUInt64LE(amount, 64); b.writeUInt8(1, 108); return b; }

interface World { sigs?: SigInfo[] | "throw"; held?: Map<string, bigint> }
const conn = (w: World = {}) => ({
  // the tickets cannot be read here (fb-5-faucet-servers has them): what is tested below has to hold without them
  getMultipleAccountsInfo: async (ks: unknown[]) => ks.map(() => null), getMinimumBalanceForRentExemption: async () => 890_880,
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
let uniq = 0;
const grant = (tag: string | null, ageMs: number, extra: Partial<SigInfo> = {}): SigInfo => { const m = memoFor(tag, Keypair.generate().publicKey.toBase58(), NOW - ageMs - 1000 * (uniq++ % 50), key); return { err: null, memo: `[${m.length}] ${m}`, blockTime: Math.floor((NOW - ageMs) / 1000), ...extra }; };
const MIN = 60_000, HOUR = 3_600_000;

describe("durable faucet limits", () => {
  beforeEach(() => { process.env.LEAN_FAUCET_MINT = mint.toBase58(); resetFaucetLimiter(); resetGlobalCap(); resetIpCap(); delete process.env.LEAN_FAUCET_MAX_PER_HOUR; delete process.env.LEAN_FAUCET_MAX_PER_IP_24H; });

  it("the memo tag is salted by the faucet key and never contains the address", () => {
    const t = callerTag("203.0.113.7", key);
    expect(t).toMatch(/^[A-Za-z0-9_-]{11}$/);
    expect(callerTag("203.0.113.7", key)).toBe(t);
    expect(callerTag("203.0.113.8", key)).not.toBe(t);
    expect(callerTag("203.0.113.7", Keypair.generate())).not.toBe(t);
    const w = Keypair.generate().publicKey.toBase58();
    const memo = memoFor(t, w, NOW, key);
    expect(memo).not.toContain("203.0.113");
    expect(grantOfMemo(`[${memo.length}] ${memo}`, key)).toMatchObject({ tag: t });
    expect(grantOfMemo(memo, Keypair.generate())).toBeNull(); // another key's mac does not verify
    expect(grantOfMemo(memo.replace(t, callerTag("203.0.113.8", key)), key)).toBeNull(); // an edited tag does not verify
    expect(grantOfMemo("[5] hello", key)).toBeNull();
    expect(grantOfMemo(null, key)).toBeNull();
    expect(grantOfMemo(memoFor(null, w, NOW, key), key)).toMatchObject({ tag: null });
  });

  it("verdict: hourly cap counts every grant in the last hour, per-caller cap counts that caller's grants in 24 h, failed and foreign transactions count for nothing", () => {
    const t = callerTag("198.51.100.1", key), o = callerTag("198.51.100.2", key);
    const sigs = (n: number, tag: string | null, age: number) => Array.from({ length: n }, () => grant(tag, age));
    expect(durableVerdict(sigs(59, o, 5 * MIN), t, NOW, caps, key).ok).toBe(true);
    expect(durableVerdict(sigs(60, o, 5 * MIN), t, NOW, caps, key)).toMatchObject({ ok: false, status: 429, error: "the faucet is busy; try again later" });
    expect(durableVerdict(sigs(60, o, 61 * MIN), t, NOW, caps, key).ok).toBe(true); // older than an hour: not counted for the hour
    expect(durableVerdict(sigs(4, t, 20 * HOUR), t, NOW, caps, key).ok).toBe(true);
    const five = durableVerdict(sigs(5, t, 20 * HOUR), t, NOW, caps, key);
    expect(five).toMatchObject({ ok: false, status: 429 }); expect(five.error).toMatch(/network address/);
    expect(durableVerdict(sigs(5, t, 25 * HOUR), t, NOW, caps, key).ok).toBe(true); // outside 24 h
    expect(durableVerdict(sigs(5, t, 2 * MIN).map((s) => ({ ...s, err: { InstructionError: [0, "x"] } })), t, NOW, caps, key).ok).toBe(true); // failed: granted nothing
    expect(durableVerdict(sigs(70, null, 2 * MIN).map((s) => ({ ...s, memo: null })), t, NOW, caps, key).ok).toBe(true); // not grants (no memo)
    expect(durableVerdict(sigs(5, t, 2 * MIN), null, NOW, caps, key).ok).toBe(true); // no caller known: only the hourly cap applies
  });

  it("a grant carries a memo with the caller tag; the response and the memo never contain the address", async () => {
    const m = capture();
    const r = await claim(conn(), key, wal(), mint.toBase58(), m.send, NOW, { durable: true, ip: "203.0.113.7" });
    expect(r.ok).toBe(true);
    const memo = m.txs[0]!.instructions.find((i) => i.programId.toBase58() === "MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr")!; // literal: the real Memo program
    expect(memo.keys).toHaveLength(0);
    expect(grantOfMemo(memo.data.toString("utf8"), key)).toMatchObject({ tag: callerTag("203.0.113.7", key) });
    expect(JSON.stringify([r, memo.data.toString("utf8")])).not.toContain("203.0.113");
    expect(MEMO_PROGRAM_ID.toBase58()).toBe("MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr");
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

  it("an allow-listed address (our test machines) is not held to the per-address cap, and others still are; the hourly cap still applies to it", async () => {
    process.env.LEAN_FAUCET_IP_ALLOW = "192.0.2.1, 192.0.2.2";
    try {
      const m = capture(); const c = conn();
      for (let i = 0; i < 12; i++) expect((await claim(c, key, wal(), mint.toBase58(), m.send, NOW + i, { durable: true, ip: "192.0.2.2" })).ok).toBe(true);
      const other = [];
      for (let i = 0; i < 7; i++) other.push((await claim(c, key, wal(), mint.toBase58(), m.send, NOW + 100 + i, { durable: true, ip: "192.0.2.3" })).ok);
      expect(other.filter(Boolean).length).toBe(5);
      const memo = m.txs[0]!.instructions.find((i) => i.programId.equals(MEMO_PROGRAM_ID))!;
      expect(grantOfMemo(memo.data.toString("utf8"), key)).toMatchObject({ tag: null }); // no address tag on an allow-listed grant
      process.env.LEAN_FAUCET_MAX_PER_HOUR = "5"; resetGlobalCap();
      const busy = Array.from({ length: 5 }, () => grant(null, 10 * MIN));
      expect((await claim(conn({ sigs: busy }), key, wal(), mint.toBase58(), m.send, NOW + 500, { durable: true, ip: "192.0.2.1" }))).toMatchObject({ ok: false, status: 429, error: "the faucet is busy; try again later" });
    } finally { delete process.env.LEAN_FAUCET_IP_ALLOW; delete process.env.LEAN_FAUCET_MAX_PER_HOUR; }
  });

  it("a burst from one address inside one instance is stopped by the in-memory per-address cap (the chain does not show grants still in flight)", async () => {
    const m = capture(); const c = conn();
    const res = [];
    for (let i = 0; i < 8; i++) res.push(await claim(c, key, wal(), mint.toBase58(), m.send, NOW + i, { durable: true, ip: "198.51.100.77" }));
    expect(res.filter((r) => r.ok).length).toBe(5);
    expect(m.send).toHaveBeenCalledTimes(5);
    expect(res[7]).toMatchObject({ error: expect.stringContaining("You can claim again in about 24 h,") }); // the first of the five ages out a day after it
  });

  it("an address whose tickets of the day are all taken is told the hours to the next day, which starts at 00:00 UTC", async () => {
    const tag = callerTag("198.51.100.88", key), mine = new Set(Array.from({ length: 5 }, (_, i) => seedAddress(key.publicKey, `fc:${tag}:${Math.floor(NOW / (24 * HOUR))}:${i}`).toBase58()));
    const c = { ...(conn() as object), getMultipleAccountsInfo: async (ks: PublicKey[]) => ks.map((k) => (mine.has(k.toBase58()) ? { data: Buffer.alloc(1), owner: SystemProgram.programId, lamports: 1_000_000, executable: false } : null)) } as unknown as Connection;
    const m = capture(), r = await claim(c, key, wal(), mint.toBase58(), m.send, NOW, { durable: true, ip: "198.51.100.88" });
    expect(r).toMatchObject({ ok: false, status: 429, error: expect.stringContaining("You can claim again in about 16 h at the earliest,") });
    expect(m.send).not.toHaveBeenCalled();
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

  it("the answer to a wallet that holds enough also says that there is one claim a day: spending does not open a second one", async () => {
    const w = Keypair.generate().publicKey.toBase58(), m = capture();
    process.env.LEAN_FAUCET_USDC_UNITS = "1000";
    try {
      expect(await claim(conn(), key, w, mint.toBase58(), m.send, NOW, { durable: true, ip: null })).toMatchObject({ ok: true });
      resetFaucetLimiter(); // another instance: it knows this day's claim only by the chain
      const r = await claim(conn({ held: new Map([[w, 1_000_000_000n]]) }), key, w, mint.toBase58(), m.send, NOW + 1, { durable: true, ip: null });
      expect(r).toMatchObject({ ok: false, status: 429, error: expect.stringContaining("one claim a day for each wallet") });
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

  it("anyone can put a memo on a transaction that mentions the faucet: forged and copied memos do not count", () => {
    const t = callerTag("198.51.100.1", key);
    const forged = Array.from({ length: 80 }, (_, i) => ({ err: null, blockTime: Math.floor((NOW - MIN) / 1000), memo: `[40] pf1:${t}:1111${String(i).padStart(2, "1")}:${29_000_000 + i}:AAAAAAAA` } as SigInfo));
    expect(durableVerdict(forged, t, NOW, caps, key).ok).toBe(true); // 80 forged memos (wrong mac): nothing counted
    const withOtherKey = Array.from({ length: 80 }, () => { const m = memoFor(t, Keypair.generate().publicKey.toBase58(), NOW, Keypair.generate()); return { err: null, blockTime: Math.floor((NOW - MIN) / 1000), memo: `[${m.length}] ${m}` } as SigInfo; });
    expect(durableVerdict(withOtherKey, t, NOW, caps, key).ok).toBe(true);
    const one = grant(t, MIN);
    const copies = Array.from({ length: 80 }, () => ({ ...one })); // a real memo copied onto 80 transactions: it is still one grant
    expect(durableVerdict(copies, t, NOW, caps, key).ok).toBe(true);
    expect(durableVerdict([...copies, ...Array.from({ length: 3 }, () => grant(t, MIN))], t, NOW, caps, key).ok).toBe(true); // 1 + 3 = 4 distinct grants: under the daily cap of 5
    expect(durableVerdict([...copies, ...Array.from({ length: 4 }, () => grant(t, MIN))], t, NOW, caps, key).ok).toBe(false); // 1 + 4 = 5 distinct: at the cap
  });

  it("a valid memo copied from the public history onto a new transaction is not a new grant (its minute does not match the block time)", () => {
    const t = callerTag("198.51.100.1", key), o = callerTag("198.51.100.2", key);
    const old = Array.from({ length: 60 }, () => grant(o, 20 * HOUR));
    // an attacker copies each old memo onto a transaction that lands now
    const replays = old.map((s) => ({ ...s, blockTime: Math.floor((NOW - MIN) / 1000) }));
    expect(durableVerdict([...replays, ...old], t, NOW, caps, key).ok).toBe(true); // hourly cap not filled by replays
    const mine = Array.from({ length: 5 }, () => grant(t, 20 * HOUR));
    expect(durableVerdict([...mine.map((s) => ({ ...s, blockTime: Math.floor((NOW - MIN) / 1000) })), ...mine], t, NOW, { perHour: 60, perCallerDay: 6 }, key).ok).toBe(true);
    expect(durableVerdict(mine.map((s) => ({ ...s, blockTime: Math.floor((NOW - MIN) / 1000) })), t, NOW, caps, key).ok).toBe(true); // replays alone say nothing about the caller
    // a copy landing a few minutes after the original must not make the grant look younger (it would stay in the window longer)
    const orig = grant(o, 61 * MIN); // 61 min old: outside the hour
    const copy5Later = { ...orig, blockTime: Math.floor((NOW - 56 * MIN) / 1000) }; // same memo, 5 min later: inside the skew allowance
    const fiftyNine = Array.from({ length: 59 }, () => grant(o, 10 * MIN));
    expect(durableVerdict([...fiftyNine, copy5Later, orig], t, NOW, caps, key).ok).toBe(true); // 59 in the hour, the copy is not a 60th
    expect(durableVerdict([copy5Later, orig, ...fiftyNine], t, NOW, caps, key).ok).toBe(true); // order of the list does not matter
    const sameMinute = [grant(t, MIN), grant(t, MIN)]; // same caller, same minute: two grants, not one (the random part keeps them apart)
    expect(new Set(sameMinute.map((s) => s.memo)).size).toBe(2);
  });

  it("history: reads further pages while the page reaches back inside 24 h, stops at the window, and returns null on error", async () => {
    const page = (n: number, ageMs: number, tag: string) => Array.from({ length: n }, (_, i) => ({ ...grant(tag, ageMs), signature: `s${tag}${i}` }));
    const calls: unknown[] = [];
    const c = { getSignaturesForAddress: async (_a: unknown, o: { before?: string }) => { calls.push(o.before ?? null); return calls.length === 1 ? page(1000, 3 * HOUR, "aaaaaaaaaaa") : page(10, 26 * HOUR, "bbbbbbbbbbb"); } } as unknown as Connection;
    const all = await readHistory(c, key, NOW);
    expect(all).toHaveLength(1010); expect(calls).toEqual([null, "saaaaaaaaaaa999"]);
    const small = { getSignaturesForAddress: async () => page(30, 3 * HOUR, "ccccccccccc") } as unknown as Connection;
    expect(await readHistory(small, key, NOW)).toHaveLength(30);
    expect(await readHistory({ getSignaturesForAddress: async () => { throw new Error("x"); } } as unknown as Connection, key, NOW)).toBeNull();
  });
  it("history: thousands of cheap transactions to the faucet's address do not hide the last hour's grants from its limits", async () => {
    const flood = (ageMs: number) => { let n = 0; return { getSignaturesForAddress: async () => Array.from({ length: 1000 }, () => ({ err: null, memo: null, blockTime: Math.floor((NOW - ageMs) / 1000), signature: `x${n++}` })) } as unknown as Connection; };
    expect(await readHistory(flood(1_000), key, NOW)).toBe("flooded"); expect(await readHistory(flood(59 * MIN), key, NOW)).toBe("flooded");
    expect(await readHistory(flood(2 * HOUR), key, NOW)).toHaveLength(3_000); // the last hour was seen
  });

  it("a claim refused as busy does not use up the caller's daily grants", async () => {
    const busy = Array.from({ length: 60 }, () => grant(null, 10 * MIN));
    const m = capture();
    for (let i = 0; i < 8; i++) expect((await claim(conn({ sigs: busy }), key, wal(), mint.toBase58(), m.send, NOW + i, { durable: true, ip: "203.0.113.44" })).ok).toBe(false);
    process.env.LEAN_FAUCET_MAX_PER_HOUR = "1000";
    for (let i = 0; i < 5; i++) expect((await claim(conn({ sigs: [] }), key, wal(), mint.toBase58(), m.send, NOW + 100 + i, { durable: true, ip: "203.0.113.44" })).ok).toBe(true);
  });

  it("without the durable option nothing changes (no memo, no history read)", async () => {
    const m = capture(); const base = conn({ sigs: Array.from({ length: 100 }, () => grant(null, MIN)) });
    const spy = vi.fn(async () => []); const c = Object.assign(base, { getSignaturesForAddress: spy }) as Connection;
    expect((await claim(c, key, wal(), mint.toBase58(), m.send, NOW)).ok).toBe(true);
    expect(spy).not.toHaveBeenCalled();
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
