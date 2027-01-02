// @vitest-environment node
/** every file holds ALL the reads it stands for, also on a server that built one a moment before (the scans are shared in memory for a minute, rent sizes for as long as the server lives) */
import { expect, it, vi } from "vitest";
import { Connection, PublicKey } from "@solana/web3.js";

const made = vi.hoisted(() => ({ conn: null as object | null }));
const PROG = new PublicKey("11111111111111111111111111111111");
vi.mock("@/lib/engine/loader", () => ({ createEngineAdapter: async () => ({ info: async () => {}, getVault: async () => null }) }));
vi.mock("@/lib/engine/addons/loader", () => ({ createAddonsContext: async (conn: Connection) => ({ ctx: { conn, dep: { launcher: {} } } }) }));
vi.mock("@/lib/engine/addons/views/read", async () => {
  const { rentFor } = await vi.importActual<typeof import("@/lib/engine/rent")>("@/lib/engine/rent");
  const { sharedRead, readsOf } = await vi.importActual<typeof import("@/lib/engine/poll")>("@/lib/engine/poll");
  return { listIncomplete: () => false, readMarketItems: async (ctx: { conn: Connection }) => { await rentFor(ctx.conn, 272); made.conn = ctx.conn; await sharedRead(`${readsOf(ctx.conn)}own`, 3_600_000, async () => 1); return sharedRead("gpa:test", 60_000, () => ctx.conn.getProgramAccounts(PROG)); } };
});
vi.mock("@/lib/engine/addons/token-launch", () => ({ tokenLaunchEnv: (ctx: { conn: Connection }) => ctx.conn.getAccountInfo(PROG) }));
import { buildSnapshot } from "@/lib/engine/snapshot-build";
import { mergeAccountReads, retryRefusedReads } from "@/lib/engine/snapshot-fetch";

it("the second file built within a minute holds the program scans and the rent sizes too", async () => {
  const rpc = (async (_u: unknown, i?: RequestInit) => { const q = JSON.parse(String(i?.body)) as { id: string; method: string }; return new Response(JSON.stringify({ jsonrpc: "2.0", id: q.id, result: q.method === "getMinimumBalanceForRentExemption" ? 2_032_000 : [] }), { headers: { "content-type": "application/json" } }); }) as typeof fetch;
  const build = () => buildSnapshot({ connect: (wrap) => new Connection("http://rpc.test", { fetch: wrap(rpc) as never }), manifest: {} });
  for (const snap of [await build(), await build()]) for (const m of ["getProgramAccounts:", "getMinimumBalanceForRentExemption:"]) expect(Object.keys(snap.entries).some((k) => k.startsWith(m)), m).toBe(true);
});

it("what a file read for itself is let go when the file is built, also when it fails: a server that builds one every 3 s must not keep them all (aw13, note 4)", async () => {
  const { readsOf, sharedRead } = await import("@/lib/engine/poll"), kept = async () => { let asked = false; await sharedRead(`${readsOf(made.conn!)}own`, 3_600_000, async () => { asked = true; return 1; }); return !asked; };
  const rpc = (async (_u: unknown, i?: RequestInit) => { const q = JSON.parse(String(i?.body)) as { id: string; method: string }; return new Response(JSON.stringify({ jsonrpc: "2.0", id: q.id, result: [] }), { headers: { "content-type": "application/json" } }); }) as unknown as typeof fetch;
  await buildSnapshot({ connect: (wrap) => new Connection("http://rpc.test", { fetch: wrap(rpc) as never }), manifest: {} }); expect(await kept()).toBe(false);
  const no = (async (_u: unknown, i?: RequestInit) => (String(i?.body).includes("getProgramAccounts") ? new Response("{}", { status: 500 }) : rpc(_u as never, i))) as unknown as typeof fetch;
  await buildSnapshot({ deadline: 0, connect: (wrap) => new Connection("http://rpc.test", { fetch: wrap(no) as never, disableRetryOnRateLimit: true }), manifest: {} }).catch(() => null); expect(await kept()).toBe(false);
});

it("a read the RPC refuses for a moment is asked again: the file is built with one call more, not started over", async () => {
  const build = async (refuse: number) => {
    const asked: string[] = [];
    const rpc = (async (_u: unknown, i?: RequestInit) => {
      const q = JSON.parse(String(i?.body)) as { id: string; method: string };
      asked.push(q.method);
      if (asked.length <= refuse) return new Response("{}", { status: 429 });
      return new Response(JSON.stringify({ jsonrpc: "2.0", id: q.id, result: [] }), { headers: { "content-type": "application/json" } });
    }) as unknown as typeof fetch;
    const snap = await buildSnapshot({ connect: (wrap) => new Connection("http://rpc.test", { fetch: wrap(rpc) as never, disableRetryOnRateLimit: true }), manifest: {} });
    return { asked, partial: snap.partial, keys: Object.keys(snap.entries).map((k) => k.split(":")[0]) };
  };
  const calm = await build(0), busy = await build(1);
  expect(busy.keys).toEqual(calm.keys);
  expect([calm.partial, busy.partial]).toEqual([undefined, undefined]); // asked again and answered: nothing is missing
  expect(busy.asked).toEqual([calm.asked[0], ...calm.asked]);
});

it("reads made side by side each wait on their own, never past the deadline, and only a 429 is asked again", async () => {
  vi.useFakeTimers();
  try {
    let status = 429, n = 0;
    const f = retryRefusedReads((async () => { n++; return new Response("", { status }); }) as unknown as typeof fetch, Date.now() + 1_000);
    const t0 = Date.now();
    const all = Promise.all(Array.from({ length: 40 }, () => f("http://rpc.test"))).then((rs) => ({ codes: new Set(rs.map((r) => r.status)), ms: Date.now() - t0 }));
    await vi.advanceTimersByTimeAsync(10_000);
    expect(await all).toEqual({ codes: new Set([429]), ms: 400 }); // the second wait (1.2 s) would end after the deadline
    expect(n).toBe(80);
    status = 500; n = 0;
    expect((await f("http://rpc.test")).status).toBe(500);
    expect(n).toBe(1);
  } finally { vi.useRealTimers(); }
});

const key = (i: number) => new PublicKey(new Uint8Array(32).fill(i + 1)).toBase58();
/** an RPC that knows every account but #3, and what it was asked */
const chain = (asked: { method: string; params: unknown[] }[], answer?: () => Response) => (async (_u: unknown, i?: RequestInit) => {
  const q = JSON.parse(String(i?.body)) as { id: string; method: string; params: unknown[] };
  asked.push(q);
  if (answer) return answer();
  const one = (k: string) => (k === key(3) ? null : { data: [Buffer.from(k).toString("base64"), "base64"], executable: false, lamports: 1, owner: PROG.toBase58(), rentEpoch: 0, space: 1 });
  const value = q.method === "getMultipleAccounts" ? (q.params[0] as string[]).map(one) : one(q.params[0] as string);
  return new Response(JSON.stringify({ jsonrpc: "2.0", id: q.id, result: { context: { slot: 7 }, value } }), { headers: { "content-type": "application/json" } });
}) as unknown as typeof fetch;

it("40 single account reads become one call, and each gets exactly the answer it would have had", async () => {
  const merged: { method: string; params: unknown[] }[] = [], alone: { method: string; params: unknown[] }[] = [];
  const read = (f: typeof fetch) => { const c = new Connection("http://rpc.test", { fetch: f as never, commitment: "confirmed" }); return Promise.all(Array.from({ length: 40 }, (_, i) => c.getAccountInfoAndContext(new PublicKey(key(i % 39)), "confirmed"))); };
  expect(await read(mergeAccountReads(chain(merged)))).toEqual(await read(chain(alone)));
  expect(alone).toHaveLength(40);
  expect(merged.map((q) => [q.method, (q.params[0] as string[]).length])).toEqual([["getMultipleAccounts", 39]]); // one account was asked twice
  expect(merged[0]!.params[1]).toEqual(alone[0]!.params[1]);
});

it("reads with other settings are not mixed, more than 100 go out in parts, and a refusal reaches every reader", async () => {
  const asked: { method: string; params: unknown[] }[] = [];
  const f = mergeAccountReads(chain(asked));
  const ask = (g: typeof fetch, i: number, config: object) => g("http://rpc.test", { method: "POST", body: JSON.stringify({ jsonrpc: "2.0", id: i, method: "getAccountInfo", params: [key(i), config] }) });
  await Promise.all([...Array.from({ length: 150 }, (_, i) => ask(f, i, { encoding: "base64" })), ask(f, 1, { encoding: "base64", dataSlice: { offset: 0, length: 0 } })]);
  expect(asked.map((q) => [q.method, q.method === "getMultipleAccounts" ? (q.params[0] as string[]).length : 1])).toEqual(expect.arrayContaining([["getMultipleAccounts", 100], ["getMultipleAccounts", 50], ["getAccountInfo", 1]]));
  expect(asked).toHaveLength(3);
  const busy = mergeAccountReads(chain([], () => new Response("{}", { status: 429 })));
  expect((await Promise.all([ask(busy, 0, {}), ask(busy, 1, {})])).map((r) => r.status)).toEqual([429, 429]);
});

it("a file that lost one of the page's own reads says so; without the market list there is no file", async () => {
  const build = (refused: string) => buildSnapshot({ page: "create", deadline: 0, manifest: {}, connect: (wrap) => new Connection("http://rpc.test", { disableRetryOnRateLimit: true, fetch: wrap((async (_u: unknown, i?: RequestInit) => {
    const q = JSON.parse(String(i?.body)) as { id: string; method: string };
    if (q.method === refused) return new Response("{}", { status: 429 });
    return new Response(JSON.stringify({ jsonrpc: "2.0", id: q.id, result: q.method === "getAccountInfo" ? { context: { slot: 1 }, value: null } : [] }), { headers: { "content-type": "application/json" } });
  }) as unknown as typeof fetch) as never }) });
  expect((await build("none")).partial).toBeUndefined();
  expect((await build("getAccountInfo")).partial).toBe(true);
  await expect(build("getProgramAccounts")).rejects.toThrow();
});

it("what a file made a moment ago holds is not asked again, and the new file is as old as its oldest read", async () => {
  const asked: string[] = [];
  const rpc = (async (_u: unknown, i?: RequestInit) => { const q = JSON.parse(String(i?.body)) as { id: string; method: string }; asked.push(q.method); return new Response(JSON.stringify({ jsonrpc: "2.0", id: q.id, result: q.method === "getAccountInfo" ? { context: { slot: 1 }, value: null } : [] }), { headers: { "content-type": "application/json" } }); }) as unknown as typeof fetch;
  const connect = (wrap: (f: typeof fetch) => typeof fetch) => new Connection("http://rpc.test", { fetch: wrap(rpc) as never });
  const base = await buildSnapshot({ connect, manifest: {}, now: () => 1_000 });
  asked.length = 0;
  const more = await buildSnapshot({ connect, manifest: {}, page: "create", base, now: () => 5_000 });
  expect(asked).toEqual(["getAccountInfo"]);
  expect(Object.keys(more.entries)).toEqual(expect.arrayContaining(Object.keys(base.entries)));
  expect([more.at, more.partial]).toEqual([1_000, undefined]);
});
it("a read that throws (no answer at all) counts as lost too", async () => {
  const rpc = (async (_u: unknown, i?: RequestInit) => { const q = JSON.parse(String(i?.body)) as { id: string; method: string }; if (q.method === "getAccountInfo") throw new Error("socket closed"); return new Response(JSON.stringify({ jsonrpc: "2.0", id: q.id, result: [] }), { headers: { "content-type": "application/json" } }); }) as unknown as typeof fetch;
  expect((await buildSnapshot({ page: "create", manifest: {}, connect: (wrap) => new Connection("http://rpc.test", { fetch: wrap(rpc) as never }) })).partial).toBe(true);
});

it("a build starts the last file's reads together: one wait instead of one after the other, the same calls, and answers of now", async () => {
  let n = 0;
  const rpc = (asked: { m: string; at: number }[], bad?: string) => (async (_u: unknown, i?: RequestInit) => {
    const q = JSON.parse(String(i?.body)) as { id: string; method: string };
    asked.push({ m: q.method, at: Date.now() });
    await new Promise((r) => setTimeout(r, 100));
    if (q.method === bad && asked.filter((x) => x.m === bad).length === 1) return new Response("{}", { status: 500 });
    return new Response(JSON.stringify({ jsonrpc: "2.0", id: q.id, result: q.method === "getMinimumBalanceForRentExemption" ? ++n : [] }), { headers: { "content-type": "application/json" } });
  }) as unknown as typeof fetch;
  const build = async (ahead: string[], bad?: string) => { const asked: { m: string; at: number }[] = []; const t0 = Date.now(), snap = await buildSnapshot({ connect: (wrap) => new Connection("http://rpc.test", { fetch: wrap(rpc(asked, bad)) as never }), manifest: {}, ahead }); return { asked, snap, ms: Date.now() - t0 }; };
  const slow = await build([]), keys = Object.keys(slow.snap.entries), quick = await build(keys);
  expect(slow.asked.length).toBeGreaterThan(1);
  expect(slow.ms).toBeGreaterThanOrEqual(100 * slow.asked.length - 20);
  expect(quick.ms).toBeLessThan(190);
  expect(quick.asked.map((x) => x.m).sort()).toEqual(slow.asked.map((x) => x.m).sort());
  expect(Object.keys(quick.snap.entries).sort()).toEqual([...keys].sort());
  const rent = keys.find((k) => k.startsWith("getMinimum"))!;
  expect(quick.snap.entries[rent]).not.toEqual(slow.snap.entries[rent]); // read again, not copied
  // a read that fails ahead is made in its turn, and nothing is missing
  const hurt = await build([...keys, "getSlot:[]", "sendTransaction:[]"], "getProgramAccounts");
  expect(hurt.snap.partial).toBeUndefined();
  expect(Object.keys(hurt.snap.entries).sort()).toEqual([...keys].sort());
  expect(hurt.asked.some((x) => x.m === "sendTransaction")).toBe(false);
});
