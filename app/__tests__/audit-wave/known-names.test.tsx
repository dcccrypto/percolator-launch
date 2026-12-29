// @vitest-environment happy-dom
/**
 * The rule of lib/engine/addons/views/known-names.ts, held to drawn sequences of answers: full ones, short ones, none, late ones, in any order, on the page and in the file. The page is the real
 * useNamed with the real hook, reader and client of the list; only the server's and the chain's answers are drawn. Beside it stands a plain model: it is told what each answer said, and
 * works out what may stand on the page. (The rule by itself, in any order: known-book.test.ts.)  SEQS=60 SEED=1 npx vitest run __tests__/audit-wave/known-names.test.tsx
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render, renderHook } from "@testing-library/react";
import { Keypair } from "@solana/web3.js";
import { SWRConfig, useSWRConfig } from "swr";

const h = vi.hoisted(() => ({ relays: [] as unknown[], byKey: new Map<string, unknown>(), app: null as any }));
vi.mock("@percolator/lean", async (o) => { const m = await o<{ companions: Record<string, object> }>(); return { ...m, companions: { ...m.companions, feedRelay: { ...m.companions.feedRelay, parseRelayCfg: (b: Buffer) => h.byKey.get(b.toString()) } } }; });
vi.mock("@/lib/engine/scan", async (o) => ({ ...(await o<object>()), scanAccounts: async () => h.relays }));
vi.mock("@/lib/engine/poll", async (o) => ({ ...(await o<object>()), sharedRead: (_k: string, _t: number, f: () => unknown) => f() }));
vi.mock("@/components/lean/app/LeanAppProvider", () => ({ useLeanApp: () => h.app }));
import { companions } from "@percolator/lean";
import { readNamed, useNamed, type Named } from "@/components/lean/app/pages/portfolio/names";
import * as loader from "@/lib/engine/addons/loader";
import { useAddons } from "@/hooks/lean/addons/useAddons";
import type { MarketItem } from "@/lib/engine/addons/views/read";
import { LEAN_SLOW_POLL_MS } from "@/lib/engine/poll";
import { resetFeedCache } from "@/lib/feeds/client";

const SEQS = Number(process.env.SEQS ?? 60), SEED = Number(process.env.SEED ?? 1), key = () => Keypair.generate().publicKey, prog = key(), REAL = Date.now;
const rng = (seed: number) => { let a = (seed * 0x9e3779b1) >>> 0; const f = () => { a = (a + 0x6d2b79f5) >>> 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t ^= t + Math.imul(t ^ (t >>> 7), 61 | t); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; return { int: (n: number) => Math.floor(f() * n), chance: (p: number) => f() < p, pick: <T,>(l: readonly T[]): T => l[Math.floor(f() * l.length)]! }; };
/** a feed's own account: how it counts */
const account = () => { const b = Buffer.alloc(576); b.write("PFR2", 0); b.write("PFDA", 32); b.writeInt8(-9, 38); return { data: b }; };

interface M { at: string; feed: string; name: string; /** on the list of markets */ listed: boolean; /** the name that list gives it now */ own: string | null }
/** what may stand there: undefined = still coming, null = nobody knows it, "" = no name, but how it counts */
type Know = string | null | undefined;
/** `names`: feeds the list has. `out`: markets that are nowhere in what the chain gives. `split`: markets with a second relay that follows another token, one that every list has. `anew`: feeds that this list calls something else */
interface Answer { kind: "full" | "unread" | "fails" | "chain fails"; names: string[]; unread: string[]; out: string[]; split: string[]; anew: string[] }
const NONE: Answer = { kind: "fails", names: [], unread: [], out: [], split: [], anew: [] }, OTHER = "ELSE", called = (m: M, a: Pick<Answer, "anew">) => (a.anew.includes(m.feed) ? `${m.name}X` : m.name);

let clock = 0;
beforeEach(() => { clock = 0; vi.spyOn(Date, "now").mockImplementation(() => REAL() + clock); resetFeedCache(); window.localStorage.clear(); h.byKey.clear(); });
afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

const world = (n: number, R: ReturnType<typeof rng>) => {
  const all: M[] = Array.from({ length: n }, (_, i) => ({ at: key().toBase58(), feed: key().toBase58(), name: `TOK${i}`, listed: R.chance(0.5), own: null })), other = key().toBase58(), mints = new Map([...all.map((m) => m.feed), other].map((f) => [f, key().toBase58()]));
  let broken = false; const ctx = () => ({ conn: { rpcEndpoint: "x", getMultipleAccountsInfo: async (a: unknown[]) => { if (broken) throw new Error("busy"); return a.map(account); } }, dep: { feedRelay: prog } });
  const relay = (id: string, m: M, feed: string) => { h.byKey.set(id, { market: { toBase58: () => m.at }, sourceAccount: { toBase58: () => feed }, sourceType: companions.feedRelay.USER_MARKET.relay.sourceType }); return { m, row: { pubkey: key(), account: { data: Buffer.from(id) } } }; };
  const rows = all.map((m, i) => relay(`a${i}`, m, m.feed)), second = all.map((m, i) => relay(`b${i}`, m, other));
  const chain = (a: Answer) => { broken = a.kind === "chain fails"; h.relays = [...rows.filter((r) => !a.out.includes(r.m.at)), ...second.filter((r) => a.split.includes(r.m.at))].map((r) => r.row); };
  const reply = (a: Answer, how: number): Response => { if (a.kind === "fails") { if (how === 0) throw new TypeError("Failed to fetch"); return how === 1 ? new Response("<html>") : new Response("{}", { status: how === 2 ? 503 : 429 }); }
    const feed = (at: string, name: string) => ({ feed: at, mint: mints.get(at), displaySymbol: name, unitExp: -6, flags: [] }); return new Response(JSON.stringify({ program: prog.toBase58(), set: "s", unread: a.unread, feeds: [feed(other, OTHER), ...all.filter((m) => a.names.includes(m.feed)).map((m) => feed(m.feed, called(m, a)))] })); };
  const items = () => all.filter((m) => m.listed).map((m) => ({ address: { toBase58: () => m.at }, asset: m.own, official: false, label: m.own ?? `Market ${m.at.slice(0, 4)}`, ...(m.own ? { mint: mints.get(m.feed), unitExp: -6 } : {}) })) as unknown as MarketItem[];
  /** the token whose picture belongs to what stands there */ const mintOf = (m: M, name: string) => mints.get(name === OTHER ? other : m.feed);
  return { all, ctx, chain, reply, items, mintOf };
};
/**
 * The model keeps everything that was ever said of a market, and works out from all of it what may stand there: what the list of markets says now; else what was said last, by the time of the
 * question, by an answer that had read the market; else what the browser's old copy of the token list knew when it was last needed; else nobody knows it, once an answer was there that had it nowhere; else it is coming
 */
const model = () => {
  const said = new Map<string, { by: "read" | "copy" | "nowhere"; v: string; asked: number }[]>(); let copy: Answer | null = null;
  const note = (m: M, by: "read" | "copy" | "nowhere", v: string, asked: number) => said.set(m.at, [...(said.get(m.at) ?? []), { by, v, asked }]);
  return {
    of(m: M): Know {
      const l = said.get(m.at) ?? [], read = l.filter((x) => x.by === "read").sort((a, b) => b.asked - a.asked)[0]; if (m.own) return m.own;
      const old = l.filter((x) => x.by === "copy").sort((a, b) => b.asked - a.asked)[0], v = (read ?? old)?.v; return v === undefined ? (l.length ? null : undefined) : v === "nobody" ? null : v;
    },
    /** the list of markets had this name until now */
    lost: (m: M, own: string, asked: number) => note(m, "read", own, asked + 0.5),
    /** the page is loaded anew: only the browser's copy is left */ reload: () => said.clear(),
    hear(a: Answer, asked: number, of: readonly M[]) {
      const failed = a.kind === "fails"; if (!failed) copy = a; const list = copy; if (!list) return;
      if (a.kind === "chain fails" && of.some((m) => !a.out.includes(m.at) && !list.names.includes(m.feed) && !a.split.includes(m.at))) return; // how one of them counts could not be read: there is no answer at all
      for (const m of of) {
        const there = !a.out.includes(m.at), named = there && list.names.includes(m.feed), by = failed ? "copy" as const : "read" as const;
        if (a.split.includes(m.at)) note(m, by, named ? "nobody" : OTHER, asked); /* two relays: they contradict each other only when the list knows both */ else if (named) note(m, by, called(m, list), asked);
        else if (failed || (there && a.unread.includes(m.feed))) continue; // nothing is said about this one
        else if (there) note(m, "read", "", asked); else note(m, "nowhere", "", asked);
      }
    },
  };
};
const word = (m: M, v: Know): string => (v ? `${v} 1` : v === undefined ? "Loading… …" : `${m.listed ? "Unnamed market" : "Older market"} ${v === "" ? "0.001" : "–"}`);
const stands = (m: M, named: Named): string => { const n = named(m.at); return `${n.name} ${n.per !== null ? (n.per === 1n ? "1" : "0.001") : n.pending ? "…" : "–"}`; };
const draw = (R: ReturnType<typeof rng>, all: readonly M[]): Answer => {
  const kind = R.pick(["full", "full", "unread", "unread", "fails", "fails", "chain fails"] as const), some = (p: number) => all.filter(() => R.chance(p)), names = some(0.6).map((m) => m.feed), rest = all.map((m) => m.feed).filter((f) => !names.includes(f)), out = R.chance(0.25) ? some(0.5).map((m) => m.at) : [];
  return { kind, names, unread: kind === "unread" ? rest.filter(() => R.chance(0.8)) : [], out, split: all.filter((m) => !out.includes(m.at) && R.chance(0.12)).map((m) => m.at), anew: some(0.2).map((m) => m.feed) };
};

describe("what is known stays known", () => {
  it(`${SEQS} drawn sequences: the page and the file say what the answers so far allow, and nothing else`, async () => {
    const met = new Map<string, number>(), meet = (k: string) => met.set(k, (met.get(k) ?? 0) + 1), rest = (ms: number) => new Promise((y) => setTimeout(y, ms)), dead = async () => { throw new TypeError("Failed to fetch"); };
    for (let s = 0; s < SEQS; s++) {
      const R = rng(SEED * 1_000 + s), w = world(1 + R.int(3), R), truth = model(), log: string[] = [], twin = R.chance(0.3); let ctx: unknown = w.ctx(), items = w.items(), markets = w.all.map((m) => m.at), named!: Named, again!: () => Promise<unknown>, asked = 0;
      resetFeedCache(); window.localStorage.clear(); h.app = { addons: { ctx, loaded: true } };
      const Page = () => { named = useNamed(ctx as never, items, markets); const { mutate } = useSWRConfig(); again = () => mutate(() => true); return null; }, Twin = () => { useNamed(ctx as never, items, [w.all[0]!.at]); return null; }; // another part of the page, with a shorter list
      const cache = new Map(), ui = () => <SWRConfig value={{ provider: () => cache, dedupingInterval: 0, shouldRetryOnError: false }}>{twin ? <Twin /> : null}<Page /></SWRConfig>;
      /** those that the page has to ask for: the list gives them no name. Without one there is no question */
      const open = () => w.all.filter((m) => !m.own), keys = () => [...open().map((m) => m.at), ...markets.slice(w.all.length)].join(), 
        /** the other part's own question, asked a moment before: about fewer markets, so it can have an answer where the longer one has none */ short = () => (twin ? open().filter((m) => m.listed || m === w.all[0]) : []),
        hear = (a: Answer, n: number, of = open(), too = short()) => { if (too.length) truth.hear(a, n - 0.25, too); if (of.length || markets.length > w.all.length) truth.hear(a, n, of); };
      const answers = (a: Answer, how: number) => { w.chain(a); vi.stubGlobal("fetch", async () => w.reply(a, how)); };
      const names = (l: string[], by: "feed" | "at") => l.map((x) => w.all.find((m) => m[by] === x)!.name).join() || "-", tell = (a: Answer) => `${a.kind} | names ${names(a.names, "feed")} | unread ${names(a.unread, "feed")} | nowhere ${names(a.out, "at")} | two relays ${names(a.split, "at")} | called anew ${names(a.anew, "feed")}`;
      const look = (what: string) => { log.push(what); for (const m of w.all) { const want = word(m, truth.of(m)); expect(stands(m, named), `seed ${SEED} sequence ${s}${twin ? " (two parts)" : ""}, ${m.name}${m.listed ? " (listed)" : ""} after:\n${log.join("\n")}`).toBe(want); if (/^(TOK|ELSE)/.test(want)) expect(named(m.at).mint).toBe(w.mintOf(m, want.split(" ")[0]!)); meet(want.replace(/(TOK\dX?|ELSE)( \(4k3D\))?/, "a name")); } };
      answers(NONE, 0); let r = render(ui()); await act(() => rest(2)); look("nothing yet");
      for (let i = 0; i < 9; i++) {
        const step = R.pick(["ask", "ask", "ask", "late", "list", "away", "moved", "new page", "reload", "file"] as const); clock += 11_000;
        if (step === "away") { // the way to the chain is lost for a while, and made anew
          const was = ctx; ctx = null; h.app = { addons: { ctx: null, loaded: R.chance(0.5), retrying: true } }; r.rerender(ui()); look("no way to the chain"); ctx = R.chance(0.5) ? was : w.ctx(); h.app = { addons: { ctx, loaded: true } }; answers(NONE, 0); await act(async () => { r.rerender(ui()); await rest(2); }); hear(NONE, ++asked); look("the way is there again, the list is not"); continue;
        }
        if (step === "list") { // the list of markets gives a name, another one, or loses it; whoever has none then is asked for
          const a = draw(R, w.all), before = keys(); answers(a, R.int(4)); for (const m of w.all.filter((x) => x.listed)) { const own = R.pick([null, null, m.name, `${m.name} (4k3D)`]); if (m.own && !own) truth.lost(m, m.own, asked); m.own = own; } items = w.items(); await act(async () => { r.rerender(ui()); await rest(3); }); const told = `the list of markets: ${w.all.map((m) => `${m.name} ${m.own ?? "without a name"}`).join()}`;
          if (keys() !== before && keys()) { hear(a, ++asked); look(`${told}. Then ${tell(a)}`); } else look(told); continue;
        }
        if (step === "late") { // two questions out at once, the first one answered last. Each has its own answer of the list and of the chain
          const first = draw(R, w.all), second = draw(R, w.all), how = R.int(4), of = open(), too = short(), any = !!keys(); w.chain(second); let go!: () => void; const gate = new Promise<void>((y) => { go = y; });
          vi.stubGlobal("fetch", async () => { await gate; return w.reply(first, how); }); let one!: Promise<unknown>; act(() => { one = again(); }); const n = ++asked; await act(() => rest(1)); clock += 11_000;
          vi.stubGlobal("fetch", async () => w.reply(second, how)); markets = [...markets, key().toBase58()]; await act(async () => { r.rerender(ui()); await rest(3); }); hear(second, ++asked, open(), []); look(`asked twice, the second answers: ${tell(second)}`);
          w.chain(first); await act(async () => { go(); await one; await rest(1); }); if (any) hear(first, n, of, too); r.rerender(ui()); look(`then the first: ${tell(first)}`); continue;
        }
        const a = draw(R, w.all), how = R.int(4);
        if (step === "moved") { // the way to the chain is made anew while a question is out
          w.chain(a); let go!: () => void; const gate = new Promise<void>((y) => { go = y; }); vi.stubGlobal("fetch", async () => { await gate; return w.reply(a, how); }); let one!: Promise<unknown>; act(() => { one = again(); }); const n = ++asked; await act(() => rest(1));
          ctx = w.ctx(); h.app = { addons: { ctx, loaded: true } }; r.rerender(ui()); look("the way is made anew, a question is out"); await act(async () => { go(); await one; await rest(1); }); hear(a, n); look(`its answer: ${tell(a)}`); continue;
        }
        answers(a, how);
        if (step === "file") { const f = await readNamed(ctx as never, items, w.all.map((m) => m.at)).catch(() => null); if (open().length) truth.hear(a, ++asked, open()); const can = open().every((m) => truth.of(m) !== undefined); expect(!!f, `a file, seed ${SEED} sequence ${s}, after:\n${[...log, tell(a)].join("\n")}`).toBe(can); if (f) for (const m of w.all) expect(stands(m, f)).toBe(word(m, truth.of(m))); meet(can ? "a file" : "no file"); r.rerender(ui()); look(`a file: ${tell(a)}`); continue; }
        if (step === "reload") { // nothing is left but what the browser keeps
          r.unmount(); resetFeedCache(); cache.clear(); ctx = w.ctx(); h.app = { addons: { ctx, loaded: true } }; truth.reload(); await act(async () => { r = render(ui()); await rest(4); }); hear(a, ++asked); look(`loaded anew: ${tell(a)}`); continue;
        }
        if (step === "new page") { r.unmount(); await act(async () => { r = render(ui()); await rest(4); }); hear(a, ++asked); look(`another page: ${tell(a)}`); continue; }
        await act(async () => { await again(); }); hear(a, ++asked); look(tell(a));
      }
      r.unmount();
    }
    process.stderr.write(`what stood there: ${[...met].sort().map(([k, n]) => `${k}: ${n}`).join("; ")}\n`);
    for (const k of ["a name 1", "Loading… …", "Older market 0.001", "Unnamed market 0.001", "Older market –", "Unnamed market –", "a file", "no file"]) if (SEQS >= 60) expect(met.get(k) ?? 0, k).toBeGreaterThan(0);
  }, 120_000);
});

describe("a load that is still being tried is no answer", () => {
  it("the way to the chain: given up on in words and still tried says so, a refusal and an answer do not", async () => {
    const say = vi.spyOn(loader, "createAddonsContext"); let how: () => Promise<never> = async () => { throw new loader.AddonsNotLoadedError("not yet"); }; say.mockImplementation(() => how());
    const adapter = {} as never, conn = {} as never, r = renderHook(() => useAddons(adapter, conn, undefined, 5, 0)), wait = () => act(async () => { await new Promise((y) => setTimeout(y, 25)); });
    await wait(); expect(r.result.current).toMatchObject({ ctx: null, loaded: true, retrying: true, error: expect.stringContaining("still loading") });
    how = async () => ({ ctx: { a: 1 }, caps: {} }) as never; await wait(); expect(r.result.current).toMatchObject({ ctx: { a: 1 }, loaded: true, error: null }); expect(r.result.current.retrying).toBeFalsy();
    how = async () => { throw new Error("this money has 9 decimals"); }; const refusing = {} as never, no = renderHook(() => useAddons(refusing, conn, undefined, 5, 0)); await wait(); expect(no.result.current.loaded).toBe(true); expect(no.result.current.retrying).toBeFalsy();
  });
  it.each([["still tried, after 20 s", { ctx: null, loaded: true, retrying: true }, "Loading…", "Loading…"], ["not asked yet", { ctx: null, loaded: false }, "Loading…", "Loading…"], ["control: refused for good", { ctx: null, loaded: true }, "Unnamed market", "Older market"]])("%s", (_, addons, listed, other) => {
    const a = key(), b = key().toBase58(); h.app = { addons }; const items = [{ address: a, asset: null, official: false, label: "Market 7xKq…1a" }] as unknown as MarketItem[]; let named!: Named; const X = () => { named = useNamed(null, items, [a.toBase58(), b]); return null; }; render(<X />); expect([named(a.toBase58()).name, named(b).name]).toEqual([listed, other]);
  });
  it("a short answer is asked for again by the page itself, a name is not", async () => {
    const w = world(1, rng(1)), one = w.all[0]!, short: Answer = { kind: "unread", names: [], unread: [one.feed], out: [], split: [], anew: [] }; w.chain(short);
    vi.useFakeTimers(); try { let n = 0, a: Answer = short; vi.stubGlobal("fetch", async () => { n++; return w.reply(a, 0); }); const ctx = w.ctx() as never; h.app = { addons: { ctx, loaded: true } }; let named!: Named; const X = () => { named = useNamed(ctx, [], [one.at]); return null; };
      const on = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); }); render(<SWRConfig value={{ provider: () => new Map() }}><X /></SWRConfig>); await on(50); expect(named(one.at).name).toBe("Loading…"); const first = n; await on(LEAN_SLOW_POLL_MS + 100); expect(n).toBeGreaterThan(first); expect(named(one.at).name).toBe("Loading…");
      a = { kind: "full", names: [one.feed], unread: [], out: [], split: [], anew: [] }; await on(LEAN_SLOW_POLL_MS + 100); expect(named(one.at).name).toBe(one.name); const last = n; await on(3 * LEAN_SLOW_POLL_MS); expect(n).toBe(last);
    } finally { vi.useRealTimers(); }
  });
  it("after an hour without the list of tokens it is still asked for about once a minute, and the name is there a minute after the list is", async () => {
    const w = world(1, rng(1)), one = w.all[0]!, full: Answer = { ...NONE, kind: "full", names: [one.feed] }; w.chain(full); vi.useFakeTimers(); try { let last = Date.now(), most = 0, down = true, times = 0; vi.stubGlobal("fetch", async () => { times++; most = Math.max(most, Date.now() - last); last = Date.now(); return w.reply(down ? NONE : full, 2); });
      const ctx = w.ctx() as never; h.app = { addons: { ctx, loaded: true } }; let named!: Named; const X = () => { named = useNamed(ctx, [], [one.at]); return null; }, on = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); }); vi.mocked(Date.now).mockRestore?.(); last = Date.now(); render(<SWRConfig value={{ provider: () => new Map() }}><X /></SWRConfig>);
      for (let i = 0; i < 60; i++) await on(60_000); expect(named(one.at).name).toBe("Loading…"); expect(times).toBeGreaterThan(55); expect(most).toBeLessThanOrEqual(LEAN_SLOW_POLL_MS + 1_000); down = false; await on(LEAN_SLOW_POLL_MS + 1_000); expect(named(one.at).name).toBe(one.name);
    } finally { vi.useRealTimers(); }
  });
  it("what the list of markets called it last counts, also when an answer that was asked for before that comes later", async () => {
    const w = world(1, rng(1)), one = w.all[0]!; Object.assign(one, { listed: true }); const ctx = w.ctx() as never; h.app = { addons: { ctx, loaded: true } }; let named!: Named, items = w.items(); const X = () => { named = useNamed(ctx, items, [one.at]); return null; }, ui = () => <SWRConfig value={{ provider: () => cache, dedupingInterval: 0, shouldRetryOnError: false }}><X /></SWRConfig>, cache = new Map(), calls = (own: string | null) => { one.own = own; items = w.items(); };
    const full: Answer = { ...NONE, kind: "full", names: [one.feed] }; w.chain(full); let go!: () => void; const gate = new Promise<void>((y) => { go = y; }); vi.stubGlobal("fetch", async () => { await gate; return w.reply(full, 0); }); const r = render(ui()); await act(async () => { await Promise.resolve(); });
    calls("TOK0"); r.rerender(ui()); expect(named(one.at).name).toBe("TOK0"); calls("TOK0 (4k3D)"); r.rerender(ui()); clock += 11_000; vi.stubGlobal("fetch", async () => w.reply(NONE, 2)); calls(null); await act(async () => { r.rerender(ui()); await new Promise((y) => setTimeout(y, 3)); }); expect(named(one.at).name).toBe("TOK0 (4k3D)");
    await act(async () => { go(); await new Promise((y) => setTimeout(y, 3)); }); r.rerender(ui()); expect(named(one.at).name).toBe("TOK0 (4k3D)");
  });
  it("a name that the list of markets itself gave stays, when the list comes back without it", async () => {
    const a = key(), at = a.toBase58(), item = (asset: string | null) => [{ address: a, asset, official: false, unitExp: -6, mint: "M", label: asset ?? "Market 7xKq…1a" }] as unknown as MarketItem[]; h.relays = []; vi.stubGlobal("fetch", async () => new Response("{}", { status: 503 })); const ctx = { conn: { rpcEndpoint: "x", getMultipleAccountsInfo: async () => [] }, dep: { feedRelay: prog } } as never; h.app = { addons: { ctx, loaded: true } };
    let named!: Named; const X = ({ items }: { items: MarketItem[] }) => { named = useNamed(ctx, items, [at]); return null; }, r = render(<X items={item("RAY")} />); expect(named(at).name).toBe("RAY"); r.rerender(<X items={item(null)} />); expect(named(at)).toMatchObject({ name: "RAY", per: 1n }); await act(async () => { await new Promise((y) => setTimeout(y, 20)); }); expect(named(at).name).toBe("RAY");
    // how it counts is known too: a list that has the name and not the unit does not take that away
    const how = (unitExp: number | null) => item("WIF").map((x) => ({ ...x, unitExp })) as unknown as MarketItem[]; r.rerender(<X items={how(-9)} />); expect(named(at)).toMatchObject({ name: "WIF", per: 1_000n }); r.rerender(<X items={how(null)} />); const bare = item(null).map((x) => ({ ...x, unitExp: null })) as unknown as MarketItem[]; r.rerender(<X items={bare} />); expect(named(at)).toMatchObject({ name: "WIF", per: 1_000n });
  });
});
