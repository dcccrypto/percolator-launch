/**
 * J9: click-to-position stage timeline for one order from the trade ticket.
 *
 * In memory only: stage names and milliseconds since the order's submit click. No RPC, no network, no
 * addresses, no keys, no signatures. Each mark is one performance.now() and one array push, so it cannot slow
 * the flow. A mark with no order in flight is a no-op (closes, deposits and other sendTx callers are untouched).
 *
 * Read by the latency harness (e2e-v22-live/latency.mts) from window.__percTradeTimelines.
 */

export type TradeStage =
  | "click" // the ticket's submit button
  | "modal" // confirm screen opened
  | "confirm" // confirm clicked
  | "submit" // ticket checks passed, trade() called
  | "accounts" // taker/LP/matcher accounts resolved
  | "reads" // identity, fee cap, leverage guard, portfolio read done
  | "tails" // v2.2 market tails appended
  | "heal" // self-heal plan done
  | "sim" // pre-sign simulation done
  | "presign" // caller's pre-sign check (busy-side fee) done
  | "wallet-open" // wallet asked to sign
  | "signed" // wallet returned
  | "sent" // broadcast accepted by the RPC
  | "confirmed" // confirmation seen
  | "position-shown" // the ticket's position changed after the send
  | "ready"; // ticket back to idle

export interface TradeTimeline {
  id: number;
  /** Epoch ms of the click (for joining with an external RPC trace). */
  startEpochMs: number;
  /** First time each stage was reached, ms since the click. */
  stages: Partial<Record<TradeStage, number>>;
  /** Every mark in order (retries repeat stages). */
  marks: Array<[TradeStage, number]>;
  closed: boolean;
}

const MAX_KEPT = 300;
/** An order still open after this long is abandoned (the next mark does nothing). */
const STALE_MS = 10 * 60_000;

let seq = 0;
let active: { t0: number; tl: TradeTimeline } | null = null;
const kept: TradeTimeline[] = [];

function now(): number {
  return typeof performance !== "undefined" && typeof performance.now === "function" ? performance.now() : Date.now();
}

function expose(): void {
  if (typeof window === "undefined") return;
  (window as unknown as { __percTradeTimelines?: TradeTimeline[] }).__percTradeTimelines = kept;
}

/** Starts a new order's timeline at the submit click (an unfinished earlier one is closed as it is). */
export function tlBegin(): void {
  if (active) active.tl.closed = true;
  const tl: TradeTimeline = { id: ++seq, startEpochMs: Date.now(), stages: { click: 0 }, marks: [["click", 0]], closed: false };
  active = { t0: now(), tl };
  kept.push(tl);
  if (kept.length > MAX_KEPT) kept.splice(0, kept.length - MAX_KEPT);
  expose();
}

/** Records a stage for the order in flight. No-op without one. */
export function tlMark(stage: TradeStage): void {
  const a = active;
  if (!a || a.tl.closed) return;
  const t = Math.round((now() - a.t0) * 10) / 10;
  if (t > STALE_MS) {
    a.tl.closed = true;
    active = null;
    return;
  }
  a.tl.marks.push([stage, t]);
  if (a.tl.stages[stage] === undefined) a.tl.stages[stage] = t;
}

/** True when the order in flight has reached `stage`. */
export function tlHas(stage: TradeStage): boolean {
  return !!active && !active.tl.closed && active.tl.stages[stage] !== undefined;
}

/** Ends the order in flight (after `ready`, an error or a cancel). */
export function tlEnd(): void {
  if (active) active.tl.closed = true;
  active = null;
}

/** Test-only. */
export function __resetTradeTimelines(): void {
  active = null;
  kept.length = 0;
  seq = 0;
}

export function tradeTimelines(): readonly TradeTimeline[] {
  return kept;
}
