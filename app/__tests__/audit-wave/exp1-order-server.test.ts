import { describe, it, expect, vi } from "vitest";
import { Keypair, PublicKey } from "@solana/web3.js";
import { Lane, type Socket } from "@/lib/engine/addons/seat/servers";
import { seatOrder, type TradeDeps } from "@/lib/engine/addons/seat/flow";
import type { Pool, Seat } from "@/lib/engine/addons/seat/orders";
import type { KeyStore, TradeKey } from "@/lib/engine/addons/seat/keys";

class FakeSocket implements Socket {
  readyState = 1;
  onopen: (() => void) | null = null;
  onmessage: ((e: { data: unknown }) => void) | null = null;
  onclose: (() => void) | null = null;
  onerror: ((e: unknown) => void) | null = null;
  sent: Record<string, unknown>[] = [];
  send(s: string) { this.sent.push(JSON.parse(s)); }
  close() { this.readyState = 3; }
  open() { this.onopen?.(); }
  emit(msg: unknown) { this.onmessage?.({ data: JSON.stringify(msg) }); }
}

describe("Idea #8: Single malicious price server vs 2 honest servers", () => {
  it("8a-repro: 1 malicious server sending capUsd=0 sets lane.state(pool).capUsd=0n (blocks all openings via NO_CAP)", () => {
    let now = 100_000;
    const sockets: FakeSocket[] = [];
    const lane = new Lane(["wss://s0", "wss://s1", "wss://s2"], () => {
      const s = new FakeSocket();
      sockets.push(s);
      return s;
    }, () => now);
    const pool = Keypair.generate().publicKey;
    const seat = Keypair.generate().publicKey;
    const stop = lane.open({ pool, seat, portfolio: null });
    sockets.forEach((s) => s.open());

    const k = pool.toBase58();
    // 2 honest servers report $50,000 capUsd and $10 price; 1 malicious server reports capUsd = "0"
    sockets[0]!.emit({ t: "ready", pool: k, slot: "100", price: "10000000", capUsd: "0", minUsd: "5000000", ageMs: 100 });
    sockets[1]!.emit({ t: "ready", pool: k, slot: "100", price: "10000000", capUsd: "50000000000", minUsd: "5000000", ageMs: 100 });
    sockets[2]!.emit({ t: "ready", pool: k, slot: "100", price: "10000000", capUsd: "50000000000", minUsd: "5000000", ageMs: 100 });

    const st = lane.state(pool);
    stop();
    // Safe/expected invariant: 1 malicious server must NOT force capUsd to 0 when 2 honest servers report $50,000
    expect(st.capUsd).toBe(50_000_000_000n);
  });

  it("8a-control: 3 honest servers reporting capUsd=50_000_000_000n yield capUsd=50_000_000_000n", () => {
    let now = 100_000;
    const sockets: FakeSocket[] = [];
    const lane = new Lane(["wss://s0", "wss://s1", "wss://s2"], () => {
      const s = new FakeSocket();
      sockets.push(s);
      return s;
    }, () => now);
    const pool = Keypair.generate().publicKey;
    const seat = Keypair.generate().publicKey;
    const stop = lane.open({ pool, seat, portfolio: null });
    sockets.forEach((s) => s.open());

    const k = pool.toBase58();
    for (const s of sockets) s.emit({ t: "ready", pool: k, slot: "100", price: "10000000", capUsd: "50000000000", minUsd: "5000000", ageMs: 100 });

    const st = lane.state(pool);
    stop();
    expect(st.capUsd).toBe(50_000_000_000n);
  });

  it("8b: one server that lies about a fill shows 'filled' until the chain has answered, and never a fill that is final (accepted: LOW)", async () => {
    let now = 100_000;
    const sockets: FakeSocket[] = [];
    const lane = new Lane(["wss://s0", "wss://s1", "wss://s2"], () => {
      const s = new FakeSocket();
      sockets.push(s);
      return s;
    }, () => now);
    const poolPk = Keypair.generate().publicKey;
    const seatPk = Keypair.generate().publicKey;
    const portfolioPk = Keypair.generate().publicKey;
    const walletPk = Keypair.generate().publicKey;
    const progPk = Keypair.generate().publicKey;
    const tradeKp = Keypair.generate();
    const tradeKey: TradeKey = {
      publicKey: tradeKp.publicKey,
      kept: true,
      sign: async () => new Uint8Array(64).fill(7),
    };
    const keys: KeyStore = {
      get: async () => tradeKey,
      make: async () => tradeKey,
      put: async () => {},
      drop: async () => {},
    };
    const stop = lane.open({ pool: poolPk, seat: seatPk, portfolio: portfolioPk });
    sockets.forEach((s) => s.open());
    for (const s of sockets) s.emit({ t: "ready", pool: poolPk.toBase58(), slot: "100", price: "10000000", capUsd: "50000000000", minUsd: "5000000", ageMs: 100 });

    const stages: string[] = [];
    const seatData = {
      wallet: walletPk,
      owner: walletPk,
      pool: poolPk,
      portfolio: portfolioPk,
      seq: 5n,
      asked: false,
      forced: false,
      askSlot: 0n,
      keys: [{ place: 0, key: tradeKp.publicKey, end: 1000n }],
    } as unknown as Seat;
    const pool: Pool = {
      program: progPk,
      cfg: poolPk,
      market: Keypair.generate().publicKey,
      lpPortfolio: Keypair.generate().publicKey,
      dex: Keypair.generate().publicKey,
      percolator: Keypair.generate().publicKey,
      mint: Keypair.generate().publicKey,
      vault: Keypair.generate().publicKey,
      marketId: 1n,
    };

    // Mock chain: order did NOT fill on chain (seq stays 5n, slot advances past lastSlot=125)
    let pollSlot = 126;
    const conn = {
      getAccountInfoAndContext: vi.fn(async () => ({
        context: { slot: pollSlot++ },
        value: null, // never found / seq unchanged -> will exhaust 40 retries -> unsure/late
      })),
      getSlot: vi.fn(async () => 100),
      getTransaction: vi.fn(async () => null),
      getSignaturesForAddress: vi.fn(async () => []),
    };

    const deps: TradeDeps = {
      ctx: { conn } as unknown as TradeDeps["ctx"],
      pool,
      wallet: walletPk,
      lane,
      keys,
      sleep: async () => {},
    };

    const id = `${seatPk.toBase58()}/5`;
    const orderPromise = seatOrder(deps, { address: seatPk, seat: seatData, slot: 100n }, { buys: true, qty: 1_000_000n, worst: 11_000_000n }, (st) => stages.push(st.at));

    // Wait a microtask for lane.send to dispatch
    await Promise.resolve();
    await Promise.resolve();

    // Server 0 (malicious) immediately sends a forged { t: "done" } BEFORE honest servers 1 & 2 reply "number" (stale seq)
    sockets[0]!.emit({ t: "done", id, sig: "FakeSig1111111111111111111111111111111111111", slot: "101", px: "10000000", qty: "1000000" });
    // Honest servers 1 & 2 both report "number" (stale seq -> should trigger fast retry!)
    sockets[1]!.emit({ t: "no", id, code: "number", never: true });
    sockets[2]!.emit({ t: "no", id, code: "number", never: true });

    const end = await orderPromise;
    stop();

    // Servers are ours and answer in turn: waiting for a second word would cost every honest fill its 0.3 s. So one "done" is shown, but only the chain confirms
    expect(stages).not.toContain("confirmed");
    expect(end.kind).toBe("unsure");
  });

  it("8b-control: without forged 'done', 2 honest servers replying 'number' resolve cleanly without firing 'filled' stage", async () => {
    let now = 100_000;
    const sockets: FakeSocket[] = [];
    const lane = new Lane(["wss://s0", "wss://s1", "wss://s2"], () => {
      const s = new FakeSocket();
      sockets.push(s);
      return s;
    }, () => now);
    const poolPk = Keypair.generate().publicKey;
    const seatPk = Keypair.generate().publicKey;
    const portfolioPk = Keypair.generate().publicKey;
    const walletPk = Keypair.generate().publicKey;
    const progPk = Keypair.generate().publicKey;
    const tradeKp = Keypair.generate();
    const tradeKey: TradeKey = { publicKey: tradeKp.publicKey, kept: true, sign: async () => new Uint8Array(64).fill(7) };
    const keys: KeyStore = { get: async () => tradeKey, make: async () => tradeKey, put: async () => {}, drop: async () => {} };
    const stop = lane.open({ pool: poolPk, seat: seatPk, portfolio: portfolioPk });
    sockets.forEach((s) => s.open());
    for (const s of sockets) s.emit({ t: "ready", pool: poolPk.toBase58(), slot: "100", price: "10000000", capUsd: "50000000000", minUsd: "5000000", ageMs: 100 });

    const stages: string[] = [];
    const seatData = { wallet: walletPk, owner: walletPk, pool: poolPk, portfolio: portfolioPk, seq: 5n, asked: false, forced: false, askSlot: 0n, keys: [{ place: 0, key: tradeKp.publicKey, end: 1000n }] } as unknown as Seat;
    const pool: Pool = { program: progPk, cfg: poolPk, market: Keypair.generate().publicKey, lpPortfolio: Keypair.generate().publicKey, dex: Keypair.generate().publicKey, percolator: Keypair.generate().publicKey, mint: Keypair.generate().publicKey, vault: Keypair.generate().publicKey, marketId: 1n };
    const conn = {
      getAccountInfoAndContext: vi.fn(async () => ({ context: { slot: 126 }, value: null })),
      getSlot: vi.fn(async () => 100),
      getTransaction: vi.fn(async () => null),
      getSignaturesForAddress: vi.fn(async () => []),
    };
    const deps: TradeDeps = { ctx: { conn } as unknown as TradeDeps["ctx"], pool, wallet: walletPk, lane, keys, sleep: async () => {} };
    const id = `${seatPk.toBase58()}/5`;
    const orderPromise = seatOrder(deps, { address: seatPk, seat: seatData, slot: 100n }, { buys: true, qty: 1_000_000n, worst: 11_000_000n }, (st) => stages.push(st.at));
    await Promise.resolve();
    await Promise.resolve();

    sockets[1]!.emit({ t: "no", id, code: "number", never: true });
    sockets[2]!.emit({ t: "no", id, code: "number", never: true });
    await orderPromise;
    stop();
    expect(stages).not.toContain("filled");
  });
});
