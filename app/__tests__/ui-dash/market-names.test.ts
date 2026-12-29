/** The names of markets off the list, when more than one relay speaks for a market. */
import { describe, expect, it, vi } from "vitest";
import { Keypair, PublicKey } from "@solana/web3.js";

const h = vi.hoisted(() => ({ relays: [] as unknown[], records: [] as unknown[], byKey: new Map<string, unknown>(), down: false, unread: [] as string[] }));
const key = () => Keypair.generate().publicKey, prog = key(), launcher = key(), feedA = key(), feedB = key();
// an account's data is here the parsed thing itself
vi.mock("@percolator/lean", async (o) => { const m = await o<{ companions: Record<string, object> }>(); return { ...m, companions: { ...m.companions, feedRelay: { ...m.companions.feedRelay, parseRelayCfg: (b: Buffer) => h.byKey.get(b.toString()) }, launcher: { ...m.companions.launcher, parseMarketRecord: (b: Buffer) => h.byKey.get(b.toString()) } } }; });
vi.mock("@/lib/engine/scan", async (o) => ({ ...(await o<object>()), scanAccounts: async () => h.relays }));
vi.mock("@/lib/engine/poll", async (o) => ({ ...(await o<object>()), sharedRead: (_k: string, _t: number, f: () => unknown) => f() }));
vi.mock("@/lib/engine/addons/launcher/reads", async (o) => ({ ...(await o<object>()), launcherRecordRows: async () => h.records }));
vi.mock("@/lib/feeds/client", async (o) => ({ ...(await o<object>()), feedsFor: async () => { if (h.down) throw new Error("busy"); return { unread: h.unread, feeds: [{ feed: feedA.toBase58(), mint: "A", displaySymbol: "RAY", unitExp: 0, flags: [] }, { feed: feedB.toBase58(), mint: "B", displaySymbol: "WIF", unitExp: 0, flags: [] }] }; } }));

import { companions } from "@percolator/lean";
import { namesOf } from "@/lib/engine/addons/views/market-names";

const put = (id: string, x: unknown) => { h.byKey.set(id, x); return Buffer.from(id); };
const relay = (id: string, market: PublicKey, feed: PublicKey) => ({ pubkey: key(), account: { data: put(id, { market, sourceAccount: feed, sourceFeedId: Buffer.alloc(32) }) } });

describe("names of markets off the list", () => {
  it("one relay, or two that agree, give the name; two that disagree give none, unless the launch record says which is the market's own", async () => {
    const one = key(), same = key(), split = key(), own = key(), cfg = key(), data = relay("own", own, feedB).account.data;
    h.relays = [relay("1", one, feedA), relay("2", same, feedA), relay("3", same, feedA), relay("4", split, feedA), relay("5", split, feedB), relay("6", split, feedA), relay("7", own, feedA), relay("8", own, feedB)];
    h.records = [{ account: { data: put("rec", { market: own, adapterCfg: cfg }) } }];
    const ctx = { conn: { rpcEndpoint: "x", getMultipleAccountsInfo: async () => [{ owner: prog, data }] }, dep: { feedRelay: prog, launcher: { program: launcher } } } as never;
    const n = await namesOf(ctx, [one, same, split, own].map((k) => k.toBase58()));
    expect([n.get(one.toBase58())?.name, n.get(same.toBase58())?.name, n.get(split.toBase58())?.name, n.get(own.toBase58())?.name]).toEqual(["RAY", "RAY", undefined, "WIF"]);
  });
  it("what could not be read is no answer: the list of tokens, or how a token counts", async () => {
    const m = key(), un = key(), feedC = key(); let busy = false; h.records = []; h.relays = [relay("9", m, feedA)];
    const ctx = { conn: { rpcEndpoint: "x", getMultipleAccountsInfo: async () => { if (busy) throw new Error("busy"); return [null]; } }, dep: { feedRelay: prog } } as never;
    h.down = true; await expect(namesOf(ctx, [m.toBase58()])).rejects.toThrow("busy"); h.down = false; expect((await namesOf(ctx, [m.toBase58()])).get(m.toBase58())?.name).toBe("RAY");
    h.relays = [{ pubkey: key(), account: { data: put("10", { market: un, sourceAccount: feedC, sourceType: companions.feedRelay.USER_MARKET.relay.sourceType }) } }]; expect((await namesOf(ctx, [un.toBase58()])).size).toBe(0); busy = true; await expect(namesOf(ctx, [un.toBase58()])).rejects.toThrow("busy");
  });
  it("while the list cannot speak of the market's own feed, two others that contradict each other are no word; whose feed is the market's own, the launch record says", async () => {
    const m = key(), late = key(), off = key(), cfg = key(), SRC = companions.feedRelay.USER_MARKET.relay.sourceType, k = m.toBase58(), r = (id: string, feed: PublicKey) => ({ pubkey: key(), account: { data: put(id, { market: m, sourceAccount: feed, sourceType: SRC }) } }), own = (feed: PublicKey) => { h.records = [{ account: { data: put("rec2", { market: m, adapterCfg: cfg }) } }]; return put("own2", { market: m, sourceAccount: feed, sourceType: SRC }); };
    const says = async (relays: unknown[], record?: Buffer) => { h.relays = relays; if (!record) h.records = []; const unsure = new Set<string>(), split = new Set<string>(), ctx = { conn: { rpcEndpoint: "x", getMultipleAccountsInfo: async (a: PublicKey[]) => a.map((x) => (record && x.equals(cfg) ? { owner: prog, data: record } : null)) }, dep: { feedRelay: prog, launcher: { program: launcher } } } as never; const n = await namesOf(ctx, [k], unsure, split); return n.get(k)?.name ?? (unsure.has(k) ? "coming" : split.has(k) ? "contradiction" : "nobody"); };
    h.unread = [late.toBase58()]; try {
      const others = [r("a", feedA), r("b", feedB)], mine = r("c", late), else_ = r("d", off); for (const l of [[...others, mine], [mine, ...others], [others[0], mine, others[1]], [else_, ...others, mine], [mine, else_, ...others]]) expect(await says(l)).toBe("coming");
      expect(await says([...others, else_])).toBe("contradiction"); // control: every feed was read
      expect(await says([...others, mine], own(off))).toBe("contradiction"); expect(await says([...others, else_], own(late))).toBe("coming"); expect(await says([mine, else_], own(off))).toBe("nobody"); // the launch record says whose feed counts
    } finally { h.unread = []; h.records = []; }
  });
  it("how a market without a name counts is read from the feed that its launch record names, not from another one's", async () => {
    const m = key(), mine = key(), other = key(), cfg = key(), SRC = companions.feedRelay.USER_MARKET.relay.sourceType, k = m.toBase58(), unit = (u: number) => { const b = Buffer.alloc(576); b.write("PFR2", 0); b.write("PFDA", 32); b.writeInt8(u, 38); return { data: b }; };
    h.relays = [{ pubkey: key(), account: { data: put("e", { market: m, sourceAccount: other, sourceType: SRC }) } }]; h.records = [{ account: { data: put("rec3", { market: m, adapterCfg: cfg }) } }]; const data = put("own3", { market: m, sourceAccount: mine, sourceType: SRC });
    const ctx = { conn: { rpcEndpoint: "x", getMultipleAccountsInfo: async (a: PublicKey[]) => a.map((x) => (x.equals(cfg) ? { owner: prog, data } : x.equals(mine) ? unit(-9) : unit(-12))) }, dep: { feedRelay: prog, launcher: { program: launcher } } } as never;
    try { expect((await namesOf(ctx, [k])).get(k)).toEqual({ name: "Older market", mint: null, unitExp: -9 }); } finally { h.records = []; }
  });
});
