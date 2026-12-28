"use client";

/**
 * /stake: the wallet's stakes on top if it has any, then every market's insurance fund as a length against what traders hold there, then the vaults, folded. Stake and Withdraw are the loss buffer's own panel (BufferPanel.tsx), opened from a row.
 * A vault is the money traders trade against; only its owner moves it (/my-markets/<market>). Fees and the yearly figure come from the recorded history and are shown or left out,
 * never guessed (lib/engine/addons/views/stake.ts).
 */
import { useMemo, useState, type FC, type ReactNode } from "react";
import useSWR from "swr";
import { STATUS } from "@percolator/lean";
import { useWalletCompat } from "@/hooks/useWalletCompat";
import { indexerUrl } from "@/lib/engine/indexer-url";
import { LEAN_SLOW_POLL_MS } from "@/lib/engine/poll";
import { slotsToText } from "@/lib/engine/slot-time";
import { FUND_FINE, PAST_SAYS, ROWS_ASKED, STAKE_SAYS, TWO_POTS, VAULTS_SAYS, WEEK_MS, feesOfWeek, readFunds, bornOf, yearlyPct, waitOf, type FeeRow, type Fund } from "@/lib/engine/addons/views/stake";
import { BufferBlock, BufferStakes, useBuffers } from "../../addons/BufferPanel";
import { pct } from "../../addons/fee-words";
import { stakeNow } from "@/lib/engine/addons/buffer";
import { AddressLine, Button, ButtonLink, Card, DataTable, Dialog, Empty, Icon, Help, MarketLabel, Page, moneyText, percentText, ringIn, type Column } from "../../kit";
import { useLeanAccount, useLeanApp } from "../LeanAppProvider";
import { StatusBadge, openInterestNotional, useOrderedMarkets } from "../shared";
import { ConnectButton } from "@/components/wallet/ConnectButton";
import { DeploymentGate } from "../ui";
import { useNamed } from "./portfolio/names";

type Week = ReturnType<typeof feesOfWeek>;
/** what the history says of every fund: when its market was made, and what was paid in the last week. null = no history here */
function useFundHistory(funds: readonly Fund[] | undefined) {
  const base = indexerUrl(), asked = funds?.flatMap((v) => (v.payer ? [`${v.market.toBase58()}:${v.payer}`] : [])) ?? [];
  const r = useSWR(base && funds ? ["fund-history", base, asked.join()] : null, async () => {
    const get = async (query: string): Promise<(FeeRow & { slab_address?: string | null })[]> => {
      const res = await fetch(`${base}/lean/events?${query}`, { cache: "no-store" });
      if (!res.ok) throw new Error(`indexer HTTP ${res.status}`);
      const j = (await res.json()) as { events?: unknown };
      if (!Array.isArray(j.events)) throw new Error("not a list");
      return j.events as (FeeRow & { slab_address?: string | null })[];
    };
    const week = new Map<string, Week>(), born = bornOf(await get(`kind=market_created&limit=${ROWS_ASKED}`));
    const now = Date.now();
    await Promise.all(asked.map(async (a) => {
      const [market, payer] = a.split(":") as [string, string];
      week.set(market, await get(`market=${market}&actor=${payer}&kind=buffer_deposit&limit=${ROWS_ASKED}`).then((rows) => feesOfWeek(rows, payer, now), () => null));
    }));
    return { born, week, now };
  }, { refreshInterval: 60_000, revalidateOnFocus: false, keepPreviousData: true });
  return { data: r.data, unknown: !base || (!r.data && !!r.error) };
}

type Item = Parameters<typeof StatusBadge>[0]["it"];
interface Row { v: Fund; id: string; name: string; mint: string | null; asset?: string | null; ended: boolean; item: Item; /** undefined = on its way */ mine: bigint | null | undefined; week: Week | undefined; yearly: number | null; /** what traders hold in this market now, on the larger side; null = not known */ open: bigint | null }
interface VaultRow { id: string; name: string; mint: string | null; asset?: string | null; size: bigint | null; ended: boolean; who: "you" | "creator" | "other"; owner: string; item: Item }
/** a fund as a length, all funds with one measure: the bar is what is in it, purple what of it is yours; the mark is what traders hold in its market, on the larger side */
const FundBar: FC<{ money: bigint; mine: bigint | null; open: bigint | null; most: number }> = ({ money, mine, open, most }) => {
  const at = (v: bigint) => `${Math.min(100, (Number(v) / most) * 100).toFixed(2)}%`, own = mine && mine > 0n ? (mine < money ? mine : money) : 0n;
  const say = `${moneyText(money)} in the fund${own > 0n ? `, ${moneyText(own)} of it yours` : ""}. ${open === null ? "Open positions are not known." : `Open positions: ${moneyText(open)} on the larger side.`}`;
  return (
    <span data-testid="fund-bar" role="img" aria-label={say} title={say} className="relative block h-5">
      <span className="absolute inset-x-0 top-1/2 h-px bg-line" />
      <span className="absolute left-0 top-1/2 h-1.5 -translate-y-1/2 bg-soft" style={{ width: at(money) }} />
      {own > 0n ? <span className="absolute left-0 top-1/2 h-1.5 -translate-y-1/2 bg-act" style={{ width: at(own) }} /> : null}
      {open === null ? null : <span data-mark="open" className="absolute inset-y-0 w-px -translate-x-1/2 bg-ink" style={{ left: at(open) }} />}
    </span>
  );
};
const ask = (undef: unknown) => (undef === undefined ? "…" : "–");

export default function LeanStake() {
  const app = useLeanApp(), w = useWalletCompat(), m = useOrderedMarkets(), account = useLeanAccount();
  const ctx = app.addons.ctx, wallet = w.publicKey ?? null, items = m.items;
  const ids = useMemo(() => items?.map((it) => it.address.toBase58()) ?? [], [items]);
  const named = useNamed(ctx, items, ids);
  const read = useSWR(ctx && items ? ["insurance-funds", ids.join()] : null, () => readFunds(ctx!, items!.map((i) => i.address)), { refreshInterval: LEAN_SLOW_POLL_MS, revalidateOnFocus: false, keepPreviousData: true });
  const stakes = useBuffers(ctx, wallet), history = useFundHistory(read.data?.funds);
  const [open, setOpen] = useState<string | null>(null);

  const rows: Row[] | undefined = read.data && items ? read.data.funds.flatMap((v): Row[] => {
    const id = v.market.toBase58(), it = items.find((x) => x.address.toBase58() === id);
    if (!it) return [];
    const n = named(id), held = stakes.data?.rows.filter((s) => s.pool.market.equals(v.market));
    const mine = !wallet ? 0n : !held ? (stakes.error ? null : undefined) : !held.length && stakes.data!.unread ? null : held.reduce((a, s) => a + stakeNow(s), 0n);
    const week = !v.payer || history.unknown ? null : history.data ? history.data.week.get(id) : undefined;
    return [{ v, id, name: n.name, mint: n.mint ?? it.mint ?? null, asset: it.asset, ended: v.shut === "ending", item: it, mine, week, yearly: yearlyPct(week, v.money, history.data?.born.get(id), history.data?.now ?? 0), open: openInterestNotional(it) }];
  }).sort((a, b) => Number(a.ended) - Number(b.ended) || (b.v.money > a.v.money ? 1 : b.v.money < a.v.money ? -1 : 0)) : undefined;

  const market = (r: { id: string; name: string; mint: string | null; asset?: string | null; ended: boolean; item: Item }, testid: string, sub?: ReactNode) => <MarketLabel it={{ mint: r.mint ?? undefined, asset: r.asset ?? r.name }} name={r.name} href={`/trade/${r.id}`} size={24} testid={testid} sub={sub} side={r.ended ? <StatusBadge it={r.item} /> : undefined} />;
  // what is the same for every fund is said once under the list, not eight times in it; a column in which nobody has a figure is not drawn
  const one = (of: (f: Fund) => bigint | null): bigint | null => { const l = (rows ?? []).map((r) => ({ v: of(r.v), over: r.ended })), known = l.find((x) => x.v !== null)?.v ?? null; /* an ended fund that says something else is in the list too; one that says nothing any more changes nothing */ return known !== null && l.some((x) => !x.over) && l.every((x) => x.v === known || (x.v === null && x.over)) ? known : null; };
  const share = one((f) => f.shareBps), wait = one(waitOf), paid = !rows || rows.some((r) => r.week !== null), held = !!wallet && !!rows?.some((r) => r.mine === null || (r.mine !== undefined && r.mine > 0n));
  const young = (r: Row) => { const born = history.data?.born.get(r.id); return !!r.week && born !== undefined && history.data!.now - born < WEEK_MS; };
  const most = Math.max(1, ...(rows ?? []).map((r) => Math.max(Number(r.v.money), Number(r.open ?? 0n))));
  const cols: Column<Row>[] = [
    { id: "market", label: "Market", phone: "lead", cell: (r) => market(r, "fund-market", <span className="max-md:whitespace-normal md:hidden"><span className="fig text-ink">{moneyText(r.v.money)}</span> in the fund{r.mine ? <>, <span className="fig text-ink">{moneyText(r.mine)}</span> yours</> : null}</span>) },
    { id: "money", label: "In the fund", phone: "hide", sort: (r) => r.v.money, cell: (r) => <span data-testid="fund-money" className="fig font-medium">{moneyText(r.v.money)}</span> },
    { id: "against", label: <>against open positions <span aria-hidden="true" className="ml-1 inline-block h-3 w-px bg-ink align-[-2px]" /></>, align: "left", width: "32%", phone: "hide", from: "lg", cell: (r) => <FundBar money={r.v.money} mine={r.mine ?? null} open={r.open} most={most} /> },
    ...(paid ? [
      { id: "week", label: "Fees, 7 days", sort: (r: Row) => r.week?.sum ?? null, cell: (r: Row) => <span data-testid="fund-week" className="fig">{r.week ? `${r.week.atLeast ? "over " : ""}${moneyText(r.week.sum)}` : ask(r.week)}</span> },
      { id: "yearly", label: "A year at that rate", title: PAST_SAYS, sort: (r: Row) => r.yearly, cell: (r: Row) => <span data-testid="fund-yearly" className="fig">{r.yearly !== null ? percentText(r.yearly, { dp: 1 }) : young(r) ? <span className="text-soft">after 7 days</span> : ask(r.week)}</span> },
    ] : []),
    ...(rows && share === null ? [{ id: "share", label: "Share of fees", sort: (r: Row) => r.v.shareBps, cell: (r: Row) => <span data-testid="fund-share" className="fig">{r.v.shareBps === null ? "–" : pct(r.v.shareBps)}</span> }] : []),
    ...(rows && wait === null ? [{ id: "wait", label: "Withdraw takes", from: "lg" as const, title: "The least time that money staked now stays: it counts from when you ask, and from your last stake", sort: (r: Row) => waitOf(r.v), cell: (r: Row) => <span data-testid="fund-wait">{slotsToText(waitOf(r.v))}</span> }] : []),
    ...(held ? [{ id: "mine", label: "Your stake", phone: "hide" as const, sort: (r: Row) => r.mine ?? null, cell: (r: Row) => <span data-testid="fund-mine" className="fig font-medium">{r.mine === undefined ? "…" : r.mine === null ? "–" : r.mine > 0n ? moneyText(r.mine) : "–"}</span> }] : []),
    { id: "go", label: <span className="sr-only">Stake</span>, phone: "side", stick: true, cell: (r) => <Button size="s" className="min-w-[64px]" kind={r.v.shut ? "quiet" : "plain"} data-testid="fund-open" onClick={() => setOpen(r.id)}>{r.v.shut ? "Open" : r.mine ? "Manage" : "Stake"}</Button> },
  ];
  const chosen = rows?.find((r) => r.id === open);

  // the vaults of the same list: what each holds and whose it is. Largest first, an ended market's last
  const vaults: VaultRow[] | undefined = items?.flatMap((it): VaultRow[] => {
    const id = it.address.toBase58(), owner = it.lpAuth ?? it.trading?.lpAuth ?? null, size = it.trading?.lpEquity ?? it.limitsInput?.lpEquity ?? null;
    if (!owner) return [];
    const n = named(id);
    return [{ id, name: n.name, mint: n.mint ?? it.mint ?? null, asset: it.asset, size, ended: it.status !== undefined && it.status !== STATUS.ACTIVE, who: wallet && owner.equals(wallet) ? "you" : it.creator?.equals(owner) ? "creator" : "other", owner: owner.toBase58(), item: it }];
  }).sort((a, b) => Number(a.ended) - Number(b.ended) || ((b.size ?? -1n) > (a.size ?? -1n) ? 1 : (b.size ?? -1n) < (a.size ?? -1n) ? -1 : 0));
  const vaultCols: Column<VaultRow>[] = [
    { id: "market", label: "Market", phone: "lead", cell: (r) => market(r, "vault-market", r.who === "creator" ? undefined : <span className="md:hidden">{r.who === "you" ? "yours" : "from another wallet"}</span>) },
    { id: "size", label: "Vault", phone: "side", sort: (r) => r.size, cell: (r) => <span data-testid="vault-size" className="fig">{r.size === null ? "–" : moneyText(r.size)}<span className="block font-sans text-label text-soft md:hidden">vault</span></span> },
    { id: "who", label: "Provided by", phone: "hide", cell: (r) => <span data-testid="vault-who">{r.who === "you" ? "You" : r.who === "creator" ? "The market's creator" : <AddressLine bare address={r.owner} label="wallet" />}</span> },
    { id: "go", label: "", phone: "end", cell: (r) => (r.who === "you" ? <ButtonLink href={`/my-markets/${r.id}`} size="s"><span data-testid="vault-manage">Manage</span></ButtonLink> : null) },
  ];

  return (
    <Page testid="stake-page" title="Stake" sub={<span data-testid="stake-says">{STAKE_SAYS}</span>}>
      <DeploymentGate error={app.error} ready={!!app.adapter}>
        {/* a wallet with a stake sees it first, with its buttons; without one there is nothing to say */}
        {wallet ? <BufferStakes ctx={ctx} wallet={wallet} named={named} heading="Your stakes" /> : null}
        <Card title={<>Insurance funds <Help label="how a fund works" testid="stake-fine">{FUND_FINE}</Help></>} testid="stake-funds">
          {(read.error && !read.data) || (m.error && !items) ? <p data-testid="stake-error" className="px-4 pb-3 text-warn">The insurance funds could not be read. Trying again.</p>
            : <DataTable label="Insurance funds" rows={rows} columns={cols} rowKey={(r) => r.id} rowTestid="fund-row" rowProps={(r) => ({ "data-market": r.id })} onRow={(r) => setOpen(r.id)} loading={3}
                empty={<Empty testid="stake-none" title="No market has an insurance fund yet." action={<ButtonLink href="/create" size="s">Launch a market</ButtonLink>} />} />}
          {read.data?.unread ? <p data-testid="stake-unread" className="border-t border-line px-4 py-3 text-label text-warn">Some insurance funds could not be read. Trying again.</p> : null}
          {rows?.length ? (
            <div className="border-t border-line px-4 py-3"><p data-testid="stake-foot" className="max-w-3xl text-soft">
              {share !== null ? <>{rows.length > 1 ? "Each fund" : "The fund"} gets <span data-testid="fund-share" className="fig text-ink">{pct(share)}</span> of its market&apos;s fees. </> : null}
              {wait !== null ? <>Money you stake now stays at least <span data-testid="fund-wait" className="text-ink">{slotsToText(wait)}</span>: you ask, wait, and withdraw. </> : null}
              {paid ? <span data-testid="stake-past">A year at that rate is the past 7 days, not a promise.<span className="ml-1 inline-flex align-middle"><Help label="how the yearly figure is made">{PAST_SAYS} A market younger than 7 days has none.</Help></span></span> : null}
            </p></div>
          ) : null}
        </Card>
        {/* nothing can be done here with a vault but one's own: it stays shut until it is asked for */}
        {vaults?.length ? (
          <details data-testid="stake-vaults" className="group border-t border-line">
            <summary className={`flex min-h-11 cursor-pointer list-none items-center gap-2 px-4 [&::-webkit-details-marker]:hidden ${ringIn}`}><Icon name="down" size={12} className="-rotate-90 text-soft group-open:rotate-0" /><span className="font-semibold">Vaults</span><span className="fig text-soft">{vaults.length}</span></summary>
            <p className="max-w-3xl px-4 pb-3 text-soft"><span data-testid="vaults-says">{VAULTS_SAYS}</span> {TWO_POTS}</p>
            <DataTable label="Vaults" rows={vaults} columns={vaultCols} rowKey={(r) => r.id} rowTestid="vault-row" rowProps={(r) => ({ "data-market": r.id })} loading={3} />
          </details>
        ) : null}
        <Dialog open={!!chosen} onClose={() => setOpen(null)} title={chosen ? `${chosen.name} insurance fund` : "Insurance fund"} testid="fund-box" width={440}>
          {chosen && ctx ? (
            <div className="text-soft">
              <BufferBlock key={`${chosen.id}:${wallet?.toBase58() ?? ""}`} ctx={ctx} wallet={wallet} market={chosen.v.market} balance={account.tokenBalance} name={chosen.name} explain={false} />
              {!wallet ? <div className="mt-3 flex flex-wrap items-center gap-3"><span>Connect a wallet to stake.</span><ConnectButton /></div> : null}
              {/* what somebody has to know before the money goes in stands where it goes in */}
              <p data-testid="fund-fine" className="mt-3 border-t border-line pt-3 text-label">{FUND_FINE}</p>
            </div>
          ) : null}
        </Dialog>
      </DeploymentGate>
    </Page>
  );
}
