"use client";

import { useEffect, useState, type FC, type ReactNode } from "react";
import {
  AddressLine, Button, ButtonLink, Card, Chip, DataTable, Dialog, Empty, Fact, Facts, Field, Figure, Help, Icon, IconButton, MarketLabel, Menu, NextStep, Notice, Page, PoolBar, PoolFacts, PoolMeter, Quick, Rows, SearchField, Segmented, Sheet, Side, Skeleton, Slider,
  Stat, StatTile, StatusWord, Tabs, TextArea, TextField, ToastCard, TwoLines, menuItemCls, orderToast, say, type Column,
} from "@/components/lean/kit";

const Set: FC<{ name: string; children: ReactNode }> = ({ name, children }) => <Card title={name} pad><div className="flex flex-col items-start gap-3">{children}</div></Card>;
const Row: FC<{ say?: string; children: ReactNode }> = ({ say: s, children }) => <div className="w-full">{s ? <div className="mb-1 text-label text-soft">{s}</div> : null}<div className="flex flex-wrap items-center gap-2">{children}</div></div>;

interface M { name: string; price: number | null; change: number | null; volume: number | null; long: bigint | null; short: bigint; lever: number; ok: boolean }
const usd = (n: number) => BigInt(n) * 1_000_000n;
const LIST: M[] = [
  { name: "RAY", price: 1.3904, change: 5.81, volume: 776_700, long: usd(61), short: usd(339), lever: 2, ok: true }, { name: "ZEC", price: 795.78, change: -2.66, volume: 8_100_000, long: usd(1200), short: usd(900), lever: 5, ok: true },
  { name: "WIF", price: 0.1162, change: 3.12, volume: 2_300_000, long: usd(0), short: usd(420), lever: 3, ok: true }, { name: "BONK", price: 0.00005835, change: 0, volume: 412_000, long: usd(80), short: usd(80), lever: 1.4, ok: true },
  { name: "NEW", price: null, change: null, volume: null, long: null, short: usd(0), lever: 2, ok: false },
];
const COLS: Column<M>[] = [
  { id: "m", label: "Market", phone: "lead", sort: (r) => r.name, cell: (r) => <MarketLabel it={{ label: r.name }} name={r.name} text="s" side={<Chip soft>{r.lever}×</Chip>} /> },
  { id: "p", label: "Price", phone: "side", sort: (r) => r.price, cell: (r) => <Figure kind="price" v={r.price} /> }, { id: "c", label: "24h", sort: (r) => r.change, cell: (r) => <Figure kind="change" v={r.change} /> },
  { id: "v", label: "Volume", sort: (r) => r.volume, cell: (r) => <Figure kind="money" v={r.volume} short /> }, { id: "l", label: "Room", from: "lg", phone: "hide", width: "110px", cell: (r) => <PoolBar longUsed={usd(100)} longRoom={r.long} shortUsed={usd(40)} shortRoom={r.short} h={5} /> },
  { id: "s", label: "State", align: "left", cell: (r) => <StatusWord tone={r.ok ? "long" : "warn"}>{r.ok ? "Trading" : "Not yet"}</StatusWord> },
  { id: "x", label: "", phone: "foot", cell: () => <Button size="s">Close</Button> },
];

const All: FC = () => {
  const [side, setSide] = useState<"long" | "short">("long"), [amount, setAmount] = useState("100.00"), [lever, setLever] = useState(1.4), [tab, setTab] = useState<"p" | "t" | "h">("p"), [find, setFind] = useState(""), [open, setOpen] = useState<null | "sheet" | "dialog">(null), [tick, setTick] = useState(1.3904), [name, setName] = useState("");
  useEffect(() => { const t = setInterval(() => setTick((v) => Number((v + (Math.random() - 0.5) * 0.004).toFixed(4))), 1500); return () => clearInterval(t); }, []);
  const pool = { longUsed: usd(139), longRoom: usd(61), shortUsed: usd(0), shortRoom: usd(339) };
  const demo = (bad: boolean) => { const t = orderToast("Long RAY · $139"); setTimeout(() => t.sent(), 1200); setTimeout(() => (bad ? t.fail("The price moved past your limit.", { moved: false, next: "Try again." }) : t.done("Filled at 1.4156 in 1.3 s")), 2600); };
  return (
    <div className="grid min-w-0 grid-cols-1 content-start gap-1">
      <Set name="Button">
        <Row say="l"><Button kind="long" size="l">Long RAY · $139</Button><Button kind="short" size="l">Short RAY</Button><Button kind="act" size="l">Launch</Button></Row>
        <Row say="m"><Button kind="act">Deposit</Button><Button>Withdraw</Button><Button kind="quiet">Cancel</Button><Button kind="danger">Remove</Button><ButtonLink href="/markets" icon="right">All markets</ButtonLink></Row>
        <Row say="s"><Button size="s">Close</Button><Button size="s" kind="act">Claim</Button><Button size="s" kind="quiet" icon="copy">Copy</Button></Row>
        <Row say="working, off with its reason, off"><Button kind="long" size="l" busy busyText="Approve">Long RAY · $139</Button><Button kind="long" size="l" why="Enter an amount">Long</Button><Button kind="long" size="l" why="No room: $61 left">Long</Button><Button busy>Claim</Button><Button disabled>Claim</Button></Row>
        <Row say="pictures"><IconButton icon="star" label="Watch" /><IconButton icon="star" label="Watched" on /><IconButton icon="sun" label="Light" /><IconButton icon="close" label="Close" size="s" /><IconButton icon="copy" label="Copy" disabled />{(["search", "down", "check", "out", "menu", "more", "plus", "swap", "moon", "wallet", "warn", "list", "chart", "rocket", "person"] as const).map((i) => <Icon key={i} name={i} className="text-soft" />)}</Row>
      </Set>
      <Set name="Ticket">
        <div className="grid w-full max-w-[292px] gap-2.5">
          <Segmented label="Side" value={side} onChange={setSide} options={[{ id: "long", label: "Long", tone: "long" }, { id: "short", label: "Short", tone: "short" }]} />
          <Field label="You put in" note="Free $2,397.08" value={amount} onChange={setAmount} unit="USDC" />
          <Quick label="Share of what is free" items={["10%", "25%", "50%", "Max"].map((label) => ({ label, onPick: () => setAmount("250.00") }))} />
          <Slider label="Leverage" min={1} max={2} room={1.6} value={lever} onChange={setLever} shown={`${lever.toFixed(1)}×`} text={`${lever} times`} from="1×" to="room for 1.6× now · market 2×" />
          <Facts boxed><Fact label="Position" sub="100.1 RAY">$139.18</Fact><Fact label="Get in at" sub={<span className="text-warn">+1.80%</span>}>1.4156</Fact><Fact label="Cost to open" help="Spread and crowding together.">$2.64</Fact><Fact label="Liquidation" sub="-65.7%">0.4776</Fact></Facts>
          <Button kind={side} size="l" full>{side === "long" ? "Long" : "Short"} RAY · $139</Button>
        </div>
      </Set>
      <Set name="Boxes">
        <div className="grid w-full gap-2.5 sm:grid-cols-2">
          <Field label="Size" value="100.1" onChange={() => {}} unit="RAY" onUnit={() => {}} unitLabel="Size in RAY. Switch to USDC" hint="≈ $139.18" /><Field label="Deposit" note="$12.00" onMax={() => {}} value="50" onChange={() => {}} unit="USDC" error="You have $12.00 in your wallet" />
          <Field label="Empty" value="" onChange={() => {}} unit="USDC" room /><Field label="Locked" value="100" onChange={() => {}} unit="USDC" disabled hint="Your last request is not finished" />
          <TextField label="Fee for the creator" value={name} onChange={setName} placeholder="0.10" unit="%" figure hint="Paid by every trade" /><TextField label="Token" value="abc" onChange={() => {}} error="This is not a token address" /><TextArea label="Your message" value="" onChange={() => {}} rows={2} placeholder="What did you do, and what happened?" />
        </div>
        <SearchField label="Search markets" hotkey value={find} onChange={setFind} className="w-full" />
        <Slider className="w-full" label="Nothing to choose" min={1} max={2} room={1} value={1} onChange={() => {}} shown="1×" to="no room for more" />
        <Segmented label="Size" size="s" value="b" onChange={() => {}} options={[{ id: "a", label: "Hour" }, { id: "b", label: "Day" }, { id: "c", label: "Week" }, { id: "d", label: "Off", disabled: true }]} className="w-full" />
      </Set>
      <Set name="Pool meter">
        <div className="w-full max-w-[292px]"><PoolMeter pool={usd(1002)} {...pool}><PoolFacts spread="1.00%" crowding="+0.79%" crowdingSide="long" costs buffer={usd(200)} /></PoolMeter></div>
        <div className="w-full"><PoolMeter size="l" pool={usd(12400)} longUsed={usd(3100)} longRoom={usd(1800)} shortUsed={usd(900)} shortRoom={usd(4000)} /></div>
        <div className="grid w-full max-w-[292px] gap-3"><PoolMeter size="s" pool={usd(10)} longUsed={usd(200)} longRoom={0n} shortUsed={0n} shortRoom={usd(400)} /><PoolMeter pool={null} longUsed={null} longRoom={null} shortUsed={null} shortRoom={null} /><PoolMeter pool={undefined} longUsed={undefined} longRoom={undefined} shortUsed={undefined} shortRoom={undefined} /></div>
      </Set>
      <Card>
        <Tabs label="Your trading" value={tab} onChange={setTab} tabs={[{ id: "p", label: "Positions", count: 2 }, { id: "t", label: "Trades" }, { id: "h", label: "Your history" }]} right={<>Open profit <Figure kind="money" v={-4_210_000n} signed /></>} />
        <DataTable label="Markets" rows={LIST} columns={COLS} rowKey={(r) => r.name} href={() => "/markets"} chosen={(r) => r.name === "RAY"} before={(r, _i, sorted) => (r.name === "BONK" && !sorted ? "Launched by users" : null)} />
      </Card>
      <Card title="Table on its way, and empty"><DataTable label="Loading" rows={undefined} columns={COLS} rowKey={(r) => r.name} loading={2} /><DataTable label="Empty" rows={[]} columns={COLS} rowKey={(r) => r.name} empty={<Empty title="No open positions" action={<ButtonLink href="/markets" kind="act">Find a market</ButtonLink>}>What you hold stands here, with its profit.</Empty>} /></Card>
      <Set name="Figures">
        <Row say="price, live"><Figure kind="price" v={tick} size="price" live /><Figure kind="price" v={98_123.456} /><Figure kind="price" v={795.78} /><Figure kind="price" v={12.3456} /><Figure kind="price" v={0.1162} /><Figure kind="price" v={0.002573} /><Figure kind="price" v={0.00005835} /><Figure kind="price" v={null} /><Figure kind="price" v={undefined} /></Row>
        <Row say="money"><Figure kind="money" v={2_397_080_000n} /><Figure kind="money" v={2_660_000n} signed /><Figure kind="money" v={-2_660_000n} signed /><Figure kind="money" v={-900n} signed /><Figure kind="money" v={900n} /><Figure kind="money" v={776_712} short /><Figure kind="money" v={8_100_000} short /><Figure kind="money" v={null} /></Row>
        <Row say="percent, leverage, tokens"><Figure kind="change" v={5.81} /><Figure kind="change" v={-2.66} /><Figure kind="change" v={0} /><Figure kind="change" v={0.0104} dp={4} /><Figure kind="lever" v={1.4} /><Figure kind="lever" v={2} /><Figure kind="amount" v={100.1} unit="RAY" /><Figure kind="amount" v={12_345_678} short unit="BONK" /></Row>
        <div className="flex w-full flex-wrap gap-6"><StatTile label="Total" size="lg" value="$2,397.08" sub="in your wallet and markets" /><StatTile label="Free" value={undefined} /><StatTile label="Profit" size="sm" tone="short" value="-$4.21" help="Open positions only." /><Stat label="Funding 1h"><Figure kind="change" v={0.0104} dp={4} /></Stat></div>
      </Set>
      <Set name="Words and states">
        <Row><Chip tone="warn"><b className="font-semibold">Devnet</b> test money</Chip><Chip>Free <span className="fig">$2,397.08</span></Chip><Chip soft>2×</Chip><Side side="long" lever="1.4×" /><Side side="short" /><StatusWord>Healthy</StatusWord><StatusWord tone="warn">Close to liquidation</StatusWord><StatusWord tone="short">Being liquidated</StatusWord><StatusWord tone="dim">Ended</StatusWord><span className="flex items-center gap-1">Crowding <Help label="crowding">The fuller a side is, the more it costs to join it.</Help></span></Row>
        <Row><MarketLabel it={{ label: "RAY" }} name="RAY" text="l" size={30} side={<Chip soft>2×</Chip>} sub="Pool $1,002" /><MarketLabel it={{ label: "AVERY" }} name="AVERYLONGTOKENNAME · 28Eu" href="/markets" /></Row>
        <AddressLine address="HBCcoJrZ6fn5mx6WMF6vB9HNoqyPnjG1Jto9LYAtU8TE" />
        <div className="grid w-full gap-1.5"><Notice>Prices from 40 s ago. Updating.</Notice><Notice tone="warn" action={<Button size="s">Add money</Button>}>4% from liquidation.</Notice><Notice tone="error">The network did not answer. Trying again every few seconds.</Notice><NextStep action={<ButtonLink href="/faucet" size="s" kind="act">Get test USDC</ButtonLink>}>You need test money to trade.</NextStep></div>
        <div className="w-full"><Rows n={1} /><Rows n={2} h={40} /><Skeleton w={120} h={12} /></div>
      </Set>
      <Set name="Over the page">
        <Row><Button onClick={() => setOpen("sheet")}>Sheet</Button><Button onClick={() => setOpen("dialog")}>Dialog</Button><Button onClick={() => demo(false)}>Order that fills</Button><Button onClick={() => demo(true)}>Order that fails</Button><Button onClick={() => say("Address copied")}>One line</Button>
          <Menu label="More pages" button={({ props }) => <Button {...props} icon="down">Menu</Button>}>{(close) => <><button data-k="item" type="button" className={menuItemCls} onClick={close}>Copy address</button><button data-k="item" type="button" className={menuItemCls} onClick={close}>Disconnect</button></>}</Menu></Row>
        <div className="grid w-full max-w-[308px] gap-2">{([{ stage: "sign" }, { stage: "sent" }, { stage: "done", text: "Filled at 1.4156 in 1.3 s", href: "#" }, { stage: "failed", text: "The price moved past your limit.", moved: false, next: "Try again." }] as const).map((t) => <ToastCard key={t.stage} t={{ id: t.stage, title: "Long RAY · $139", ...t }} onClose={() => {}} />)}</div>
        <Sheet open={open === "sheet"} onClose={() => setOpen(null)} title="Long RAY" footer={<Button kind="long" size="l" full onClick={() => setOpen(null)}>Long RAY · $139</Button>}><Field label="You put in" note="Free $2,397.08" value={amount} onChange={setAmount} unit="USDC" /></Sheet>
        <Dialog open={open === "dialog"} onClose={() => setOpen(null)} title="Close your position" footer={<div className="flex justify-end gap-2"><Button onClick={() => setOpen(null)}>Keep it</Button><Button kind="act" onClick={() => setOpen(null)}>Close all</Button></div>}><Facts><Fact label="You get back about">$97.34</Fact><Fact label="Profit" tone="short">-$2.66</Fact></Facts></Dialog>
      </Set>
      <Card><TwoLinesDemo /></Card>
    </div>
  );
};
const TwoLinesDemo: FC = () => <div className="flex items-center justify-between p-3"><MarketLabel it={{ label: "RAY" }} name="RAY" sub="$776.7K" /><span className="fig text-right"><TwoLines top="1.3904" under={<Figure kind="change" v={5.81} />} /></span></div>;

export const KitGallery: FC = () => (
  <Page title="The kit" sub="Every piece in every state. On the left dark, on the right light; on a phone one under the other." width="full" testid="kit-gallery">
    <div className="grid grid-cols-1 gap-3 xl:grid-cols-2">
      {(["dark", "light"] as const).map((t) => <div key={t} data-theme={t} data-testid={`kit-${t}`} className="min-w-0 bg-page p-1 text-ink"><All /></div>)}
    </div>
  </Page>
);
