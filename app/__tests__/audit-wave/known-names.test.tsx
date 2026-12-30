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
import { forgetNames } from "@/lib/engine/addons/views/known-names";
import { asideOf, visibleItems, type MarketItem } from "@/lib/engine/addons/views/read";
import { tokensPer } from "@/lib/engine/per-token";
import { LEAN_SLOW_POLL_MS } from "@/lib/engine/poll";
import { resetFeedCache } from "@/lib/feeds/client";

const SEQS = Number(process.env.SEQS ?? 60), SEED = Number(process.env.SEED ?? 1), key = () => Keypair.generate().publicKey, prog = key(), REAL = Date.now;
const rng = (seed: number) => { let a = (seed * 0x9e3779b1) >>> 0; const f = () => { a = (a + 0x6d2b79f5) >>> 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t ^= t + Math.imul(t ^ (t >>> 7), 61 | t); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; return { int: (n: number) => Math.floor(f() * n), chance: (p: number) => f() < p, pick: <T,>(l: readonly T[]): T => l[Math.floor(f() * l.length)]! }; };
/** a feed's own account: how it counts */
const account = (unit: number) => { const b = Buffer.alloc(576); b.write("PFR2", 0); b.write("PFDA", 32); b.writeInt8(unit, 38); return { data: b }; };

interface M { at: string; feed: string; name: string; /** how its token counts */ unit: number; /** on the list of markets, kept aside by it, or not in it */ place: "list" | "aside" | "none"; /** the name that list gives it now */ own: string | null; /** the unit that list gives it now; null = it does not say */ ownUnit: number | null; /** nobody read a unit, and the list guesses the usual one (-6) */ guess: boolean }
/** what may stand there: undefined = still coming, null = nobody knows it, "" = no name, but how it counts */
type Know = string | null | undefined;
/** `names`: feeds the list has. `three`: those of `split` with two such relays, for two other tokens. `out`: markets that are nowhere in what the chain gives. `split`: markets with a second relay that follows another token, one that every list has. `anew`: feeds that this list calls something else */
interface Answer { kind: "full" | "unread" | "fails" | "chain fails"; names: string[]; unread: string[]; out: string[]; split: string[]; three: string[]; anew: string[] }
const NONE: Answer = { kind: "fails", names: [], unread: [], out: [], split: [], three: [], anew: [] }, OTHER = "ELSE", THIRD = "THIRD", UNIT: Record<string, number> = { [OTHER]: -12, [THIRD]: -6 }, called = (m: M, a: Pick<Answer, "anew">) => (a.anew.includes(m.feed) ? `${m.name}X` : m.name);

let clock = 0;
beforeEach(() => { clock = 0; vi.spyOn(Date, "now").mockImplementation(() => REAL() + clock); resetFeedCache(); forgetNames(); window.localStorage.clear(); h.byKey.clear(); });
afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

/** as read.ts does it: only for a market without a token, whose price relay was not in what the chain gave */ const guesses = (m: M) => m.place !== "none" && m.guess && !m.own && m.ownUnit === null;
const world = (n: number, R: ReturnType<typeof rng>) => {
  const all: M[] = Array.from({ length: n }, (_, i) => ({ at: key().toBase58(), feed: key().toBase58(), name: `TOK${i}`, unit: R.pick([-6, -9]), place: R.pick(["list", "aside", "none"] as const), own: null, ownUnit: null, guess: R.chance(0.3) })), other = key().toBase58(), third = key().toBase58(), mints = new Map([...all.map((m) => m.feed), other, third].map((f) => [f, key().toBase58()]));
  let broken = false; const ctx = () => ({ conn: { rpcEndpoint: "x", getMultipleAccountsInfo: async (a: unknown[]) => { if (broken) throw new Error("busy"); return a.map((k) => account(all.find((m) => m.feed === String(k))?.unit ?? -6)); } }, dep: { feedRelay: prog } });
  const relay = (id: string, m: M, feed: string) => { h.byKey.set(id, { market: { toBase58: () => m.at }, sourceAccount: { toBase58: () => feed, toString: () => feed }, sourceType: companions.feedRelay.USER_MARKET.relay.sourceType }); return { m, row: { pubkey: key(), account: { data: Buffer.from(id) } } }; };
  const rows = all.map((m, i) => relay(`a${i}`, m, m.feed)), second = all.map((m, i) => relay(`b${i}`, m, other)), more = all.map((m, i) => relay(`c${i}`, m, third));
  const chain = (a: Answer) => { broken = a.kind === "chain fails"; h.relays = [...rows.filter((r) => !a.out.includes(r.m.at)), ...second.filter((r) => a.split.includes(r.m.at)), ...more.filter((r) => a.three.includes(r.m.at))].map((r) => ({ r, by: R.int(1_000) })).sort((x, y) => x.by - y.by).map((x) => x.r.row); }; // the chain gives them in any order
  const reply = (a: Answer, how: number): Response => { if (a.kind === "fails") { if (how === 0) throw new TypeError("Failed to fetch"); return how === 1 ? new Response("<html>") : new Response("{}", { status: how === 2 ? 503 : 429 }); }
    const feed = (at: string, name: string, unit: number) => ({ feed: at, mint: mints.get(at), displaySymbol: `${{ [-6]: "", [-9]: "1000", [-12]: "1M" }[unit]}${name}`, unitExp: unit, flags: [] }); return new Response(JSON.stringify({ program: prog.toBase58(), set: "s", unread: a.unread, feeds: [feed(other, OTHER, UNIT[OTHER]!), feed(third, THIRD, UNIT[THIRD]!), ...all.filter((m) => a.names.includes(m.feed)).map((m) => feed(m.feed, called(m, a), m.unit))] })); };
  const when = { read: Date.now() - 1_000 }; /** the time that list was read */
  /** as the page gets it: what is on no list is kept aside by the real visibleItems */
  const items = () => visibleItems(all.filter((m) => m.place !== "none").map((m) => ({ address: { toBase58: () => m.at }, asset: m.own, official: false, unlisted: m.place === "aside", label: m.own ?? `Market ${m.at.slice(0, 4)}`, readAt: when.read, unitExp: m.ownUnit ?? (guesses(m) ? -6 : null), ...(guesses(m) ? { unitGuess: true } : {}), ...(m.own ? { mint: mints.get(m.feed) } : {}) })) as unknown as MarketItem[], null);
  /** the token whose picture belongs to what stands there */ const mintOf = (m: M, name: string) => mints.get(name === OTHER ? other : name === THIRD ? third : m.feed);
  return { all, ctx, chain, reply, items, mintOf, when };
};
/**
 * The model keeps everything that was ever said of a market, and works out from all of it what may stand there: what the list of markets says now; else what was said last, by an answer that had read
 * the market or by the list of markets, by the time of the question and the time that list was read; else what the browser's old copy of the token list knew when it was last needed; else nobody knows it, once an answer was there that had it nowhere; else it is coming
 */
const model = () => {
  const said = new Map<string, { by: "read" | "copy" | "nowhere"; v: string; asked: number; /** and how it counts */ unit: boolean }[]>(), lists = new Map<string, { by: "read"; v: string; asked: number; unit: boolean }>(); let copy: Answer | null = null;
  const note = (m: M, by: "read" | "copy" | "nowhere", v: string, asked: number, unit = v !== "nobody" && by !== "nowhere") => said.set(m.at, [...(said.get(m.at) ?? []), { by, v, asked, unit }]);
  return {
    /** the word that counts */
    last(m: M) { const l = [...(said.get(m.at) ?? []), ...(lists.has(m.at) ? [lists.get(m.at)!] : [])], of = (by: string) => l.filter((x) => x.by === by).sort((a, b) => b.asked - a.asked)[0]; return of("read") ?? of("copy") ?? l[0]; },
    of(m: M): Know { if (m.own) return m.own; const x = this.last(m); return x === undefined ? undefined : x.by === "nowhere" || x.v === "nobody" ? null : x.v; },
    /** this name of the list of markets was drawn: it is a word of the time at which that list was read */
    stood: (m: M, own: string, read: number, unit: boolean) => { if (read >= (lists.get(m.at)?.asked ?? 0)) lists.set(m.at, { by: "read", v: own, asked: read, unit }); },
    /** the page is loaded anew: only the browser's copy is left */ reload: () => { said.clear(); lists.clear(); },
    hear(a: Answer, asked: number, of: readonly M[]) {
      const failed = a.kind === "fails"; if (!failed) copy = a; const list = copy; if (!list) return;
      if (a.kind === "chain fails" && of.some((m) => !a.out.includes(m.at) && !list.names.includes(m.feed) && (!a.split.includes(m.at) || a.three.includes(m.at)))) return; // how one of them counts could not be read: there is no answer at all
      for (const m of of) {
        const there = !a.out.includes(m.at), named = there && list.names.includes(m.feed), by = failed ? "copy" as const : "read" as const;
        const two = named || a.three.includes(m.at);
        if (a.split.includes(m.at) && (!two || named || !(failed || list.unread.includes(m.feed)))) note(m, by, !two ? OTHER : named ? "nobody" : "", asked); /* relays contradict each other only when the list knows two of them, and that is a word only while it can speak of the market's own */ else if (a.split.includes(m.at)) continue; else if (named) note(m, by, called(m, list), asked);
        else if (failed || (there && a.unread.includes(m.feed))) continue; // nothing is said about this one
        else if (there) note(m, "read", "", asked); else note(m, "nowhere", "", asked);
      }
    },
  };
};
const word = (m: M, v: Know): string => v || (v === undefined ? "Loading…" : m.place === "none" ? "Older market" : "Unnamed market");
const figure = (n: ReturnType<Named>): string => (n.per !== null ? `x${n.per}` : n.pending ? "…" : "–");
const draw = (R: ReturnType<typeof rng>, all: readonly M[]): Answer => {
  const kind = R.pick(["full", "full", "unread", "unread", "fails", "fails", "chain fails"] as const), some = (p: number) => all.filter(() => R.chance(p)), names = some(0.6).map((m) => m.feed), rest = all.map((m) => m.feed).filter((f) => !names.includes(f)), out = R.chance(0.25) ? some(0.5).map((m) => m.at) : [];
  const split = all.filter((m) => !out.includes(m.at) && R.chance(0.2)).map((m) => m.at); return { kind, names, unread: kind === "unread" ? rest.filter(() => R.chance(0.8)) : [], out, split, three: split.filter(() => R.chance(0.6)), anew: some(0.2).map((m) => m.feed) };
};

describe("what is known stays known", () => {
  it(`${SEQS} drawn sequences: the page and the file say what the answers so far allow, and nothing else`, async () => {
    const met = new Map<string, number>(), meet = (k: string) => met.set(k, (met.get(k) ?? 0) + 1), rest = (ms: number) => new Promise((y) => setTimeout(y, ms)), dead = async () => { throw new TypeError("Failed to fetch"); };
    for (let s = 0; s < SEQS; s++) {
      const R = rng(SEED * 1_000 + s), w = world(1 + R.int(3), R), truth = model(), log: string[] = [], twin = R.chance(0.3); /** a market that only the other part has: the two never ask the very same question here (then SWR leaves it to the one that asked first; the rows with a clock have that) */ const beside = key().toBase58(); let ctx: unknown = w.ctx(), items = w.items(), markets = w.all.map((m) => m.at), named!: Named, again!: () => Promise<unknown>, asked = 0; const ask = () => (asked = Math.max(asked + 1, Date.now()));
      resetFeedCache(); forgetNames(); window.localStorage.clear(); h.app = { addons: { ctx, loaded: true } };
      const Page = () => { named = useNamed(ctx as never, items, markets); const { mutate } = useSWRConfig(); again = () => mutate(() => true); return <>{w.all.map((m) => named(m.at).name)}</>; }, Twin = () => { const n = useNamed(ctx as never, items, [w.all[0]!.at, beside]); return <>{n(w.all[0]!.at).name}</>; }; // another part of the page, with a shorter list
      const cache = new Map(), ui = () => <SWRConfig value={{ provider: () => cache, dedupingInterval: 0, shouldRetryOnError: false }}>{twin ? <Twin /> : null}<Page /></SWRConfig>;
      /** those that the page has to ask for: the list gives them no name. Without one there is no question */
      const open = () => w.all.filter((m) => !m.own), keys = () => [...open().map((m) => m.at), ...markets.slice(w.all.length)].join(), 
        /** the other part's own question, asked a moment before: about fewer markets, so it can have an answer where the longer one has none */ short = () => (twin ? open().filter((m) => m.place === "list" || m === w.all[0]) : []),
        hear = (a: Answer, n: number, of: M[] | null = open(), too: M[] | null = twin ? short() : null) => { if (too) truth.hear(a, n - 0.25, too); if (of && (of.length || markets.length > w.all.length)) truth.hear(a, n, of); };
      const answers = (a: Answer, how: number) => { w.chain(a); vi.stubGlobal("fetch", async () => w.reply(a, how)); };
      const names = (l: string[], by: "feed" | "at") => l.map((x) => w.all.find((m) => m[by] === x)!.name).join() || "-", tell = (a: Answer) => `${a.kind} | names ${names(a.names, "feed")} | unread ${names(a.unread, "feed")} | nowhere ${names(a.out, "at")} | two relays ${names(a.split, "at")} | three ${names(a.three, "at")} | called anew ${names(a.anew, "feed")}`;
      const change = () => { for (const m of w.all) { if (R.chance(0.3)) m.place = R.pick(["list", "aside", "none"] as const); const there = m.place !== "none"; m.own = there ? R.pick([null, null, m.name, `${m.name} (4k3D)`]) : null; m.ownUnit = there && R.chance(m.own ? 0.7 : 0.4) ? m.unit : null; m.guess = R.chance(0.5); } }, tells = () => w.all.map((m) => `${m.name} ${m.place} ${m.own ?? "without a name"} ${m.ownUnit ?? (guesses(m) ? "guessed" : null)}`).join();
      /** what stood there last, and how it counted */ const stood = new Map<string, ReturnType<Named>>(); /** those of which somebody said how they count, and of which the market itself did while it had no name */ const ever = new Set<string>(), itself = new Set<string>();
      const holds = (from: Named, where: string, /** with an earlier list than the page has: nothing to compare with what stood there */ apart = false) => { for (const m of w.all) {
        const v = truth.of(m), want = word(m, v), n = from(m.at), at = `${where}, seed ${SEED} sequence ${s}${twin ? " (two parts)" : ""}, ${m.name} (${m.place}) after:\n${log.join("\n")}`, token = /^(TOK|ELSE|THIRD)/.test(want), was = stood.get(m.at); expect(n.name, at).toBe(want); if (token) expect(n.mint, at).toBe(w.mintOf(m, want));
        // a true pair: the unit of the token that stands there, or what the market itself says
        if (!m.own && m.ownUnit !== null) itself.add(m.at); const right = [/* a guess only as long as the list makes it and nobody has said better */ ...(guesses(m) && m.ownUnit === null && !truth.last(m)?.unit ? [-6] : []), ...(UNIT[want] ? [UNIT[want]!] : [m.unit]), ...(itself.has(m.at) ? [m.unit] : [])].map((u) => tokensPer({ unitExp: u })); if (n.per !== null) expect(right, at).toContain(n.per);
        // and what was said of it, or stood there, is still known: only relays that contradict each other take it away
        const last = truth.last(m), said = m.ownUnit !== null || (!m.own && !!last?.unit), guess = guesses(m) && !said; if (said) { ever.add(m.at); expect(n.per, at).not.toBeNull(); } else if (!ever.has(m.at)) expect(n.per, at).toBe(guess ? 1n : null); else if (!apart && was && was.per !== null && (m.own || last?.v !== "nobody") && (was.mint === n.mint || !was.mint)) expect(n.per, at).toBe(was.per);
        /* an earlier list than the last answer, and that answer spoke of another token: the list's own unit is shown with its name, but not kept */ const other = !!m.own && !!last && last.asked > w.when.read && w.mintOf(m, last.v) !== n.mint;
        if (!apart) stood.set(m.at, guess || other ? { ...n, per: null } : n); if (other) meet("an earlier list, another token"); if (guess) meet(ever.has(m.at) ? "a guess, once known" : "a guess"); meet(`${token ? "a name" : want} ${figure(n)}`); if (m.place === "aside") meet(token ? "aside, a name" : "aside, none");
      } };
      const look = (what: string) => { log.push(what); holds(named, "the page"); for (const m of w.all) if (m.own) truth.stood(m, m.own, w.when.read, stood.get(m.at)!.per !== null); };
      answers(NONE, 0); let r = render(ui()); await act(() => rest(2)); look("nothing yet");
      for (let i = 0; i < 9; i++) {
        const step = R.pick(["ask", "ask", "ask", "late", "list", "list", "drawn", "away", "moved", "new page", "reload", "file", "file waits"] as const); clock += 11_000;
        if (step === "drawn") { for (let k = 0; k < 3; k++) { items = w.items(); act(() => r.rerender(ui())); look("only drawn again"); } continue; }
        if (step === "away") { // the way to the chain is lost for a while, and made anew
          const was = ctx; ctx = null; h.app = { addons: { ctx: null, loaded: R.chance(0.5), retrying: true } }; r.rerender(ui()); look("no way to the chain"); ctx = R.chance(0.5) ? was : w.ctx(); h.app = { addons: { ctx, loaded: true } }; answers(NONE, 0); await act(async () => { r.rerender(ui()); await rest(2); }); hear(NONE, ask()); look("the way is there again, the list is not"); continue;
        }
        if (step === "list") { // the list of markets gives a name, another one, or loses it; whoever has none then is asked for
          const a = draw(R, w.all), before = keys(), shorter = () => short().map((m) => m.at).join(), wasShort = shorter(); const late = asked > 0 && R.chance(0.35); answers(a, R.int(4)); /* late: it was read before the last question was asked, and is only drawn now */ w.when.read = late ? asked - 5_000 : Date.now() - 1_000; change(); items = w.items(); await act(async () => { r.rerender(ui()); await rest(3); }); const told = `${late ? "a late list" : "the list"} of markets: ${tells()}`;
          const long = keys() !== before && !!keys(), brief = twin && shorter() !== wasShort; // each part asks when its own question is another one
          if (long || brief) { hear(a, ask(), long ? open() : null, brief ? short() : null); look(`${told}. Then ${tell(a)}`); } else look(told); continue;
        }
        if (step === "file waits") { // Export is pressed, and until its answer is there the page gets another list and a newer answer. The file speaks with the list as it was, the page forgets nothing for it
          const first = draw(R, w.all), second = draw(R, w.all), how = R.int(4), then = items, before = w.all.map((m) => ({ ...m })), of = open(); let go!: () => void; const gate = new Promise<void>((y) => { go = y; });
          w.chain(first); vi.stubGlobal("fetch", async () => { await gate; return w.reply(first, how); }); const n = ask(), out = readNamed(ctx as never, then, w.all.map((m) => m.at)).catch(() => null); if (of.length) await act(() => rest(1)); clock += 11_000;
          const wasShort = short().map((m) => m.at).join(); w.chain(second); vi.stubGlobal("fetch", async () => w.reply(second, how)); w.when.read = Date.now() - 1_000; change(); items = w.items(); markets = [...markets, key().toBase58()]; await act(async () => { r.rerender(ui()); await rest(3); }); hear(second, ask(), open(), twin && short().map((m) => m.at).join() !== wasShort ? short() : null); look(`Export is pressed, then the list of markets: ${tells()}. Then ${tell(second)}`);
          w.chain(first); let f: Named | null = null; await act(async () => { go(); f = await out; await rest(1); }); const now = w.all.map((m) => ({ ...m })); w.all.forEach((m, i) => Object.assign(m, before[i])); if (of.length) truth.hear(first, n, of); const can = of.every((m) => truth.of(m) !== undefined); expect(!!f, `a file that waited, seed ${SEED} sequence ${s}, after:\n${[...log, tell(first)].join("\n")}`).toBe(can);
          log.push(`the file's answer: ${tell(first)}`); if (f) holds(f, "the file that waited", true); w.all.forEach((m, i) => Object.assign(m, now[i])); meet(can ? "a file that waited" : "no file"); r.rerender(ui()); look("the page after it"); continue;
        }
        if (step === "late") { // two questions out at once, the first one answered last. Each has its own answer of the list and of the chain
          const first = draw(R, w.all), second = draw(R, w.all), how = R.int(4), of = keys() ? open() : null, too = twin ? short() : null; w.chain(second); let go!: () => void; const gate = new Promise<void>((y) => { go = y; });
          vi.stubGlobal("fetch", async () => { await gate; return w.reply(first, how); }); let one!: Promise<unknown>; act(() => { one = again(); }); const n = ask(); await act(() => rest(1)); clock += 11_000;
          vi.stubGlobal("fetch", async () => w.reply(second, how)); markets = [...markets, key().toBase58()]; await act(async () => { r.rerender(ui()); await rest(3); }); hear(second, ask(), open(), null); look(`asked twice, the second answers: ${tell(second)}`);
          w.chain(first); await act(async () => { go(); await one; await rest(1); }); hear(first, n, of, too); r.rerender(ui()); look(`then the first: ${tell(first)}`); continue;
        }
        const a = draw(R, w.all), how = R.int(4);
        if (step === "moved") { // the way to the chain is made anew while a question is out
          w.chain(a); let go!: () => void; const gate = new Promise<void>((y) => { go = y; }); vi.stubGlobal("fetch", async () => { await gate; return w.reply(a, how); }); let one!: Promise<unknown>; act(() => { one = again(); }); const n = ask(); await act(() => rest(1));
          ctx = w.ctx(); h.app = { addons: { ctx, loaded: true } }; r.rerender(ui()); look("the way is made anew, a question is out"); await act(async () => { go(); await one; await rest(1); }); hear(a, n); look(`its answer: ${tell(a)}`); continue;
        }
        answers(a, how);
        if (step === "file") { const f = await readNamed(ctx as never, items, w.all.map((m) => m.at)).catch(() => null); if (open().length) truth.hear(a, ask(), open()); const can = open().every((m) => truth.of(m) !== undefined); expect(!!f, `a file, seed ${SEED} sequence ${s}, after:\n${[...log, tell(a)].join("\n")}`).toBe(can); if (f) { log.push(`the file: ${tell(a)}`); holds(f, "the file"); } meet(can ? "a file" : "no file"); r.rerender(ui()); look(`a file: ${tell(a)}`); continue; }
        if (step === "reload") { // nothing is left but what the browser keeps
          r.unmount(); resetFeedCache(); forgetNames(); stood.clear(); ever.clear(); itself.clear(); cache.clear(); ctx = w.ctx(); h.app = { addons: { ctx, loaded: true } }; truth.reload(); await act(async () => { r = render(ui()); await rest(4); }); hear(a, ask()); look(`loaded anew: ${tell(a)}`); continue;
        }
        if (step === "new page") { r.unmount(); await act(async () => { r = render(ui()); await rest(4); }); hear(a, ask()); look(`another page: ${tell(a)}`); continue; }
        await act(async () => { await again(); }); hear(a, ask()); look(tell(a));
      }
      r.unmount();
    }
    process.stderr.write(`what stood there: ${[...met].sort().map(([k, n]) => `${k}: ${n}`).join("; ")}\n`);
    for (const k of ["a name x1", "a name x1000", "a name x1000000", "a name –", "Loading… …", "Loading… x1000", "Older market x1000", "Unnamed market x1000", "Older market –", "Unnamed market –", "aside, a name", "aside, none", "a file", "a file that waited", "a guess", "a guess, once known", "no file", ...(SEQS >= 500 ? ["an earlier list, another token"] : [])]) if (SEQS >= 60) expect(met.get(k) ?? 0, k).toBeGreaterThan(0);
  }, 120_000);
});

/** each of the findings by itself */
describe("what the page has drawn is known, and other relays do not end the wait", () => {
  const show = (w: ReturnType<typeof world>, a: Answer) => {
    w.chain(a); vi.stubGlobal("fetch", async () => w.reply(a, 2)); const ctx = w.ctx() as never, one = w.all[0]!, P = { provider: () => cache, shouldRetryOnError: false }, cache = new Map(); h.app = { addons: { ctx, loaded: true } }; let named!: Named, items = w.items();
    const X = () => { named = useNamed(ctx, items, [one.at]); return <>{named(one.at).name}</>; }, ui = () => <SWRConfig value={P}><X /></SWRConfig>, r = render(ui()), wait = () => act(async () => { await new Promise((y) => setTimeout(y, 10)); });
    return { one, wait, says: () => named(one.at), list: async (to: Partial<M>) => { Object.assign(one, to); items = w.items(); r.rerender(ui()); await wait(); }, file: () => readNamed(ctx, items, [one.at]).then((f) => f(one.at).name, () => "no file") };
  };
  it.each((["aside", "list"] as const).flatMap((place) => ([place, "none"] as const).flatMap((then) => (["unread", "fails"] as const).map((kind) => [place, then, kind] as const))))("a name of a market (%s) stays when it is there without one, or gone (%s), and the list of tokens says nothing (%s)", async (place, then, kind) => {
    const w = world(1, rng(1)), one = w.all[0]!; Object.assign(one, { place, own: "RAY", unit: -9, ownUnit: -9 }); expect(!!asideOf(w.items(), one.at)).toBe(place === "aside"); const p = show(w, { ...NONE, kind, unread: [one.feed] }); await p.wait(); expect(p.says()).toMatchObject({ name: "RAY", per: 1_000n });
    await p.list({ place: then, own: null, ownUnit: null }); expect(p.says()).toMatchObject({ name: "RAY", per: 1_000n }); expect(await p.file()).toBe("RAY");
  });
  it("how a market without a name counts is known too, once it was drawn", async () => {
    const w = world(1, rng(1)), one = w.all[0]!; Object.assign(one, { place: "list", own: null, unit: -9, ownUnit: -9 }); const p = show(w, { ...NONE, kind: "unread", unread: [one.feed] }); await p.wait(); expect(p.says()).toMatchObject({ name: "Loading…", per: 1_000n, pending: true });
    await p.list({ ownUnit: null }); expect(p.says()).toMatchObject({ name: "Loading…", per: 1_000n }); await p.list({ place: "none" }); expect(p.says()).toMatchObject({ name: "Loading…", per: 1_000n }); await p.list({ place: "list", own: "RAY" }); expect(p.says()).toMatchObject({ name: "RAY", per: 1_000n });
    // gone from the list, and nobody knows it
    cleanup(); forgetNames(); resetFeedCache(); Object.assign(one, { place: "list", own: null, ownUnit: -9 }); const q = show(w, { ...NONE, kind: "full", out: [one.at] }); await q.wait(); await q.list({ place: "none", ownUnit: null }); expect(q.says()).toMatchObject({ name: "Older market", per: 1_000n }); expect(q.says().pending).toBeUndefined();
  });
  it.each([["read before", -12, 1_000_000n], ["never read", null, null]] as const)("J1: the list lacks the market's price relay and guesses how it counts (%s): page and file do not keep the guess when the market is gone", async (_, unit, per) => {
    const w = world(1, rng(1)), one = w.all[0]!, later = () => { clock += 11_000; w.when.read = Date.now(); }; Object.assign(one, { place: "list", own: null, ownUnit: unit, guess: true, unit: -12 }); const p = show(w, { ...NONE, kind: "full", out: [one.at] }); await p.wait();
    later(); await p.list({ ownUnit: null }); expect(p.says().per).toBe(per ?? 1n); later(); await p.list({ place: "none" }); expect(p.says()).toMatchObject({ name: "Older market", per }); expect(await p.file()).toBe("Older market"); expect(p.says().per).toBe(per);
  });
  it("J2: a file that is written with the list as it was at the press does not put that list's older name in the place of a newer answer", async () => {
    const w = world(1, rng(1)), one = w.all[0]!, full: Answer = { ...NONE, kind: "full", names: [one.feed] }; Object.assign(one, { place: "list", own: "OLD", unit: -9, ownUnit: -9 }); const p = show(w, full), then = w.items().map((x) => ({ ...x, mint: "another", unitExp: -12 })) as MarketItem[]; await p.wait(); expect(p.says().name).toBe("OLD");
    clock += 11_000; w.when.read = Date.now(); await p.list({ place: "none", own: null, ownUnit: null }); expect(p.says().name).toBe("TOK0"); expect((await readNamed(w.ctx() as never, then, [one.at]))(one.at)).toMatchObject({ name: "OLD", mint: "another", per: 1_000_000n }); /* its own unit with its own name */ await p.list({}); expect(p.says()).toMatchObject({ name: "TOK0", per: 1_000n }); expect(await p.file()).toBe("TOK0");
  });
  it("an older copy of the token list in which two relays contradict each other does not take away how a market counts", async () => {
    const w = world(1, rng(1)), one = w.all[0]!, copy = { ...NONE, names: [one.feed], split: [one.at] }; Object.assign(one, { place: "list", own: null, unit: -9, ownUnit: -9 }); window.localStorage.setItem("percolator:lean:feeds:v1", await w.reply({ ...copy, kind: "full" }, 0).text());
    const p = show(w, copy); await p.wait(); await p.list({ ownUnit: null }); expect(p.says()).toMatchObject({ name: "Unnamed market", per: 1_000n });
  });
  it("a name stays while the list of markets itself is being read again", () => {
    const w = world(1, rng(1)), one = w.all[0]!, ctx = w.ctx() as never; Object.assign(one, { place: "list", own: "RAY", unit: -9, ownUnit: -9 }); h.app = { addons: { ctx, loaded: true } }; vi.stubGlobal("fetch", async () => w.reply(NONE, 2));
    let named!: Named; const X = ({ items }: { items?: MarketItem[] }) => { named = useNamed(ctx, items, [one.at]); return <>{named(one.at).name}</>; }, r = render(<X items={w.items()} />); r.rerender(<X />); expect(named(one.at)).toMatchObject({ name: "RAY", per: 1_000n, mint: w.mintOf(one, "RAY") }); expect(named(key().toBase58())).toMatchObject({ name: "Loading…", pending: true });
  });
  it("two relays of others contradict each other: no word while the list cannot speak of the market's own feed, one when it can", async () => {
    const w = world(1, rng(1)), one = w.all[0]!, two = { ...NONE, kind: "unread" as const, split: [one.at], three: [one.at] }; one.place = "none"; const p = show(w, { ...two, unread: [one.feed] }); await p.wait(); expect(p.says()).toMatchObject({ name: "Loading…", pending: true }); expect(await p.file()).toBe("no file");
    // the same with an older copy of the list, which does not have that feed at all
    cleanup(); forgetNames(); resetFeedCache(); window.localStorage.setItem("percolator:lean:feeds:v1", await w.reply({ ...two, kind: "full" }, 0).text()); const o = show(w, { ...two, kind: "fails" }); await o.wait(); expect(o.says()).toMatchObject({ name: "Loading…", pending: true }); expect(await o.file()).toBe("no file");
    cleanup(); forgetNames(); resetFeedCache(); const q = show(w, { ...two, kind: "full" }); await q.wait(); expect(q.says().name).toBe("Older market"); expect(await q.file()).toBe("Older market");
  });
});

/** the clock runs, and the page is drawn again and again, as a page with a price on it is: that must not put off the next question */
describe("a page that is drawn all the time still asks", () => {
  const MIN = 60_000, on = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
  /** the app's own page, with a second part that asks too. `draw` draws it again as a new price does, `asks` are the times of the questions */
  const open = (w: ReturnType<typeof world>, now: () => Answer, two = false) => {
    const asks: number[] = [], shown = new Set<string>(); vi.stubGlobal("fetch", async () => { asks.push(Date.now()); return w.reply(now(), 0); }); w.chain(now()); const ctx = w.ctx() as never; h.app = { addons: { ctx, loaded: true } };
    let named!: Named; const all = w.all.map((m) => m.at), P = { provider: () => cache }, cache = new Map(), Page = ({ of }: { of: string[] }) => { const n = useNamed(ctx, w.items(), of); if (of === all) named = n; return <>{of.map((k) => n(k).name).join()}</>; }, ui = () => <SWRConfig value={P}>{two ? <Page of={[all[0]!]} /> : null}<Page of={all} /></SWRConfig>;
    const r = render(ui()); return { asks, shown, draw: () => act(() => r.rerender(ui())), name: (m: M) => named(m.at).name, unmount: () => r.unmount() };
  };
  beforeEach(() => { vi.useFakeTimers(); vi.mocked(Date.now).mockRestore?.(); }); afterEach(() => { vi.useRealTimers(); });
  it.each((["unread", "nowhere", "older copy", "fails"] as const).flatMap((first) => [3, 30].flatMap((every) => (["list", "aside", "none"] as const).map((place) => [first, every, place] as const))))("first %s, drawn every %i s for 30 minutes (%s): asked once a minute, and the name is there a minute after the list has it", async (first, every, place) => {
    const w = world(1, rng(1)), one = w.all[0]!; one.place = place; const full: Answer = { ...NONE, kind: "full", names: [one.feed] }, short: Answer = { unread: { ...NONE, kind: "unread" as const, unread: [one.feed] }, nowhere: { ...NONE, kind: "full" as const, out: [one.at] }, "older copy": NONE, fails: NONE }[first];
    if (first === "older copy") window.localStorage.setItem("percolator:lean:feeds:v1", await w.reply({ ...full, anew: [one.feed] }, 0).text());
    let now = short; const p = open(w, () => now, true); await on(1_000); const none = place === "none" ? "Older market" : "Unnamed market", want = { unread: "Loading…", nowhere: none, "older copy": `${one.name}X`, fails: "Loading…" }[first]; expect(p.name(one)).toBe(want);
    const go = async (ms: number) => { for (let t = 0; t < ms; t += every * 1_000) { await on(every * 1_000); p.draw(); } }; await go(15 * MIN); expect(p.name(one)).toBe(want); const gaps = p.asks.slice(1).map((t, i) => t - p.asks[i]!); expect(Math.max(...gaps, Date.now() - p.asks.at(-1)!)).toBeLessThanOrEqual(MIN + 2_000); expect(p.asks.length).toBeLessThan(24);
    now = full; w.chain(now); await go(MIN + every * 1_000); expect(p.name(one)).toBe(one.name); const last = p.asks.length; await go(14 * MIN); expect(p.name(one)).toBe(one.name); expect(p.asks.length).toBeLessThanOrEqual(last + 1);
  });
  it("two parts with the same question: the one that asked is at another question when it fails, and then leaves. The other one asks on", async () => {
    const w = world(1, rng(1)), one = w.all[0]!, far = key().toBase58(), full: Answer = { ...NONE, kind: "full", names: [one.feed] }; one.place = "none"; let now = NONE, go!: () => void; const gate = new Promise<void>((y) => { go = y; }), asks: number[] = []; w.chain(full); vi.stubGlobal("fetch", async () => { asks.push(Date.now()); await gate; return w.reply(now, 2); });
    const ctx = w.ctx() as never, cache = new Map(), P = { provider: () => cache }; h.app = { addons: { ctx, loaded: true } }; let named!: Named; const Part = ({ of, last }: { of: string[]; last?: boolean }) => { const n = useNamed(ctx, [], of); if (last) named = n; return <>{of.map((k) => n(k).name)}</>; }, ui = (first: string[] | null) => <SWRConfig value={P}>{first ? <Part key="a" of={first} /> : null}<Part key="b" of={[one.at]} last /></SWRConfig>;
    const r = render(ui([one.at])); await on(100); r.rerender(ui([one.at, far])); await on(100); go(); await on(100); r.rerender(ui(null)); const n = asks.length; await on(10 * MIN); expect(asks.length - n).toBeGreaterThanOrEqual(9); now = full; await on(MIN + 1_000); expect(named(one.at).name).toBe(one.name);
  });
  it.each([[1], [2]])("%i part(s) of the page, there from the start, with the same question; some failed, then the list cannot speak of the feed: one question a minute, none every few seconds", async (parts) => {
    const w = world(1, rng(1)), one = w.all[0]!; one.place = "none"; let now = NONE; const p = open(w, () => now, parts === 2), sec = async (n: number) => { for (let i = 0; i < n; i++) await on(1_000); }; await sec(20); now = { ...NONE, kind: "unread", unread: [one.feed] }; await sec(70); const n = p.asks.length; await sec(600); expect(p.asks.length - n).toBeGreaterThanOrEqual(9); expect(p.asks.length - n).toBeLessThanOrEqual(11);
  });
  it("who comes back to the page while the list cannot be read does not wait a whole minute for the next question", async () => {
    const w = world(1, rng(1)), one = w.all[0]!; one.place = "none"; let now: Answer = { ...NONE, kind: "unread", unread: [one.feed] }; const asks: number[] = []; w.chain(now); vi.stubGlobal("fetch", async () => { asks.push(Date.now()); return w.reply(now, 2); }); const ctx = w.ctx() as never, cache = new Map(), P = { provider: () => cache }; h.app = { addons: { ctx, loaded: true } };
    const Page = () => <>{useNamed(ctx, [], [one.at])(one.at).name}</>, ui = (there: boolean) => <SWRConfig value={P}>{there ? <Page /> : null}</SWRConfig>, r = render(ui(true)), sec = async (n: number) => { for (let i = 0; i < n; i++) await on(1_000); }; await sec(5); r.rerender(ui(false)); await sec(20); window.localStorage.clear(); resetFeedCache(); now = NONE; r.rerender(ui(true)); await sec(30); expect(asks.length).toBeGreaterThanOrEqual(3); expect(asks[2]! - asks[1]!).toBeLessThan(20_000);
  });
  it("a name that a file found to be in doubt is asked for again by the page", async () => {
    const w = world(1, rng(1)), one = w.all[0]!; one.place = "none"; const full: Answer = { ...NONE, kind: "full", names: [one.feed] }; let now = full; const p = open(w, () => now); await on(1_000); expect(p.name(one)).toBe(one.name); const n = p.asks.length; await on(5 * MIN); expect(p.asks.length).toBe(n);
    now = { ...full, split: [one.at] }; w.chain(now); await act(async () => { await readNamed(h.app.addons.ctx, [], [one.at]); }); p.draw(); expect(p.name(one)).toBe("Older market"); now = full; w.chain(now); await on(MIN + 1_000); p.draw(); expect(p.name(one)).toBe(one.name);
  });
  it("an answer ends the row of failed questions: the next one that fails is again followed by one soon", async () => {
    const w = world(1, rng(1)), one = w.all[0]!; one.place = "none"; let now = NONE; const p = open(w, () => now), sec = async (n: number) => { for (let i = 0; i < n; i++) await on(1_000); }; await sec(40); now = { ...NONE, kind: "unread", unread: [one.feed] }; await sec(100); window.localStorage.clear(); resetFeedCache(); now = NONE; const n = p.asks.length; await sec(80); expect(p.asks.length).toBeGreaterThan(n + 1); expect(p.asks[n + 1]! - p.asks[n]!).toBeLessThan(20_000);
  });
  it("after a failed question the next ones come soon, and none while nobody looks", async () => {
    const w = world(1, rng(1)); w.all[0]!.place = "none"; const p = open(w, () => NONE), t0 = Date.now(); for (let i = 0; i < 80; i++) await on(1_000); /* asked after 5, 10, 20 and 40 s; the list's own client keeps a failed answer for 10 s, so the one after 5 s does not reach the server */ expect(p.asks.map((t) => Math.round((t - t0) / 1_000))).toEqual([0, 16, 36, 76]);
    const seen = vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden"); const n = p.asks.length; for (let i = 0; i < 20; i++) await on(30_000); expect(p.asks.length).toBe(n); seen.mockReturnValue("visible"); await on(MIN + 1_000); expect(p.asks.length).toBeGreaterThan(n);
  });
  it("40 drawn sequences of 20 minutes, drawn at any time: a name that every answer has is there within two minutes, and none that stood there goes", async () => {
    let looks = 0, late = 0, most = 0; for (let s = 0; s < 40; s++) {
      const R = rng(SEED * 5_000 + s), w = world(1 + R.int(3), R), /** what the list lacks it cannot speak of yet: a full list without a feed is an answer, and that one is not asked again */ next = (): Answer => { const a = draw(R, w.all); return { ...a, unread: w.all.map((m) => m.feed).filter((f) => !a.names.includes(f)), split: [], three: [], anew: [] }; }; resetFeedCache(); forgetNames(); window.localStorage.clear(); let now: Answer = next(), full = 0; const p = open(w, () => now, R.chance(0.4)), knew = new Set<M>();
      for (let t = 1; t <= 240; t++) { await on(5_000); if (R.chance(0.6)) p.draw(); full = now.kind === "full" && w.all.every((m) => now.names.includes(m.feed) && !now.out.includes(m.at)) ? full + 5_000 : 0;
        for (const m of w.all) { looks++; const n = p.name(m), at = `seed ${SEED} sequence ${s}, ${m.name} after ${t * 5} s`; expect([m.name, "Loading…", "Older market", "Unnamed market"], at).toContain(n); if (knew.has(m)) expect(n, at).toBe(m.name); if (n === m.name) knew.add(m); if (full >= 125_000) { late++; expect(n, at).toBe(m.name); } }
        if (t % 40 === 0) { now = next(); if (R.chance(0.4)) now = { ...NONE, kind: "full", names: w.all.map((m) => m.feed) }; w.chain(now); for (const m of w.all) if (R.chance(0.2)) m.place = R.pick(["list", "aside", "none"] as const); p.draw(); full = 0; } }
      // and never many at once: a failed question is followed by 5, 10, 20 and 40 s, else it is one a minute (the two parts of this page start together; parts that start at different times each keep their own minute)
      p.asks.forEach((t, i) => { const later = p.asks[i + 5]; if (later !== undefined) expect(later - t, `seed ${SEED} sequence ${s}, question ${i}`).toBeGreaterThan(MIN); }); most = Math.max(most, p.asks.length); p.unmount();
    }
    process.stderr.write(`looks: ${looks}, of them ${late} with a list that has had the name for two minutes; at most ${most} questions in 20 minutes\n`); expect(late).toBeGreaterThan(200);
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
  it("J5: a name that is known stays, listed or not, when the way to the chain is refused for good", () => {
    const a = key(), at = a.toBase58(), item = (asset: string | null) => [{ address: a, asset, official: false, unitExp: -9, mint: "M", label: asset ?? "Market 7xKq…1a", readAt: 1 }] as unknown as MarketItem[]; h.app = { addons: { ctx: null, loaded: true } }; let named!: Named; const X = ({ items }: { items: MarketItem[] }) => { named = useNamed(null, items, [at]); return <>{named(at).name}</>; }, r = render(<X items={item("RAY")} />);
    for (const items of [item(null), []]) { r.rerender(<X items={items} />); expect(named(at)).toMatchObject({ name: "RAY", per: 1_000n }); expect(named(at).pending).toBeUndefined(); } expect(named(key().toBase58()).name).toBe("Older market");
  });
  it("a short answer is asked for again by the page itself, a name is not", async () => {
    const w = world(1, rng(1)), one = w.all[0]!, short: Answer = { kind: "unread", names: [], unread: [one.feed], out: [], split: [], three: [], anew: [] }; w.chain(short);
    vi.useFakeTimers(); try { let n = 0, a: Answer = short; vi.stubGlobal("fetch", async () => { n++; return w.reply(a, 0); }); const ctx = w.ctx() as never; h.app = { addons: { ctx, loaded: true } }; let named!: Named; const X = () => { named = useNamed(ctx, [], [one.at]); return null; };
      const on = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); }); render(<SWRConfig value={{ provider: () => new Map() }}><X /></SWRConfig>); await on(50); expect(named(one.at).name).toBe("Loading…"); const first = n; await on(LEAN_SLOW_POLL_MS + 100); expect(n).toBeGreaterThan(first); expect(named(one.at).name).toBe("Loading…");
      a = { kind: "full", names: [one.feed], unread: [], out: [], split: [], three: [], anew: [] }; await on(LEAN_SLOW_POLL_MS + 100); expect(named(one.at).name).toBe(one.name); const last = n; await on(3 * LEAN_SLOW_POLL_MS); expect(n).toBe(last);
    } finally { vi.useRealTimers(); }
  });
  it("after an hour without the list of tokens it is still asked for about once a minute, and the name is there a minute after the list is", async () => {
    const w = world(1, rng(1)), one = w.all[0]!, full: Answer = { ...NONE, kind: "full", names: [one.feed] }; w.chain(full); vi.useFakeTimers(); try { let last = Date.now(), most = 0, down = true, times = 0; vi.stubGlobal("fetch", async () => { times++; most = Math.max(most, Date.now() - last); last = Date.now(); return w.reply(down ? NONE : full, 2); });
      const ctx = w.ctx() as never; h.app = { addons: { ctx, loaded: true } }; let named!: Named; const X = () => { named = useNamed(ctx, [], [one.at]); return null; }, on = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); }); vi.mocked(Date.now).mockRestore?.(); last = Date.now(); render(<SWRConfig value={{ provider: () => new Map() }}><X /></SWRConfig>);
      for (let i = 0; i < 60; i++) await on(60_000); expect(named(one.at).name).toBe("Loading…"); expect(times).toBeGreaterThan(55); expect(most).toBeLessThanOrEqual(LEAN_SLOW_POLL_MS + 1_000); down = false; await on(LEAN_SLOW_POLL_MS + 1_000); expect(named(one.at).name).toBe(one.name);
    } finally { vi.useRealTimers(); }
  });
  it("what the list of markets called it last counts, also when an answer that was asked for before that comes later", async () => {
    const w = world(1, rng(1)), one = w.all[0]!; Object.assign(one, { place: "list", unit: -6, ownUnit: -6 }); const ctx = w.ctx() as never; h.app = { addons: { ctx, loaded: true } }; let named!: Named, items = w.items(); const X = () => { named = useNamed(ctx, items, [one.at]); return <>{named(one.at).name}</>; }, ui = () => <SWRConfig value={{ provider: () => cache, dedupingInterval: 0, shouldRetryOnError: false }}><X /></SWRConfig>, cache = new Map(), calls = (own: string | null) => { clock += 1_000; w.when.read = Date.now(); one.own = own; items = w.items(); };
    const full: Answer = { ...NONE, kind: "full", names: [one.feed] }; w.chain(full); let go!: () => void; const gate = new Promise<void>((y) => { go = y; }); vi.stubGlobal("fetch", async () => { await gate; return w.reply(full, 0); }); const r = render(ui()); await act(async () => { await Promise.resolve(); });
    calls("TOK0"); r.rerender(ui()); expect(named(one.at).name).toBe("TOK0"); calls("TOK0 (4k3D)"); r.rerender(ui()); clock += 11_000; vi.stubGlobal("fetch", async () => w.reply(NONE, 2)); calls(null); await act(async () => { r.rerender(ui()); await new Promise((y) => setTimeout(y, 3)); }); expect(named(one.at).name).toBe("TOK0 (4k3D)");
    await act(async () => { go(); await new Promise((y) => setTimeout(y, 3)); }); r.rerender(ui()); expect(named(one.at).name).toBe("TOK0 (4k3D)");
  });
  it("a name that the list of markets itself gave stays, when the list comes back without it", async () => {
    const a = key(), at = a.toBase58(), item = (asset: string | null) => [{ address: a, asset, official: false, unitExp: -6, mint: "M", label: asset ?? "Market 7xKq…1a" }] as unknown as MarketItem[]; h.relays = []; vi.stubGlobal("fetch", async () => new Response("{}", { status: 503 })); const ctx = { conn: { rpcEndpoint: "x", getMultipleAccountsInfo: async () => [] }, dep: { feedRelay: prog } } as never; h.app = { addons: { ctx, loaded: true } };
    let named!: Named; const X = ({ items }: { items: MarketItem[] }) => { named = useNamed(ctx, items, [at]); return <>{named(at).name}</>; }, r = render(<X items={item("RAY")} />); expect(named(at).name).toBe("RAY"); r.rerender(<X items={item(null)} />); expect(named(at)).toMatchObject({ name: "RAY", per: 1n }); await act(async () => { await new Promise((y) => setTimeout(y, 20)); }); expect(named(at).name).toBe("RAY");
    // how it counts is known too: a list that has the name and not the unit does not take that away
    const how = (unitExp: number | null) => item("WIF").map((x) => ({ ...x, unitExp })) as unknown as MarketItem[]; r.rerender(<X items={how(-9)} />); expect(named(at)).toMatchObject({ name: "WIF", per: 1_000n }); r.rerender(<X items={how(null)} />); const bare = item(null).map((x) => ({ ...x, unitExp: null })) as unknown as MarketItem[]; r.rerender(<X items={bare} />); expect(named(at)).toMatchObject({ name: "WIF", per: 1_000n });
  });
});
