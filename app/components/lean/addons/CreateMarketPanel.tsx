"use client";

/**
 * Launch a market in one go: pick a token, turn the dials, press once. The launch creates the market, sets its price feed, adds the
 * creator's liquidity and opens it for trading (2 wallet approvals, lib/engine/addons/launcher/open.ts). Everything else has a default under Advanced.
 * Look and controls: the app's original launch wizard (components/create). `{ ctx }` is all it needs; the page adds the wallet's USDC, the faucet and
 * the wallet's half-finished markets.
 */
import { FC, useEffect, useMemo, useState, type ReactNode } from "react";
import Link from "next/link";
import { PublicKey } from "@solana/web3.js";
import { useWalletCompat } from "@/hooks/useWalletCompat";
import { useLauncher } from "@/hooks/lean/addons/useLauncher";
import { useUserFeed, type UserFeedState } from "@/hooks/lean/addons/useUserFeed";
import type { AddonsContext } from "@/lib/engine/addons/context";
import { DEFAULT_LAUNCH, maxOiFromNotional, feeSplit, validateLaunch, feedHealth, formatAge, freshestFeedSymbol, RELAY_MAX_FEED_AGE_SECS, USER_LAUNCH, userLaunchFeed, openRefusals, LAUNCH_SOL_LAMPORTS, type LaunchInputs, type OpenChoices, type OpenStage, type Unopened } from "@/lib/engine/addons/launcher";
import { DEFAULT_LP_DEPOSIT, defaultDials, maxTradeFeeFor } from "@/lib/engine/addons/views/enable";
import { beforeDepositLine } from "@/lib/engine/addons/views/lp-withdraw";
import { needsMintCheck, priceText as perUnit, unitText, PUSHERS, QUORUM } from "@/lib/feeds/client";
import { liqMovePctAtFullLeverage } from "@/lib/liquidation-risk";
import { RotaryDial } from "@/components/create/RotaryDial";
import { Button, ButtonLink } from "@/components/ui/Button";
import { ConnectButton } from "@/components/wallet/ConnectButton";
import { LauncherMarketsTable } from "./LauncherMarketsTable";
import { TokenPicker, MintChip } from "./TokenPicker";
import { formatUnits, parseUnits } from "@/lib/engine/units";
import { secsToSlots } from "@/lib/engine/slot-time";
import { useSlotSeconds } from "@/hooks/lean/useSlotSeconds";

const box = "rounded-[4px] border border-[var(--border)] bg-[var(--panel-bg)] p-4 sm:p-5";
const btn = "min-h-9 border border-[var(--border)] px-3 text-[12px] font-medium disabled:opacity-50";
const input = "mt-1 min-h-10 w-full rounded-[2px] border border-[var(--border)] bg-[var(--bg-elevated)] px-3 text-[13px] text-[var(--text)] focus:border-[var(--accent)]/50 focus:outline-none";
const cap = "text-[10px] uppercase tracking-[0.16em] text-[var(--text-secondary)]";
const pct = (bps: bigint) => `${Number(bps) / 100}%`;
const usdText = (v: bigint) => Number(formatUnits(v, 6, 2)).toLocaleString("en-US");
const num = (bps: number) => String(bps / 100);
const USER_FORM = {
  im: String(Number(USER_LAUNCH.imBps) / 100), mm: String(Number(USER_LAUNCH.mmBps) / 100), liq: String(Number(USER_LAUNCH.liqFeeBps) / 100), fee: String(Number(USER_LAUNCH.tradeFeeBps) / 100),
  move: String(Number(USER_LAUNCH.maxMoveBps) / 100), oi: "10000", age: "", minMm: "0.001",
};
const parseBps = (t: string): bigint | null => { const v = parseUnits(t, 2); return v === null ? null : v; }; // "0.10" (percent) -> 10 bps

/** the leverage dial writes the three rules that go together: initial margin, half of it as maintenance margin, and a price step that fits inside it */
export function rulesForLeverage(x: number, user: boolean): { im: string; mm: string; move: string } {
  const im = Math.floor(10_000 / x), mm = Math.floor(im / 2);
  return { im: num(im), mm: num(mm), move: num(user && mm >= 600 ? Number(USER_LAUNCH.maxMoveBps) : Number(DEFAULT_LAUNCH.maxMoveBps)) };
}

const STAGES: { key: OpenStage; text: string }[] = [
  { key: "create", text: "Create the market" }, { key: "price", text: "Set its price feed" }, { key: "liquidity", text: "Add your liquidity" }, { key: "ready", text: "Open for trading" },
];
/** where the launch is; the first approval is step 1, the second covers the rest */
const LaunchSteps: FC<{ stage: OpenStage; note?: string | null }> = ({ stage, note }) => {
  const at = STAGES.findIndex((s) => s.key === stage);
  return (
    <div data-testid="launcher-steps" data-stage={stage} role="status" aria-live="polite">
      <div className="h-1.5 w-full overflow-hidden bg-[var(--bg-surface)]"><div className="h-full bg-[var(--accent)] transition-[width] duration-300" style={{ width: `${(at / STAGES.length) * 100 + 8}%` }} /></div>
      <ol className="mt-3 space-y-1.5">
        {STAGES.map((s, i) => (
          <li key={s.key} data-state={i < at ? "done" : i === at ? "now" : "todo"} className="flex items-center gap-2 text-[12px]">
            <span aria-hidden="true" className={`flex h-5 w-5 shrink-0 items-center justify-center border text-[10px] ${i < at ? "border-[var(--long)]/30 text-[var(--long)]" : i === at ? "border-[var(--accent)]/50 text-[var(--accent-text)]" : "border-[var(--border)] text-[var(--text-dim)]"}`}>{i < at ? "✓" : i === at ? "•" : ""}</span>
            <span className={i === at ? "font-medium text-[var(--text)]" : "text-[var(--text-secondary)]"}>{s.text}</span>
          </li>
        ))}
      </ol>
      {note && <p data-testid="launcher-progress" className="mt-3 text-[12px] text-[var(--text-secondary)]">{note}</p>}
    </div>
  );
};

const Row: FC<{ k: string; tip?: string; testid?: string; warn?: boolean; children: ReactNode }> = ({ k, tip, testid, warn, children }) => (
  <div data-testid={testid} className="flex items-baseline justify-between gap-3 border-b border-[var(--border-subtle)] py-[7px] last:border-b-0">
    <span title={tip} className={`text-[10px] uppercase tracking-[0.12em] text-[var(--text-secondary)] ${tip ? "cursor-help underline decoration-dotted underline-offset-2" : ""}`}>{k}</span>
    <span className={`text-right text-[12px] tabular-nums ${warn ? "text-[var(--warning)]" : "text-[var(--text)]"}`}>{children}</span>
  </div>
);

/** a market this wallet created that is not open yet */
export interface UnfinishedMarket extends Pick<Unopened, "market" | "record"> { name: string }

/** the four steps between picking a token and having a price; never a bare spinner: a failure says why and offers Retry */
const FeedSteps: FC<{ s: UserFeedState; onRetry: () => void }> = ({ s, onRetry }) => {
  if (s.phase === "refused") return <ul data-testid="launcher-token-refused" role="alert" className="mt-2 text-[13px]">{s.reasons.map((r) => <li key={r}>{r}</li>)}</ul>;
  const at = s.phase === "checking" ? 0 : s.phase === "creating" || (s.phase === "failed" && !s.read) ? (s.info ? 1 : 0) : s.phase === "live" || s.phase === "catching-up" ? 3 : 2;
  const live = s.phase === "live" && s.read && s.info;
  const steps = ["Checking the token", "Creating its price feed", `Waiting for the first price (${s.read?.reported ?? 0} of ${PUSHERS} price sources have reported, needs ${QUORUM})`,
    s.phase === "catching-up" && s.catchUp && s.read && s.info ? `The price is catching up with the market: ${perUnit(s.read.price, s.info.symbol, s.info.unitExp)} now, about ${perUnit(s.catchUp.market, s.info.symbol, s.info.unitExp)} on the market. It moves at most 10% a minute, so about ${s.catchUp.minutes} more minute${s.catchUp.minutes === 1 ? "" : "s"}` :
      live ? `Price is live: ${perUnit(s.read!.price, s.info!.symbol, s.info!.unitExp)}` : "Price is live"];
  return (
    <div data-testid="launcher-token-steps" data-phase={s.phase} className="mt-2 text-[13px]">
      <ol>{steps.map((t, i) => <li key={i} data-step={i} data-state={i < at || live ? "done" : i === at ? "now" : "todo"} className={i <= at ? "" : "text-[var(--text-muted)]"}>{i < at || live ? "✓ " : i === at ? "• " : ""}{t}</li>)}</ol>
      {s.phase === "failed" && <p data-testid="launcher-token-problem" role="alert" className="mt-1">{s.problem} <button data-testid="launcher-token-retry" className={btn} onClick={onRetry}>Retry</button></p>}
    </div>
  );
};

export const CreateMarketPanel: FC<{ ctx: AddonsContext; /** the wallet's USDC (undefined = not known here) */ usdc?: bigint | null; faucet?: ReactNode; unfinished?: UnfinishedMarket[]; onOpened?: () => void }> = ({ ctx, usdc, faucet, unfinished = [], onOpened }) => {
  const wallet = useWalletCompat();
  const L = useLauncher(ctx, wallet.publicKey);
  const [feedKey, setFeedKey] = useState("");
  const [nowSecs, setNowSecs] = useState(() => Math.floor(Date.now() / 1000));
  useEffect(() => { const t = setInterval(() => setNowSecs(Math.floor(Date.now() / 1000)), 1000); return () => clearInterval(t); }, []);
  const [lp, setLp] = useState(formatUnits(DEFAULT_LP_DEPOSIT, 6, 6));
  const [f, setF] = useState({ im: "10", mm: "5", liq: "0.5", fee: "0.1", move: String(Number(DEFAULT_LAUNCH.maxMoveBps) / 100), oi: "10000", age: "", minMm: "0.001" });
  const picked = useUserFeed(ctx.conn), token = picked.state, info = token?.info ?? null;
  const [uf, setUf] = useState(USER_FORM);
  const [ticked, setTicked] = useState(false);
  useEffect(() => setTicked(false), [token?.token.mint]);
  // the open interest the token's pools can carry bounds the default: never above the offered cap
  useEffect(() => { if (info) setUf({ ...USER_FORM, oi: String(Math.min(Math.floor(info.oiCapUsd * 100) / 100, Number(USER_FORM.oi))) }); }, [info?.feed, info?.oiCapUsd]); // eslint-disable-line react-hooks/exhaustive-deps
  // the max age is a number of slots on the chain; in seconds here, as long as a slot takes on this network. Not touched: the default number of slots
  const slot = useSlotSeconds(ctx.conn), raw = token ? uf : f, slots = (token ? USER_LAUNCH : DEFAULT_LAUNCH).maxStaleness, form = { ...raw, age: raw.age || String(Math.round(Number(slots) * slot)) };
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) => (token ? setUf : setF)((o) => ({ ...o, [k]: e.target.value }));
  // without a wallet the prices are read once: how old a feed is counts from that read, or an idle page would call every feed stale
  const feedNow = wallet.publicKey ? nowSecs : L.readAt ?? nowSecs;
  const readAgo = nowSecs - feedNow;
  const defaultSym = useMemo(() => (L.feeds ? freshestFeedSymbol(L.feeds, L.publishTimes, feedNow) : undefined), [L.feeds, L.publishTimes, feedNow]);
  const major = useMemo(() => L.feeds?.find((x) => x.symbol === (feedKey || defaultSym)), [L.feeds, feedKey, defaultSym]);
  const userFeed = useMemo(() => (info ? userLaunchFeed(info) : undefined), [info]);
  const feed = token ? userFeed : major;
  const watched = token ? null : major?.symbol ?? null, { watchFeed } = L;
  useEffect(() => { watchFeed(watched); }, [watched, watchFeed]);
  const health = (sym: string) => feedHealth(L.publishTimes?.[sym], feedNow);

  const mark = feed && !token ? L.marks?.[feed.symbol] : undefined;
  const priceText = token ? (token.phase === "live" && token.read ? formatUnits(token.read.price, 6, 6) : "") : mark !== undefined ? formatUnits(mark, 6, 2) : "";
  const inputs: Partial<LaunchInputs> = {
    feed, feedPrice: (token ? parseUnits(priceText, 6) : mark) ?? undefined, imBps: parseBps(form.im) ?? undefined, mmBps: parseBps(form.mm) ?? undefined, liqFeeBps: parseBps(form.liq) ?? undefined,
    tradeFeeBps: parseBps(form.fee) ?? undefined, maxMoveBps: parseBps(form.move) ?? undefined, maxOi: maxOiFromNotional(parseUnits(form.oi, 6), parseUnits(priceText, 6)), // the field is USDC notional; Core wants base units at the current price
    maxStaleness: !raw.age ? slots : /^\d+$/.test(raw.age) ? secsToSlots(BigInt(raw.age)) : 0n, minMm: parseUnits(form.minMm, 6) ?? undefined,
  };
  const problems = !L.cfg ? ["Loading the launcher…"] : token && token.phase !== "live" ? [token.phase === "catching-up" ? "Waiting for the price to catch up with the market: a market started now would start on an old price." : "Waiting for the token's price."] : validateLaunch(inputs, L.cfg, L.gate ?? null);
  const mustTick = !!info && needsMintCheck(info.flags);
  const split = L.cfg ? feeSplit(L.cfg) : null;
  const lpAmount = parseUnits(lp, 6) ?? 0n;
  const open: OpenChoices = { lpAmount };
  const im = inputs.imBps ?? 0n, mm = inputs.mmBps ?? 0n, feeBps = inputs.tradeFeeBps ?? 0n;
  const rulesOk = problems.length === 0;
  const refusals = rulesOk && wallet.publicKey ? openRefusals({ margins: { imBps: im, mmBps: mm, tradeFeeBps: feeBps }, creator: wallet.publicKey, open, walletBalance: 2n ** 63n }).map((r) => r.text) : [];
  // an unfinished launch is finished with ITS rules and price feed, not with what is picked on this page; only the liquidity comes from here
  const was = L.pending?.inputs, wasName = was?.feed.symbol ?? "";
  const wasRefused = was && wallet.publicKey ? openRefusals({ margins: { imBps: was.imBps, mmBps: was.mmBps, tradeFeeBps: was.tradeFeeBps }, creator: wallet.publicKey, open, walletBalance: 2n ** 63n }).map((r) => r.text) : [];
  const short = usdc !== undefined && usdc !== null && usdc < lpAmount;
  const ready = rulesOk && refusals.length === 0 && !short && !!wallet.publicKey && !L.busy && !L.unsettled && (!mustTick || ticked);
  const lev = im > 0n ? Math.round((10_000 / Number(im)) * 2) / 2 : 1;
  const liqMove = im > 0n ? liqMovePctAtFullLeverage(Number(im), Number(mm)) : null;
  const patch = (o: Partial<typeof f>) => (token ? setUf : setF)((v) => ({ ...v, ...o }));
  const feeMax = Math.max(0.1, Math.min(1, Number(im > mm ? maxTradeFeeFor(im, mm) : 100n) / 100));
  const launchLev = im > mm ? Number(defaultDials({ imBps: im, mmBps: mm, tradeFeeBps: feeBps }, wallet.publicKey ?? PublicKey.default).lLaunch) / 100 : null;
  const done = L.opened;
  useEffect(() => { if (L.opened) onOpened?.(); }, [L.opened]); // eslint-disable-line react-hooks/exhaustive-deps
  // the market of an opening that stopped a moment ago comes first; the chain's own list follows (it survives a reload or another device)
  const todo: UnfinishedMarket[] = [...(L.unopened ? [{ market: L.unopened.market, record: L.unopened.record, name: "Your new market" }] : []), ...unfinished.filter((u) => !L.unopened?.market.equals(u.market) && !L.pending?.market.publicKey.equals(u.market) /* Finish launch does it all */ && u.market.toBase58() !== L.opened)];

  if (done) return (
    <div data-testid="launcher-panel" className={`${box} flex flex-col items-start gap-3`}>
      <div className="flex h-10 w-10 items-center justify-center border border-[var(--long)]/40 bg-[var(--long)]/[0.08] text-[18px] text-[var(--long)]" aria-hidden="true">✓</div>
      <h2 className="text-[18px] font-medium text-[var(--text)]" style={{ fontFamily: "var(--font-display)" }}>Your market is open</h2>
      <p data-testid="launcher-done" data-market={done} className="break-all text-[12px] text-[var(--text-secondary)]" style={{ fontFamily: "var(--font-mono)" }}>{done}</p>
      <div className="flex flex-wrap gap-2">
        <ButtonLink href={`/trade/${done}`} variant="primary"><span data-testid="launcher-trade">Trade it</span></ButtonLink>
        <ButtonLink href="/my-markets" variant="secondary">My markets</ButtonLink>
        <Button variant="secondary" data-testid="launcher-again" onClick={() => L.again()}>Launch another</Button>
      </div>
    </div>
  );

  return (
    <div data-testid="launcher-panel" className="flex flex-col gap-4">
      {!L.busy && todo.slice(0, 3).map((u) => (
        <section key={u.market.toBase58()} data-testid={`launcher-unfinished-${u.market.toBase58()}`} className="flex flex-wrap items-center justify-between gap-3 border border-[var(--warning)]/40 bg-[var(--warning)]/[0.05] px-4 py-3">
          <div className="text-[13px] text-[var(--text)]"><span title={u.market.toBase58()}>{u.name}</span> is not open yet. <span data-testid="launcher-finish-cost" className="text-[var(--text-secondary)]">Finishing takes {usdText(lpAmount)} USDC of liquidity.</span></div>
          <Button size="sm" variant="primary" data-testid="launcher-finish-opening" disabled={!wallet.publicKey || lpAmount <= 0n || short} title={`Adds ${lp} USDC of liquidity and opens it`} onClick={() => void L.finishOpening({ market: u.market, record: u.record, open })}>Finish opening</Button>
        </section>
      ))}

      <section data-testid="launcher-create" className={box}>
        <h2 className={cap}>1 · Token</h2>
        <div className="mt-3 flex flex-wrap gap-2" role="group" aria-label="Majors" data-testid="launcher-feeds">
          {L.feeds?.map((x) => {
            const h = health(x.symbol), on = !token && x.symbol === feed?.symbol;
            return (
              <button key={x.symbol} type="button" data-testid={`launcher-feed-${x.symbol}`} data-health={h.health} aria-pressed={on} disabled={h.health === "stale" && !on} title={h.ageSecs === null ? undefined : `Price updated ${formatAge(Math.max(0, nowSecs - L.publishTimes![x.symbol]!))} ago`}
                onClick={() => { picked.clear(); setFeedKey(x.symbol); }}
                className={`min-w-[92px] border px-3 py-2 text-left transition-colors disabled:opacity-40 ${on ? "border-[var(--accent)] bg-[var(--accent)]/[0.08]" : "border-[var(--border)] hover:border-[var(--accent)]/40"}`}>
                <span className="block text-[13px] font-semibold text-[var(--text)]">{x.symbol}</span>
                <span className="block text-[11px] tabular-nums text-[var(--text-secondary)]">{L.marks?.[x.symbol] !== undefined ? `$${formatUnits(L.marks[x.symbol], 6, 2)}` : h.health === "stale" ? "no price" : "…"}</span>
              </button>
            );
          })}
        </div>
        {feed && !token && health(feed.symbol).health === "stale" && <p data-testid="launcher-stale-feed" className="mt-2 text-[12px] text-[var(--warning)]">This price feed is stale on this network: pick a fresher one.</p>}
        <div className="mt-3"><TokenPicker onPick={picked.pick} /></div>
        {token && (
          <div data-testid="launcher-token" className="text-[13px]">
            <p>{token.token.name} ({token.token.symbol}) <MintChip mint={token.token.mint} /></p>
            <FeedSteps s={token} onRetry={picked.retry} />
            {info && unitText(info.symbol, info.unitExp) && <p data-testid="launcher-unit" className="mt-1 text-[12px] text-[var(--text-secondary)]">{unitText(info.symbol, info.unitExp)}. Prices and sizes are per unit.</p>}
            {mustTick && (
              <label className="mt-2 block"><input data-testid="launcher-mint-tick" type="checkbox" checked={ticked} onChange={(e) => setTicked(e.target.checked)} />{" "}
                This token is flagged. The mint I mean is exactly <span className="break-all">{info!.mint}</span></label>
            )}
          </div>
        )}
      </section>

      <section className={box}>
        <h2 className={cap}>2 · Market</h2>
        <div data-testid="launcher-dials" className="mt-4 grid grid-cols-1 justify-items-center gap-x-4 gap-y-6 sm:grid-cols-3">
          <RotaryDial label="Leverage" value={lev} min={2} max={10} step={0.5} format={(v) => `${v}×`} caption={liqMove === null ? undefined : `liq at ${(Math.floor(liqMove * 10) / 10).toFixed(1)}% move`} disabled={L.busy} onChange={(v) => patch(rulesForLeverage(v, !!token))} />
          <RotaryDial label="Liquidity" value={Number(lp) || 0} min={100} max={10_000} step={100} format={(v) => v.toLocaleString("en-US")} caption="USDC" disabled={L.busy} onChange={(v) => setLp(String(v))} />
          <RotaryDial label="Trading fee" value={Number(form.fee) || 0} min={0.1} max={feeMax} step={0.05} format={(v) => `${v.toFixed(2)}%`} caption={split ? `you earn ${pct(split.creatorBps)} of it` : undefined} disabled={L.busy} onChange={(v) => patch({ fee: String(Math.round(v * 100) / 100) })} />
        </div>
        <details key={token ? "token" : "major"} data-testid="launcher-advanced" className="mt-5 border-t border-[var(--border)]/50 pt-3">
          <summary className="cursor-pointer select-none text-[12px] text-[var(--text-secondary)] hover:text-[var(--text)]">Advanced</summary>
          <div className="mt-3 grid gap-3 text-[11px] text-[var(--text-secondary)] sm:grid-cols-3">
            <label>Open interest cap (USDC)<input data-testid="launcher-oi" className={input} inputMode="decimal" value={form.oi} onChange={set("oi")} />
              {inputs.maxOi !== undefined && feed && <span data-testid="launcher-oi-base" className="mt-1 block text-[10px] text-[var(--text-muted)]">= {formatUnits(inputs.maxOi, 6, 6)} {feed.symbol}</span>}
            </label>
            <label>Initial margin (%)<input data-testid="launcher-im" className={input} inputMode="decimal" value={form.im} onChange={set("im")} /></label>
            <label>Maintenance margin (%)<input data-testid="launcher-mm" className={input} inputMode="decimal" value={form.mm} onChange={set("mm")} /></label>
            <label>Liquidation fee (%)<input data-testid="launcher-liq" className={input} inputMode="decimal" value={form.liq} onChange={set("liq")} /></label>
            <label>Trading fee (%)<input data-testid="launcher-fee" className={input} inputMode="decimal" value={form.fee} onChange={set("fee")} /></label>
            <label>Max price move per update (%)<input data-testid="launcher-move" className={input} inputMode="decimal" value={form.move} onChange={set("move")} /></label>
            <label>Price max age (seconds)<input data-testid="launcher-age" className={input} inputMode="numeric" value={form.age} onChange={set("age")} /></label>
          </div>
          <p data-testid="launcher-age-note" className="mt-2 text-[11px] text-[var(--text-muted)]">The market takes new prices only from a feed updated in the last {RELAY_MAX_FEED_AGE_SECS} seconds. If its own price gets older than the max age ({form.age} seconds, about {Math.round(Number(form.age) / 60) || "?"} minutes), anyone can start a wind-down.</p>
        </details>
      </section>

      <div className="grid gap-4 sm:grid-cols-2">
        <section className={box}>
          <h2 className={`${cap} mb-2`}>Pre-flight</h2>
          <Row k="Market">{feed ? `${feed.symbol} perpetual` : "–"}</Row>
          <Row k={readAgo > 90 ? `Price, ${formatAge(readAgo)} ago` : "Price now"} testid="launcher-price" warn={!priceText} tip="The market starts on its price feed.">{priceText ? `$${priceText}` : "waiting for a price"}</Row>
          <Row k="Leverage at launch" tip="The limit starts here and rises towards your setting as liquidity grows.">{launchLev === null ? "–" : `${launchLev}× → ${lev}×`}</Row>
          <Row k="You put in" testid="launcher-cost" tip="Your liquidity. It backs every trade on this market.">{usdText(lpAmount)} USDC</Row>
          <Row k="Network cost" tip="Rent for the new accounts and transaction fees">≈ {LAUNCH_SOL_LAMPORTS / 1e9} SOL</Row>
          {split && <Row k="Fee split" testid="launcher-split" tip="Split automatically from every trading fee">you {pct(split.creatorBps)} · protocol {pct(split.protocolBps)} · loss buffer {pct(split.bufferBps)}</Row>}
          <Row k="Wallet approvals">{wallet.publicKey && !wallet.signAllTransactions ? "3" : "2"}</Row>
          <details data-testid="launcher-know" className="mt-2 text-[11px] text-[var(--text-muted)]">
            <summary className="cursor-pointer select-none text-[var(--text-secondary)] hover:text-[var(--text)]">Good to know</summary>
            <ul className="mt-2 list-disc space-y-1.5 pl-4">
              <li>Your liquidity backs every trade: it earns fees and it can lose.</li>
              <li>Margins and the trading fee are fixed at launch.</li>
              <li>You cannot pause or halt this market. Only the protocol can halt its price.</li>
              <li>A new market has no loss buffer. If a trader ends up owing more than they have, the market closes and everyone is settled.</li>
              <li>Longs and shorts pay each other a small funding rate.</li>
              <li><Link className="underline" href="/earn/risk">Risk disclosures</Link></li>
            </ul>
          </details>
        </section>

        <section className={`${box} flex flex-col justify-center gap-3`}>
          {L.gate !== undefined && L.gate !== null && <p data-testid="launcher-gate" className="text-[12px] text-[var(--text-secondary)]">{L.gate.permitData && !L.gate.permitData.revoked ? "This wallet may launch markets." : "Launching needs a permit for now."}</p>}
          {L.busy && L.stage && !L.waiting ? <LaunchSteps stage={L.stage} note={!wallet.signAllTransactions ? "Approve each step in your wallet." : L.stage === "create" ? "Approve in your wallet (1 of 2)." : L.stage === "price" ? "Approve in your wallet (2 of 2)." : null} /> : L.busy && !L.waiting ? <p data-testid="launcher-progress" role="status" aria-live="polite" className="text-[12px] text-[var(--text-secondary)]">{L.status ?? "Working…"}</p> : null}
          {L.waiting && (
            <div className="flex flex-wrap items-center gap-2">
              <span data-testid="launcher-waiting" className="text-[12px]">Waiting for a fresh price… retrying in {Math.max(0, Math.ceil(L.waiting.nextAt / 1000) - nowSecs)} s</span>
              <button data-testid="launcher-cancel-wait" className={btn} onClick={() => L.cancelWait()}>Cancel</button>
            </div>
          )}
          <p data-testid="launcher-lock" className="text-[12px] text-[var(--text-secondary)]">{beforeDepositLine}</p>
          {!L.busy && short && <div data-testid="launcher-short" role="status" className="flex flex-col gap-2 text-[12px] text-[var(--warning)]">You need {usdText(lpAmount)} USDC; this wallet has {usdText(usdc ?? 0n)}.{faucet}</div>}
          {[...problems, ...refusals].length > 0 && <ul data-testid="launcher-problems" className="space-y-1 text-[12px] text-[var(--text-secondary)]">{[...problems, ...refusals].map((p) => <li key={p}>{p}</li>)}</ul>}
          {!wallet.publicKey ? <div className="[&_button]:w-full"><ConnectButton /></div> : null}
          {/* an unfinished launch comes first: a second market is not what the next press should make */}
          {L.pending && <Button data-testid="launcher-resume" size="lg" fullWidth variant="primary" disabled={L.busy || short || lpAmount <= 0n || wasRefused.length > 0} onClick={() => void L.resume(open)}>Finish launch: {wasName}</Button>}
          <Button data-testid="launcher-submit" size={L.pending ? "sm" : "lg"} fullWidth variant={L.pending ? "secondary" : "primary"} className={wallet.publicKey ? "" : "hidden!"} disabled={!ready} loading={L.busy} onClick={() => void L.launch(inputs as LaunchInputs, open)}>{L.pending ? "Launch a different market instead" : "Launch market"}</Button>
          {!L.busy && L.error && <p data-testid="launcher-error" role="alert" className="break-words text-[12px] text-[var(--short)]">{L.error}</p>}
          {L.pending && !L.busy && !L.error && !L.unsettled && !L.note && <p data-testid="launcher-unfinished" role="status" className="text-[12px] text-[var(--text-secondary)]">Your {wasName} launch is not finished. It continues where it stopped, with {usdText(lpAmount)} USDC of liquidity.</p>}
          {L.pending && !L.busy && wasRefused.length > 0 && <p data-testid="launcher-unfinished-refused" className="text-[12px] text-[var(--warning)]">{wasRefused.join(" ")}</p>}
          {!L.busy && L.unsettled && <p data-testid="launcher-unsettled" role="alert" className="text-[12px] text-[var(--warning)]">It is not known yet whether your last launch reached the network. Press Finish launch, or wait a minute.</p>}
          {!L.busy && L.note && <p data-testid="launcher-note" role="status" className="text-[12px] text-[var(--text-secondary)]">{L.note}</p>}
        </section>
      </div>
      <details data-testid="launcher-all" className="text-[12px] text-[var(--text-secondary)]">
        <summary className="cursor-pointer">Launched markets</summary>
        <div className="mt-3"><LauncherMarketsTable markets={L.markets} unchecked={L.marketsUnchecked} /></div>
      </details>
    </div>
  );
};
