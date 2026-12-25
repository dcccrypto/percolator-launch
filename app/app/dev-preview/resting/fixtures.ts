import { Keypair } from "@solana/web3.js";
import type { RestingView, Said } from "@/hooks/lean/addons/useResting";
import { linesOf, preview } from "@/lib/engine/addons/seat/resting-desk";
import type { Shown } from "@/lib/engine/addons/seat/resting";

const E6 = 1_000_000n, usd = (n: number) => BigInt(Math.round(n * 1e6));
export const MARK = usd(29.5);
const base = { buys: false, qty: "all" as bigint | "all", held: 3 };
const stop = (id: string, trigger: number, o: Partial<Shown> = {}): Shown => ({ id, kind: "stop", ...base, trigger: usd(trigger), above: false, worst: usd(trigger * 0.95), tone: "live", text: "Waiting for the trigger price. Held by 3 of 3 servers.", cancellable: true, ...o });
const take = (id: string, trigger: number, o: Partial<Shown> = {}): Shown => ({ id, kind: "take", ...base, trigger: usd(trigger), above: true, worst: usd(trigger * 0.99), tone: "live", text: "Waiting for the trigger price. Held by 3 of 3 servers.", cancellable: true, ...o });
const limit = (id: string, p: number, buys: boolean, qty: number, o: Partial<Shown> = {}): Shown => ({ id, kind: "limit", buys, qty: usd(qty), worst: usd(p), tone: "live", text: "Waiting for your price. Held by 3 of 3 servers.", cancellable: true, held: 3, ...o });

export const STATES: Record<string, { orders: Shown[]; away?: boolean; notes?: Record<string, string>; needsSign?: boolean; why: string }> = {
  waiting: { why: "waiting, held by 3 of 3", orders: [stop("a/1", 27), take("a/2", 36), limit("a/3", 28.5, true, 2)] },
  reached: { why: "price reached", orders: [stop("a/1", 27, { tone: "busy", text: "Price reached. Making sure it holds." }), take("a/2", 36)] },
  filled: { why: "filled", orders: [stop("a/1", 27, { tone: "done", text: "Filled.", cancellable: false, final: "chain", ends: "filled" }), take("a/2", 36, { tone: "off", text: "Ended: the position is closed.", cancellable: false, ends: "position" })] },
  cancelled: { why: "cancelled on 2 of 3 servers", orders: [stop("a/1", 27, { tone: "off", text: "Cancelled on 2 of 3 servers.", cancellable: false, final: "servers", ends: "cancelled", held: 2 }), take("a/2", 36)],
    notes: { "a/1": "Cancelled on 2 of 3 servers. Final, unless a server lies; the third is being told. Cancel with your wallet to be sure. (servers 1 and 2)" } },
  away: { why: "servers away", away: true, orders: [stop("a/1", 27, { held: 2 }), take("a/2", 36, { held: 2 }), limit("a/3", 28.5, true, 2, { held: 2 })] },
  ended: { why: "ended because the position closed", orders: [stop("a/1", 27, { tone: "off", text: "Ended: the position is closed.", cancellable: false, ends: "position" }), take("a/2", 36, { tone: "off", text: "Ended: the position is closed.", cancellable: false, ends: "position" })] },
  ten: { why: "10 orders", orders: [stop("a/1", 27), take("a/2", 36), stop("a/3", 26, { qty: usd(2), worst: usd(24.7) }), take("a/4", 38, { qty: usd(2) }), limit("a/5", 28.5, true, 2), limit("a/6", 28, true, 3), limit("a/7", 31, false, 1, { held: 1, tone: "busy", text: "Held by 1 of 3 servers. It needs 2 to fire." }), limit("a/8", 32, false, 1), take("a/9", 40, { qty: usd(1) }), stop("a/10", 25, { qty: usd(1) })] },
  empty: { why: "no orders", orders: [] },
  sign: { why: "no key on this device", needsSign: true, orders: [] },
};

export function fixtureView(state: string, say: (s: string) => void = () => {}, mark: bigint = MARK): RestingView {
  const f = STATES[state] ?? STATES.waiting, addr = Keypair.generate().publicKey, seat = { restBase: 1n << 63n, restUsed: 0n } as never;
  const desk = { address: addr, seat, slot: 1000n, mark, taken: [] as bigint[], keyEnd: 1000n + 1_500_000n };
  const ok = async (text: string): Promise<Said> => { say(text); return { tone: "good", text }; };
  return {
    orders: f.orders, count: f.orders.filter((o) => o.tone === "live" || o.tone === "busy").length, away: !!f.away, needsSign: !!f.needsSign, cannotSet: f.away ? "The price servers are away. Stops and limits cannot be set now." : null,
    busy: null, notes: f.notes ?? {}, lines: linesOf(f.orders), mark, minUsd: 5n * E6, of: addr.toBase58(),
    place: () => ok("Set. Held by 3 of 3 servers."), placeAttached: async () => [], cancel: () => ok("Cancelled on all 3 servers. Final."), cancelOnChain: () => ok("Cancelled on the chain. Final."),
    cancelAllWallet: () => ok("Cancelled on the chain. Final."), signToSee: () => ok("Here are your orders."),
    preview: (w) => preview(desk, w, 5n * E6),
  };
}
