"use client";

/**
 * Stop loss, take profit and limit orders of one seat, as the page needs them: the three servers' lists (every 3 s while the page is on screen), what to say after a set or a cancel,
 * and the wallet's own way out. The rules and sentences are lib/engine/addons/seat/resting.ts; the work is resting-desk.ts. This hook only holds state around them.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import useSWR, { mutate as swrMutate } from "swr";
import { useWalletCompat } from "@/hooks/useWalletCompat";
import { friendlyRpcError } from "@/lib/engine/friendly-error";
import { invalidateReads } from "@/lib/engine/poll";
import { runPlan, type AddonsContext } from "@/lib/engine/addons/context";
import type { MarketItem } from "@/lib/engine/addons/views/read";
import { readPool } from "@/lib/engine/addons/seat/read";
import { keysOf, type SeatDesk } from "./useSeat";
import { restingLaneFor } from "@/lib/engine/addons/seat/resting-lane";
import { MOST_REST_SLOTS, SLIPPAGE_BPS, type Holding, type Shown, type Wish } from "@/lib/engine/addons/seat/resting";
import { RestingBook, linesOf, type ChartLine, cancelOne, isLive, liveNumbers, placeResting, preview as previewOf, readLists, type Said, type Signer, type RestDesk } from "@/lib/engine/addons/seat/resting-desk";
import { planCancelResting } from "@/lib/engine/addons/seat/plans-resting";
import { formatUnits } from "@/lib/engine/units";

export type { Said };
export type { ChartLine };
export { linesOf };
/** what the panel, the dialog and the ticket section need; the preview page fills the same shape with fixtures */
export interface RestingView {
  /** every order known, newest state; ended ones too */ orders: Shown[];
  /** orders that are still waiting or firing: the number on the tab */ count: number;
  /** fewer than 2 of 3 servers have been up for 3 s: the orders stay on the page and will not fire */ away: boolean;
  /** no key on this browser (or it ended) and no list yet: the wallet signs once to show the orders */ needsSign: boolean;
  /** the page may set orders now: null, or why not */ cannotSet: string | null;
  /** what is happening: "cancel:<id>", "wallet", "sign" */ busy: string | null;
  /** the answer to the last cancel, by order */ notes: Record<string, string>;
  lines: ChartLine[];
  place: (w: Wish) => Promise<Said>;
  /** after a market order: waits until the position shows, then sets what was asked */
  placeAttached: (a: { holding: Holding; stop?: bigint; take?: bigint; stopSlip?: bigint; takeSlip?: bigint }) => Promise<Said[]>;
  cancel: (id: string) => Promise<Said>;
  cancelOnChain: (id: string) => Promise<Said>;
  cancelAllWallet: () => Promise<Said>;
  signToSee: () => Promise<Said>;
  /** the order that a wish makes, with the sentence if it is refused (nothing is sent) */
  preview: (w: Wish) => ReturnType<typeof previewOf>;
  /** the mark the rules count from, and the smallest order */
  mark: bigint; minUsd: bigint | null;
}

export function useResting(ctx: AddonsContext | null, it: (Pick<MarketItem, "riskCfg" | "bySeat" | "markPrice"> & { asset?: string | null }) | null, d: SeatDesk): RestingView {
  const wallet = useWalletCompat(), me = wallet.publicKey ?? null, cfg = it?.bySeat ? it.riskCfg : null, urls = ctx?.dep.orderServers;
  const pool = useSWR(ctx && cfg ? ["seat-pool", cfg.toBase58()] : null, async () => (await readPool(ctx!, cfg!)).pool, { revalidateOnFocus: false, revalidateIfStale: false }).data;
  const lane = useMemo(() => (urls && urls.length ? restingLaneFor(urls) : null), [urls]);
  const book = useRef(new RestingBook()).current;
  const at58 = d.view?.address.toBase58() ?? null;
  const [version, setVersion] = useState(0), [away, setAway] = useState(false), [needsSign, setNeedsSign] = useState(false), [busy, setBusy] = useState<string | null>(null), [notes, setNotes] = useState<Record<string, string>>({});
  const fresh = useRef(new Map<bigint, number>());
  const L = useRef<{ d: SeatDesk; it: typeof it; me: typeof me; pool: typeof pool; lane: typeof lane; wallet: typeof wallet; key: Signer | null; cannot: string | null }>({ d, it, me, pool, lane, wallet, key: null, cannot: null });
  const bump = () => setVersion((v) => v + 1);

  // this browser's key, once it is known to work; else only the wallet can sign (once, for a list)
  const [key, setKey] = useState<Awaited<ReturnType<ReturnType<typeof keysOf>["get"]>>>(null);
  useEffect(() => { let on = true; setKey(null); if (at58 && d.mayTrade) void keysOf().get(at58).then((k) => { if (on) setKey(k); }); return () => { on = false; }; }, [at58, d.mayTrade]);
  const walletSigner = (): Signer | null => { const x = L.current; return x.me && x.wallet.signMessage ? { publicKey: x.me, sign: (m) => x.wallet.signMessage!(m) } : null; };
  L.current = { ...L.current, d, it, me, pool, lane, wallet, key };
  const signer = (): Signer | null => L.current.key ?? walletSigner();

  const slot = d.lane.slot ?? d.view?.slot ?? null;
  const keyEnd = (): bigint => { const x = L.current, s = x.d.view?.seat, sl = x.d.lane.slot ?? x.d.view?.slot ?? 0n; return (s && x.d.myKey ? s.keys.find((k) => k.key.equals(x.d.myKey!))?.end : undefined) ?? sl + MOST_REST_SLOTS; };
  const taken = (): bigint[] => { const s = L.current.d.view?.seat, t = Date.now(); for (const [n, at] of fresh.current) if (t - at > 15_000) fresh.current.delete(n); return s ? [...new Set([...liveNumbers(book, s), ...fresh.current.keys()])] : []; };
  /** what the rules need, with or without a key */
  const base = () => { const x = L.current, v = x.d.view; if (!v || !x.it) return null; return { address: v.address, seat: v.seat, slot: x.d.lane.slot ?? v.slot ?? 0n, mark: x.it.markPrice, taken: taken(), keyEnd: keyEnd() }; };
  const desk = (): RestDesk | null => { const x = L.current, b = base(), s = x.key; if (!b || !x.pool || !x.lane || !s || !x.d.view || !x.d.mayTrade) return null; return { ...b, lane: x.lane, pool: x.pool, portfolio: x.d.view.seat.portfolio, signer: s }; };

  const refresh = useCallback(async (s?: Signer | null): Promise<boolean> => {
    const x = L.current, b = base(), sg = s ?? x.key; if (!b || !x.pool || !x.lane || !sg || !b.slot) return false;
    const got = await readLists({ lane: x.lane, pool: x.pool, address: b.address, signer: sg, slot: b.slot }).catch(() => null);
    if (!got || !Object.keys(got.lists).length) return false; book.absorb(got.lists, Date.now()); bump(); return true;
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  // the sockets: open while the page is looked at, a list every 3 s; the away state is checked every second
  useEffect(() => {
    if (!lane || !it?.bySeat || !at58) { setAway(false); return; }
    const shut = lane.open(); let n = 0, on = true;
    const tick = () => {
      if (!on) return; const now = Date.now(); book.watch(lane.alive(), now); const a = book.away(now); setAway((was) => (was === a ? was : a));
      if (typeof document !== "undefined" && document.visibilityState === "hidden") return;
      if (n++ % 3 === 0 && L.current.key) void refresh();
    };
    const t = setInterval(tick, 1000); const first = setTimeout(tick, 400);
    return () => { on = false; clearInterval(t); clearTimeout(first); shut(); };
  }, [lane, at58, it?.bySeat]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { if (key) { void refresh(); } }, [key]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { book.clear(); bump(); setNotes({}); }, [at58]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { setNeedsSign(!!at58 && d.knows && !key && book.merged().length === 0); }, [at58, d.knows, key, version]); // eslint-disable-line react-hooks/exhaustive-deps

  const seat = d.view?.seat;
  const orders = useMemo(() => (seat ? book.rows(seat, slot) : []), [version, seat?.restBase, seat?.restUsed, slot]); // eslint-disable-line react-hooks/exhaustive-deps
  const count = orders.filter(isLive).length, lines = useMemo(() => linesOf(orders), [orders]);

  const cannotSet = !d.view ? "Open an account in this market first." : !lane || away ? "The price servers are away. Stops and limits cannot be set now." : !d.mayTrade ? "Allow this browser to trade first: your next trade does that with one wallet approval." : null;
  L.current.cannot = cannotSet;
  const minUsd = d.lane.minUsd;
  const preview: RestingView["preview"] = (w) => {
    const b = base(); if (!b) return { error: "Open an account in this market first." };
    const p = previewOf(b, w);
    if (p.order && minUsd && p.order.qty !== (2n ** 64n - 1n) && (w.kind === "limit" || w.qty !== "all")) { const q = typeof w.qty === "bigint" ? w.qty : 0n, worth = (q * b.mark) / 1_000_000n; if (q > 0n && worth < minUsd) return { error: `The smallest order here is $${formatUnits(minUsd, 6, 2)}.${w.kind === "limit" ? "" : " Close all of it, or a bigger share."}` }; }
    return p;
  };

  const place: RestingView["place"] = async (w) => {
    const x = desk(); if (!x) return { tone: "bad", text: L.current.cannot ?? "Not ready yet. Try again in a moment." };
    const r = await placeResting(x, w); if (r.order) { fresh.current.set(r.order.seq, Date.now()); void refresh(); setTimeout(() => void refresh(), 1_500); } return r;
  };
  const placeAttached: RestingView["placeAttached"] = async (a) => {
    // the fill is confirmed; the seat's read may be a second behind: wait for the position to show
    for (let i = 0; i < 40 && !L.current.d.view?.account.positions[0]; i++) await new Promise((r) => setTimeout(r, 250));
    const out: Said[] = [];
    if (a.stop) { const r = await place({ kind: "stop", holding: a.holding, qty: "all", trigger: a.stop, slippageBps: a.stopSlip ?? SLIPPAGE_BPS.stop }); out.push({ ...r, text: `Stop loss: ${r.text}` }); }
    if (a.take) { const r = await place({ kind: "take", holding: a.holding, qty: "all", trigger: a.take, slippageBps: a.takeSlip ?? SLIPPAGE_BPS.take }); out.push({ ...r, text: `Take profit: ${r.text}` }); }
    return out;
  };

  const cancel: RestingView["cancel"] = async (id) => {
    const m = book.merged().find((y) => y.id === id), b = base(), x = L.current, s = signer();
    if (!m || !b || !x.pool || !x.lane || !s || !x.d.view) return { tone: "bad", text: "This order is not known here any more. Look at the list again." };
    setBusy(`cancel:${id}`);
    try {
      const r = await cancelOne({ ...b, lane: x.lane, pool: x.pool, portfolio: x.d.view.seat.portfolio, signer: s }, m);
      setNotes((n) => ({ ...n, [id]: r.by ? `${r.text} (${r.by})` : r.text })); void refresh(s); setTimeout(() => void refresh(s), 1_200); return r;
    } catch (e) { const t = friendlyRpcError(e); setNotes((n) => ({ ...n, [id]: t })); return { tone: "bad", text: t }; }
    finally { setBusy(null); }
  };
  const afterWallet = async () => { invalidateReads(); await Promise.all([refresh(), at58 ? swrMutate(["seat", at58]) : null]).catch(() => {}); };
  const viaWallet = async (which: "all" | bigint[], done: string): Promise<Said> => {
    const x = L.current; if (!ctx || !x.pool || !x.me || !x.wallet.signTransaction && !x.wallet.signAndSendTransaction) return { tone: "bad", text: "Connect a wallet first." };
    setBusy("wallet");
    try { await runPlan({ ctx, wallet: { ...x.wallet, publicKey: x.me }, onStatus: () => {}, stopped: () => false }, "cancel", () => planCancelResting({ ctx, pool: x.pool!, wallet: x.me!, which })); await afterWallet(); return { tone: "good", text: done, final: "chain" }; }
    catch (e) { return { tone: "bad", text: friendlyRpcError(e) }; } finally { setBusy(null); }
  };
  const cancelAllWallet = () => viaWallet("all", "Cancelled on the chain. Final. Every stop, take profit and limit order of this account is gone.");
  const cancelOnChain: RestingView["cancelOnChain"] = (id) => { const m = book.merged().find((y) => y.id === id); return m ? viaWallet([m.number], "Cancelled on the chain. Final.") : Promise.resolve({ tone: "bad", text: "This order is not known here any more." }); };
  const signToSee: RestingView["signToSee"] = async () => {
    const s = walletSigner(); if (!s) return { tone: "bad", text: "This wallet cannot sign a message. Allow this browser to trade instead." };
    setBusy("sign");
    try { const ok = await refresh(s); return ok ? { tone: "good", text: "Here are your orders. To see them change, sign again." } : { tone: "bad", text: "No price server answered. Try again in a moment." }; }
    catch (e) { return { tone: "bad", text: friendlyRpcError(e) }; } finally { setBusy(null); }
  };

  // a position that is gone takes its stops and take profits with it; the servers end them too, this is for one that missed it
  const had = useRef(false), hasPos = !!d.view?.account.positions[0];
  useEffect(() => {
    if (hasPos) { had.current = true; return; }
    if (!had.current || !d.view) return; had.current = false;
    for (const o of orders) if (isLive(o) && (o.kind === "stop" || o.kind === "take") && key) void cancel(o.id);
  }, [hasPos]); // eslint-disable-line react-hooks/exhaustive-deps

  return { orders, count, away, needsSign, cannotSet, busy, notes, lines, place, placeAttached, cancel, cancelOnChain, cancelAllWallet, signToSee, preview, mark: it?.markPrice ?? 0n, minUsd };
}
