"use client";

/**
 * /stake: the wallet's stakes on top, then every market's insurance fund, then the vaults. Stake and Withdraw are the loss buffer's own panel (BufferPanel.tsx), opened from a row.
 * A vault is the money traders trade against; only its owner moves it (/my-markets/<market>). Fees and the yearly figure come from the recorded history and are shown or left out,
 * never guessed (lib/engine/addons/views/stake.ts).
 */
import { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import useSWR from "swr";
import { PublicKey } from "@solana/web3.js";
import { STATUS } from "@percolator/lean";
import { useWalletCompat } from "@/hooks/useWalletCompat";
import { indexerUrl } from "@/lib/engine/indexer-url";
import { LEAN_SLOW_POLL_MS } from "@/lib/engine/poll";
import { slotsToText } from "@/lib/engine/slot-time";
import { FUND_FINE, PAST_SAYS, ROWS_ASKED, STAKE_SAYS, TWO_POTS, VAULTS_SAYS, feesOfWeek, readFunds, bornOf, yearlyPct, waitOf, type FeeRow, type Fund } from "@/lib/engine/addons/views/stake";
import { BufferBlock, BufferStakes, useBuffers } from "../../addons/BufferPanel";
import { pct } from "../../addons/fee-words";
import { usd } from "../ui";
import { stakeNow } from "@/lib/engine/addons/buffer";
import { AddressLine, Button, ButtonLink, Card, DataTable, Dialog, Empty, Help, MarketLabel, Notice, Page, Rows, SearchField, moneyText, percentText, type Column } from "../../kit";
import { useLeanAccount, useLeanApp } from "../LeanAppProvider";
import { StatusBadge, useOrderedMarkets } from "../shared";
import { isOver } from "@/lib/engine/addons/views/market-order";
import { isOverAt, listPartial, type MarketItem } from "@/lib/engine/addons/views/read";
import { byEndedThenMoney, CENT } from "@/lib/engine/addons/views/stake-order";
import { unlistedWhy } from "@/lib/engine/addons/views/user-price";
import { othersMarket } from "@/lib/engine/addons/views/opening-stake";
import { ConnectButton } from "@/components/wallet/ConnectButton";
import { DeploymentGate, LookNote } from "../ui";
import { EarlyAsOf, EarlyFunds, FUND_COLUMNS, LOADING_ROWS, StakeFrame } from "../StakeFrame";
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

const NO_FUND = "No insurance fund is found at the address in this link.", FUND_ENDED = "This market has ended: its insurance fund takes no new stake. A stake that you have in it is under Your stakes.", BEING_READ = "The fund in this link is being read. It opens here by itself.";
/** a link to a fund that the list does not have is asked about at the usual pace this many times, then ten times slower: the market may never be listed, and each look reads all launch records */
const LINK_LOOKS = 3;
type Item = Parameters<typeof StatusBadge>[0]["it"];
interface Row { v: Fund; id: string; name: string; mint: string | null; asset?: string | null; ended: boolean; item: Item; it: MarketItem; /** undefined = on its way */ mine: bigint | null | undefined; week: Week | undefined; yearly: number | null }
interface VaultRow { id: string; name: string; mint: string | null; asset?: string | null; size: bigint | null; ended: boolean; who: "you" | "creator" | "other"; owner: string; item: Item }
const keyOf = (s: string): PublicKey | null => { try { return new PublicKey(s); } catch { return null; } };
const ask = (undef: unknown) => (undef === undefined ? "…" : "–");

export default function LeanStake() {
  const app = useLeanApp(), w = useWalletCompat(), m = useOrderedMarkets(), account = useLeanAccount();
  const ctx = app.addons.ctx, wallet = w.publicKey ?? null, items = m.items;
  // the vaults are only to look at: they are drawn from the last known list until the live one is in. The funds and every amount a box asks about stay on the live reads
  const seen = useOrderedMarkets(true);
  const ids = useMemo(() => items?.map((it) => it.address.toBase58()) ?? [], [items]);
  const read = useSWR(ctx && items ? ["insurance-funds", ids.join()] : null, async () => ({ ...(await readFunds(ctx!, items!.map((i) => i.address))), of: ids.join() }), { refreshInterval: LEAN_SLOW_POLL_MS, revalidateOnFocus: false, keepPreviousData: true });
  const stakes = useBuffers(ctx, wallet), history = useFundHistory(read.data?.funds), staked = stakes.data?.rows;
  // /stake?market=<address> opens that fund: the link after a launch and "Stake" on the market page
  const [open, setOpen] = useState<string | null>(null), [linked, setLinked] = useState<string | null>(null);
  useEffect(() => { const m = new URLSearchParams(window.location.search).get("market"); if (m) { setLinked(m); setOpen(m); } }, []);
  // a stake can be in a market that is on no list any more: its name is asked for too
  const named = useNamed(ctx, items, useMemo(() => [...ids, ...(staked ?? []).map((x) => x.pool.market.toBase58()), ...(linked && keyOf(linked) ? [linked] : [])], [ids, staked, linked]));

  const rows: Row[] | undefined = read.data && items ? read.data.funds.flatMap((v): Row[] => {
    const id = v.market.toBase58(), it = items.find((x) => x.address.toBase58() === id);
    if (!it) return [];
    const n = named(id), held = stakes.data?.rows.filter((s) => s.pool.market.equals(v.market));
    const mine = !wallet ? 0n : !held ? (stakes.error ? null : undefined) : !held.length && stakes.data!.unread ? null : held.reduce((a, s) => a + stakeNow(s), 0n);
    const week = !v.payer || history.unknown ? null : history.data ? history.data.week.get(id) : undefined;
    return [{ v, id, name: n.name, mint: n.mint ?? it.mint ?? null, asset: it.asset, ended: v.shut === "ending" || isOver(it), item: it, it, mine, week, yearly: yearlyPct(week, v.money, history.data?.born.get(id), history.data?.now ?? 0) }];
  }).sort((a, b) => byEndedThenMoney({ ended: a.ended, money: a.v.money }, { ended: b.ended, money: b.v.money })) : undefined;

  const market = (r: { id: string; name: string; mint: string | null; asset?: string | null; ended: boolean; item: Item }, testid: string) => <MarketLabel it={{ mint: r.mint ?? undefined, asset: r.asset ?? r.name }} name={r.name} href={`/trade/${r.id}`} size={24} testid={testid} side={r.ended ? <StatusBadge it={r.item} /> : undefined} />;
  const cols: Column<Row>[] = [
    { ...FUND_COLUMNS.market, cell: (r) => market(r, "fund-market") },
    { ...FUND_COLUMNS.money, sort: (r) => r.v.money, cell: (r) => <span data-testid="fund-money" className="fig">{moneyText(r.v.money)}<span className="block font-sans text-label text-soft md:hidden">in the fund</span></span> },
    ...(wallet ? [{ id: "mine", label: "Your stake", sort: (r: Row) => r.mine ?? null, cell: (r: Row) => <span data-testid="fund-mine" className="fig">{r.mine === undefined ? "…" : r.mine === null ? "–" : r.mine > 0n ? moneyText(r.mine) : "–"}</span> }] : []),
    { ...FUND_COLUMNS.share, sort: (r) => r.v.shareBps, cell: (r) => <span data-testid="fund-share" className="fig">{r.v.shareBps === null ? "–" : pct(r.v.shareBps)}</span> },
    { ...FUND_COLUMNS.week, sort: (r) => r.week?.sum ?? null, cell: (r) => <span data-testid="fund-week" className="fig">{r.week ? `${r.week.atLeast ? "over " : ""}${moneyText(r.week.sum)}` : ask(r.week)}</span> },
    { ...FUND_COLUMNS.yearly, title: PAST_SAYS, sort: (r) => r.yearly, cell: (r) => <span data-testid="fund-yearly" className="fig">{r.yearly === null ? "–" : percentText(r.yearly, { dp: 1 })}</span> },
    { ...FUND_COLUMNS.wait, title: "The least time that money staked now stays: it counts from when you ask, and from your last stake", sort: (r) => waitOf(r.v), cell: (r) => <span data-testid="fund-wait">{slotsToText(waitOf(r.v))}</span> },
    { ...FUND_COLUMNS.go, cell: (r) => <Button size="s" kind={r.v.shut || r.ended ? "quiet" : "plain"} data-testid="fund-open" onClick={() => setOpen(r.id)}>{r.v.shut || r.ended ? "Open" : "Stake"}</Button> },
  ];
  // the list can be short of the fund in the link: a market made a moment ago, or a read that was refused. Its address is then read by itself, and nothing is said of it before that answer.
  // The box opens only once the list has the market: the list is what judges it (read.ts visibleItems), and a launch record alone says nothing of whose price it is
  const missing = !!linked && !!rows && !rows.some((r) => r.id === linked), at = missing ? keyOf(linked) : null;
  const [looks, setLooks] = useState(0), direct = useSWR(ctx && at ? ["insurance-funds", "linked", linked] : null, async () => { const r = await readFunds(ctx!, [at!]); setLooks((n) => n + 1); return r; }, { refreshInterval: looks < LINK_LOOKS ? LEAN_SLOW_POLL_MS : 10 * LEAN_SLOW_POLL_MS, revalidateOnFocus: false }), its = direct.data?.funds.find((f) => f.market.toBase58() === linked), alone = !!its;
  /** its market is on the list: then only the read of the funds is short of it, and it is asked again at once */
  const listed = missing && ids.includes(linked!), readAgain = read.mutate; useEffect(() => { if (alone && listed) void readAgain(); }, [alone, listed, readAgain]);
  /** nothing that was asked is missing from the answers, and they are about the list of now */
  const whole = !listPartial(items) && !!read.data && !read.data.unread && read.data.of === ids.join();
  const row = rows?.find((r) => r.id === open), chosen = row && { v: row.v, id: row.id, name: row.name, ended: row.ended, feeBps: row.it.margins?.tradeFeeBps }, aside = missing && !listed && whole ? m.at(linked) : undefined;
  const noFund = !missing ? null : !at ? NO_FUND : direct.data?.unread || (direct.error && !direct.data) ? "The fund in this link could not be read. Trying again." : !direct.data ? "Looking for the fund in this link…" : !alone ? (listed && !whole ? BEING_READ : NO_FUND)
    : !listed && its!.shut === "ending" ? FUND_ENDED: listed || !whole ? BEING_READ : aside ? `${aside.unlisted ? unlistedWhy(aside) : "This market is not open."} Its insurance fund does not open from a link. A stake that you have in it is under Your stakes.` : "The fund in this link is there. It opens here once its market is on this site's list.";
  const failed = (!!read.error && !read.data) || (!!m.error && !items);
  const close = () => { setOpen(null); if (linked) { setLinked(null); const u = new URL(window.location.href); u.searchParams.delete("market"); window.history.replaceState(null, "", u.pathname + u.search); } };
  const [q, setQ] = useState(""), sought = q.trim().toLowerCase();
  const found = sought ? rows?.filter((r) => [r.name, r.id, r.mint ?? ""].some((x) => x.toLowerCase().includes(sought))) : undefined;
  // what a stake is paid from: the fund's share of the fees of an opening. Nothing on a close; on an opening the fee is taken twice, from the trader and from the vault on the other side (explain.ts openMoney)
  const feeBps = chosen?.feeBps, shareBps = chosen?.v.shareBps, perThousand = feeBps && shareBps && !chosen?.ended && !chosen?.v.shut ? ((2n * ((1_000_000_000n * feeBps) / 10_000n)) * shareBps) / 10_000n : null;
  const others = (k: string) => { const it = m.at(k); return !!it && othersMarket(wallet, it.creator, it.lpAuth ?? it.trading?.lpAuth); };
  // a fund with less than a cent in it, and nothing of this wallet's, waits behind a press under the list. Where all of them are like that there is nothing to put aside
  const [small, setSmall] = useState(false), full = rows?.filter((r) => r.v.money >= CENT || (r.mine ?? 0n) > 0n), away = rows && full!.length ? rows.length - full!.length : 0;

  // the vaults of the same list: what each holds and whose it is. Largest first, an ended market's last
  const vaults: VaultRow[] | undefined = seen.items?.flatMap((it): VaultRow[] => {
    const id = it.address.toBase58(), owner = it.lpAuth ?? it.trading?.lpAuth ?? null, size = it.trading?.lpEquity ?? it.limitsInput?.lpEquity ?? null;
    if (!owner) return [];
    const n = named(id);
    return [{ id, name: seen.isEarly ? seen.nameOf(it) : n.name, mint: n.mint ?? it.mint ?? null, asset: it.asset, size, ended: (it.status !== undefined && it.status !== STATUS.ACTIVE) || isOver(it), who: wallet && owner.equals(wallet) ? "you" : it.creator?.equals(owner) ? "creator" : "other", owner: owner.toBase58(), item: it }];
  }).sort((a, b) => Number(a.ended) - Number(b.ended) || ((b.size ?? -1n) > (a.size ?? -1n) ? 1 : (b.size ?? -1n) < (a.size ?? -1n) ? -1 : 0));
  const vaultCols: Column<VaultRow>[] = [
    { id: "market", label: "Market", phone: "lead", cell: (r) => market(r, "vault-market") },
    { id: "size", label: "Vault", phone: "side", sort: (r) => r.size, cell: (r) => <span data-testid="vault-size" className="fig">{r.size === null ? "–" : moneyText(r.size)}<span className="block font-sans text-label text-soft md:hidden">vault</span></span> },
    { id: "who", label: "Provided by", cell: (r) => <span data-testid="vault-who">{r.who === "you" ? "You" : r.who === "creator" ? "The market's creator" : <AddressLine bare address={r.owner} label="wallet" />}</span> },
    { id: "go", label: "", phone: "end", cell: (r) => (r.who === "you" ? <ButtonLink href={`/my-markets/${r.id}`} size="s"><span data-testid="vault-manage">Manage</span></ButtonLink> : null) },
  ];

  return (
    <Page testid="stake-page" title="Stake" sub={<span data-testid="stake-says">{STAKE_SAYS}</span>} width="page">
      <DeploymentGate error={app.error} ready={!!app.adapter} loading={<StakeFrame />}>
        {!wallet ? <Notice testid="stake-connect" action={<ConnectButton />}>Connect a wallet to see your stakes.</Notice>
          : !stakes.data && !stakes.error ? <Card title="Your stakes" testid="stake-mine-loading"><Rows n={1} /></Card>
          : <BufferStakes ctx={ctx} wallet={wallet} balance={account.tokenBalance} named={named} over={(k) => !items || isOverAt(items, k)} unlisted={items ? undefined : m.error ? "Deposit is not offered while the market list can not be read. Trying again." : "Deposit appears once the market list is read."} others={others} heading="Your stakes" empty={<Card title="Your stakes" testid="stake-mine-none" pad><p className="text-soft">You have no stake in an insurance fund yet.</p></Card>} />}
        <Card title={<>Insurance funds <Help label="how a fund works" testid="stake-fine">{FUND_FINE}</Help></>} right={!rows && !failed ? <EarlyAsOf /> : undefined} testid="stake-funds">
          {failed ? <p data-testid="stake-error" className="px-3 pb-3 text-warn">The insurance funds could not be read. Trying again.</p>
            : <>
            {noFund ? <p data-testid="stake-no-fund" role="status" className="px-3 pb-3 text-warn">{noFund}{aside && alone ? <> <Link data-testid="stake-its-page" className="underline" href={`/trade/${linked}`}>See the market&apos;s page</Link></> : null}</p> : null}
            <div className="px-3 pb-2"><SearchField testid="fund-search" label="Search funds by token or market address" placeholder="Token or market address" value={q} onChange={setQ} className="max-w-sm" /></div>
            {/* until the live reads are in, the first picture stands on: its rows, and the time they were read beside the title (StakeFrame) */}
            {!rows ? <EarlyFunds /> : <DataTable label="Insurance funds" rows={found ?? (away && !small ? full : rows)} columns={cols} rowKey={(r) => r.id} rowTestid="fund-row" rowProps={(r) => ({ "data-market": r.id })} onRow={(r) => setOpen(r.id)} loading={LOADING_ROWS}
                foot={away && !sought ? <Button size="s" kind="quiet" className="-ml-2.5" data-testid="fund-small" aria-expanded={small} onClick={() => setSmall((v) => !v)}>{small ? "Hide" : "Show"} {away} {away === 1 ? "fund" : "funds"} with less than $0.01</Button> : undefined}
                empty={sought ? <p data-testid="fund-none-found" className="px-3 pb-3 text-soft">No fund matches “{q.trim()}”.</p> : <Empty testid="stake-none" title="No market has an insurance fund yet." action={<ButtonLink href="/create" size="s">Launch a market</ButtonLink>} />} />}
            </>}
          {read.data?.unread ? <p data-testid="stake-unread" className="px-3 pb-3 text-label text-warn">Some insurance funds could not be read. Trying again.</p> : null}
          {rows?.length ? <p data-testid="stake-past" className="border-t border-line px-3 py-2 text-label text-soft">Yearly is the past 7 days, not a promise.<span className="ml-1 inline-flex align-middle"><Help label="how the yearly figure is made">{PAST_SAYS} A market younger than 7 days has none.</Help></span></p> : null}
        </Card>
        <Card title={<>Vaults <Help label="what a vault is">{TWO_POTS}</Help></>} testid="stake-vaults">
          <p data-testid="vaults-says" className="px-3 pb-2 text-label text-soft">{VAULTS_SAYS}</p>
          <LookNote m={seen} />
          <DataTable label="Vaults" rows={vaults} columns={vaultCols} rowKey={(r) => r.id} rowTestid="vault-row" rowProps={(r) => ({ "data-market": r.id })} loading={3} empty={<p className="px-3 pb-3 text-soft">No market has a vault yet.</p>} />
        </Card>
        <Dialog open={!!chosen} onClose={close} title={chosen ? `${chosen.name} insurance fund` : "Insurance fund"} testid="fund-box" width={440}>
          {chosen && ctx ? (
            <div className="text-label text-soft">
              <BufferBlock key={`${chosen.id}:${wallet?.toBase58() ?? ""}`} ctx={ctx} wallet={wallet} market={chosen.v.market} balance={account.tokenBalance} name={chosen.name} over={chosen.ended} others={others(chosen.id)} gets={perThousand === null ? null : <p data-testid="fund-gets" className="mt-2 text-ink">{pct(shareBps!)} of trading fees: about {usd(perThousand)} for each $1,000 traders open, shared by all stakers.</p>} />
              {!wallet ? <div className="mt-3 flex flex-wrap items-center gap-3"><span>Connect a wallet to stake.</span><ConnectButton /></div> : null}
              <p className="mt-3">{FUND_FINE}</p>
            </div>
          ) : null}
        </Dialog>
      </DeploymentGate>
    </Page>
  );
}
