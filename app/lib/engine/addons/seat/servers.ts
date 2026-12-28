/**
 * The line to the three price servers (pool-order IFACE v1). Everything goes to all of them and the first good answer counts; what they say is shown, but whether an order filled is
 * decided by the chain (flow.ts reads the seat). No single server can move the price shown, stop an order or call one dead.
 */
import type { PublicKey } from "@solana/web3.js";
import { ORDER_GAP, orderMessage, type Order } from "./orders";
import type { TradeKey } from "./keys";
import { REFUSED, codeText, noText } from "./words";

export interface Socket { readyState: number; send(s: string): void; close(): void; onopen: (() => void) | null; onmessage: ((e: { data: unknown }) => void) | null; onclose: (() => void) | null; onerror: ((e: unknown) => void) | null }
/** `portfolio` null: the wallet has no seat here yet, only the pool's price is asked for */
export interface Desk { pool: PublicKey; seat: PublicKey; portfolio: PublicKey | null }
export interface Fill { sig: string; slot: bigint; px: bigint; qty: bigint; exit: boolean }
export type Outcome = { kind: "filled"; fill: Fill } | { kind: "refused"; why: string; text: string } | { kind: "late"; /** what two servers said while it could still fill */ why?: string } | { kind: "away" };
/** what the servers say now about one pool; null = fewer than two of them have said it */
export interface LaneState { alive: number; /** nothing can be filled now */ away: boolean; /** and that is because they do not know the pool (yet): a market made a moment ago */ unknown?: boolean; slot: bigint | null; prices: bigint[]; capUsd: bigint | null; minUsd: bigint | null }

/** `sinceSeen`: the price has not changed since this page first heard it, so it is "for at least" that long */
export interface PriceTimes { answered: number | null; priced: number | null; changed: number | null; sinceSeen: boolean }

export const AWAY_MS = 3_000, HELLO_MS = 1_000, PRICE_LIVES_MS = 10_000, NEED = 2;
/** a server that did not know a pool is asked again every HELLO_MS; its last answer counts this long */
const UNKNOWN_MS = 6_000;
/** pools greeted at most per HELLO_MS. A server takes 10 messages a second from one page, orders included: greetings must never be why an order is told "busy" */
export const GREET_MAX = 6;
/**
 * A price on show is called stopped when two servers have not spoken of it for this long, or say themselves that it is this old. The servers look at a token's pools each 3 s and date a look 3.6 s back
 * (whoever came before that is served by it), so a good price is 3.6 to 7.5 s old; at 12 s, where they stop using it themselves, one look has failed and the next too
 */
export const QUIET_MS = 4_000, PRICE_OLD_MS = 12_000;
/** an order lives this many slots (about 16 s; the program takes at most 50). The servers wait up to 6 s of it for a price */
export const LIFE = 40n;
/** an order without any answer is given up after this long when no server tells the slot either */
const SILENT_MS = 30_000;
/** two servers said "never" for different reasons: so long the third may still say which of the two it is */
const THIRD_MS = 400;
const isNumber = (w: string | undefined) => w === "number" || w === "1045";

interface Said { slot: bigint | null; price: bigint; capUsd: bigint; minUsd: bigint; at: number; /** how old the price was at the server when it said so; 0 = it does not say */ old: number }
interface Line { url: string; ws: Socket | null; up: boolean; downAt: number; tries: number; slot: bigint | null; slotAt: number; pools: Map<string, Said>; /** when it last answered a greeting with "I do not serve that pool" (it does not say which) */ unknownAt: number }
/** `held`: two servers refuse it with this word, but it may still fill */
type Hear = (s: "sent" | "filling" | "held", sig?: string, steps?: unknown) => void;
type Running = { /** `<id>/<first 8 bytes of the signature>`: a refused number is used again, and a late answer to the order before must not end this one */ job: string; no: Map<number, string>; /** the servers that said "never": they have not signed it and will not */ never: Set<number>; /** one says that it has sent it, so that two have signed */ sent?: boolean; last: bigint; stage?: Hear; end: (o: Outcome) => void };

const big = (v: unknown): bigint | null => { try { return typeof v === "string" && /^\d{1,20}$/.test(v) ? BigInt(v) : typeof v === "number" && Number.isSafeInteger(v) && v >= 0 ? BigInt(v) : null; } catch { return null; } };
const sorted = (v: bigint[]) => v.sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));

/** the reason that two servers name; one alone is not believed */
const shared = (words: readonly string[]) => words.find((v, i) => words.indexOf(v) !== i);
export const whyText = (why: string | undefined): string => (why === undefined ? REFUSED : /^\d+$/.test(why) ? codeText(Number(why)) : noText(why));
const late = (r: Running): Outcome => { const why = shared([...r.no.values()]); return { kind: "late", ...(why ? { why } : {}) }; };

export class Lane {
  private lines: Line[];
  private desks = new Map<string, { d: Desk; users: number }>();
  /** pools whose price is only shown: greeted in turn with what GREET_MAX leaves */
  private shown = new Map<string, { pool: PublicKey; users: number; since: number }>();
  /** since when the price for the eye is what it is. `seen`: it was so when this page first heard it, how long before is not known */
  private still = new Map<string, { px: bigint; at: number; seen: boolean }>();
  private turn = 0;
  private running = new Map<string, Running>();
  private hears = new Set<() => void>();
  private timer: ReturnType<typeof setInterval> | null = null;
  private closed = true;
  /** opened by a script, and nobody has looked yet */
  private ahead = false;
  constructor(urls: readonly string[], private make: (url: string) => Socket = (u) => new WebSocket(u) as unknown as Socket, private now: () => number = () => Date.now()) {
    this.lines = urls.map((url) => ({ url, ws: null, up: false, downAt: this.now(), tries: 0, slot: null, slotAt: 0, pools: new Map(), unknownAt: -Infinity }));
  }

  /** looks after one seat until the returned function is called; the sockets are open as long as anybody looks */
  open(d: Desk): () => void {
    this.firstLook();
    const id = d.seat.toBase58(), had = this.desks.get(id);
    if (had) { had.users++; had.d = d; } else this.desks.set(id, { d, users: 1 });
    this.start();
    this.lines.forEach((l) => this.hello(l, d));
    let done = false;
    return () => {
      if (done) return; done = true;
      const x = this.desks.get(id); if (x && --x.users === 0) this.desks.delete(id);
      this.stop();
    };
  }
  /** keeps the price of one pool coming, for the eye only, until the returned function is called */
  watch(pool: PublicKey, /** by a script, before anybody looks */ ahead = false): () => void {
    if (!ahead) this.firstLook(); else if (this.closed) this.ahead = true;
    const id = pool.toBase58(), had = this.shown.get(id);
    if (had) had.users++; else this.shown.set(id, { pool, users: 1, since: this.now() });
    this.start();
    if (!had && this.shown.size <= GREET_MAX && !this.held(id)) this.lines.forEach((l) => this.hello(l, { pool, seat: pool, portfolio: null }));
    let done = false;
    return () => { if (done) return; done = true; const x = this.shown.get(id); if (x && --x.users === 0) this.shown.delete(id); this.stop(); };
  }
  /** a server has told a slot, or refused */
  private met(): boolean { return this.lines.some((l) => l.tries > 0 || l.slot !== null); }
  /**
   * The line may be opened ahead of the page (prices-ahead.ts). Then the times after which it says "away" and "stopped" count from the first who looks, once: whoever comes after him (another market, a wallet) moves
   * nothing. Not when a server has told a slot or refused by then: that is known, and nothing is waited for anew; one that refused is asked again at once, as a line opened now would do
   */
  private firstLook() {
    if (!this.ahead) return; this.ahead = false;
    if (this.met()) return this.lines.forEach((l) => this.dial(l));
    const t = this.now(); this.lines.forEach((l) => { if (!l.up) l.downAt = t; }); this.shown.forEach((x) => { x.since = t; });
  }
  private start() { if (!this.closed) return; this.closed = false; this.lines.forEach((l) => { l.downAt = this.now(); this.dial(l); }); this.timer = setInterval(() => this.tick(), HELLO_MS); }
  private stop() { if (this.desks.size || this.shown.size) return; this.closed = true; this.ahead = false; if (this.timer) clearInterval(this.timer); this.timer = null; this.lines.forEach((l) => { l.up = false; l.ws?.close(); l.ws = null; }); }
  private held(pool58: string) { for (const { d } of this.desks.values()) if (d.pool.toBase58() === pool58) return true; return false; }
  subscribe(f: () => void): () => void { this.hears.add(f); return () => { this.hears.delete(f); }; }
  private tell() { this.hears.forEach((f) => f()); }
  /** the seats at every turn, the pools that are only shown one after the other */
  private round(): Desk[] {
    const seats = [...this.desks.values()].map((x) => x.d), rest = [...this.shown.values()].filter((x) => !this.held(x.pool.toBase58())), n = Math.min(rest.length, Math.max(1, GREET_MAX - seats.length));
    const now = Array.from({ length: n }, (_, i) => rest[(this.turn + i) % rest.length]!); this.turn = rest.length ? (this.turn + n) % rest.length : 0;
    return [...seats, ...now.map(({ pool }) => ({ pool, seat: pool, portfolio: null }))];
  }
  private tick() { const all = this.round(); this.lines.forEach((l) => all.forEach((d) => this.hello(l, d))); this.tell(); }
  /** a page that was in the background is behind (timers sleep there): asks at once */
  wake() { if (!this.closed) this.tick(); }
  private hello(l: Line, d: Desk) { this.say(l, { t: "hello", pool: d.pool.toBase58(), ...(d.portfolio ? { seat: d.seat.toBase58(), portfolio: d.portfolio.toBase58() } : {}) }); }
  private say(l: Line, x: unknown): boolean { if (!l.up || !l.ws) return false; try { l.ws.send(JSON.stringify(x)); return true; } catch { return false; } }

  private dial(l: Line) {
    if (this.closed || l.ws) return;
    let ws: Socket; try { ws = this.make(l.url); } catch { return; }
    l.ws = ws;
    ws.onopen = () => { if (l.ws !== ws) return; l.up = true; l.tries = 0; this.round().forEach((d) => this.hello(l, d)); this.tell(); };
    ws.onerror = () => {};
    ws.onclose = () => {
      if (l.ws !== ws) return;
      l.ws = null; if (l.up) l.downAt = this.now(); l.up = false; this.tell();
      setTimeout(() => this.dial(l), Math.min(5_000, 300 * 2 ** l.tries++));
    };
    ws.onmessage = (e) => { if (l.ws === ws) this.hear(this.lines.indexOf(l), String(e.data)); };
  }

  private hear(from: number, text: string) {
    let x: Record<string, unknown>; try { x = JSON.parse(text) as Record<string, unknown>; } catch { return; } if (!x || typeof x !== "object") return;
    const l = this.lines[from], slot = big(x.slot);
    if ((x.t === "slot" || x.t === "ready") && slot !== null) { l.slot = slot; l.slotAt = this.now(); this.expire(); }
    if (x.t === "ready" && typeof x.pool === "string") { const price = big(x.price) ?? 0n; l.pools.set(x.pool, { slot, price, capUsd: big(x.capUsd) ?? 0n, minUsd: big(x.minUsd) ?? 0n, at: this.now(), old: typeof x.ageMs === "number" && x.ageMs > 0 ? x.ageMs : 0 }); }
    if (x.t === "no" && x.id === "" && x.code === "pool") l.unknownAt = this.now();
    const r = typeof x.id === "string" ? this.running.get(x.id) : undefined;
    if (r && (x.job === undefined || x.job === r.job)) {
      if (x.t === "sent") { r.sent = true; r.stage?.("filling", typeof x.sig === "string" ? x.sig : undefined, x.steps); }
      else if (x.t === "done") { const px = big(x.px), qty = big(x.qty); if (typeof x.sig === "string" && px !== null && qty !== null) r.end({ kind: "filled", fill: { sig: x.sig, slot: slot ?? 0n, px, qty, exit: x.exit === true } }); }
      // a fill needs two signatures of three, and a server can refuse after it has signed. "never" is: not signed and never will be. Two of them leave one signature at most, so nothing can fill, whatever the third says or when it is
      // down; not when one says that it was sent, because then somebody is wrong. Else the chain has to be past its last slot (flow.ts)
      else if (x.t === "no" || x.t === "failed") {
        r.no.set(from, String(x.t === "no" ? x.code : x.error)); if (x.t === "no" && x.never === true && x.job === r.job) r.never.add(from); else r.never.delete(from); const words = [...r.no.values()], why = shared(words);
        if (words.filter(isNumber).length >= NEED) r.end({ kind: "refused", why: "number", text: noText("number") });
        else if (r.never.size >= NEED && !r.sent) { const id = x.id as string, end = () => { const w = shared([...r.no.values()]); r.end({ kind: "refused", why: w ?? "none", text: whyText(w) }); }; if (why || r.no.size === this.lines.length) end(); else setTimeout(() => { if (this.running.get(id) === r && r.never.size >= NEED && !r.sent) end(); }, THIRD_MS); }
        else if (why) r.stage?.("held", why);
      }
    }
    this.tell();
  }
  private expire() { const s = this.slot(); if (s !== null) for (const r of [...this.running.values()]) if (s > r.last + 1n) r.end(late(r)); }

  /** the slot that at least two servers have reached */
  slot(): bigint | null { const v = sorted(this.lines.flatMap((l) => (l.up && l.slot !== null && this.now() - l.slotAt < PRICE_LIVES_MS ? [l.slot] : []))); return v.length >= NEED ? v[v.length - NEED] : null; }
  /** how long a server's word on a pool counts: longer when many pools are asked for in turn */
  private quiet(): number { return Math.max(QUIET_MS, 3 * Math.ceil(this.shown.size / Math.max(1, GREET_MAX - this.desks.size)) * HELLO_MS); }
  /**
   * What the price servers say a pool's price is now, in rising order: the ONE reading that the number on the page, the chart, the ticket and the limit of a signed order come from. A word counts
   * while it and the price in it are young and another server says nearly the same; fewer than two such words are no price.
   */
  pricesNow(pool: PublicKey, /** for the eye alone: so much older may it be */ more = 0): bigint[] {
    // a seat's pool is asked for at every turn, however many pools are only shown: nothing is stretched for it. What is stretched is how long a word may stand, never how old its price may be
    const k = pool.toBase58(), t = this.now(), quiet = this.held(k) ? QUIET_MS : this.quiet();
    const v = agreed(sorted(this.lines.flatMap((l) => { const s = l.up ? l.pools.get(k) : undefined; return s && s.price > 0n && s.old < PRICE_OLD_MS && t - s.at < quiet && s.old + (t - s.at) < PRICE_OLD_MS + more ? [s.price] : []; })));
    return v.length >= NEED ? v : [];
  }
  /** The price for the eye: the middle one of those. "stopped" as soon as there is none. With so many pools in sight that each has its turn more seldom, the word on one may be older by as much: a price is not called stopped because of how many positions somebody has. No order reads it: `state` keeps the limit */
  live(pool: PublicKey): { px: bigint | null; state: "live" | "wait" | "stopped" | "none" } {
    const k = pool.toBase58(), t = this.now(), v = this.pricesNow(pool, this.held(k) ? 0 : Math.max(0, this.quiet() / 3 - QUIET_MS));
    if (v.length) { const px = middle(v), was = this.still.get(k); if (was?.px !== px) this.still.set(k, { px, at: t, seen: !was }); return { px, state: "live" }; }
    // read while the page is being drawn, a moment before it says that it looks: its time has not begun
    const early = this.ahead && !this.met();
    if ((early || t - (this.shown.get(k)?.since ?? t) < this.quiet()) && !this.lines.some((l) => l.pools.has(k))) return { px: null, state: "wait" };
    // two servers are there and none has ever named this pool: it is not one of theirs
    return { px: null, state: this.lines.filter((l) => l.up).length >= NEED && !this.lines.some((l) => l.pools.has(k)) ? "none" : "stopped" };
  }
  /**
   * When a server last spoke of this pool, how old the newest price was that it named (its own word for it, plus the time since), and since when the shown price is the same. All on this device's
   * clock, null = not known. To look at only: a price that stands still while the servers answer is a quiet pool, one without answers is no price.
   */
  times(pool: PublicKey): PriceTimes {
    this.live(pool); // the shown price of this moment is the one the last time is about
    const k = pool.toBase58(), said = this.lines.flatMap((l) => { const s = l.pools.get(k); return s && s.price > 0n ? [s] : []; }), m = this.still.get(k);
    return { answered: said.length ? Math.max(...said.map((s) => s.at)) : null, priced: said.length ? Math.max(...said.map((s) => s.at - s.old)) : null, changed: m?.at ?? null, sinceSeen: m?.seen ?? false };
  }
  state(pool: PublicKey): LaneState {
    const alive = this.lines.filter((l) => l.up).length, k = pool.toBase58();
    const saidBy = (l: Line) => { const s = l.up ? l.pools.get(k) : undefined; return s && this.now() - s.at < PRICE_LIVES_MS ? [s] : []; }, said = this.lines.flatMap(saidBy);
    const unknown = this.lines.filter((l) => l.up && !saidBy(l).length && this.now() - l.unknownAt < UNKNOWN_MS).length >= NEED;
    // what two servers stand behind: of three the middle one, of two the lower. One server alone can neither close a market nor open it wider
    const low = (f: (s: Said) => bigint) => (said.length >= NEED ? sorted(said.map(f))[said.length - NEED] : null);
    const early = this.ahead && !this.met(), down = early ? 0 : this.lines.filter((l) => !l.up && this.now() - l.downAt >= AWAY_MS).length;
    // two of three gone for 3 s: with only one left nothing can be filled
    return { alive, away: unknown || this.lines.length - down < NEED, ...(unknown ? { unknown } : {}), slot: this.slot(), prices: this.pricesNow(pool), capUsd: low((s) => s.capUsd), minUsd: low((s) => s.minUsd) };
  }

  /** Signs and sends one order; ends when it filled, when two of the three servers say that they never signed it and never will, or when it can no longer land. */
  async send(d: Desk & { portfolio: PublicKey }, o: Order, key: TradeKey, stage?: Hear): Promise<Outcome> {
    const id = `${o.seat.toBase58()}/${o.seq}`;
    if (this.running.has(id)) return { kind: "refused", why: "number", text: noText("number") };
    const bytes = orderMessage(o), sig = Buffer.from(await key.sign(bytes)), msg = { t: "order", pool: d.pool.toBase58(), order: bytes.toString("base64"), sig: sig.toString("base64"), key: key.publicKey.toBase58(), portfolio: d.portfolio.toBase58() };
    return new Promise<Outcome>((ok) => {
      let timer: ReturnType<typeof setTimeout> | undefined;
      const end = (x: Outcome) => { if (!this.running.delete(id)) return; clearTimeout(timer); ok(x); };
      this.running.set(id, { job: `${id}/${sig.subarray(0, 8).toString("hex")}`, no: new Map(), never: new Set(), last: o.lastSlot, stage, end });
      const heard = this.lines.filter((l) => this.say(l, msg)).length;
      if (!heard) return end({ kind: "away" }); // one that got it may pass it on: from here on it counts as sent
      stage?.("sent");
      timer = setTimeout(() => { const r = this.running.get(id); if (r) end(late(r)); }, SILENT_MS);
    });
  }
}

const lanes = new Map<string, Lane>();
/** the servers read the same pools. Two that are further apart than this do not speak of one price, and the middle of the two would be nobody's */
export const AGREE_BPS = 500n;
const near = (low: bigint, high: bigint): boolean => (high - low) * 10_000n <= low * AGREE_BPS;
/** of prices in rising order, those that another server confirms */
const agreed = (v: readonly bigint[]): bigint[] => v.filter((p, i) => (i > 0 && near(v[i - 1]!, p)) || (i + 1 < v.length && near(p, v[i + 1]!)));
/** the middle one of prices in rising order */
export const middle = (v: readonly bigint[]): bigint => (v.length % 2 ? v[(v.length - 1) / 2]! : (v[v.length / 2 - 1]! + v[v.length / 2]!) / 2n);
/** one set of sockets for the whole app */
export function laneFor(urls: readonly string[]): Lane { const k = urls.join(" "); let l = lanes.get(k); if (!l) lanes.set(k, (l = new Lane(urls))); return l; }

/**
 * What a fill of this side starts from: the worse of the mark and the servers' prices. Any two of three may sign, so it is the second worst of three: one server that says anything
 * moves it no further than an honest one does.
 */
export function basePrice(prices: readonly bigint[], mark: bigint, buys: boolean): bigint {
  if (prices.length < NEED) return mark;
  const v = [...prices], px = buys ? v[Math.min(v.length - 1, v.length === 2 ? 1 : v.length - 2)] : v[v.length === 2 ? 0 : 1];
  return buys ? (px > mark ? px : mark) : px < mark ? px : mark;
}

/** how much worse than the mark a close would fill now, bps; 0 = not worse. After a crash the token's pool, and so the servers' price, is far ahead of the market's price */
export function closeGapBps(prices: readonly bigint[], mark: bigint, buys: boolean): bigint {
  if (mark <= 0n) return 0n;
  const px = basePrice(prices, mark, buys);
  return ((buys ? px - mark : mark - px) * 10_000n) / mark;
}
/** from here on a close is asked about first: everything beside the button counts at the mark */
export const CLOSE_ASK_BPS = 300n;
/** the price a close's limit counts from: the one that stood on the page at the press, or the one the trader has just agreed to. Null = ask first */
export function closeFrom(prices: readonly bigint[], mark: bigint, buys: boolean, sure?: bigint): bigint | null {
  return sure ?? (closeGapBps(prices, mark, buys) >= CLOSE_ASK_BPS ? null : basePrice(prices, mark, buys));
}

/** the program's own bound (RiskController gapBps): an opening needs the chain's price within the pool's spread, at most 1 %, of both signed prices */
export const GAP_MAX_BPS = ORDER_GAP;
/** the servers' own prices are here: they, not the feed account, say whether the mark is near enough for an opening */
export const pricesKnown = (prices: readonly bigint[]): boolean => prices.length >= NEED;
/** true = no two servers could sign an opening the program takes now. The chain's price is a mean of 20 s and has a speed limit, so after a jump it is behind the pools for a while */
export function tooFarApart(prices: readonly bigint[], mark: bigint, spreadBps: bigint): boolean {
  if (prices.length < NEED || mark <= 0n) return false;
  const d = (mark * (spreadBps < GAP_MAX_BPS ? spreadBps : GAP_MAX_BPS)) / 10_000n;
  return prices.filter((p) => p <= mark + d && mark <= p + d).length < NEED;
}
