import { describe, expect, it } from "vitest";
import { PublicKey, type AccountInfo, type Connection } from "@solana/web3.js";
import { createStreamedConnection, type AccountStreamLike } from "@/lib/priceStore/streamedAccounts";
import { createSendOnChange } from "@/lib/priceStore/sendOnChange";

const K1 = new PublicKey("5rCf1DM8LjKTw4YqhnoLcngyZYeNnQqztScTogYHAS6");
const OWNER = new PublicKey("LBUZKhRxPF3XUpBCjp4YzTKgLccjZhTSDM9YuVaPwxo");
const info = (b: number): AccountInfo<Buffer> => ({ data: Buffer.from([b]), owner: OWNER, lamports: 1, executable: false, rentEpoch: 0 });
const tick = () => new Promise((r) => setTimeout(r, 5));

function fakeStream(live = true) {
  let push: ((u: { pubkey: string; slot: number; data: string; source: string }) => void) | null = null;
  const s: AccountStreamLike & { push: typeof push; starts: string[][]; live: boolean } = {
    push: null, starts: [], live,
    async start(keys, onUpdate) { s.starts.push([...keys]); push = onUpdate; s.push = onUpdate; return () => undefined; },
    activeSource() { return s.live ? { id: "ws", kind: "ws" } : null; },
  };
  return { s, emit: (slot: number, b: number) => push?.({ pubkey: K1.toBase58(), slot, data: Buffer.from([b]).toString("base64"), source: "ws" }) };
}
function fakeBase(seq: number[]) {
  let n = 0;
  return { calls: () => n, getMultipleAccountsInfo: async (pks: PublicKey[]) => pks.map(() => info(seq[Math.min(n++, seq.length - 1)]!)) };
}

describe("createStreamedConnection", () => {
  it("first read goes to the base path, then the key is subscribed and served from stream updates", async () => {
    const { s, emit } = fakeStream();
    const base = fakeBase([1]);
    let t = 0;
    const changed: string[] = [];
    const sc = createStreamedConnection({} as Connection, s, base, { resubscribeDebounceMs: 0, now: () => t, onChange: (k) => changed.push(k) });
    expect((await sc.connection.getMultipleAccountsInfo([K1]))[0]!.data[0]).toBe(1);
    await tick();
    expect(s.starts).toEqual([[K1.toBase58()]]);
    const callsAfterSubscribe = base.calls(); // includes the gap-closing re-read
    emit(10, 7);
    expect(changed).toEqual([K1.toBase58()]);
    expect((await sc.connection.getAccountInfo(K1))!.data[0]).toBe(7);
    expect(base.calls()).toBe(callsAfterSubscribe); // served from the stream, no RPC
    emit(9, 3); // older slot: dropped
    expect((await sc.connection.getAccountInfo(K1))!.data[0]).toBe(7);
  });

  it("no active stream source -> base path every time (same as the old poll)", async () => {
    const { s } = fakeStream(false);
    const base = fakeBase([1, 2, 3, 4]);
    const sc = createStreamedConnection({} as Connection, s, base, { resubscribeDebounceMs: 0 });
    await sc.connection.getAccountInfo(K1);
    await tick();
    const before = base.calls();
    await sc.connection.getAccountInfo(K1);
    expect(base.calls()).toBe(before + 1);
  });

  it("bounded staleness: an entry older than maxAgeMs is re-read through the base path", async () => {
    const { s } = fakeStream();
    const base = fakeBase([1, 1, 5]);
    let t = 0;
    const sc = createStreamedConnection({} as Connection, s, base, { resubscribeDebounceMs: 0, maxAgeMs: 1000, now: () => t });
    await sc.connection.getAccountInfo(K1);
    await tick();
    t = 2000;
    expect((await sc.connection.getAccountInfo(K1))!.data[0]).toBe(5);
  });

  it("other Connection methods pass through", async () => {
    const { s } = fakeStream();
    const conn = { getSlot: async () => 42 } as unknown as Connection;
    expect(await createStreamedConnection(conn, s, fakeBase([1])).connection.getSlot()).toBe(42);
  });
});

describe("createSendOnChange", () => {
  it("sends changes, suppresses repeats, and re-sends a keep-alive after keepAliveMs", () => {
    let t = 0;
    const g = createSendOnChange(5000, () => t);
    expect(g.shouldSend("A", 1n)).toBe(true);
    expect(g.shouldSend("A", 1n)).toBe(false);
    expect(g.shouldSend("A", 2n)).toBe(true);
    t = 5001;
    expect(g.shouldSend("A", 2n)).toBe(true);
    expect(g.stats()).toEqual({ sent: 3, suppressed: 1 });
  });
});

describe("createStreamedConnection review fixes (#4029)", () => {
  it("N2: a base read with an older context slot does not overwrite newer stream data", async () => {
    const { s, emit } = fakeStream();
    let baseSlot = 100;
    let baseByte = 1;
    const base = {
      getMultipleAccountsInfo: async (pks: PublicKey[]) => pks.map(() => info(baseByte)),
      getMultipleAccountsInfoAndContext: async (pks: PublicKey[]) => ({ context: { slot: baseSlot }, value: pks.map(() => info(baseByte)) }),
    };
    const sc = createStreamedConnection({} as Connection, s, base, { maxAgeMs: 0, resubscribeDebounceMs: 1 });
    await sc.connection.getMultipleAccountsInfo([K1]);
    await tick(); await tick();
    emit(105, 7); // stream: slot 105
    baseSlot = 103; baseByte = 2; // base lags: confirmed state from slot 103
    const r = await sc.connection.getMultipleAccountsInfo([K1]); // maxAgeMs 0 -> base re-read
    expect(r[0]!.data[0]).toBe(7);
    await sc.stop();
  });

  it("N3: resubscribes are serialised; the final subscription has every wanted key", async () => {
    let push: unknown = null;
    let inflight = 0;
    let maxInflight = 0;
    const starts: string[][] = [];
    const s: AccountStreamLike = {
      async start(keys) {
        inflight++; maxInflight = Math.max(maxInflight, inflight);
        await new Promise((r) => setTimeout(r, 30));
        inflight--;
        starts.push([...keys]);
        return () => undefined;
      },
      activeSource: () => ({ id: "ws", kind: "ws" }),
    };
    void push;
    const base = { getMultipleAccountsInfo: async (pks: PublicKey[]) => pks.map(() => info(1)) };
    const sc = createStreamedConnection({} as Connection, s, base, { resubscribeDebounceMs: 1 });
    const K2 = new PublicKey("Ebs3mXAzTWGnqoDMFYXsHfvqxGKJBfGYGGhTfLhFRLLB");
    await sc.connection.getMultipleAccountsInfo([K1]);
    await new Promise((r) => setTimeout(r, 10)); // first resubscribe in flight
    await sc.connection.getMultipleAccountsInfo([K2]);
    await new Promise((r) => setTimeout(r, 120));
    expect(maxInflight).toBe(1);
    expect(starts[starts.length - 1]!.sort()).toEqual([K1.toBase58(), K2.toBase58()].sort());
    await sc.stop();
  });
});
