// @vitest-environment node
/**
 * One invariant for every limit: whatever a server was told, at most `globalPerHour` starts land in a clock hour, so at most twice that many feeds without a market are awake.
 * In worlds where the two reads of a server agree, the pushers also never have more than `maxFeeds` feeds to push. In rough worlds a server's tickets and feeds come from different
 * nodes, and pushers that come back push only some of their feeds at first: there only the first limit holds, which is the one the pushers are sized for.
 * Random worlds: three servers on one chain, bursts of creations and wakes, restarts, answers that leave out a part of the log, nodes that are a step behind, pushers that stop.
 */
import { describe, expect, it, vi } from "vitest";
import { RULES } from "@/lib/feeds/rules";
import { MEMO_PROGRAM } from "@/lib/feeds/user-policy";
import { Chain, HOUR, NOW, World } from "./world";

type Registrar = typeof import("@/lib/feeds/registrar");
interface Instance { reg: Registrar; log: typeof import("@/lib/feeds/feed-log"); reset: () => void }
const instance = async (): Promise<Instance> => {
  vi.resetModules();
  const [log, collect, reg] = [await import("@/lib/feeds/feed-log"), await import("@/lib/feeds/collect"), await import("@/lib/feeds/registrar")];
  return { reg, log, reset: () => { reg.resetRegistrar(); log.resetFeedLog(); collect.resetCollectCache(); } };
};
/** mulberry32 */
const random = (seed: number) => () => { seed = (seed + 0x6d2b79f5) | 0; let x = Math.imul(seed ^ (seed >>> 15), 1 | seed); x = (x + Math.imul(x ^ (x >>> 7), 61 | x)) ^ x; return ((x ^ (x >>> 14)) >>> 0) / 4294967296; };
const MIN = 60_000, SLOT_MS = 400;

async function run(seed: number, servers: Instance[], rough = false): Promise<{ starts: number; refused: number; most: number }> {
  const r = random(seed), pick = (n: number) => Math.floor(r() * n), w = new World(), c = new Chain();
  let t = NOW + pick(HOUR), slot = 1_000_000, stalled = 0;
  c.now = () => t;
  const cfg = { ...RULES.devnet, perIpPerHour: 1_000, globalPerHour: 4 + pick(5), wakesPerHour: 1 + pick(8), maxFeeds: 3 + pick(6) };
  /** what the pushers do: a started feed is pushed for an hour, then sleeps (nobody has a market on it here) */
  const until = new Map<string, number>();
  const perHour = new Map<number, number>();
  const send: Chain["send"] = async (conn, tx, signers) => {
    const signature = await c.send(conn, tx, signers); // throws when a ticket is taken
    const memo = JSON.parse(tx.instructions.find((ix) => ix.programId.toBase58() === MEMO_PROGRAM)!.data.toString("utf8")) as { f: string };
    until.set(memo.f, t + HOUR); perHour.set(Math.floor(t / HOUR), (perHour.get(Math.floor(t / HOUR)) ?? 0) + 1);
    return signature;
  };
  // an RPC node of its own for every server: it may be up to 23 s behind and may leave out a part of the log
  let behind = new Map(c.accounts);
  const nodes = servers.map(() => ({ lag: false, lagFeeds: false, cut: false }));
  const conns = nodes.map((n) => {
    const at = <A extends unknown[], R>(f: (...a: A) => R, feeds = false) => (...a: A): R => { const now = c.accounts; if (feeds ? n.lagFeeds : n.lag) c.accounts = behind as typeof now; try { return f(...a); } finally { c.accounts = now; } };
    return Object.assign(Object.create(c.conn), {
      getAccountInfo: at(c.conn.getAccountInfo), getMultipleAccountsInfo: at(c.conn.getMultipleAccountsInfo), getProgramAccounts: at(c.conn.getProgramAccounts, true), getSlot: async () => slot,
      getSignaturesForAddress: async (...a: Parameters<typeof c.conn.getSignaturesForAddress>) => { const all = await c.conn.getSignaturesForAddress(...a); return n.cut ? all.slice(0, pick(all.length + 1)) : all; },
    }) as typeof c.conn;
  });
  servers.forEach((s) => s.reset());
  const mints = Array.from({ length: 14 }, () => { const m = w.add().mint; c.fund(m); return m; }), out = { starts: 0, refused: 0, most: 0 };
  for (let step = 0; step < 30; step++) {
    nodes.forEach((n) => { n.lag = r() < 0.25; n.cut = r() < 0.25; n.lagFeeds = rough ? r() < 0.5 : n.lag; });
    if (r() < 0.15) servers[pick(3)]!.reset();
    const asked = Array.from({ length: 1 + pick(8) }, () => { const i = pick(3); return servers[i]!.reg.registerFeed({ conn: conns[i]!, admin: c.admin, ids: { program: c.program, set: c.set }, send, fetch: w.fetch, cfg, now: () => t }, mints[pick(mints.length)]!, `ip${pick(50)}`); });
    for (const x of await Promise.all(asked)) if (x.status === "created" || x.status === "woken") out.starts++; else if (x.status !== "ready") out.refused++;
    const awake = [...until.values()].filter((end) => end > t).length;
    out.most = Math.max(out.most, awake / cfg.maxFeeds);
    if (!rough) expect(awake, `feeds to push, seed ${seed} step ${step}`).toBeLessThanOrEqual(cfg.maxFeeds);
    expect(awake, `feeds without a market awake, seed ${seed} step ${step}`).toBeLessThanOrEqual(2 * cfg.globalPerHour);
    expect(Math.max(0, ...perHour.values()), `starts in an hour, seed ${seed} step ${step}`).toBeLessThanOrEqual(cfg.globalPerHour);
    // time goes on: seconds, or minutes; the pushers post on every feed they have, unless they are down (for less than an hour)
    const dt = r() < 0.5 ? 3_000 + pick(20_000) : pick(25) * MIN;
    const copy = () => new Map([...c.accounts].map(([k, a]) => [k, { ...a, data: Buffer.from(a.data) }]));
    if (dt < MIN) behind = copy(); // a node is seconds behind, not minutes
    t += dt; slot += Math.floor(dt / SLOT_MS);
    if (stalled > 0) stalled -= dt; else if (r() < 0.12) stalled = pick(40) * MIN;
    if (stalled <= 0) for (const [f, end] of until) { if (rough && r() < 0.4) continue; const last = Math.min(t, end); c.accounts.get(f)!.data.writeBigUInt64LE(BigInt(slot - Math.floor((t - last) / SLOT_MS)), 24); }
    if (dt >= MIN) behind = copy();
  }
  // whatever happened: each start cost the admin a ticket (and a wake its two marks), never a feed's rent
  expect(c.spent, `lamports the admin gave away, seed ${seed}`).toBeLessThanOrEqual(3 * 129 * 6_960 * c.sent.length);
  return out;
}

describe("the limits hold in random worlds", () => {
  it("40 worlds, 3 servers", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const servers = [await instance(), await instance(), await instance()];
    const all = { starts: 0, refused: 0, full: 0 };
    const from = Number(process.env.SEED ?? 1), worlds = Number(process.env.WORLDS ?? 40);
    for (let seed = from; seed < from + worlds; seed++) { const o = await run(seed, servers); all.starts += o.starts; all.refused += o.refused; if (o.most >= 1) all.full++; }
    // the worlds do reach the limits, and the servers do not simply refuse
    expect(all.starts).toBeGreaterThan(worlds * 7);
    expect(all.refused).toBeGreaterThan(worlds * 7);
    expect(all.full).toBeGreaterThan(worlds / 2);
    vi.restoreAllMocks();
  }, 120_000);
  it("15 rough worlds: the tickets alone hold", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const servers = [await instance(), await instance(), await instance()], from = Number(process.env.SEED ?? 1), worlds = Number(process.env.WORLDS ?? 15);
    let over = 0, starts = 0;
    for (let seed = from; seed < from + worlds; seed++) { const o = await run(seed, servers, true); starts += o.starts; if (o.most > 1) over++; }
    expect(starts).toBeGreaterThan(worlds * 7);
    expect(over).toBeGreaterThan(0); // the capacity count alone would not have held here
    vi.restoreAllMocks();
  }, 120_000);
});
