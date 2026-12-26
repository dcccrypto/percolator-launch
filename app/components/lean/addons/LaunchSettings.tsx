"use client";

/**
 * What a creator decides about a new market: four dials (liquidity, loss buffer, spread, highest leverage), and under them what these numbers make of it: how much traders can hold, the leverage at
 * first and later, and what the creator earns. Everything else is fixed by the programs. The numbers come from the dials the launch sends and the split on chain
 * (lib/engine/addons/token-launch/explain.ts). What explains is behind a "?"; what stands between a person and a loss stays on the page.
 */
import { useLayoutEffect, useRef, useState, type FC, type ReactNode } from "react";
import { poolRoom } from "@/lib/engine/addons/views/limits";
import { beforeDepositLine } from "@/lib/engine/addons/views/lp-withdraw";
import { CAP_SHARE_BPS, CREATOR_PUSH_SHARE, MIN_BUFFER, MIN_LAUNCH_LIQUIDITY, PUSH_PAYS_SHARE, SPREAD, TOKEN_TERMS } from "@/lib/engine/addons/token-launch";
import { launchDials, leverageFor, leverageSteps, LEVERAGE_CHOICES, openMoney, stepsUp } from "@/lib/engine/addons/token-launch/explain";
import type { FeeSplit } from "@/lib/engine/addons/launcher/earnings";
import { slotsToText } from "@/lib/engine/slot-time";
import { formatUnits, parseUnits } from "@/lib/engine/units";
import type { FeedOffer } from "@/lib/feeds/client";
import { WILD_DAY_SWING, WILD_SPREAD_BPS } from "@/lib/feeds/rules";
import { Help, labelCls } from "@/components/lean/app/kit";
import { mono } from "@/components/lean/app/ui";
import { Dial, nearestStop } from "./Dial";

export const box = "rounded-[4px] border border-[var(--border)] bg-[var(--panel-bg)] p-4 sm:p-5";
export const cap = "text-[10px] font-medium uppercase tracking-[0.16em] text-[var(--text-secondary)]";
const field = "block min-h-10 w-full rounded-[2px] bg-transparent text-center text-[20px] font-semibold tabular-nums focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)] disabled:opacity-60";
const U = 1_000_000n;
export const dollars = (n: number) => `$${Math.floor(n).toLocaleString("en-US")}`;
/** quote atoms with cents */
const cents = (a: bigint) => `$${Number(formatUnits(a, 6, 6)).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const lev = (x100: bigint) => `${Number(x100) / 100}×`;
/** the example the earnings are shown for, quote atoms */
export const EXAMPLE_OPEN = 1_000n * U;

/** where the dials stop. The two amounts can be typed to the cent and beyond the last stop; spread and leverage take only these values */
export const LIQUIDITY_STOPS = [Number(MIN_LAUNCH_LIQUIDITY / U), 200, 300, 500, 700, 1_000, 1_500, 2_000, 3_000, 5_000, 7_500, 10_000, 15_000, 20_000, 30_000, 50_000, 75_000, 100_000];
export const BUFFER_STOPS = [Number(MIN_BUFFER / U), 100, 150, 200, 300, 500, 750, 1_000, 2_000, 3_000, 5_000, 10_000];
export const SPREAD_STOPS = [100, 150, 200, 250, 300].filter((b) => b >= Number(SPREAD.min) && b <= Number(SPREAD.max));
/** 2x to 5x in whole steps; the last one is the automatic market */
export const LEVERAGE_STOPS = Array.from({ length: Number((LEVERAGE_CHOICES[LEVERAGE_CHOICES.length - 1]! - LEVERAGE_CHOICES[0]!) / 100n) + 1 }, (_, i) => Number(LEVERAGE_CHOICES[0]!) / 100 + i);

/** "1000" as "1,000"; anything that is not a plain number stays as it was typed */
export const grouped = (t: string): string => (/^\d+(\.\d*)?$/.test(t) ? t.replace(/^\d+/, (i) => i.replace(/\B(?=(\d{3})+$)/g, ",")) : t);
/** "20,000" as somebody pastes it: a comma counts as a separator only where one belongs */
export const ungrouped = (t: string): string => { const x = t.trim().replace(/^\$/, ""); return /^\d{1,3}(,\d{3})+(\.\d*)?$/.test(x) ? x.replace(/,/g, "") : x; };
const long = (t: string) => (grouped(t).length > 7 ? "!text-[14px]" : "");
/** the box always holds the plain number, so that selecting and typing over it works; at rest "1,000" is drawn over it */
const amountField = (t: string) => `peer ${field} text-transparent focus:text-[var(--text)] ${long(t)}`;
const Grouped: FC<{ text: string; children: ReactNode }> = ({ text, children }) => (
  <span className="relative block">{children}<span aria-hidden="true" className={`pointer-events-none absolute inset-0 flex items-center justify-center text-[20px] font-semibold tabular-nums text-[var(--text)] peer-focus:hidden ${long(text)}`} style={mono}>{grouped(text)}</span></span>
);
const dialValue = (t: string): number => Number(parseUnits(t, 6) ?? 0n) / 1e6;

/** a box with a few allowed values: what is typed counts as the nearest of them at once, and the box shows that one at once, selected, so that the next key types over it. Only "", "." and "1." stay as typed */
function useSnapped(value: number, sign: string, stops: readonly number[], put: (v: number) => void) {
  const [draft, setDraft] = useState<string | null>(null), [moved, setMoved] = useState(0), el = useRef<HTMLInputElement>(null);
  useLayoutEffect(() => { if (moved) el.current?.select(); }, [moved]);
  return {
    ref: el, value: draft ?? `${value}${sign}`, onFocus: (e: { currentTarget: HTMLInputElement }) => e.currentTarget.select(), onClick: (e: { currentTarget: HTMLInputElement }) => e.currentTarget.select(), onBlur: () => setDraft(null),
    onKeyDown: (e: { key: string; currentTarget: HTMLInputElement }) => { if (e.key === "Enter" || e.key === "Escape") e.currentTarget.blur(); },
    onChange: (e: { target: { value: string } }) => { const t = e.target.value.replace(",", ".").replace(/[^\d.]/g, ""), n = Number(t), to = t && Number.isFinite(n) ? nearestStop(stops, n) : null; if (to === null || to === n) setDraft(t); else { setDraft(null); setMoved((x) => x + 1); } if (to !== null) put(to); },
  };
}

export interface LaunchSettingsProps {
  terms: FeedOffer | null;
  /** dollars in the token's own pools */ depthUsd: number | null;
  lp: string; setLp: (v: string) => void;
  buf: string; setBuf: (v: string) => void;
  spreadBps: number; setSpread: (v: number) => void;
  /** undefined = automatic */ maxLevX100: bigint | undefined; setMaxLev: (v: bigint | undefined) => void;
  /** from the launcher's config on chain; null while it is not read */ split: FeeSplit | null;
  busy: boolean;
  /** the place for one more decision under the figures, over the whole width: where the creator's part of the fees goes (lane reward-choice-0126). Nothing given: nothing shown */ rewards?: ReactNode;
}

/** the steps of the leverage as a staircase: lit up to where this liquidity can take it, the first one is where the market opens */
const Stairs: FC<{ steps: readonly { from: bigint; x100: bigint }[]; reach: bigint }> = ({ steps, reach }) => (
  <ol className="mt-1 flex items-end gap-1" data-testid="launch-stairs" aria-label="Leverage by liquidity">
    {steps.map((s, i) => { const on = s.x100 <= reach; return (
      <li key={String(s.from)} data-on={on} className="min-w-0 flex-1">
        <span className={`flex items-start justify-center rounded-[2px] border pt-1 text-[12px] font-semibold tabular-nums ${on ? "border-transparent bg-[var(--btn-primary-bg)] text-[var(--btn-primary-text)]" : "border-dashed border-[var(--border-hover)] text-[var(--text-secondary)]"}`} style={{ ...mono, height: 14 + Number(s.x100) / 8 }}>{lev(s.x100)}</span>
        <span className="mt-1 block truncate text-center text-[11px] tabular-nums text-[var(--text-secondary)]">{i ? dollars(Number(s.from / U)) : "\u00a0"}</span>
      </li>); })}
  </ol>
);

const Tile: FC<{ label: string; help?: ReactNode; helpAlign?: "left" | "right"; testid: string; children: ReactNode; className?: string }> = ({ label, help, helpAlign, testid, children, className = "" }) => (
  <div data-testid={testid} className={`min-w-0 px-4 py-4 sm:px-5 ${className}`}>
    <dt className={`flex items-center gap-1.5 ${labelCls}`}>{label}{help ? <Help label={label.toLowerCase()} align={helpAlign}>{help}</Help> : null}</dt>
    {children}
  </div>
);
const big = "mt-1 text-[24px] font-semibold leading-8 tabular-nums text-[var(--text)]";

export const LaunchSettings: FC<LaunchSettingsProps> = ({ terms, depthUsd, lp, setLp, buf, setBuf, spreadBps, setSpread, maxLevX100, setMaxLev, split, busy, rewards }) => {
  const lpAtoms = parseUnits(lp, 6) ?? 0n, dials = launchDials(maxLevX100), steps = leverageSteps(dials), reach = leverageFor(lpAtoms, dials), next = steps.find((s) => s.from > lpAtoms), trades = stepsUp(lpAtoms, dials);
  const most = terms ? (terms.oiCapUsd * Number(CAP_SHARE_BPS)) / 10_000 : null, side = most === null ? null : Math.min(most, Number(poolRoom(lpAtoms)) / 1e6);
  const money = split ? openMoney(EXAMPLE_OPEN, BigInt(spreadBps), split) : null;
  const pct = (bps: bigint) => `${Number(bps) / 100}%`, yours = split ? pct(10_000n - split.protocolBps - split.bufferBps) : "…";
  const top = LEVERAGE_STOPS[LEVERAGE_STOPS.length - 1]!, levNow = maxLevX100 === undefined ? top : Number(maxLevX100) / 100;
  const putLev = (x: number) => setMaxLev(x >= top ? undefined : BigInt(x * 100)), putSpread = (pc: number) => setSpread(Math.round(pc * 100));
  const spreadBox = useSnapped(spreadBps / 100, "%", SPREAD_STOPS.map((b) => b / 100), putSpread), levBox = useSnapped(levNow, "×", LEVERAGE_STOPS, putLev);
  const pays = depthUsd === null ? undefined : depthUsd * PUSH_PAYS_SHARE, thin = pays !== undefined && Number(lpAtoms / U) > pays;
  const width = side === null || !most ? 0 : Math.max(6, Math.sqrt(side / most) * 100);
  return (
    <section data-testid="launch-settings" className="rounded-[4px] border border-[var(--border)] bg-[var(--panel-bg)] [&_button[aria-controls]]:!min-h-0 max-sm:[&_[role=note]]:w-56">
      <div className="grid grid-cols-2 gap-x-3 gap-y-6 px-3 py-5 sm:px-5 md:grid-cols-4">
        <Dial testid="dial-liquidity" label="Liquidity" unit="USDC" stops={LIQUIDITY_STOPS} value={dialValue(lp)} disabled={busy} onChange={(v) => setLp(String(v))} say={(v) => `${v.toLocaleString("en-US")} USDC`} marks={steps.slice(1).map((s) => ({ at: Number(s.from / U), text: lev(s.x100) }))} warnFrom={pays}
          help={<>The other side of every trade. It earns the spread and loses when traders win. More of it lets traders hold more and, from the marks on the dial, use more leverage. {beforeDepositLine}</>}>
          <Grouped text={lp}><input data-testid="launch-lp" aria-label="Liquidity in USDC" inputMode="decimal" autoComplete="off" className={amountField(lp)} style={mono} disabled={busy} value={lp} onChange={(e) => setLp(ungrouped(e.target.value))} /></Grouped>
        </Dial>
        <Dial testid="dial-buffer" helpAlign="right" label="Loss buffer" unit="USDC" stops={BUFFER_STOPS} value={dialValue(buf)} disabled={busy} onChange={(v) => setBuf(String(v))} say={(v) => `${v.toLocaleString("en-US")} USDC`}
          help={<span data-testid="launch-buffer-effect">Pays first when a trader owes more than they have. If it runs out, the market closes and everyone is settled. {split ? `It gets ${pct(split.bufferBps)} of the fees, and you can take your part out ${slotsToText(split.bufDelay > split.bufCooldown ? split.bufDelay : split.bufCooldown)} after you ask.` : "It gets a part of the fees."}</span>}>
          <Grouped text={buf}><input data-testid="launch-buffer" aria-label="Loss buffer in USDC" inputMode="decimal" autoComplete="off" className={amountField(buf)} style={mono} disabled={busy} value={buf} onChange={(e) => setBuf(ungrouped(e.target.value))} /></Grouped>
        </Dial>
        <Dial testid="dial-spread" label="Spread" stops={SPREAD_STOPS} value={spreadBps} disabled={busy} onChange={setSpread} say={(v) => `${v / 100} percent`}
          help={<>What a trader pays on top of the price when they open, never when they close. It goes into your liquidity. Wider earns more per trade and may draw fewer traders. {terms ? `We suggest ${terms.spreadBps / 100}% for this token` : `We suggest ${WILD_SPREAD_BPS / 100}% for wild tokens`}: {WILD_SPREAD_BPS / 100}% is for one under 7 days old, or whose price swung more than {WILD_DAY_SWING * 100}% in a day. It protects you only partly against people who see the token&apos;s pools move first. Cannot be changed later.</>}>
          <input data-testid="launch-spread" aria-label="Spread in percent" inputMode="decimal" autoComplete="off" className={`${field} text-[var(--text)]`} style={mono} disabled={busy} {...spreadBox} />
        </Dial>
        <Dial testid="dial-lev" helpAlign="right" label="Top leverage" stops={LEVERAGE_STOPS} value={levNow} disabled={busy} onChange={putLev} say={(v) => `at most ${v} times`}
          help={<>The market never goes above this. Lower means traders can win and lose less against your liquidity. {top}× is the most there is: a position needs {Number(TOKEN_TERMS.imBps) / 100}% of its size as margin. Set at launch.</>}>
          <input data-testid="launch-maxlev" aria-label="Highest leverage" inputMode="numeric" autoComplete="off" className={`${field} text-[var(--text)]`} style={mono} disabled={busy} {...levBox} />
        </Dial>
      </div>

      <dl data-testid="launch-terms" className="grid grid-cols-2 border-t border-[var(--border)] sm:grid-cols-3">
        <Tile label="Traders can hold" testid="launch-cap" help="Most positions on each side, short (red) and long (green): a fifth of the liquidity you put in, less after a loss, and never more than the token's own pools can carry.">
          <dd className={big} style={mono}>{side === null ? "…" : dollars(side)} <span className="text-[13px] font-normal text-[var(--text-secondary)]">a side</span></dd>
          <dd aria-hidden="true" className="mt-3 grid grid-cols-2 gap-0.5">
            <span className="flex h-3 justify-end rounded-l-full bg-[var(--bg-surface)]"><span className="rounded-l-full bg-[var(--short)] transition-[width] duration-200 motion-reduce:transition-none" style={{ width: `${width}%` }} /></span>
            <span className="flex h-3 rounded-r-full bg-[var(--bg-surface)]"><span className="rounded-r-full bg-[var(--long)] transition-[width] duration-200 motion-reduce:transition-none" style={{ width: `${width}%` }} /></span>
          </dd>
        </Tile>
        <Tile label="You earn" testid="launch-earn" helpAlign="right" className="border-l border-[var(--border)]" help={money ? (
          <span className="block space-y-1.5">
            <span className="flex justify-between gap-3"><span>Spread {spreadBps / 100}%, into your liquidity</span><span className="whitespace-nowrap tabular-nums">+{cents(money.spread)}</span></span>
            <span className="flex justify-between gap-3"><span>{split!.protocolBps + split!.bufferBps >= 10_000n ? "Your part of the fees: all of it goes to the loss buffer" : `Your ${yours} of the fees, paid to you`}</span><span className="whitespace-nowrap tabular-nums">+{cents(money.claim)}</span></span>
            <span className="flex justify-between gap-3"><span>Fee your liquidity pays as the other side</span><span className="whitespace-nowrap tabular-nums">−{cents(money.poolFee)}</span></span>
            <span className="block border-t border-[var(--border-hover)] pt-1.5">Before the price moves. Then the price decides: winning traders are paid from your liquidity. The trading fee is {pct(TOKEN_TERMS.tradeFeeBps)}, only on opening, and the program keeps to the split below for as long as the market lives.</span>
          </span>) : "Reading the fee split…"}>
          <dd className={`${big} !text-[var(--long)]`} style={mono}><span data-testid="launch-earn-net">{money ? `+${cents(money.net)}` : "…"}</span></dd>
          <dd className="text-[12px] leading-4 text-[var(--text)]">per {dollars(Number(EXAMPLE_OPEN / U))} traders open, before price moves</dd>
          {split && (
            <dd data-testid="launch-split" className="mt-3">
              <span aria-hidden="true" className="flex h-2 gap-0.5 overflow-hidden rounded-full">
                <span className="bg-[var(--long)]" style={{ width: yours }} /><span className="bg-[var(--accent)]" style={{ width: pct(split.bufferBps) }} /><span className="bg-[var(--text-dim)]" style={{ width: pct(split.protocolBps) }} />
              </span>
              <span className="mt-1 block text-[11px] leading-4 text-[var(--text-secondary)]">Fees: {split.protocolBps + split.bufferBps >= 10_000n ? "" : `you ${yours}, `}buffer {pct(split.bufferBps)}, protocol {pct(split.protocolBps)}</span>
            </dd>
          )}
        </Tile>
        <Tile label="Leverage" testid="launch-leverage" className="border-[var(--border)] max-sm:col-span-2 max-sm:border-t sm:border-l" help={<span data-testid="launch-ladder-why">Every market opens at {lev(dials.lLaunch)}. Each trade adds 1×, at most one step in {slotsToText(dials.epochSlots)}, up to what your liquidity allows. Without trades our servers add the steps, about every 15 minutes. If losses take the liquidity under a step, the leverage falls back at once.</span>}>
          <dd><Stairs steps={steps} reach={reach} /></dd>
          <dd data-testid="launch-ladder" className="mt-2 text-[12px] leading-4 text-[var(--text)]">
            Opens at {lev(dials.lLaunch)}{trades > 0 ? `, ${lev(reach)} after ${trades} trade${trades === 1 ? "" : "s"}.` : "."}{next ? ` ${lev(next.x100)} needs ${dollars(Number(next.from / U))}.` : reach === dials.lLaunch ? " Your cap." : ""}
          </dd>
        </Tile>
      </dl>
      {rewards ? <div data-testid="launch-rewards" className="border-t border-[var(--border)] px-4 py-4 sm:px-5">{rewards}</div> : null}
      {thin && <p data-testid="launch-thin" role="note" className="border-t border-[var(--border)] px-4 py-3 text-[13px] leading-5 text-[var(--warning)] sm:px-5">Too much for this token: above {dollars(pays)} a stranger can push its price in the DEX and earn from your liquidity, the coin&apos;s own creator from {dollars(depthUsd! * CREATOR_PUSH_SHARE)}.</p>}
    </section>
  );
};

/** the risk in one sentence, always on the page, and all that is known about it one press away */
export const LaunchRisk: FC<{ /** a young token, one with a wild day, or one of which that is not known: the server suggests the wider spread for it (lib/feeds/rules.ts proposedSpreadBps) */ wild?: boolean }> = ({ wild = false }) => (
  <div className="text-[13px] leading-5">
    <p data-testid="launch-risk" className="text-[var(--warning)]">You take the other side of every trade and can lose all your liquidity. Withdrawals only while nobody holds a position. One open position, however small, keeps it locked in.</p>
    {/* 34 of 75 market runs at 1 % and 29 of 75 at 2 % on young or wild tokens: lanes/economics-1225/RESULT-c30.md section 3; the same 34 and 29 on the launch controller feda1b01 */}
    <p data-testid="launch-loss-tests" className="mt-1 text-[var(--warning)]">In our tests the worst run lost $276 of $1,000. A thin token&apos;s price can be pushed: then even $1,000 is not safe.</p>
    {wild && <p data-testid="launch-wild" className="mt-1 text-[var(--warning)]">In 2 of 5 tests the creator lost money.</p>}
    <details data-testid="launch-know" className="mt-1 text-[13px] text-[var(--text-secondary)]">
      <summary className="inline-flex min-h-10 cursor-pointer select-none items-center text-[var(--text)] underline decoration-[var(--border-hover)] underline-offset-4">Risks</summary>
      <ul className="max-w-[70ch] list-disc space-y-1.5 pb-2 pl-4">
        <li>Your liquidity earns the spread, and loses when traders win. {beforeDepositLine} A trader with a few dollars can keep all of it in for as long as they like, and you cannot end that alone today.</li>
        <li data-testid="launch-worst">In our tests at 1%, with nobody pushing the token&apos;s price, a creator earned about $11 for every $1,000 traded on ordinary tokens and $6 on wild or young ones, on average; at 2% about $15. On ordinary tokens 2 of 90 test runs, up to a week long, ended in a loss, the worst $53 down. On wild or young ones about 2 in 5 did, and 2% does not change that, the worst $276 down on $1,000 of liquidity. How much people will trade is not known: this is no income promise.</li>
        <li>Small tokens are risky for liquidity. Somebody can push a thin token&apos;s price on its DEX, and then even $1,000 is not safe: in our tests someone who could do that emptied a pool in under an hour. Put in only what you can lose.</li>
        <li>To limit that, each side can hold positions worth a fifth of your liquidity, and less after a loss. When a fifth of it is lost in a short time, winning positions may be closed at the next price.</li>
        <li>The loss buffer pays when a trader owes more than they have. If it runs out, the market closes and everyone is settled. You can ask for it back; that takes a waiting time.</li>
        <li>The price moves at most 10% every {slotsToText(150n)}. When the token moves faster, new positions wait until it has caught up. After a very large move a big position may have to be closed in parts.</li>
      </ul>
    </details>
  </div>
);
