// @vitest-environment node
import { beforeEach, describe, expect, it, vi, afterEach } from "vitest";
import bs58 from "bs58";
import { __forgetListsForTest } from "@/lib/complete-lists";
import { appUpstreams, UpstreamPool } from "@/lib/rpc-upstreams";

const PROGRAM = "4Az46WvF3DG3pDQjrGQtZcrxMPyrhdUd4BcJGjmwSjKa", OWNER = Buffer.alloc(32, 7), key = (i: number) => bs58.encode(Buffer.alloc(32, i + 1));
const data = (i: number, owner = OWNER) => Buffer.concat([Buffer.alloc(8, i), owner, Buffer.alloc(8)]);
const chain = new Map<string, { data: Buffer; owner: string }>();
const PAID = "https://paid.example/?api-key=k", FREE = "https://api.devnet.solana.com";
const ups = appUpstreams("devnet", () => "", { APP_DEVNET_RPC_URLS: PAID } as unknown as NodeJS.ProcessEnv);
const body = (extra: object = {}) => ({ jsonrpc: "2.0", id: 9, method: "getProgramAccounts", params: [PROGRAM, { encoding: "base64", commitment: "confirmed", filters: [{ dataSize: 48 }, { memcmp: { offset: 8, bytes: bs58.encode(OWNER) } }], ...extra }] });
const row = (k: string, cut?: { offset: number; length: number }) => ({ pubkey: k, account: { owner: chain.get(k)!.owner, lamports: 1, data: [(cut ? chain.get(k)!.data.subarray(cut.offset, cut.offset + cut.length) : chain.get(k)!.data).toString("base64"), "base64"] } });
const LOST = [2, 5, 6, 9].map(key);
let paidLoses: boolean, freeMode: "ok" | "429", readsFail: boolean, calls: string[];
const pool = () => new UpstreamPool({ warn: () => {}, fetchImpl: (async (url: string, init: { body: string }) => {
  const q = JSON.parse(init.body), json = (r: unknown) => new Response(JSON.stringify({ jsonrpc: "2.0", id: q.id, result: r }), { status: 200 }); calls.push(`${url === FREE ? "free" : "paid"} ${q.method}`);
  if (url === FREE && freeMode === "429") return new Response("{}", { status: 429 });
  if (q.method === "getMultipleAccounts") return readsFail ? new Response("{}", { status: 503 }) : json({ context: { slot: 1 }, value: q.params[0].map((k: string) => (chain.has(k) ? row(k).account : null)) });
  return json([...chain.keys()].filter((k) => url === FREE || !paidLoses || !LOST.includes(k)).map((k) => row(k, q.params[1].dataSlice)));
}) as unknown as typeof fetch });
const names = (r: unknown) => (r as { result: { pubkey: string }[] }).result.map((x) => x.pubkey).sort();

beforeEach(() => { __forgetListsForTest(); vi.stubEnv("LEAN_COMPLETE_LISTS", "1"); chain.clear(); for (let i = 0; i < 12; i++) chain.set(key(i), { data: data(i), owner: PROGRAM }); paidLoses = true; freeMode = "ok"; readsFail = false; calls = []; });
afterEach(() => vi.unstubAllEnvs());

describe("a list with 4 accounts cut out", () => {
  it("without the switch the 4 are lost (the fault)", async () => { vi.stubEnv("LEAN_COMPLETE_LISTS", ""); expect(names(await pool().post(ups, body(), "devnet"))).toHaveLength(8); });
  it("the free node fills them in", async () => { expect(names(await pool().post(ups, body(), "devnet"))).toEqual([...chain.keys()].sort()); });
  it("the free node refuses: what was seen before fills them in", async () => { const p = pool(); paidLoses = false; await p.post(ups, body(), "devnet"); paidLoses = true; freeMode = "429"; expect(names(await p.post(ups, body(), "devnet"))).toHaveLength(12); });
  it("a filled in account has its bytes of now, cut as asked", async () => {
    const r = (await pool().post(ups, body({ dataSlice: { offset: 0, length: 4 } }), "devnet")) as { result: { pubkey: string; account: { data: string[] } }[] };
    expect(r.result.find((x) => x.pubkey === LOST[0])!.account.data[0]).toBe(Buffer.alloc(4, 2).toString("base64"));
  });
  it("an account that is really closed, or changed hands, goes", async () => {
    const p = pool(); paidLoses = false; await p.post(ups, body(), "devnet"); paidLoses = true; freeMode = "429";
    chain.delete(LOST[0]!); chain.set(LOST[1]!, { data: data(5, Buffer.alloc(32, 9)), owner: PROGRAM });
    const n = names(await p.post(ups, body(), "devnet")); expect(n).toHaveLength(10); expect(n).not.toContain(LOST[0]); expect(n).not.toContain(LOST[1]);
  });
  it("the missing ones cannot be read: no answer with holes", async () => { readsFail = true; freeMode = "ok"; await expect(new UpstreamPool({ warn: () => {}, fetchImpl: (async (u: string, i: { body: string }) => (u === FREE && calls.filter((c) => c === "free getProgramAccounts").length > 0 ? new Response("{}", { status: 429 }) : (pool() as unknown as { fetchImpl: typeof fetch }).fetchImpl(u, i as RequestInit))) as unknown as typeof fetch }).post(ups, body(), "devnet")).rejects.toThrow(); });
  it("other reads and sends are asked once, as before", async () => { await pool().post(ups, { jsonrpc: "2.0", id: 1, method: "getMultipleAccounts", params: [[key(1)], {}] }, "devnet"); expect(calls).toEqual(["paid getMultipleAccounts"]); });
});
