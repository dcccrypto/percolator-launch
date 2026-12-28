// @vitest-environment happy-dom
/**
 * What the button said when the finger went down is what is sent, or nothing (seat-ticket/aim.ts). Here with the real desk (useSeat), the real close box and the real line to three price servers, whose
 * sockets are played, as is the node. What was said is read off the page alone, and held against the order that is handed over to be signed. The harness is the attacker's of council round 2.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { appendFileSync } from "node:fs";
import { useState } from "react";
import { Keypair, type PublicKey } from "@solana/web3.js";
import { SWRConfig } from "swr";
interface Sent { way: "servers" | "wallet"; qty: bigint; worst: bigint; buys?: boolean; held: bigint }
const m = vi.hoisted(() => ({ wallet: null as unknown, lane: null as unknown, sent: [] as unknown[], view: null as unknown, pool: null as unknown }));
vi.mock("@/hooks/useWalletCompat", () => ({ useWalletCompat: () => m.wallet }));
vi.mock("@/lib/engine/addons/seat/read", async (o) => ({ ...(await o<object>()), readPool: async () => ({ pool: m.pool, cfg: {} }), readSeatView: async () => m.view }));
vi.mock("@/lib/engine/addons/views/rc", async (o) => ({ ...(await o<object>()), limitsOfSeat: () => null }));
vi.mock("@/lib/engine/addons/seat/servers", async (o) => ({ ...(await o<object>()), laneFor: () => m.lane }));
vi.mock("@/lib/engine/addons/seat/flow", async (o) => ({ ...(await o<object>()), seatOrder: async (_: unknown, s: { seat: { seq: bigint } }, w: object) => { if (s.seat.seq !== (m.view as View | null)?.seat.seq) return { kind: "refused", why: "number", text: "x" }; /* the program takes no order with an old number */ m.sent.push({ way: "servers", ...w, held: size() }); return { kind: "refused", why: "worst", text: "x" }; } }));
vi.mock("@/lib/engine/addons/seat/plans", async (o) => ({ ...(await o<object>()), planAskClose: async (a: { worst?: bigint }) => { m.sent.push({ way: "wallet", qty: ALL, worst: a.worst, held: size() }); throw new Error("played"); } }));
vi.mock("@/lib/engine/addons/seat/keys", async (o) => ({ ...(await o<object>()), browserKeys: () => ({ get: async () => KEY, put: async () => {}, make: async () => KEY, drop: async () => {} }) }));
vi.mock("@/components/lean/app/LeanAppProvider", () => ({ useLeanAccount: () => ({ wallet: null, tokenBalance: 0n, actions: { busy: null } }), useLeanAppFaucet: () => ({ enabled: false }) }));
vi.mock("@/components/wallet/ConnectButton", () => ({ ConnectButton: () => null }));
import { SeatClose } from "@/components/lean/addons/SeatTicket";
import { CALM_MS, LEFT_MS, __forgetSaidForTest } from "@/components/lean/addons/seat-ticket/aim";
import { useSeat } from "@/hooks/lean/addons/useSeat";
import { ALL, deriveSeat } from "@/lib/engine/addons/seat/orders";
import { Lane, type Socket } from "@/lib/engine/addons/seat/servers";
import { fixtureLimits as F } from "../engine/addons/limits-fixture";

const U = 1_000_000n, k = () => Keypair.generate().publicKey, KEY = { publicKey: k(), sign: async () => new Uint8Array(64) }, P = F.market.markPrice;
interface View { address: PublicKey; seat: { seq: bigint } & Record<string, unknown>; account: { positions: { side: "long" | "short"; size: bigint }[] } }
const size = (): bigint => (m.view as View | null)?.account.positions[0]?.size ?? 0n;
let spot = 0, setMark: (p: bigint) => void, setOpen: (o: boolean) => void;
beforeEach(() => { vi.useFakeTimers({ shouldAdvanceTime: false }); m.sent = []; });
afterEach(() => { cleanup(); __forgetSaidForTest(); vi.useRealTimers(); });
const step = async (ms: number, every = 10, look?: () => boolean | void) => { for (let i = 0; i < ms; i += every) { await act(async () => { await vi.advanceTimersByTimeAsync(every); }); if (look?.()) return i + every; } return ms; };
interface Server { f: bigint | ((t: number) => bigint); rtt: number; /** it answers nothing now */ down?: () => boolean; until?: number }
const position = (side: "long" | "short", size: bigint) => ({ side, size, notional: (size * P) / U, pnl: 0n });
/** three servers that answer each greeting after `rtt` ms with their price in thousandths of P */
const open = async (servers: Server[], side: "long" | "short" = "long", o: { stuck?: boolean } = {}) => {
  const program = k(), me = k(), cfg = k(), t0 = Date.now(); let slot = 1_000; m.pool = { program, cfg, percolator: k(), dex: k(), market: k(), lpPortfolio: k(), rcPda: k() };
  m.view = { address: deriveSeat(program, cfg, me)[0], seat: { wallet: me, owner: me, asked: false, forced: false, askSlot: 0n, ownSlot: 0n, askTime: 0n, askQty: 0n, seq: 1n, keys: [{ key: KEY.publicKey, until: 1n << 60n, end: 1n << 60n, place: 0 }], portfolio: k() }, account: { equity: 100n * U, capital: 100n * U, lockedMargin: 0n, positions: [position(side, U)] }, slot: 1_000n, at: Date.now() };
  m.wallet = { publicKey: me, signTransaction: async (t: unknown) => t };
  m.lane = new Lane(["a", "b", "c"], (u) => {
    const s = servers["abc".indexOf(u)]!, ws: Socket = { readyState: 1, close: () => {}, onopen: null, onmessage: null, onclose: null, onerror: null, send: (x) => {
      const q = JSON.parse(x), t = Date.now() - t0; if (q.t !== "hello" || s.down?.() || (s.until !== undefined && t > s.until)) return;
      setTimeout(() => ws.onmessage?.({ data: JSON.stringify({ t: "ready", pool: q.pool, slot: ++slot, price: `${(P * (typeof s.f === "function" ? s.f(Date.now() - t0) : s.f)) / 1000n}`, minUsd: "0", capUsd: "10000000000" }) }), s.rtt);
    } }; setTimeout(() => ws.onopen?.(), 1); return ws;
  });
  const ctx = { conn: { getSignatureStatus: async () => ({ value: { slot: 1 } }) }, dep: { risk: { program }, orderServers: ["a"] } } as never, first = m.view, after = async () => {};
  const Box = () => {
    const [mark, mark_] = useState(P), [on, on_] = useState(true); setMark = mark_; setOpen = on_;
    const it_ = { riskCfg: cfg as PublicKey, bySeat: true, seat: first, official: true, asset: "NEET", unitExp: 0, markPrice: mark, limitsInput: F, margins: { imBps: 2000n, mmBps: 1000n, tradeFeeBps: 10n } } as never, d = useSeat(ctx, it_, after);
    return on ? <SeatClose it={it_} d={o.stuck ? { ...d, stuck: true } : d} /> : null;
  };
  render(<SWRConfig value={{ provider: () => new Map() }}><Box /></SWRConfig>);
};
const q = (id: string) => screen.queryByTestId(id) as HTMLButtonElement | null, text = (id: string) => q(id)?.textContent ?? null, sent = () => m.sent as Sent[];
const down = (id: string) => { const b = q(id)!; fireEvent.pointerDown(b, { clientX: (spot += 500), clientY: spot }); return b; };
const tap = async (id: string, ms = 60) => { m.sent = []; const b = down(id); await step(ms); await act(async () => { fireEvent.click(b); }); await step(50); return sent(); };
const cents = (s: string | null): number => Number(/\$([\d,]+\.?\d*)/.exec(s ?? "")?.[1]?.replace(/,/g, "") ?? NaN), asCents = (px: bigint) => Number(px) / 1e6;

describe("the price servers at work", () => {
  const f = (t: number) => (t < 5_900 ? 700n : 500n);
  it.each([[30, 60, 100], [30, 60, 400], [30, 150, 100]])("one server is away, the others are %s and %s ms off: 'Close near $70' goes from the page and is back as 'Close near $50'. A tap %s ms later closes nothing, one after the pause does", async (a, b, wait) => {
    await open([{ f, rtt: a }, { f, rtt: b }, { f, rtt: 40, until: 0 }]); await step(4_500); await tap("seat-close"); expect(text("seat-far-yes")).toBe("Close near $70.00"); let away = 0;
    await step(3_000, 5, () => { if (!q("seat-far-yes")) away++; return text("seat-far-yes") === "Close near $50.00"; }); expect(away, "it was away").toBeGreaterThan(0); await step(wait);
    expect(await tap("seat-far-yes")).toEqual([]); expect(text("seat-far-held")).toMatch(/had just changed, so nothing was sent/); await step(CALM_MS); expect(await tap("seat-far-yes")).toMatchObject([{ worst: (P * 485n) / 1000n }]);
  });
  it("one server's word runs out and nothing else has been heard: what is signed is the limit that stands on the page", async () => {
    const wrong: string[] = []; let went = 0, met = 0;
    for (const px of [972n, 981n]) for (let t = 5_800; t <= 7_900; t += 150) {
      await open([{ f: px, rtt: 30 }, { f: 999n, rtt: 40 }, { f: 1000n, rtt: 120, until: 2_500 }]); await step(t, 50); const says = cents(text("seat-close-worst")), x = await tap("seat-close", 80); went += x.length; await step(900); if (Math.abs(cents(text("seat-close-worst")) - says) > 0.5) met++;
      for (const o of x) if (Math.abs(asCents(o.worst) - says) > 0.005) wrong.push(`${px} ${t}: ${says} -> ${asCents(o.worst)}`); cleanup(); __forgetSaidForTest();
    }
    expect(wrong).toEqual([]); expect(went).toBeGreaterThan(20); expect(met, "the moment is among them").toBeGreaterThan(0);
  });
  const calm: Server[] = [{ f: 1000n, rtt: 40 }, { f: 1000n, rtt: 40 }, { f: 1000n, rtt: 40 }];
  it("50 % is chosen and one read of the node finds no account: the box comes back with 50 %", async () => {
    await open(calm); await step(1_000); fireEvent.click(q("seat-close-50")!); expect(text("seat-close")).toBe("Close 50%, $50.00"); const v = m.view; m.view = null; let gone = 0; await step(15_000, 20, () => { if (!q("seat-close")) { gone++; m.view = { ...(v as object), at: Date.now() }; } else return gone > 0; });
    expect(gone).toBeGreaterThan(0); expect(text("seat-close")).toBe("Close 50%, $50.00"); expect(await tap("seat-close")).toMatchObject([{ qty: U / 2n }]);
  });
  it("the same, and the position is another one when it is back: all of it is said, and a tap on its way closes nothing", async () => {
    await open(calm); await step(1_000); fireEvent.click(q("seat-close-50")!); const v = m.view as View; m.view = null; let gone = 0; await step(15_000, 20, () => { if (!q("seat-close")) { gone++; m.view = { ...v, seat: { ...v.seat, seq: 2n }, account: { ...v.account, positions: [position("long", 3n * U)] }, at: Date.now() }; } else return gone > 0; });
    expect(text("seat-close")).toBe("Close all $300.00"); await step(100); expect(await tap("seat-close")).toEqual([]); await step(CALM_MS); expect(await tap("seat-close")).toMatchObject([{ qty: ALL }]);
  });
  it("the button changes and goes from the page for a moment within the pause: the pause goes on", async () => {
    await open([{ f, rtt: 40 }, { f, rtt: 40 }, { f, rtt: 40 }]); await step(4_500); expect(text("seat-close")).toBe("Close all $70.00"); await step(4_000, 10, () => text("seat-close") === "Close all $50.00"); await step(100); await act(async () => setOpen(false)); await step(100); await act(async () => setOpen(true));
    expect(text("seat-close")).toBe("Close all $50.00"); expect(await tap("seat-close")).toEqual([]); expect(text("seat-close-held")).toMatch(/nothing was sent/);
  });
  it("a sheet that somebody opens long after starts with all of it, and waits for nobody", async () => {
    await open(calm); await step(1_000); fireEvent.click(q("seat-close-50")!); await act(async () => setOpen(false)); await step(LEFT_MS, 1_000); await act(async () => setOpen(true)); expect(text("seat-close")).toBe("Close all $100.00"); expect(await tap("seat-close")).toMatchObject([{ qty: ALL }]);
  });
  it("a price that creeps under the finger, 1.9 % in two seconds: the limit is the one that was read, not one below it", async () => {
    const f = (t: number) => (t < 4_000 ? 1000n : t < 6_000 ? 1000n - BigInt(Math.floor((t - 4_000) / 105)) : 981n); await open([{ f, rtt: 40 }, { f, rtt: 40 }, { f, rtt: 40 }]); await step(3_900); expect(text("seat-close-worst")).toBe("Never below $97.00"); const x = await tap("seat-close", 3_500); expect(text("seat-close-worst")).not.toBe("Never below $97.00"); expect(x).toMatchObject([{ worst: (P * 97n) / 100n }]);
  });
  it("a position that grew under the finger, by however little: it is asked again", async () => {
    await open(calm); await step(1_000); const v = m.view as View; m.sent = []; const b = down("seat-close"); m.view = { ...v, seat: { ...v.seat, seq: 2n }, account: { ...v.account, positions: [position("long", (U * 1019n) / 1000n)] }, at: Date.now() }; await step(6_000, 50); expect(text("seat-close")).toBe("Close all $101.90"); fireEvent.click(b); await step(50); expect(sent()).toEqual([]); expect(text("seat-close-held")).toMatch(/nothing was sent/);
  });
});

describe("whatever changes, in any order: what was said is what is sent, or nothing", () => {
  const rng = (s: number) => () => { s |= 0; s = (s + 0x6d2b79f5) | 0; let t = Math.imul(s ^ (s >>> 15), 1 | s); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
  const pick = <T,>(r: () => number, v: readonly T[]) => v[Math.floor(r() * v.length)]!, BUTTONS = ["seat-close", "seat-far-yes", "seat-ask-close"] as const, runs = Number(process.env.PRESS_RUNS ?? 24);
  /** what a button says, read off the page: how much of it, dollars, and the price or limit that belongs to it */
  const says = (id: string) => {
    const b = q(id); if (!b || b.disabled) return null; const words = b.textContent!, far = id === "seat-far-yes" ? text("seat-far")! : null, limit = far ? null : text(id === "seat-close" ? "seat-close-worst" : "seat-ask-worst")!, all = text("seat-close-worst") ?? limit!, buys = /above/.test(all.slice(0, 12)), part = far ? Number(/Closing (\d+)%/.exec(far)?.[1] ?? 100) : id === "seat-close" ? Number(/(\d+)%/.exec(words)?.[1] ?? 100) : 100;
    const px = far ? cents(words) : cents(limit), usd = far ? cents(/about (.*)\. *Close/.exec(far)![1]!) : id === "seat-close" ? cents(words) : NaN, worst = far ? px * (buys ? 1.03 : 0.97) : px; return { words, part, usd, px, worst, buys, /** contracts, of the dollars and the price they are worked out at; not said beside the wallet's close, which is all of it */ q: id === "seat-ask-close" ? null : (usd * 1e6) / (worst / (buys ? 1.03 : 0.97)), limit: limit ?? words };
  };
  type Said = NonNullable<ReturnType<typeof says>>; const apart = (a: number, b: number) => Math.abs(a - b) / Math.max(a, b);
  it.each([0, 1, 2, 3])("random runs, part %s", async (part) => {
    const bad: string[] = [], n = { pressed: 0, went: 0, wallet: 0, far: 0, calm: 0 };
    for (let run = part; run < runs; run += 4) {
      const r = rng(7_000 + run), side = pick(r, ["long", "short"] as const); let px = 1000n; const off = [0n, 0n, 0n], away = [false, false, false], lag = [px, px, px], base = Array.from({ length: 3 }, (_, i): Server => ({ rtt: pick(r, [20, 40, 150, 400]), f: () => lag[i]! + off[i]!, down: () => away[i]! }));
      await open(base, side, { stuck: r() < 0.4 }); await step(2_000, 50); /** what each button said last, when that changed by itself, and when the person chose */ const last: Record<string, Said | undefined> = {}, turned: Record<string, number> = {}; let chose = -1e9, seq = 1n; const v0 = m.view as View;
      const watch = () => { for (const id of BUTTONS) { const s = says(id), w = last[id]; if (!s) continue; if (w && performance.now() - chose > 40 && (apart(s.px, w.px) > 0.021 || (s.part !== w.part && id !== "seat-far-yes") /* that one follows the button that was pressed for it */ || s.buys !== w.buys || (s.part === w.part && s.q !== null && w.q !== null && s.q > w.q * 1.005))) turned[id] = performance.now(); last[id] = s; } };
      const change = async () => {
        const x = r(); if (x < 0.4) { px = (px * pick(r, [999n, 1003n, 990n, 1012n, 981n, 1025n, 960n, 1050n, 800n, 1250n, 600n])) / 1000n; if (px < 200n || px > 5_000n) px = 1000n; for (let i = 0; i < 3; i++) if (r() < 0.8) lag[i] = px; } else if (x < 0.5) off[Math.floor(r() * 3)] = BigInt(Math.floor((r() - 0.5) * 60)); else if (x < 0.62) { const i = Math.floor(r() * 3); away[i] = !away[i]; } else if (x < 0.7) away.fill(false);
        else if (x < 0.8) await act(async () => setMark((P * px) / 1000n)); else if (x < 0.85) { await act(async () => setOpen(false)); await step(pick(r, [20, 300]), 20, watch); await act(async () => setOpen(true)); }
        else if (x < 0.95) { const v = m.view as View | null, s = pick(r, [0n, 50n, 99n, 101n, 200n]); m.view = s === 0n && v ? null : { ...v0, seat: { ...v0.seat, seq: ++seq }, account: { ...v0.account, positions: [position(r() < 0.1 ? (side === "long" ? "short" : "long") : side, (U * (s || 100n)) / 100n)] }, at: Date.now() }; }
        else { const id = `seat-close-${pick(r, [25, 50, 100])}`; if (q(id) && !q(id)!.disabled) { chose = performance.now(); fireEvent.click(q(id)!); } } watch();
      };
      for (let j = 0; j < 14; j++) {
        await change(); await step(pick(r, [0, 40, 300, 660, 900, 2_500]), 20, watch); const id = pick(r, BUTTONS.filter((x) => says(x))) as string | undefined; if (!id) continue;
        const said = says(id)!, { buys } = said, at_ = performance.now(), just = at_ - (turned[id] ?? -1e9) < CALM_MS - 40; m.sent = []; n.pressed++; const b = down(id); await step(pick(r, [20, 60, 120]), 20, watch); if (r() < 0.5) { await change(); await step(pick(r, [20, 200, 1_500]), 20, watch); }
        if (b.isConnected) await act(async () => { fireEvent.click(b); }); await step(60, 20, watch); if (just) n.calm++;
        for (const o of sent()) {
          n.went++; const id_ = `${run}/${j} ${id} "${said.words}" ${said.limit?.slice(-40)}`, w = asCents(o.worst); if (o.way === "wallet") n.wallet++; if (id === "seat-far-yes") n.far++;
          if (just) bad.push(`${id_}: it had changed ${Math.round(at_ - turned[id]!)} ms before`); if ((o.way === "wallet") !== (id === "seat-ask-close")) bad.push(`${id_}: the other way`);
          if (Math.abs(w - said.worst) > 0.011) bad.push(`${id_}: limit ${w}`); if (o.way === "servers" && o.buys !== buys) bad.push(`${id_}: the other side`);
          const closes = Number(o.qty === ALL ? o.held : o.qty); if (said.q !== null && closes > said.q * 1.003) bad.push(`${id_}: ${closes} of ${said.q}`); if ((o.qty === ALL) !== (said.part === 100)) bad.push(`${id_}: another part`);
        }
      }
      // nobody is kept in: when nothing changes any more, the next press goes out
      away.fill(false); off.fill(0n); lag.fill(px); await act(async () => setMark((P * px) / 1000n)); if (!m.view) m.view = { ...v0, seat: { ...v0.seat, seq: ++seq }, at: Date.now() }; await step(14_000, 100); if (!q("seat-close") || !(await tap("seat-close")).length) bad.push(`${run}: kept in, "${document.body.textContent?.slice(0, 200)}"`); cleanup(); __forgetSaidForTest();
    }
    if (process.env.PRESS_LOG) appendFileSync(process.env.PRESS_LOG, `the close box, real desk and line, runs ${part}, ${part + 4} ... below ${runs}: ${JSON.stringify({ ...n, wrong: bad.length })}\n`); expect(bad).toEqual([]); expect(n.went).toBeGreaterThan(20); expect(n.calm).toBeGreaterThan(0);
  }, 120_000);
});
