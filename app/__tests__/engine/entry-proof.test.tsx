// @vitest-environment happy-dom
/** The entry price only from fills that reach the account's newest transaction on chain. Real hook, real SWR; the chain and the indexer are a small world that a trade moves. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render, screen } from "@testing-library/react";
import { SWRConfig } from "swr";
import { Keypair, type Connection } from "@solana/web3.js";
import type { EngineAccount } from "@/lib/engine/types";

vi.mock("@/lib/engine/indexer-url", () => ({ indexerUrl: () => "https://idx.test" }));
const U = 1_000_000n, M = "market";
type Mod = typeof import("@/hooks/lean/useEntryPrices");
let hook: Mod, wallet = "", addr = Keypair.generate().publicKey;
/** what the chain holds, how much of it the indexer has, and what it says of itself */
let chain: { signature: string; slot: number; err: unknown; q: number; px: number }[] = [], indexed = 0, listed: number | null = null, health: Record<string, unknown> | null = {}, asked: string[] = [], events: object[] = [];
const trade = (q: number, px: number, err: unknown = null) => chain.push({ signature: `s${chain.length}`, slot: 100 + chain.length, err, q, px });
const row = (t: (typeof chain)[number], trader = wallet) => ({ slab_address: M, trader, side: t.q > 0 ? "long" : "short", size: String(Math.abs(t.q) * 1e6), price: t.px, tx_signature: t.signature, leg_index: 0, kind: "trade", is_liquidation: false, created_at: new Date(Date.UTC(2026, 11, 24) + t.slot * 1000).toISOString() });
const rows = () => chain.slice(0, indexed).filter((t) => !t.err && t.q).map((t) => row(t)).reverse();
const list = () => chain.slice(0, listed ?? undefined).reverse().map(({ signature, slot, err }) => ({ signature, slot, err }));
const conn = { getSignaturesForAddress: async () => { asked.push("chain"); return list(); } } as unknown as Connection;
/** the account as one read of the chain shows it: the capital moves with every trade */
const account = (n = chain.length): EngineAccount => {
  const held = BigInt(chain.slice(0, n).reduce((s, t) => s + (t.err ? 0 : t.q), 0));
  return { address: addr, capital: 500n * U - BigInt(n), positions: held === 0n ? [] : [{ marketAddress: M, side: held > 0n ? "long" : "short", size: (held > 0n ? held : -held) * U, rawSize: held * U, bookedPnl: 0n }] } as unknown as EngineAccount;
};
const Entry = ({ a }: { a: EngineAccount | null | undefined }) => { const e = hook.useEntryPrices(conn, wallet, a)(M); return <i data-testid="e">{e === null ? "–" : String(e / U)}</i>; };
const page = (a: EngineAccount | null | undefined, cache: Map<string, never>) => <SWRConfig value={{ provider: () => cache }}><Entry a={a} /></SWRConfig>;
const shown = () => screen.getByTestId("e").textContent;
const wait = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
/** a fresh tab: nothing remembered */
const open = async (a: EngineAccount | null = account()) => { cleanup(); vi.resetModules(); hook = await import("@/hooks/lean/useEntryPrices"); const cache = new Map<string, never>(), r = render(page(a, cache)); await wait(50); return (next: EngineAccount | null | undefined) => r.rerender(page(next, cache)); };

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "Date"] });
  chain = []; indexed = 0; listed = null; asked = []; events = []; wallet = Keypair.generate().publicKey.toBase58(); addr = Keypair.generate().publicKey;
  health = { status: "ok", behind: false, skippedSignatures: 0, lastPassAgeSec: 5, websocket: "up", newestSlot: 0 };
  vi.stubGlobal("fetch", async (u: string) => { const q = new URL(u); asked.push(q.pathname.split("/").at(-1)! + (q.searchParams.get("kind") ? ":unread" : "")); if (u.includes("/health") && !health) return { ok: false, status: 503, json: async () => ({}) }; return { ok: true, status: 200, json: async () => (u.includes("/health") ? health : u.includes("/events") ? { events: events.filter((e) => (e as { kind: string }).kind === "unresolved_fill" === !!q.searchParams.get("kind")) } : { trades: rows() }) }; });
  trade(1, 100); indexed = 1;
});
afterEach(() => { cleanup(); vi.useRealTimers(); vi.unstubAllGlobals(); });

describe("useEntryPrices", () => {
  it("chain first, then the indexer's state, then the fills", async () => { await open(); expect(shown()).toBe("100"); expect(asked).toEqual(["chain", "health", "trades", "events:unread"]); });
  it("closed and opened again at the same size between two reads of the account: never the old price", async () => {
    const read = await open(); trade(-1, 150); trade(1, 200);
    read(account()); expect(shown()).toBe("–"); await wait(9_000); expect(shown()).toBe("–");
    indexed = 2; await wait(9_000); expect(shown()).toBe("–");
    indexed = 3; await wait(9_000); expect(shown()).toBe("200");
  });
  it("the page is loaded before the indexer has the new fills, also after a trade made elsewhere", async () => {
    trade(-1, 150); trade(1, 200); await open(); expect(shown()).toBe("–"); await wait(30_000); expect(shown()).toBe("–");
    indexed = 3; await wait(9_000); expect(shown()).toBe("200");
  });
  it("an indexer that stops answers 503: no price for a new state, however long", async () => {
    const read = await open(); trade(-1, 150); trade(1, 200); health = null; read(account()); await wait(120_000); expect(shown()).toBe("–");
    health = { status: "ok", behind: false, skippedSignatures: 0, lastPassAgeSec: 5, websocket: "up", newestSlot: 0 }; indexed = 3; await wait(20_000); expect(shown()).toBe("200");
  });
  it("a hiccup of the indexer does not take away a proven price", async () => { await open(); health = null; await wait(130_000); expect(shown()).toBe("100"); });
  it("the node lists the new transaction later than it shows the new state", async () => {
    const read = await open(); trade(-1, 150); trade(1, 200); listed = 1; read(account()); await wait(9_000); expect(shown()).toBe("–");
    listed = null; indexed = 3; await wait(9_000); expect(shown()).toBe("200");
  });
  it("newest transaction is a deposit: good once the indexer is past its slot, with its live feed up", async () => {
    trade(0, 0); indexed = 1; health!.newestSlot = 101; await open(); expect(shown()).toBe("–"); // the same slot is not past it
    health!.newestSlot = 102; health!.websocket = "down"; await wait(9_000); expect(shown()).toBe("–");
    health!.websocket = "up"; await wait(9_000); expect(shown()).toBe("100");
  });
  it("newest transaction is a deposit the indexer has recorded: good at once, on a quiet chain too", async () => {
    trade(0, 0); indexed = 1; await open(); expect(shown()).toBe("–");
    events = [{ signature: chain[1].signature, kind: "collateral_deposit" }]; await wait(9_000); expect(shown()).toBe("100");
  });
  it("a close and a reopen that the indexer saw but could not read: no price", async () => {
    trade(-1, 150); trade(1, 200); indexed = 1; health!.newestSlot = 900;
    events = [chain[1], chain[2]].map((t) => ({ signature: t.signature, kind: "unresolved_fill", detail: { portfolios: [addr.toBase58(), "maker"] } }));
    await open(); expect(shown()).toBe("–"); await wait(130_000); expect(shown()).toBe("–");
  });
  it("what cannot be proven is asked for less and less", async () => {
    trade(0, 0); await open(); await wait(60_000); asked = []; await wait(600_000); expect(asked.filter((a) => a === "chain").length).toBeLessThanOrEqual(11);
  });
  it("no account yet, none at all, one that comes and goes: a dash and no crash", async () => {
    const read = await open(null); expect(shown()).toBe("–"); await wait(70_000); read(undefined); await wait(70_000); expect(shown()).toBe("–");
    read(account()); await wait(50); expect(shown()).toBe("100"); read(null); await wait(70_000); expect(shown()).toBe("–"); read(account()); await wait(50); expect(shown()).toBe("100");
  });
  it("older fills and the deposit are recorded between two reads: the fills are read again", async () => {
    trade(-1, 150); trade(1, 200); trade(0, 0); events = [{ signature: chain[3].signature, kind: "collateral_deposit" }];
    const f = globalThis.fetch; vi.stubGlobal("fetch", async (u: string) => { if (u.includes("actor=")) indexed = 4; return f(u); });
    await open(); expect(shown()).toBe("200"); asked = []; await wait(61_000); expect(asked).toEqual(["chain"]);
  });
  it("a page that draws itself again every few seconds still asks again", async () => {
    trade(-1, 150); trade(1, 200); const a = account(), read = await open(a); expect(shown()).toBe("–"); indexed = 3;
    for (let i = 0; i < 6; i++) { await wait(5_000); read({ ...a }); }
    expect(shown()).toBe("200");
  });
  it("a trade after a long wait is looked at soon again, not a minute later", async () => {
    trade(-1, 150); trade(1, 200); const read = await open(); await wait(180_000); expect(shown()).toBe("–");
    trade(1, 300); read(account()); await wait(1_000); indexed = 4; await wait(9_000); expect(shown()).toBe("250");
  });
  it("a failed transaction is not a change", async () => { trade(5, 1, { InstructionError: [] }); await open(); expect(shown()).toBe("100"); });
  it("without a position nothing is asked; a proven price costs one small read a minute", async () => {
    trade(-1, 150); indexed = 2; await open(); await wait(70_000); expect(asked).toEqual([]);
    trade(1, 200); indexed = 3; await open(); expect(shown()).toBe("200"); asked = []; await wait(61_000); expect(asked).toEqual(["chain"]);
  });
});

describe("provenFills", () => {
  const reads = (o: { trades?: unknown; health?: unknown; events?: unknown } = {}) => ({ signatures: async () => list(), health: async () => o.health ?? health, trades: async () => o.trades ?? { trades: rows() }, events: async () => o.events ?? { events: [] } });
  const ask = async (o = {}) => { vi.resetModules(); return (await import("@/hooks/lean/useEntryPrices")).provenFills(wallet, "acct", "state", reads(o)); };
  it("a row of another wallet, a row that cannot be read, a full list, an odd answer: not proven", async () => {
    expect(await ask()).toHaveLength(1);
    for (const trades of [{ trades: [row(chain[0], "other")] }, { trades: [...rows(), { trader: wallet }] }, { trades: Array.from({ length: 500 }, () => rows()[0]) }, {}, null]) expect(await ask({ trades: trades ?? { trades: null } })).toBeNull();
  });
  it("an indexer that is behind, skipped something or stopped is not trusted", async () => {
    for (const bad of [{}, { ...health, status: "degraded" }, { ...health, behind: true }, { ...health, skippedSignatures: 1 }, { ...health, lastPassAgeSec: 900 }]) expect(await ask({ health: bad })).toBeNull();
  });
  it("unread fills: another account's do not matter; one without names, a full list or no answer does", async () => {
    const e = (portfolios?: string[]) => ({ kind: "unresolved_fill", signature: "x", detail: { op: "Trade", portfolios } });
    expect(await ask({ events: { events: [e(["other", "maker"])] } })).toHaveLength(1);
    for (const events of [{ events: [e(["other", "acct"])] }, { events: [e()] }, { events: Array.from({ length: 1000 }, () => e(["other"])) }, {}]) expect(await ask({ events })).toBeNull();
  });
});
