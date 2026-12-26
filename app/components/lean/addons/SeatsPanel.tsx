"use client";

/** The wallet's money in the markets that are listed now, as one figure. Each market holds its own, so a loss in one never touches another. */
import type { FC } from "react";
import { useLeanAccount, useLeanMarkets } from "@/components/lean/app/LeanAppProvider";
import { StatTile } from "@/components/lean/app/kit";
import { usd } from "@/components/lean/app/ui";
import { seatWorth, useLivePrices } from "@/hooks/lean/addons/useLivePrice";
import { feedUnchecked, listIncomplete } from "@/lib/engine/addons/views/read";

export const SeatsPanel: FC<{ testid?: string }> = ({ testid = "seats-total" }) => {
  const a = useLeanAccount(), m = useLeanMarkets();
  const mine = (m.items ?? []).filter((it) => !!it.seat), unread = (m.items ?? []).some((it) => it.bySeat && it.seat === undefined) || (!!a.wallet && (listIncomplete(m.items) || feedUnchecked(m.items, a.wallet.toBase58())));
  const liveOf = useLivePrices(mine.filter((it) => !!it.position)), total = mine.reduce((s, it) => s + seatWorth(it.seat!.account, liveOf(it)), 0n);
  return <StatTile label="In trades" testid={testid} value={!m.items ? undefined : unread ? null : usd(total)} help="Each market holds its own money: a loss in one never touches another." />;
};
