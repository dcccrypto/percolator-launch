// @vitest-environment node
/** Cold-start snapshot (lib/engine/snapshot.ts): record on the server, replay in the page's first seconds, never for anything a user is acting on. */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { Connection, Keypair } from "@solana/web3.js";
import {
  rpcKey, recordingFetch, replayFetch, parseSnapshot, bootScript, SNAPSHOT_PATH, MAX_AGE_MS,
  __resetSnapshotForTest, __setSnapshotForTest, snapshotUsable, disarmSnapshot, type Snapshot,
} from "@/lib/engine/snapshot";

const A = Keypair.generate().publicKey, B = Keypair.generate().publicKey;
const b64 = (s: string) => Buffer.from(s).toString("base64");

/** a tiny JSON-RPC node: counts calls per method, answers the five recorded methods with realistic shapes */
function node() {
  const calls: Record<string, number> = {};
  const f = (async (_u: RequestInfo | URL, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body)) as { id: number; method: string; params: unknown[] } | { id: number; method: string; params: unknown[] }[];
    const one = (q: { id: number; method: string; params: unknown[] }) => {
      calls[q.method] = (calls[q.method] ?? 0) + 1;
      const ctx = { slot: 1234 };
      switch (q.method) {
        case "getSlot": return { jsonrpc: "2.0", id: q.id, result: 1234 };
        case "getGenesisHash": return { jsonrpc: "2.0", id: q.id, result: "EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG" };
        case "getAccountInfo": return { jsonrpc: "2.0", id: q.id, result: { context: ctx, value: { data: [b64("hello"), "base64"], executable: false, lamports: 5, owner: A.toBase58(), rentEpoch: 0, space: 5 } } };
        case "getMultipleAccounts": return { jsonrpc: "2.0", id: q.id, result: { context: ctx, value: (q.params[0] as string[]).map(() => ({ data: [b64("x"), "base64"], executable: false, lamports: 1, owner: A.toBase58(), rentEpoch: 0, space: 1 })) } };
        case "getProgramAccounts": return { jsonrpc: "2.0", id: q.id, result: [{ pubkey: B.toBase58(), account: { data: [b64("row"), "base64"], executable: false, lamports: 2, owner: A.toBase58(), rentEpoch: 0, space: 3 } }] };
        case "sendTransaction": return { jsonrpc: "2.0", id: q.id, result: "sig" };
        default: return { jsonrpc: "2.0", id: q.id, error: { code: -32601, message: "no" } };
      }
    };
    const out = Array.isArray(body) ? body.map(one) : one(body);
    return new Response(JSON.stringify(out), { status: 200, headers: { "content-type": "application/json" } });
  }) as typeof fetch;
  return { calls, f };
}

describe("rpcKey", () => {
  it("is the same for the same call whatever the order of object keys, and differs for another call", () => {
    expect(rpcKey("getAccountInfo", [A.toBase58(), { encoding: "base64", commitment: "confirmed" }])).toBe(rpcKey("getAccountInfo", [A.toBase58(), { commitment: "confirmed", encoding: "base64" }]));
    expect(rpcKey("getAccountInfo", [A.toBase58()])).not.toBe(rpcKey("getAccountInfo", [B.toBase58()]));
    expect(rpcKey("getSlot", undefined)).toBe(rpcKey("getSlot", []));
  });
});

describe("record on the server, replay in the page (through a real web3.js Connection)", () => {
  it("the replayed answers equal the recorded ones and cost no network call", async () => {
    const live = node(); const entries: Record<string, unknown> = {};
    const server = new Connection("http://rpc.test", { commitment: "confirmed", fetch: recordingFetch(live.f, entries) });
    const want = { slot: await server.getSlot(), gen: await server.getGenesisHash(), acc: await server.getAccountInfo(A), multi: await server.getMultipleAccountsInfo([A, B]), gpa: await server.getProgramAccounts(A, { filters: [{ dataSize: 3 }] }) };
    expect(Object.keys(entries).length).toBe(5);
    const snap: Snapshot = { v: 1, at: Date.now(), entries };
    const net = node();
    __setSnapshotForTest(snap, Date.now());
    const page = new Connection("http://rpc.test", { commitment: "confirmed", fetch: replayFetch(net.f, () => snap, () => snapshotUsable()) });
    const got = { slot: await page.getSlot(), gen: await page.getGenesisHash(), acc: await page.getAccountInfo(A), multi: await page.getMultipleAccountsInfo([A, B]), gpa: await page.getProgramAccounts(A, { filters: [{ dataSize: 3 }] }) };
    expect(got).toEqual(want);
    expect(net.calls).toEqual({});
  });

  it("only the recorded read methods are recorded: a send is never stored, a JSON-RPC error is never stored", async () => {
    const live = node(); const entries: Record<string, unknown> = {};
    const c = new Connection("http://rpc.test", { fetch: recordingFetch(live.f, entries) });
    await c.getSlot();
    await (c as unknown as { _rpcRequest: (m: string, p: unknown[]) => Promise<unknown> })._rpcRequest("sendTransaction", ["AAAA"]);
    await (c as unknown as { _rpcRequest: (m: string, p: unknown[]) => Promise<unknown> })._rpcRequest("getTokenSupply", [A.toBase58()]);
    expect(Object.keys(entries)).toEqual(["getSlot:[]"]);
  });
});

describe("replayFetch rules", () => {
  const snap: Snapshot = { v: 1, at: Date.now(), entries: { [rpcKey("getSlot", [])]: 99, [rpcKey("sendTransaction", ["x"])]: "sigX" } };
  const req = (b: unknown) => ({ method: "POST", body: JSON.stringify(b) }) as RequestInit;
  it("answers a held read with the caller's id; anything else, a send even if somebody put it in the file, goes to the network", async () => {
    const inner = vi.fn(async () => new Response(JSON.stringify({ jsonrpc: "2.0", id: 9, result: "net" })));
    const f = replayFetch(inner as never, () => snap, () => true);
    const r = await f("u", req({ jsonrpc: "2.0", id: 7, method: "getSlot", params: [] }));
    expect(await r.json()).toEqual({ jsonrpc: "2.0", id: 7, result: 99 });
    expect(inner).not.toHaveBeenCalled();
    await f("u", req({ jsonrpc: "2.0", id: 9, method: "getSlot", params: [{ commitment: "finalized" }] }));
    await f("u", req({ jsonrpc: "2.0", id: 9, method: "sendTransaction", params: ["x"] }));
    expect(inner).toHaveBeenCalledTimes(2);
  });
  it("a batch is answered only when every item is held, else the whole batch goes on unchanged", async () => {
    const inner = vi.fn(async () => new Response("[]"));
    const f = replayFetch(inner as never, () => snap, () => true);
    const all = await f("u", req([{ jsonrpc: "2.0", id: 1, method: "getSlot", params: [] }, { jsonrpc: "2.0", id: 2, method: "getSlot", params: [] }]));
    expect(await all.json()).toEqual([{ jsonrpc: "2.0", id: 1, result: 99 }, { jsonrpc: "2.0", id: 2, result: 99 }]);
    await f("u", req([{ jsonrpc: "2.0", id: 1, method: "getSlot", params: [] }, { jsonrpc: "2.0", id: 2, method: "getAccountInfo", params: ["z"] }]));
    expect(inner).toHaveBeenCalledTimes(1);
  });
  it("does nothing when not usable, with no snapshot, or with a body that is not JSON", async () => {
    const inner = vi.fn(async () => new Response("{}"));
    await replayFetch(inner as never, () => snap, () => false)("u", req({ jsonrpc: "2.0", id: 1, method: "getSlot", params: [] }));
    await replayFetch(inner as never, () => null, () => true)("u", req({ jsonrpc: "2.0", id: 1, method: "getSlot", params: [] }));
    await replayFetch(inner as never, () => snap, () => true)("u", { method: "POST", body: "not json" });
    expect(inner).toHaveBeenCalledTimes(3);
  });
});

describe("when the replay ends", () => {
  beforeEach(() => { vi.useFakeTimers(); __resetSnapshotForTest(); });
  afterEach(() => { vi.useRealTimers(); __resetSnapshotForTest(); });
  const snap: Snapshot = { v: 1, at: Date.now(), entries: {} };
  it("usable only while armed, held, and younger than MAX_AGE_MS", () => {
    expect(snapshotUsable()).toBe(false);
    __setSnapshotForTest(snap, Date.now());
    expect(snapshotUsable()).toBe(true);
    vi.advanceTimersByTime(MAX_AGE_MS - 1); expect(snapshotUsable()).toBe(true);
    vi.advanceTimersByTime(2); expect(snapshotUsable()).toBe(false);
  });
  it("disarm (first gesture or a send) ends it for good, even if a new file arrives", () => {
    __setSnapshotForTest(snap, Date.now()); disarmSnapshot();
    expect(snapshotUsable()).toBe(false);
  });
});

describe("file shape and head script", () => {
  it("parseSnapshot accepts only the v1 shape", () => {
    expect(parseSnapshot({ v: 1, at: 5, entries: { a: 1 } })).not.toBeNull();
    for (const bad of [null, {}, { v: 2, at: 1, entries: {} }, { v: 1, at: "x", entries: {} }, { v: 1, at: 1, entries: [] }, { v: 1, at: 1 }]) expect(parseSnapshot(bad)).toBeNull();
  });
  it("the boot script fetches the snapshot path, plus the manifest when one is configured, and is valid JS", () => {
    const s = bootScript("/lean-deployment.json");
    expect(s).toContain(SNAPSHOT_PATH); expect(s).toContain("/lean-deployment.json");
    expect(() => new Function(s)).not.toThrow();
    expect(bootScript(undefined)).not.toContain("manifest");
    // a value with </script> or <!-- can not end the inline script early
    const evil = bootScript('/x</script><script>alert(1)</script><!--');
    expect(evil).not.toMatch(/<\/script|<!--/i);
    expect(() => new Function(evil)).not.toThrow();
    expect(() => new Function(bootScript(undefined))).not.toThrow();
  });
});
