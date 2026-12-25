"use client";

/**
 * What a creator decides about a new market, each with its effect in money: the liquidity and the loss buffer up front, the spread and the highest leverage under Advanced.
 * Everything else is fixed by the programs and only stated. The numbers come from the dials the launch sends and the split on chain (lib/engine/addons/token-launch/explain.ts).
 */
import { FC, type ReactNode } from "react";
import { poolRoom } from "@/lib/engine/addons/views/limits";
import { beforeDepositLine } from "@/lib/engine/addons/views/lp-withdraw";
import { CAP_SHARE_BPS, CREATOR_PUSH_SHARE, PUSH_PAYS_SHARE, SPREAD, TOKEN_TERMS } from "@/lib/engine/addons/token-launch";
import { launchDials, leverageFor, leverageSteps, LEVERAGE_CHOICES, openMoney } from "@/lib/engine/addons/token-launch/explain";
import type { FeeSplit } from "@/lib/engine/addons/launcher/earnings";
import { slotsToText } from "@/lib/engine/slot-time";
import { formatUnits, parseUnits } from "@/lib/engine/units";
import type { FeedOffer } from "@/lib/feeds/client";
import { WILD_DAY_SWING, WILD_SPREAD_BPS } from "@/lib/feeds/rules";

export const box = "rounded-[4px] border border-[var(--border)] bg-[var(--panel-bg)] p-4 sm:p-5";
export const cap = "text-[10px] font-medium uppercase tracking-[0.16em] text-[var(--text-secondary)]";
const input = "mt-1 min-h-11 w-full rounded-[2px] border border-[var(--border)] bg-[var(--bg-elevated)] px-3 text-right text-[14px] tabular-nums text-[var(--text)] focus:border-[var(--accent)]/50 focus:outline-none";
const chip = "min-h-8 rounded-[2px] border px-2 text-[11px] tabular-nums disabled:opacity-50";
const U = 1_000_000n;
export const dollars = (n: number) => `$${Math.floor(n).toLocaleString("en-US")}`;
/** quote atoms with cents */
const cents = (a: bigint) => `$${Number(formatUnits(a, 6, 6)).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const lev = (x100: bigint) => `${Number(x100) / 100}×`;
export const LIQUIDITY_CHOICES = [500, 1_000, 5_000, 20_000];
/** the example the earnings are shown for, quote atoms: it fits the size limit of the default market */
export const EXAMPLE_OPEN = 1_000n * U;

const Fact: FC<{ k: string; testid: string; tip?: string; children: ReactNode }> = ({ k, testid, tip, children }) => (
  <div data-testid={testid} title={tip} className="min-w-0"><dt className="text-[10px] uppercase tracking-[0.12em] text-[var(--text-secondary)]">{k}</dt><dd className="mt-0.5 text-[14px] tabular-nums text-[var(--text)]">{children}</dd></div>
);
const Line: FC<{ k: ReactNode; v: ReactNode; strong?: boolean }> = ({ k, v, strong }) => (
  <div className={`flex items-baseline justify-between gap-3 ${strong ? "border-t border-[var(--border)] pt-1.5 text-[var(--text)]" : ""}`}><dt>{k}</dt><dd className="shrink-0 tabular-nums text-[var(--text)]">{v}</dd></div>
);

export interface LaunchSettingsProps {
  terms: FeedOffer | null;
  /** dollars in the token's own pools */ depthUsd: number | null;
  lp: string; setLp: (v: string) => void;
  buf: string; setBuf: (v: string) => void;
  spreadBps: number; setSpread: (v: number) => void;
  /** undefined = automatic */ maxLevX100: bigint | undefined; setMaxLev: (v: bigint | undefined) => void;
  /** from the launcher's config on chain; null while it is not read */ split: FeeSplit | null;
  busy: boolean;
}

export const LaunchSettings: FC<LaunchSettingsProps> = ({ terms, depthUsd, lp, setLp, buf, setBuf, spreadBps, setSpread, maxLevX100, setMaxLev, split, busy }) => {
  const lpAtoms = parseUnits(lp, 6) ?? 0n, dials = launchDials(maxLevX100), steps = leverageSteps(dials), reach = leverageFor(lpAtoms, dials), later = steps.filter((s) => s.from > lpAtoms);
  const side = terms ? Math.min((terms.oiCapUsd * Number(CAP_SHARE_BPS)) / 10_000, Number(poolRoom(lpAtoms)) / 1e6) : null;
  const money = split ? openMoney(EXAMPLE_OPEN, BigInt(spreadBps), split) : null;
  const share = split ? `${Number(10_000n - split.protocolBps - split.bufferBps) / 100}%` : "…";
  const suggested = terms?.spreadBps;
  return (
    <section className={box}>
      <h2 className={cap}>Your money</h2>

      <label className="mt-3 block text-[13px] text-[var(--text)]">Liquidity (USDC)
        <input data-testid="launch-lp" className={input} inputMode="decimal" autoComplete="off" value={lp} disabled={busy} onChange={(e) => setLp(e.target.value)} />
      </label>
      <div className="mt-1.5 flex flex-wrap gap-1.5">
        {LIQUIDITY_CHOICES.map((v) => (
          <button key={v} type="button" data-testid={`launch-lp-${v}`} aria-pressed={lpAtoms === BigInt(v) * U} disabled={busy} onClick={() => setLp(String(v))}
            className={`${chip} ${lpAtoms === BigInt(v) * U ? "border-[var(--accent)] text-[var(--text)]" : "border-[var(--border)] text-[var(--text-secondary)]"}`}>{dollars(v)}</button>
        ))}
      </div>
      {depthUsd !== null && Number(lpAtoms / U) > depthUsd * PUSH_PAYS_SHARE && <p data-testid="launch-thin" className="mt-2 text-[12px] text-[var(--warning)]">With this much behind this token, somebody who pushes its price in the DEX can earn from your liquidity: its pools hold {dollars(depthUsd)}. Up to about {dollars(depthUsd * PUSH_PAYS_SHARE)} that does not pay for a stranger; the coin&apos;s own creator can do it from about {dollars(depthUsd * CREATOR_PUSH_SHARE)}.</p>}
      <p className="mt-2 text-[12px] text-[var(--text-secondary)]">Your liquidity is the other side of every trade. What traders lose is yours; what they win is paid from it, and you can lose all of it. You can take it out only while nobody holds a position. A trader with a few dollars can keep all of it in for as long as they like, and you cannot end that alone today.</p>

      <dl data-testid="launch-terms" className="mt-3 grid grid-cols-2 gap-x-4 gap-y-3">
        <Fact k="Traders can hold" testid="launch-cap" tip="Most positions on each side: a fifth of the liquidity you put in, and never more than the token's own pools can carry.">{side === null ? "…" : `${dollars(side)} a side`}</Fact>
        <Fact k="Leverage" testid="launch-leverage">{lev(dials.lLaunch)} at first</Fact>
      </dl>
      <p data-testid="launch-ladder" className="mt-1.5 text-[12px] text-[var(--text-secondary)]">
        The program sets the steps. {reach > dials.lLaunch ? <>With this liquidity it can rise to {lev(reach)}, one step at a time as people trade. </> : null}
        {later.length ? <>More liquidity allows more: {later.map((s, i) => <span key={String(s.from)}>{i ? ", " : ""}{lev(s.x100)} from {dollars(Number(s.from / U))}</span>)}.</>
          : maxLevX100 !== undefined ? <>Capped at {lev(maxLevX100)} by your choice.</> : <>{lev(reach)} is the most: a position needs {Number(TOKEN_TERMS.imBps) / 100}% of its size as margin.</>}
      </p>

      <label className="mt-4 block text-[13px] text-[var(--text)]">Loss buffer (USDC)
        <input data-testid="launch-buffer" className={input} inputMode="decimal" autoComplete="off" value={buf} disabled={busy} onChange={(e) => setBuf(e.target.value)} />
      </label>
      <p data-testid="launch-buffer-effect" className="mt-2 text-[12px] text-[var(--text-secondary)]">
        Pays first when a trader owes more than they have. If it runs out, the market closes and everyone is settled. {split ? `It gets ${Number(split.bufferBps) / 100}% of the fees, and you can take your part out ${slotsToText(split.bufDelay > split.bufCooldown ? split.bufDelay : split.bufCooldown)} after you ask.` : "It gets a part of the fees."}
      </p>

      <div data-testid="launch-earn" className="mt-4 rounded-[2px] border border-[var(--long)]/25 bg-[var(--long)]/[0.04] p-3">
        <h3 className={cap}>What you earn when traders open {dollars(Number(EXAMPLE_OPEN / U))}</h3>
        {money ? (
          <dl className="mt-2 space-y-1.5 text-[12px] text-[var(--text-secondary)]">
            <Line k={`Spread ${spreadBps / 100}%, into your liquidity`} v={`+${cents(money.spread)}`} />
            <Line k={`Your ${share} of the fees, paid to you`} v={`+${cents(money.claim)}`} />
            <Line k="Fee your liquidity pays as the other side" v={`−${cents(money.poolFee)}`} />
            <Line k="Yours, before the price moves" v={<span data-testid="launch-earn-net">+{cents(money.net)}</span>} strong />
          </dl>
        ) : <p className="mt-2 text-[12px] text-[var(--text-secondary)]">Reading the fee split…</p>}
        <p className="mt-2 text-[11px] text-[var(--text-secondary)]">Most of it is the spread; your share of the trading fee is small. Then the price decides: winning traders are paid from your liquidity.</p>
        <p data-testid="launch-worst" className="mt-1.5 text-[11px] text-[var(--warning)]">In our tests at 1%, with nobody pushing the token&apos;s price, a creator earned about $11 for every $1,000 traded on ordinary tokens and $6 on wild or young ones, on average; at 2% about $15. On ordinary tokens 2 of 90 test runs, up to a week long, ended in a loss, the worst $53 down. On wild or young ones about 2 in 5 did, and 2% does not change that, the worst $276 down on $1,000 of liquidity. Somebody can push a thin token&apos;s price on its DEX, and then even $1,000 is not safe: do not put much behind one. How much people will trade is not known: this is no income promise.</p>
      </div>

      <details data-testid="launch-advanced" className="mt-4 text-[12px] text-[var(--text-secondary)]">
        <summary className="min-h-8 cursor-pointer select-none text-[13px] text-[var(--text)]">Advanced: spread {spreadBps / 100}%, leverage {maxLevX100 === undefined ? "automatic" : `up to ${lev(maxLevX100)}`}</summary>
        <div className="mt-2 space-y-3">
          <label className="block">Spread
            <select data-testid="launch-spread" className={input} value={spreadBps} disabled={busy} onChange={(e) => setSpread(Number(e.target.value))}>
              {[100, 150, 200, 250, 300].map((b) => <option key={b} value={b}>{(b / 100).toFixed(1)}%{b === suggested ? " (suggested for this token)" : ""}</option>)}
            </select>
          </label>
          <p>What a trader pays on top of the price when they open, never when they close. It goes into your liquidity. It only partly protects you against people who see the token&apos;s pools move first, and it does not make a loss from a price jump less likely. It cannot be under {Number(SPREAD.min) / 100}%; we suggest {WILD_SPREAD_BPS / 100}% for a token under 7 days old or one whose price swung more than {WILD_DAY_SWING * 100}% in a day. Wider earns more per trade and may draw fewer traders. It cannot be changed later.</p>
          <label className="block">Highest leverage
            <select data-testid="launch-maxlev" className={input} value={maxLevX100 === undefined ? "" : String(maxLevX100)} disabled={busy} onChange={(e) => setMaxLev(e.target.value ? BigInt(e.target.value) : undefined)}>
              <option value="">Automatic, up to {lev(LEVERAGE_CHOICES[LEVERAGE_CHOICES.length - 1]!)}</option>
              {LEVERAGE_CHOICES.slice(0, -1).reverse().map((x) => <option key={String(x)} value={String(x)}>Never more than {lev(x)}</option>)}
            </select>
          </label>
          <p>You can only set a lower ceiling than the program&apos;s steps. Lower leverage means traders can win and lose less against your liquidity. Set at launch.</p>
          <p>Fixed for every market: trading fee {Number(TOKEN_TERMS.tradeFeeBps) / 100}% when a position is opened, price moves at most 10% a minute.</p>
        </div>
      </details>

      <details data-testid="launch-know" className="mt-2 text-[12px] text-[var(--text-secondary)]">
        <summary className="min-h-8 cursor-pointer select-none text-[13px] text-[var(--text)]">What you put in, and what can happen to it</summary>
        <ul className="mt-2 list-disc space-y-1.5 pl-4">
          <li>Liquidity is the other side of every trade. It earns the spread, and loses when traders win. {beforeDepositLine}</li>
          <li>Small tokens are risky for liquidity. In our tests someone who could move the token&apos;s price emptied a pool in under an hour. Put in only what you can lose.</li>
          <li>To limit that, each side can hold positions worth a fifth of your liquidity, and less after a loss. When a fifth of it is lost in a short time, winning positions may be closed at the next price.</li>
          <li>The loss buffer pays when a trader owes more than they have. If it runs out, the market closes and everyone is settled. You can ask for it back; that takes a waiting time.</li>
          <li>When the token moves faster than the market&apos;s price can follow, new positions wait until it has caught up. After a very large move a big position may have to be closed in parts.</li>
        </ul>
      </details>
    </section>
  );
};
