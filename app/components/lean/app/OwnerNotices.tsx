"use client";

/** The one place in the header for what an owner has to hear: nothing while there is nothing. The list is views/owner-notices.ts; this only gathers its facts from reads the app has already. */
import { type FC } from "react";
import Link from "next/link";
import { STATUS } from "@percolator/lean";
import { useBuffers } from "../addons/BufferPanel";
import { useEarnings } from "../addons/CreatorEarnings";
import { underLine, useClosedUnder, useReadCloses } from "@/hooks/lean/addons/useClosedUnder";
import { seatWorth } from "@/hooks/lean/addons/useLivePrice";
import { bufferState } from "@/lib/engine/addons/buffer";
import { closedMarketsOf, holdsLiquidity } from "@/lib/engine/addons/views/read";
import { ownerNotices } from "@/lib/engine/addons/views/owner-notices";
import { Menu, menuItemCls, ring } from "../kit";
import { useLeanAccount, useLeanApp } from "./LeanAppProvider";
import { isCreator, isLpAuth, openingHeld, usePositions } from "./shared";
import { useNamed } from "./pages/portfolio/names";

const Bell: FC = () => {
  const app = useLeanApp(), wallet = useLeanAccount().wallet!, p = usePositions(), ctx = app.addons.ctx, items = p.markets.items;
  const mine = (items ?? []).filter((it) => isCreator(it, wallet) || isLpAuth(it, wallet));
  const buffers = useBuffers(ctx, wallet), fees = useEarnings(ctx, mine.flatMap((it) => (it.record ? [it.record] : [])));
  const [read, markRead] = useReadCloses(), closed = useClosedUnder(ctx, items).filter((c) => !read(c.under.sig));
  const earned = [...(fees.data?.values() ?? [])].filter((e) => e.creator.equals(wallet));
  const named = useNamed(ctx, items, [...(buffers.data?.rows ?? []).map((x) => x.pool.market.toBase58()), ...earned.map((e) => e.market.toBase58()), ...closed.map((c) => c.it.address.toBase58())]);
  const list = ownerNotices({
    positions: (p.rows ?? []).map((r) => ({ market: r.key, name: r.item ? named(r.key).name : r.name, side: r.side, health: r.health?.status ?? null })),
    markets: (items ?? []).map((it) => { const k = it.address.toBase58(); return { market: k, name: named(k).name, ended: it.status !== undefined && it.status !== STATUS.ACTIVE, pool: isLpAuth(it, wallet) && holdsLiquidity(it), idle: it.seat ? seatWorth(it.seat.account) : 0n, hasPosition: !!it.position || !!p.rows?.some((r) => r.key === k) }; }),
    fees: earned.map((e) => ({ market: e.market.toBase58(), name: named(e.market.toBase58()).name, claimable: e.claimable })),
    buffers: (buffers.data?.rows ?? []).map((s) => ({ market: s.pool.market.toBase58(), name: named(s.pool.market.toBase58()).name, ready: bufferState(s).at === "ready" && !(s.request?.shares === s.receipt.shares && openingHeld(items, wallet)(s.pool.market.toBase58()) !== false) })),
    closed: closed.map(({ it, under }) => { const k = it.address.toBase58(), n = named(k); return { market: k, name: n.name, text: underLine(it, under, n.per) }; }),
  });
  if (!list.length) return null;
  const warn = list.some((n) => n.tone === "warn"), label = `${list.length} ${list.length === 1 ? "thing needs" : "things need"} you`;
  return (
    <Menu label={label} align="right" width={300} testid="owner-notices" button={({ props }) => (
      <button data-k="chip" type="button" data-testid="owner-notices-button" aria-label={label} title={label} {...props} className={`relative flex h-8 shrink-0 cursor-pointer items-center gap-1.5 rounded-panel border px-2.5 before:absolute before:-inset-1 before:content-[''] max-md:h-7 max-md:px-2 ${warn ? "border-warn/50 text-warn" : "border-line text-ink hover:border-line-strong"} ${ring}`}><span aria-hidden="true" className={`size-1.5 rounded-full ${warn ? "bg-warn" : "bg-act"}`} /><span className="fig font-semibold">{list.length}</span></button>
    )}>
      {(close) => <>{list.map((n) => <Link key={n.id} href={n.href} onClick={() => { const c = closed.find((x) => n.id === `closed-${x.it.address.toBase58()}`); if (c) markRead(c.under.sig); close(); }} data-testid="owner-notice" data-tone={n.tone} className={`${menuItemCls} py-2 ${n.tone === "warn" ? "text-warn hover:text-warn" : "text-ink"}`}>{n.text}</Link>)}</>}
    </Menu>
  );
};

export default function OwnerNotices() {
  const wallet = useLeanAccount().wallet;
  return wallet ? <Bell key={wallet.toBase58()} /> : null;
}
