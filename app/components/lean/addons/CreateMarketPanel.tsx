"use client";

/**
 * Create a market through the Percolator launcher: pick a price feed, set the rules (defaults filled in), see the fee split the launcher
 * will apply, launch in 2 wallet approvals ("1/2 ..."). Below: the launcher's markets with a Verified badge.
 * Props follow the add-on panel contract: `{ ctx }` only; the wallet comes from useWalletCompat.
 */
import { FC, useEffect, useMemo, useState } from "react";
import { useWalletCompat } from "@/hooks/useWalletCompat";
import { useLauncher } from "@/hooks/lean/addons/useLauncher";
import { useUserFeed, type UserFeedState } from "@/hooks/lean/addons/useUserFeed";
import type { AddonsContext } from "@/lib/engine/addons/context";
import { DEFAULT_LAUNCH, maxOiFromNotional, feeSplit, validateLaunch, feedHealth, formatAge, freshestFeedSymbol, RELAY_MAX_FEED_AGE_SECS, USER_LAUNCH, userLaunchFeed, type LaunchInputs } from "@/lib/engine/addons/launcher";
import { needsMintCheck, priceText as perUnit, unitText, PUSHERS, QUORUM } from "@/lib/feeds/client";
import { TokenPicker, MintChip } from "./TokenPicker";
import { formatUnits, parseUnits } from "@/lib/engine/units";
import { LauncherMarketsTable } from "./LauncherMarketsTable";

const box = "rounded-sm border border-[var(--border)] p-4";
const btn = "min-h-10 rounded-sm border border-[var(--border)] px-4 text-[13px] font-medium disabled:opacity-50";
const input = "min-h-10 w-full rounded-sm border border-[var(--border)] bg-transparent px-3 text-[13px]";
const pct = (bps: bigint) => `${Number(bps) / 100}%`;
const USER_FORM = {
  im: String(Number(USER_LAUNCH.imBps) / 100), mm: String(Number(USER_LAUNCH.mmBps) / 100), liq: String(Number(USER_LAUNCH.liqFeeBps) / 100), fee: String(Number(USER_LAUNCH.tradeFeeBps) / 100),
  move: String(Number(USER_LAUNCH.maxMoveBps) / 100), oi: "10000", age: String((Number(USER_LAUNCH.maxStaleness) * 2) / 5), minMm: "0.001",
};
const parseBps = (t: string): bigint | null => { const v = parseUnits(t, 2); return v === null ? null : v; }; // "0.10" (percent) -> 10 bps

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

export const CreateMarketPanel: FC<{ ctx: AddonsContext }> = ({ ctx }) => {
  const wallet = useWalletCompat();
  const L = useLauncher(ctx, wallet.publicKey);
  const [feedKey, setFeedKey] = useState("");
  const [price, setPrice] = useState<string | null>(null); // null = follow the picked feed's live market price
  const [klass, setKlass] = useState<0 | 1>(ctx.dep.feedRelay ? 1 : 0); // real funding by default when the deployment has the relay
  const [nowSecs, setNowSecs] = useState(() => Math.floor(Date.now() / 1000));
  useEffect(() => { const t = setInterval(() => setNowSecs(Math.floor(Date.now() / 1000)), 1000); return () => clearInterval(t); }, []);
  const [f, setF] = useState({ im: "10", mm: "5", liq: "0.5", fee: "0.1", move: "0.5", oi: "10000", age: "600", minMm: "0.001" });
  const picked = useUserFeed(ctx.conn), token = picked.state, info = token?.info ?? null;
  const [uf, setUf] = useState(USER_FORM);
  const [ticked, setTicked] = useState(false);
  useEffect(() => setTicked(false), [token?.token.mint]);
  // the open interest the token's pools can carry bounds the default: never above the offered cap
  useEffect(() => { if (info) setUf({ ...USER_FORM, oi: String(Math.min(Math.floor(info.oiCapUsd * 100) / 100, Number(USER_FORM.oi))) }); }, [info?.feed, info?.oiCapUsd]); // eslint-disable-line react-hooks/exhaustive-deps
  const form = token ? uf : f;
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) => (token ? setUf : setF)((o) => ({ ...o, [k]: e.target.value }));
  const defaultSym = useMemo(() => (L.feeds ? freshestFeedSymbol(L.feeds, L.publishTimes, nowSecs) : undefined), [L.feeds, L.publishTimes, nowSecs]);
  const major = useMemo(() => L.feeds?.find((x) => x.symbol === (feedKey || defaultSym)), [L.feeds, feedKey, defaultSym]);
  const userFeed = useMemo(() => (info ? userLaunchFeed(info) : undefined), [info]);
  const feed = token ? userFeed : major;
  const watched = token ? null : major?.symbol ?? null, { watchFeed } = L;
  useEffect(() => { watchFeed(watched); }, [watched, watchFeed]);
  const health = (sym: string) => feedHealth(L.publishTimes?.[sym], nowSecs);

  const mark = feed && !token ? L.marks?.[feed.symbol] : undefined;
  // a user token starts on its feed's price: nothing to type
  const priceText = token ? (token.phase === "live" && token.read ? formatUnits(token.read.price, 6, 6) : "") : price ?? (mark !== undefined ? formatUnits(mark, 6, 2) : "");
  const inputs: Partial<LaunchInputs> = {
    feed, oracleClass: token ? 0 : klass, initPrice: parseUnits(priceText, 6) ?? undefined, imBps: parseBps(form.im) ?? undefined, mmBps: parseBps(form.mm) ?? undefined, liqFeeBps: parseBps(form.liq) ?? undefined,
    tradeFeeBps: parseBps(form.fee) ?? undefined, maxMoveBps: parseBps(form.move) ?? undefined, maxOi: maxOiFromNotional(parseUnits(form.oi, 6), parseUnits(priceText, 6)), // the field is USDC notional; Core wants base units at the starting price
    maxStaleness: /^\d+$/.test(form.age) ? (BigInt(form.age) * 5n) / 2n : 0n, minMm: parseUnits(form.minMm, 6) ?? undefined, // max age: about 2.5 slots per second
  };
  const problems = !L.cfg ? ["Loading the launcher…"] : token && token.phase !== "live" ? [token.phase === "catching-up" ? "Waiting for the price to catch up with the market: a market started now would start on an old price." : "Waiting for the token's price."] : validateLaunch(inputs, L.cfg, L.gate ?? null);
  const mustTick = !!info && needsMintCheck(info.flags);
  const split = L.cfg ? feeSplit(L.cfg) : null;
  const ready = problems.length === 0 && !!wallet.publicKey && !L.busy && !L.unsettled && (!mustTick || ticked);
  const userDone = L.last?.session?.inputs.feed.kind === "pushfeed", userPending = L.pending?.inputs.feed.kind === "pushfeed";
  const step = L.status?.match(/^(\d)\/2/)?.[1];

  return (
    <div data-testid="launcher-panel" className="flex flex-col gap-4">
      <section data-testid="launcher-create" className={box}>
        <h2 className="mb-2 font-medium">Create a market</h2>
        <TokenPicker onPick={picked.pick} />
        {token && (
          <div data-testid="launcher-token" className="mb-3 text-[13px]">
            <p>{token.token.name} ({token.token.symbol}) <MintChip mint={token.token.mint} /></p>
            <FeedSteps s={token} onRetry={picked.retry} />
            {info && unitText(info.symbol, info.unitExp) && <p data-testid="launcher-unit" className="mt-1">{unitText(info.symbol, info.unitExp)}. Prices, sizes and the price field below are per unit.</p>}
            {mustTick && (
              <label className="mt-2 block"><input data-testid="launcher-mint-tick" type="checkbox" checked={ticked} onChange={(e) => setTicked(e.target.checked)} />{" "}
                This token is flagged. The mint I mean is exactly <span className="break-all">{info!.mint}</span></label>
            )}
          </div>
        )}
        <div className="grid gap-2 md:grid-cols-3 text-[13px]">
          <label>{token ? "Or pick a major" : "Price feed"}
            <select data-testid="launcher-feed" className={input} value={token ? "" : feed?.symbol ?? ""} onChange={(e) => { picked.clear(); setFeedKey(e.target.value); }}>
              {token && <option value="" disabled>your token</option>}
              {L.feeds?.map((x) => <option key={x.symbol} value={x.symbol} disabled={health(x.symbol).health === "stale" && x.symbol !== feed?.symbol}>{x.label}</option>)}
            </select>
            {L.feeds && (
              <ul data-testid="launcher-feed-ages" className="mt-1 text-[12px] text-[var(--text-muted)]">
                {L.feeds.map((x) => {
                  const h = health(x.symbol);
                  return <li key={x.symbol} data-testid={`launcher-feed-age-${x.symbol}`} data-health={h.health}>
                    {x.symbol}: {h.ageSecs === null ? "age unknown" : `updated ${formatAge(h.ageSecs)} ago`}{h.health === "stale" ? " (stale on this network)" : ""}
                  </li>;
                })}
              </ul>
            )}
          </label>
          {ctx.dep.feedRelay && !token && (
            <label>Price and funding
              <select data-testid="launcher-class" className={input} value={klass} onChange={(e) => setKlass(e.target.value === "1" ? 1 : 0)}>
                <option value={0}>Price only</option>
                <option value={1}>Real funding (FeedRelay)</option>
              </select>
            </label>
          )}
          <label>Starting price (USDC)<input data-testid="launcher-price" className={input} inputMode="decimal" value={priceText} readOnly={!!token} onChange={(e) => setPrice(e.target.value)} /></label>
          <label>Open interest cap (USDC)<input data-testid="launcher-oi" className={input} inputMode="decimal" value={form.oi} onChange={set("oi")} />
            {inputs.maxOi !== undefined && feed && <span data-testid="launcher-oi-base" className="mt-1 block text-[12px] text-[var(--text-muted)]">= {formatUnits(inputs.maxOi, 6, 6)} {feed.symbol} at the starting price</span>}
          </label>
        </div>
        {/* a picked token has its defaults filled in: the rules are folded away */}
        <details key={token ? "token" : "major"} data-testid="launcher-advanced" open={!token}><summary className={token ? "cursor-pointer text-[13px]" : "hidden"}>Advanced settings</summary>
        <div className="grid gap-2 md:grid-cols-3 text-[13px]">
          <label>Initial margin (%)<input data-testid="launcher-im" className={input} inputMode="decimal" value={form.im} onChange={set("im")} /></label>
          <label>Maintenance margin (%)<input data-testid="launcher-mm" className={input} inputMode="decimal" value={form.mm} onChange={set("mm")} /></label>
          <label>Liquidation fee (%)<input data-testid="launcher-liq" className={input} inputMode="decimal" value={form.liq} onChange={set("liq")} /></label>
          <label>Trading fee (%)<input data-testid="launcher-fee" className={input} inputMode="decimal" value={form.fee} onChange={set("fee")} /></label>
          <label>Max price move per update (%)<input data-testid="launcher-move" className={input} inputMode="decimal" value={form.move} onChange={set("move")} /></label>
          <label>Price max age (seconds)<input data-testid="launcher-age" className={input} inputMode="numeric" value={form.age} onChange={set("age")} /></label>
        </div>
        </details>
        <p data-testid="launcher-age-note" className="mt-1 text-[12px] text-[var(--text-muted)]">{token ? "The market accepts its price only if the feed was updated" : "The price relay accepts a price only if the feed was updated"} less than {RELAY_MAX_FEED_AGE_SECS} seconds ago. If the market's price is older than the max age above (600 seconds, about 10 minutes, unless you change it), anyone can start a wind-down; a longer age gives the price updater more time.{feed && !token && health(feed.symbol).health === "stale" ? " This feed is stale on this network: pick a fresher one." : ""}</p>
        {L.gate !== undefined && L.gate !== null && <p data-testid="launcher-gate" className="mt-2 text-[13px]">Creation is gated (BetaGate beta){L.gate.permitData && !L.gate.permitData.revoked ? ": this wallet has a permit." : ": a permit is required."}</p>}
        {split && (
          <p data-testid="launcher-split" className="mt-3 text-[13px]">
            Every trading fee is split automatically: you {pct(split.creatorBps)}, protocol {pct(split.protocolBps)}, stakers {pct(split.bufferBps)}, Earn vault {pct(split.lpBps)}.
          </p>
        )}
        {problems.length > 0 && <ul data-testid="launcher-problems" className="mt-2 text-[12px] text-[var(--text-muted)]">{problems.map((p) => <li key={p}>{p}</li>)}</ul>}
        <div className="mt-3 flex flex-wrap items-center gap-2">
          <button data-testid="launcher-submit" className={btn} disabled={!ready} onClick={() => L.launch(inputs as LaunchInputs)}>Launch market</button>
          {L.pending && <button data-testid="launcher-resume" className={btn} disabled={L.busy} onClick={() => L.resume()}>Finish launch</button>}
          {L.waiting && (
            <>
              <span data-testid="launcher-waiting" className="text-[13px]">Waiting for a fresh price… attempt {L.waiting.attempt}, retrying in {Math.max(0, Math.ceil(L.waiting.nextAt / 1000) - nowSecs)} s (gives up in {Math.max(0, Math.ceil(L.waiting.giveUpAt / 1000) - nowSecs)} s).</span>
              <button data-testid="launcher-cancel-wait" className={btn} onClick={() => L.cancelWait()}>Cancel</button>
            </>
          )}
          {L.busy && step && !L.waiting &&<span data-testid="launcher-progress" className="text-[13px]">Step {step} of 2: {L.status?.replace(/^\d\/2\s*/, "")}. Approve in your wallet.</span>}
        </div>
        {!L.busy && L.error && <p data-testid="launcher-error" role="alert" className="mt-2 text-[13px]">{L.error}{L.pending && !L.unsettled ? ` The market exists but ${userPending ? "its price is not set up" : "is not verified"} yet: press Finish launch.` : ""}</p>}
        {!L.busy && L.unsettled && <p data-testid="launcher-unsettled" role="alert" className="mt-2 text-[13px]">It is not known yet whether your last launch reached the network. Press Finish launch to finish that same launch. Launch market stays off until the network shows it did not go through (usually a minute or two).</p>}
        {!L.busy && L.note && <p data-testid="launcher-note" role="status" className="mt-2 text-[13px]">{L.note}</p>}
        {!L.busy && !L.error && L.last && <p data-testid="launcher-done" className="mt-2 text-[13px]">{userDone ? "Market launched" : "Market launched and verified"}: {L.last.market}</p>}
      </section>
      <LauncherMarketsTable markets={L.markets} unchecked={L.marketsUnchecked} />
    </div>
  );
};
