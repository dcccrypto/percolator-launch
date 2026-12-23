"use client";

/** A user token's price feed, from the pick to a live price (its own module: the create panel's launcher binding is separate). */
import { useCallback, useEffect, useState } from "react";
import { PublicKey, type Connection } from "@solana/web3.js";
import { friendlyRpcError } from "@/lib/engine/friendly-error";
import type { UserToken } from "@/lib/engine/addons/launcher/plans";
import { requestFeed, readFeedAccount, feedIsLive, feedProblem, type FeedRead, type TokenResult } from "@/lib/feeds/client";

/** a price this page has not been able to read again for FEED_UNREAD_MS is no longer called live (Launch goes off): one failed read is not enough */
export const FEED_POLL_MS = 2_000, FEED_GIVE_UP_MS = 90_000, FEED_UNREAD_MS = 15_000;
export type FeedPhase = "checking" | "creating" | "waiting" | "live" | "refused" | "failed";
export interface UserFeedState {
  token: TokenResult; phase: FeedPhase;
  /** set once the server answered with a feed */
  info: (UserToken & { feed: string }) | null;
  read: FeedRead | null; nowSlot: bigint;
  /** phase "failed": what is wrong. phase "refused": the reasons */
  problem: string | null; reasons: string[];
}

/**
 * A picked token on its way to a price: ask the server for its feed, then read the feed account every 2 s. Every path ends in a price or a sentence: a price that has
 * not been usable for 90 s (since the pick, or since it last was) gives up with what is wrong, whether or not a request is still hanging. `retry` asks again (wakes a sleeping feed).
 */
export function useUserFeed(conn: Connection | undefined): { state: UserFeedState | null; pick: (t: TokenResult) => void; retry: () => void; clear: () => void } {
  const [run, setRun] = useState<{ token: TokenResult; n: number } | null>(null);
  const [state, setState] = useState<UserFeedState | null>(null);
  useEffect(() => {
    if (!run || !conn) { setState(null); return; }
    let alive = true, timer: ReturnType<typeof setTimeout> | undefined, since = Date.now();
    let cur: UserFeedState = { token: run.token, phase: "checking", info: null, read: null, nowSlot: 0n, problem: null, reasons: [] };
    let readError: string | null = null;
    const put = (p: Partial<UserFeedState>) => { if (alive) setState((cur = { ...cur, ...p })); };
    const stop = () => { alive = false; clearTimeout(timer); clearInterval(watchdog); };
    const watchdog = setInterval(() => {
      if (cur.phase === "live" && Date.now() - since >= FEED_UNREAD_MS) put({ phase: "waiting" });
      if (Date.now() - since < FEED_GIVE_UP_MS) return;
      const why = !cur.info ? "The token service has not answered." : readError ? `The network could not be read: ${readError}` : feedProblem(cur.read, cur.nowSlot);
      put({ phase: "failed", problem: why }); stop();
    }, 1_000);
    const poll = async () => {
      try {
        const r = await conn.getAccountInfoAndContext(new PublicKey(cur.info!.feed), "confirmed");
        const nowSlot = BigInt(r.context.slot), read = r.value ? readFeedAccount(r.value.data, nowSlot) : null, live = feedIsLive(read, nowSlot);
        readError = null;
        if (live) since = Date.now();
        put({ read, nowSlot, phase: live ? "live" : read ? "waiting" : "creating" });
      } catch (e) { readError = friendlyRpcError(e); }
      if (alive) timer = setTimeout(() => void poll(), FEED_POLL_MS);
    };
    put({});
    requestFeed(run.token.mint).then((a) => {
      if (!alive) return;
      if (a.status === "refused") { put({ phase: "refused", reasons: a.reasons }); stop(); return; }
      put({ phase: "creating", info: { feed: a.feed, mint: run.token.mint, symbol: a.symbol, displaySymbol: a.displaySymbol, unitExp: a.unitExp, tier: a.tier, flags: a.flags, oiCapUsd: a.oiCapUsd } });
      void poll();
    }).catch((e) => { put({ phase: "failed", problem: e instanceof Error ? e.message : String(e) }); stop(); });
    return stop;
  }, [run, conn]);
  return {
    state: run && state?.token.mint === run.token.mint ? state : null,
    pick: useCallback((token: TokenResult) => setRun((r) => ({ token, n: (r?.n ?? 0) + 1 })), []),
    retry: useCallback(() => setRun((r) => r && { ...r, n: r.n + 1 }), []),
    clear: useCallback(() => setRun(null), []),
  };
}
