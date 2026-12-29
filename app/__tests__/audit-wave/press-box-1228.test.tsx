// @vitest-environment happy-dom
/** What the order box said when the finger went down is what is sent, or nothing (seat-ticket/aim.ts). What was said is read off the page alone, and held against the order and the money that the desk is given. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { appendFileSync } from "node:fs";
import { Keypair } from "@solana/web3.js";
const acc = vi.hoisted(() => ({ wallet: null as unknown, tokenBalance: 5_000_000_000n as bigint | null }));
vi.mock("@/components/lean/app/LeanAppProvider", () => ({ useLeanAccount: () => ({ ...acc, actions: { busy: null }, refresh: async () => {} }), useLeanAppFaucet: () => ({ enabled: true, busy: false, msg: null, claim: async () => {} }) }));
vi.mock("@/components/wallet/ConnectButton", () => ({ ConnectButton: () => <button>Connect</button> }));
import { __forgetTypedForTest } from "@/hooks/lean/useTypedAmount";
import type { SeatDesk } from "@/hooks/lean/addons/useSeat";
import type { MarketItem } from "@/lib/engine/addons/views/read";
import { SeatClose, SeatTicket } from "@/components/lean/addons/SeatTicket";
import { CALM_MS } from "@/components/lean/addons/seat-ticket/aim";
import { tokenLimitText, tokensPer } from "@/lib/engine/per-token";
import { fixtureLimits as F } from "../engine/addons/limits-fixture";

const U = 1_000_000n, P = F.market.markPrice, k = () => Keypair.generate().publicKey, at = k(), limits = { ...F, cfg: { ...F.cfg, ceilX100: 500n, lLaunch: 500n }, market: { ...F.market, imBps: 2_000n, mmBps: 1_000n } };
interface World { px: bigint; spread: bigint; held: bigint; free: bigint; room: bigint; lp: bigint; busy: boolean; seq: bigint; buys: boolean; here: boolean; gone: boolean }
interface Order { qty: bigint; buys: boolean; worst: bigint; reduceOnly?: boolean; paid: bigint; held: bigint }
let sent: Order[] = [], clock = 1_900_000_000_000, spot = 0;
const start: World = { px: P, spread: 0n, held: 0n, free: 0n, room: 60_000_000n, lp: limits.lpEquity, busy: false, seq: 1n, buys: true, here: true, gone: false };
const item = (w: World) => ({ address: at, label: "NEET", asset: "NEET", unitExp: 0, markPrice: w.px, limitsInput: { ...limits, lpEquity: w.lp }, limits: { spreadBps: 100n }, coreState: { maxOi: w.room, oiLong: 0n, oiShort: 0n, status: 0 }, margins: { imBps: 2000n, mmBps: 1000n, tradeFeeBps: 10n }, position: null, status: 0, funding: { kind: "none" }, trading: { stage: "ready" } }) as unknown as MarketItem;
const desk = (w: World) => { const px = w.buys ? w.px + w.spread : w.px - w.spread, size = w.held < 0n ? -w.held : w.held; return { readError: null, lane: { alive: 3, away: false, slot: 1000n, prices: [px, px, px], capUsd: 100_000n * U, minUsd: 5n * U }, mayTrade: true, knows: true, myKey: null, busy: w.busy ? "deposit" : null, status: null, close: async () => true,
  view: w.gone ? null : { address: at, seat: { asked: false, askTime: 0n, askSlot: 0n, keys: [], portfolio: at, seq: w.seq }, account: { equity: w.free, capital: w.free, lockedMargin: 0n, positions: size ? [{ side: w.held > 0n ? "long" : "short", size, notional: (size * w.px) / U, pnl: 0n }] : [] } },
  trade: async (o: Order, first?: { amount: bigint; done?: (x: string) => void }, done?: (x: string) => void) => { sent.push({ ...o, paid: first?.amount ?? 0n, held: w.held }); first?.done?.("failed"); done?.("failed"); return false; } } as unknown as SeatDesk; };
const Page = ({ w }: { w: World }) => (w.here ? <SeatTicket it={item(w)} d={desk(w)} buys={w.buys} setBuys={() => {}} /> : null);
const q = (id: string) => screen.queryByTestId(id) as (HTMLButtonElement & HTMLInputElement) | null, text = (id: string) => q(id)?.textContent ?? null, type = (id: string, v: string) => fireEvent.change(q(id)!, { target: { value: v } });
const money = (s: string | null): number => Number(/\$([\d,]+\.?\d*)/.exec(s ?? "")?.[1]?.replace(/,/g, "") ?? 0), per = tokensPer(item(start));
/** the whole order as the page says it; null while the button is off */
const says = () => { const b = q("seat-submit"); if (!b || b.disabled) return null; const words = b.textContent!; return { words, kind: /^(Close|Flip|Buy|Short)/.exec(words)?.[1] ?? "?", usd: money(words), worst: text("seat-worst")!, pays: money(text("seat-pays")) }; };
const down = () => { spot += 200; const b = q("seat-submit")!; fireEvent.pointerDown(b, { clientX: spot, clientY: spot }); return b; };
beforeEach(() => { sent = []; acc.wallet = k(); acc.tokenBalance = 5_000n * U; clock += 1_000_000; vi.spyOn(performance, "now").mockImplementation(() => clock); vi.spyOn(HTMLElement.prototype, "getClientRects").mockImplementation(() => [{}] as unknown as DOMRectList); });
afterEach(() => { cleanup(); __forgetTypedForTest(); vi.restoreAllMocks(); });

describe("the very order that stood there", () => {
  it("an opening: size, limit and money are those of the finger, also when the price has moved a little for the better", () => {
    const r = render(<Page w={start} />); type("seat-money", "100"); clock += CALM_MS; const said = says()!, b = down(); r.rerender(<Page w={{ ...start, px: (P * 990n) / 1000n }} />); expect(text("seat-worst")).not.toBe(said.worst); fireEvent.click(b);
    expect(sent).toHaveLength(1); expect(tokenLimitText(sent[0]!.worst, true, per)).toBe(said.worst); expect(Number((sent[0]!.qty * P) / U) / 1e6).toBeCloseTo(said.usd, 1); expect(sent[0]!.paid).toBe(100n * U);
  });
  it("an opening whose limit the price has passed: nothing goes, and no money before it", () => {
    const r = render(<Page w={start} />); type("seat-money", "100"); clock += CALM_MS; const b = down(); r.rerender(<Page w={{ ...start, px: (P * 1019n) / 1000n }} />); fireEvent.click(b); expect(sent).toEqual([]); expect(text("seat-held")).toBe("The price has just moved past this order's limit, so nothing was sent. Look at it and press again.");
  });
  it("the size cost jumps under the finger (the vault is a tenth): the order would fill past its limit, so it is asked again", () => {
    const r = render(<Page w={start} />); type("seat-money", "500"); clock += CALM_MS; const said = says()!, b = down(); r.rerender(<Page w={{ ...start, lp: limits.lpEquity / 10n }} />); fireEvent.click(b); for (const o of sent) expect(tokenLimitText(o.worst, true, per)).toBe(said.worst);
  });
  it("a close in dollars: the limit is the one of the finger", () => {
    const w = { ...start, held: U, free: 100n * U, buys: false }, r = render(<Page w={w} />); type("seat-size-input", "50"); clock += CALM_MS; const said = says()!, b = down(); r.rerender(<Page w={{ ...w, px: (P * 982n) / 1000n }} />); fireEvent.click(b);
    expect(sent).toMatchObject([{ reduceOnly: true, buys: false, qty: U / 2n, worst: (P * 97n) / 100n }]); expect(said.worst).toBe("$97.00");
  });
  it("a close of all of it, and a little less is held when the finger comes up: nothing that is more than there is", () => {
    const w = { ...start, held: U, free: 100n * U, buys: false }, r = render(<Page w={w} />); type("seat-size-input", "100"); clock += CALM_MS; const b = down(); r.rerender(<Page w={{ ...w, held: (U * 99n) / 100n }} />); fireEvent.click(b); for (const o of sent) expect(o.qty <= (U * 99n) / 100n).toBe(true);
  });
  it("the box goes from the page and is back with another order: a pause", () => {
    const w = { ...start, held: U, free: 100n * U, buys: false }, r = render(<Page w={w} />); type("seat-size-input", "50"); clock += 5_000; expect(says()!.words).toBe("Close $50.00 of your long"); r.rerender(<Page w={{ ...w, here: false }} />); clock += 300; r.rerender(<Page w={{ ...w, held: (U * 4n) / 10n }} />); expect(says()!.kind).toBe("Flip");
    clock += 100; fireEvent.click(down()); expect(sent).toEqual([]); clock += CALM_MS; fireEvent.click(down()); expect(sent).toHaveLength(1);
  });
  it("the line of a position opens the sheet and is never the close itself, whatever has become of the close", () => {
    const w = { ...start, held: U, free: 100n * U }, page = (o: object = {}, i: object = {}) => <SeatTicket it={{ ...item(w), ...i } as MarketItem} d={{ ...desk(w), ...o } as unknown as SeatDesk} buys setBuys={() => {}} />, r = render(page()), asked = { asked: true, forced: false, askQty: 0n, askTime: 0n, askSlot: 990n, ownSlot: 990n, keys: [], portfolio: at, seq: 1n }, v = desk(w).view!;
    for (const [o, i, word] of [[{}, {}, null], [{ stuck: true }, {}, "not closed"], [{ byWallet: true }, {}, "servers away"], [{ view: { ...v, seat: asked } }, {}, "close is asked"], [{ view: { ...v, seat: { ...asked, askSlot: 700n, ownSlot: 700n } } }, {}, "close did not fill"], [{}, { status: 2, coreState: { ...F.market, maxOi: U, oiLong: U, oiShort: U, rawBasisLong: U, rawBasisShort: U, status: 2 } }, "has ended"], [{ stuck: true }, { unlisted: true }, "not closed"]] as const) {
      r.rerender(page(o, i)); expect([text("seat-open-word"), !!q("seat-open-close"), document.querySelectorAll("[data-testid^=seat-close],[data-testid^=seat-ask],[data-testid=seat-clear]").length]).toEqual([word, true, 0]); }
  });
  it("the market is taken from the list while a part is chosen: the same box, the same part, and a pause for the price", () => {
    const closed: number[] = [], w = { ...start, held: U, free: 100n * U }, page = (o: Partial<World>, unlisted = false) => { const x = { ...w, ...o }; return <SeatClose it={{ ...item(x), unlisted } as unknown as MarketItem} d={{ ...desk(x), close: async (_: bigint, s: number) => { closed.push(s); return true; } } as unknown as SeatDesk} />; }, r = render(page({}));
    const tap = () => { fireEvent.pointerDown(q("seat-close")!, { clientX: (spot += 200), clientY: spot }); fireEvent.click(q("seat-close")!); }; fireEvent.click(q("seat-close-50")!); clock += 5_000; expect(text("seat-close")).toBe("Close 50%, $50.00"); const was = q("seat-close");
    r.rerender(page({ px: (P * 9n) / 10n }, true)); expect(q("seat-close")).toBe(was); expect(text("seat-close")).toBe("Close 50%, $45.00"); clock += 100; tap(); expect(closed).toEqual([]); clock += CALM_MS; tap(); expect(closed).toEqual([50]);
  });
  it("the same line pressed by the person, and its page goes as the sheet opens: the close in the sheet waits for nobody", () => {
    const closed: number[] = [], w = { ...start, held: U, free: 100n * U }, d = { ...desk(w), close: async (_: bigint, s: number) => { closed.push(s); return true; } } as unknown as SeatDesk, r = render(<SeatTicket it={item(w)} d={d} buys setBuys={() => {}} onClose={() => {}} />); clock += 5_000;
    fireEvent.click(q("seat-open-close")!); r.rerender(<></>); r.rerender(<SeatClose it={item(w)} d={d} />); clock += 450; fireEvent.pointerDown(q("seat-close")!, { clientX: (spot += 200), clientY: spot }); fireEvent.click(q("seat-close")!); expect(closed).toEqual([100]);
  });
  it.each([["a finger that slides off", (b: Element) => { fireEvent.pointerDown(b, { pointerId: 7, clientX: (spot += 200), clientY: spot }); fireEvent.pointerUp(document.body, { pointerId: 7 }); }], ["a finger that the page takes for a scroll", (b: Element) => { fireEvent.pointerDown(b, { pointerId: 7, clientX: (spot += 200), clientY: spot }); fireEvent.pointerCancel(b, { pointerId: 7 }); }], ["a key that is let go elsewhere", (b: Element) => { fireEvent.keyDown(b, { key: " " }); fireEvent.keyUp(document.body, { key: " " }); }]])("%s has begun nothing: a press by a switch or a screen reader later has the limit that stands there then", async (_, away) => {
    const w = { ...start, held: U, free: 100n * U, buys: false }, page = (px: bigint) => <Page w={{ ...w, px }} />, r = render(page(P)); type("seat-size-input", "50"); clock += 5_000; away(q("seat-submit")!); await new Promise((x) => setTimeout(x, 600)); r.rerender(page((P * 1_015n) / 1_000n)); clock += 5_000;
    fireEvent.click(q("seat-submit")!); expect(sent).toHaveLength(1); expect(tokenLimitText(sent[0]!.worst, false, per)).toBe(text("seat-worst")); expect(sent[0]!.worst).toBeGreaterThan((P * 98n) / 100n);
  });
  it.each([["Space is held and another key goes up", (b: Element) => { fireEvent.keyDown(b, { key: " " }); fireEvent.keyUp(b, { key: "Shift" }); }], ["a finger is down and another one goes up", (b: Element) => { fireEvent.pointerDown(b, { pointerId: 7, clientX: (spot += 200), clientY: spot }); fireEvent.pointerUp(document.body, { pointerId: 8 }); }],
    ["a finger slid off and is down again within half a second", (b: Element) => { for (const up of [true, false]) { fireEvent.pointerDown(b, { pointerId: 7, clientX: (spot += 200), clientY: spot }); if (up) fireEvent.pointerUp(document.body, { pointerId: 7 }); } }]])("%s: it is still down, and what was said then is what is sent", async (_, press) => {
    const w = { ...start, held: U, free: 100n * U, buys: false }, page = (px: bigint) => <Page w={{ ...w, px }} />, r = render(page(P)); type("seat-size-input", "50"); clock += 5_000; const said = text("seat-worst"); press(q("seat-submit")!); await new Promise((x) => setTimeout(x, 600)); r.rerender(page((P * 1_015n) / 1_000n)); expect(text("seat-worst")).not.toBe(said);
    fireEvent.click(q("seat-submit")!); expect(tokenLimitText(sent[0]!.worst, false, per)).toBe(said);
  });
  it("a click that comes a moment after the finger went up is still its press", async () => {
    const w = { ...start, held: U, free: 100n * U, buys: false }, page = (px: bigint) => <Page w={{ ...w, px }} />, r = render(page(P)); type("seat-size-input", "50"); clock += 5_000; const said = text("seat-worst"), b = q("seat-submit")!; fireEvent.pointerDown(b, { pointerId: 7, clientX: (spot += 200), clientY: spot }); fireEvent.pointerUp(b, { pointerId: 7 }); r.rerender(page((P * 1_015n) / 1_000n)); await new Promise((x) => setTimeout(x, 100));
    fireEvent.click(b); expect(tokenLimitText(sent[0]!.worst, false, per)).toBe(said);
  });
  it("what the person turns or types while the button is off is no change of its own: no pause", () => {
    const r = render(<Page w={start} />); type("seat-money", "100"); clock += 5_000; r.rerender(<Page w={{ ...start, buys: false }} />); clock += 50; fireEvent.click(down()); expect(sent).toMatchObject([{ buys: false }]); sent = [];
    r.rerender(<Page w={{ ...start, room: 1n }} />); expect(q("seat-submit")!.disabled).toBe(true); type("seat-money", "50"); clock += 5_000; r.rerender(<Page w={start} />); clock += 50; fireEvent.click(down()); expect(sent).toMatchObject([{ paid: 50n * U }]);
  });
  it("a double tap that is held back is called one", () => {
    render(<><button data-testid="bar">Long</button><Page w={start} /></>); type("seat-money", "100"); clock += 5_000; const t = (id: string) => { fireEvent.pointerDown(q(id)!, { clientX: 5, clientY: 5 }); fireEvent.click(q(id)!); }; t("bar"); clock += 200; t("seat-submit"); expect(sent).toEqual([]); expect(text("seat-held")).toBe("That was the second tap of a double tap, so nothing was sent. Press again.");
  });
});

describe("whatever changes, in any order: what was said is what is sent, or nothing", () => {
  const rng = (s: number) => () => { s |= 0; s = (s + 0x6d2b79f5) | 0; let t = Math.imul(s ^ (s >>> 15), 1 | s); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
  const pick = <T,>(r: () => number, v: readonly T[]) => v[Math.floor(r() * v.length)]!, apart = (a: number, b: number) => Math.abs(a - b) / Math.max(a, b, 1e-9), runs = Number(process.env.PRESS_RUNS ?? 8) * 10;
  type Said = NonNullable<ReturnType<typeof says>>;
  const other = (a: Said, b: Said): boolean => a.kind !== b.kind || a.pays !== b.pays || apart(a.usd, b.usd) > (a.kind === "Flip" ? 0.27 : 0.022) || (a.kind === "Close" && apart(money(a.worst), money(b.worst)) > 0.021);
  it.each([0, 1, 2, 3])("random runs, part %s", (part) => {
    const bad: string[] = [], n = { pressed: 0, went: 0, Close: 0, Flip: 0, paid: 0, calm: 0 };
    for (let run = part; run < runs; run += 4) {
      const r = rng(90_000 + run); let w: World = { ...start, held: pick(r, [0n, 0n, U, -U, 3n * U]), free: pick(r, [0n, 100n * U, 400n * U]), buys: r() < 0.5 }; if (w.held && !w.free) w.free = 100n * U;
      const v = render(<Page w={w} />), draw = (o: Partial<World>) => { w = { ...w, ...o }; v.rerender(<Page w={w} />); }; let last: Said | null = null, turned = -1e9;
      /** `self`: it changed by itself */ const look = (self: boolean) => { const s = says(); if (!s) return; if (self && last && other(last, s)) turned = clock; last = s; };
      const person = () => {
        const x = r(); if (x < 0.15) draw({ buys: !w.buys }); else if (q("seat-money") && x < 0.75) type("seat-money", pick(r, ["10", "50", "100", "400", "1000"])); else if (q("seat-lever") && !q("seat-lever")!.disabled) type("seat-lever", pick(r, ["1", "2", "3.5", "5"]));
        else if (q("seat-size-input")) { if (x < 0.4) type("seat-size-input", pick(r, ["20", "50", "150", "0.5"])); else if (x < 0.75) fireEvent.click(q(`seat-share-${pick(r, [25, 50, 100])}`)!); else fireEvent.click(q("seat-size-unit")!); } last = null; look(false);
      };
      const itself = () => {
        const x = r(); if (x < 0.45) { const px = (w.px * pick(r, [999n, 1002n, 995n, 1004n, 1009n, 990n, 1015n, 981n, 1025n, 960n, 1100n, 600n])) / 1000n; draw({ px: px < P / 5n || px > P * 5n ? P : px }); } else if (x < 0.52) draw({ spread: pick(r, [0n, P / 500n, P / 100n]) });
        else if (x < 0.65) { const held = pick(r, [0n, w.held, (w.held * 99n) / 100n, w.held / 2n, 2n * w.held, -w.held, U]); draw({ held, free: held && !w.free ? 100n * U : w.free, seq: w.seq + 1n }); } else if (x < 0.72) draw({ free: w.held ? 100n * U : pick(r, [0n, 50n * U, 100n * U]), seq: w.seq + 1n }); else if (x < 0.8) draw({ room: pick(r, [6_000_000n, 60_000_000n, 1_500_000n]) });
        else if (x < 0.85) draw({ lp: pick(r, [limits.lpEquity, limits.lpEquity / 3n]) }); else if (x < 0.9) { draw({ busy: true }); clock += pick(r, [30, 900]); draw({ busy: false }); } else if (x < 0.95) { draw({ here: false }); clock += pick(r, [30, 900]); draw({ here: true }); } else { acc.tokenBalance = pick(r, [5_000n * U, 60n * U]); draw({}); } look(true);
      };
      for (let j = 0; j < 10; j++) {
        if (j === 0 || r() < 0.3) person(); for (let i = 0; i < 3 && text("seat-submit") === "Enter an amount"; i++) person(); if (r() < 0.6) itself(); clock += pick(r, [10, 100, 400, 690, 800, 3_000]); const said = says(); if (!said) continue;
        const buys = w.buys, base = Number(buys ? w.px + w.spread : w.px - w.spread), just = clock - turned < CALM_MS - 1, b = down(); n.pressed++; if (just) n.calm++; for (let i = Math.floor(r() * 3); i > 0; i--) { clock += pick(r, [10, 80, 900]); itself(); } sent = []; if (b.isConnected) fireEvent.click(b); look(false);
        for (const o of sent) {
          n.went++; if (said.kind in n) n[said.kind as "Close"]++; if (o.paid) n.paid++; const id = `${run}/${j} "${said.words}" ${said.worst} ${said.pays}`, size = Number(o.held < 0n ? -o.held : o.held), opens = said.kind === "Flip" ? Number(o.qty) - size : Number(o.qty);
          if (just) bad.push(`${id}: it had changed ${clock - turned} ms before`); if (tokenLimitText(o.worst, buys, per) !== said.worst) bad.push(`${id}: limit ${o.worst}`); if (o.buys !== buys || !!o.reduceOnly !== (said.kind === "Close")) bad.push(`${id}: another kind`);
          if (Math.abs(Number(o.paid) / 1e6 - said.pays) > 0.006) bad.push(`${id}: paid ${o.paid}`); if (Math.abs((opens * base) / 1e12 - said.usd) > 0.02 + said.usd * 0.001) bad.push(`${id}: ${opens} contracts at ${base}`); if (said.kind === "Close" && Number(o.qty) > size) bad.push(`${id}: more than is held`);
        }
      }
      // nobody is kept waiting: when nothing changes any more, a press on a button that is on goes out
      clock += 5_000; if (says()) { sent = []; fireEvent.click(down()); if (sent.length !== 1) bad.push(`${run}: held back, "${says()?.words}" ${text("seat-held")}`); } cleanup(); __forgetTypedForTest(); acc.tokenBalance = 5_000n * U;
    }
    if (process.env.PRESS_LOG) appendFileSync(process.env.PRESS_LOG, `the order box, runs ${part}, ${part + 4} ... below ${runs}: ${JSON.stringify({ ...n, wrong: bad.length })}\n`); expect(bad.slice(0, 12)).toEqual([]); expect(Math.min(n.went, n.Close, n.Flip, n.paid, n.calm)).toBeGreaterThan(0);
  }, 120_000);
});
