/**
 * The insurance funds for /stake's first picture, on the server (GET /api/lean/snapshot?funds=1): the market list is taken from the page file of a moment ago, and the funds are read with
 * the page's own function (addons/views/stake.ts readFunds). Names, sums and shares as the page writes them. To look at only: nothing here is a number anything is sent with.
 */
import type { Connection } from "@solana/web3.js";
import { moneyText } from "@/components/lean/kit/figures";
import { pct } from "@/components/lean/addons/fee-words";
import { createEngineAdapter } from "./loader";
import { createAddonsContext } from "./addons/loader";
import { listIncomplete, marketName, readMarketItems, visibleItems, type MarketItem } from "./addons/views/read";
import { isOver } from "./addons/views/market-order";
import { readFunds, type Fund } from "./addons/views/stake";
import { byEndedThenMoney, CENT } from "./addons/views/stake-order";
import { dropReads, ownReads } from "./poll";
import { replayFetch, type FundsFile, type Snapshot } from "./snapshot";

/** as many rows as the page's table holds while it loads */
export const FIRST_FUNDS = 20;

/** the rows the page draws for a visitor without a wallet, in its order. A market that has no name of its own yet has an empty one: the page asks for it by itself */
export function fundRows(funds: readonly Fund[], items: readonly MarketItem[]): Required<Pick<FundsFile, "funds" | "away">> {
  const all = funds.flatMap((v) => { const it = items.find((x) => x.address.equals(v.market)); return it ? [{ v, it, money: v.money, ended: v.shut === "ending" || isOver(it) }] : []; }).sort(byEndedThenMoney);
  const full = all.filter((r) => r.money >= CENT), shown = full.length ? full : all;
  return {
    funds: shown.slice(0, FIRST_FUNDS).map(({ v, it }) => ({ k: v.market.toBase58(), n: !it.asset && !it.official && /^Market /.test(it.label) ? "" : marketName(it, items), m: moneyText(v.money), s: v.shareBps === null ? "–" : pct(v.shareBps) })),
    away: full.length ? all.length - full.length : 0,
  };
}

/** throws where the list or the funds could not be read whole enough to draw: no picture is better than one that lacks a market */
export async function buildFunds(a: { connect: (wrap: (f: typeof fetch) => typeof fetch) => Connection; manifest: unknown; /** a complete file of a moment ago: its reads are not asked again */ base?: Snapshot | null; now?: () => number }): Promise<FundsFile> {
  const now = a.now ?? Date.now, base = a.base ?? null;
  // the names and states are as old as the file they come from, so the picture says that time
  const at = Math.min(now(), base?.at ?? Infinity);
  const conn = ownReads(a.connect((f) => replayFetch(f, async () => base, () => !!base)), base?.feeds ?? null);
  try {
    const adapter = await createEngineAdapter(conn, a.manifest);
    await adapter.info();
    const add = await createAddonsContext(conn, adapter, a.manifest);
    if (!add) return { v: 1, at };
    const read = await readMarketItems(add.ctx, null);
    if (listIncomplete(read)) throw new Error("incomplete read");
    const items = visibleItems(read, null), { funds, unread } = await readFunds(add.ctx, items.map((i) => i.address));
    return { v: 1, at, ...fundRows(funds, items), ...(unread ? { unread: true as const } : {}) };
  } finally { dropReads(conn); }
}
