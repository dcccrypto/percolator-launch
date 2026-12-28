"use client";

/**
 * What a creator decides about a new market, as one sentence with the amount in it and the ruler under it: what goes in, what traders can hold, what it earns and what can be lost. The other three dials
 * (insurance fund, spread, leverage cap) and what these numbers make of the market stand beside it, on a phone under the button. What explains is behind one "Details". The numbers come from the dials the launch sends and the split on chain
 * (lib/engine/addons/token-launch/explain.ts). What stands between a person and a loss stays on the page.
 */
import { useLayoutEffect, useRef, useState, type FC, type ReactNode } from "react";
import { poolRoom } from "@/lib/engine/addons/views/limits";
import { beforeDepositLine } from "@/lib/engine/addons/views/lp-withdraw";
import { CAP_SHARE_BPS, CREATOR_PUSH_SHARE, MIN_BUFFER, MIN_LAUNCH_LIQUIDITY, PUSH_PAYS_SHARE, SPREAD, TOKEN_TERMS } from "@/lib/engine/addons/token-launch";
import { launchDials, leverageFor, leverageSteps, LEVERAGE_CHOICES, openMoney, stepsUp } from "@/lib/engine/addons/token-launch/explain";
import type { FeeSplit } from "@/lib/engine/addons/launcher/earnings";
import { creatorBps } from "@/lib/engine/addons/launcher/split";
import { pct } from "./fee-words";
import { slotsToText } from "@/lib/engine/slot-time";
import { formatUnits, parseUnits } from "@/lib/engine/units";
import type { FeedOffer } from "@/lib/feeds/client";
import { WILD_DAY_SWING, WILD_SPREAD_BPS } from "@/lib/feeds/rules";
import { Help, Icon, Notice, labelCls, ring } from "@/components/lean/kit";
import { ValueRuler } from "@/components/lean/scale";
import { Dial, nearestStop } from "./Dial";

const field = "block min-h-10 w-full fig rounded-btn bg-transparent text-center text-xl font-semibold focus:outline-none focus-visible:outline-2 focus-visible:outline-act disabled:opacity-60";
const U = 1_000_000n;
export const dollars = (n: number) => `$${Math.floor(n).toLocaleString("en-US")}`;
/** quote atoms with cents */
const cents = (a: bigint) => `${a <= -5_000n ? "−" : ""}$${Number(formatUnits(a < 0n ? -a : a, 6, 6)).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const lev = (x100: bigint) => `${Number(x100) / 100}×`;
/** the example the earnings are shown for, quote atoms */
export const EXAMPLE_OPEN = 1_000n * U;
/** the same in the sentence */
export const SAID_OPEN = 100n * U;
const said = "fig font-semibold text-ink";
/** an amount that is paid, to its last digit: what the sentence says, what "You pay" says and what is signed are one number */
export const exact = (a: bigint): string => { const [i, f = ""] = formatUnits(a, 6, 6).split("."); return `${BigInt(i!).toLocaleString("en-US")}${f ? `.${f.padEnd(2, "0")}` : ""}`; };
const round = (a: bigint) => `$${exact(a)}`;
/** why a figure of the sentence is what it is, one press away: a small mark right behind it */
const Why: FC<{ label: string; testid: string; children: ReactNode }> = ({ label, testid, children }) => <span data-testid={testid} className="ml-1.5 inline-flex align-middle text-body font-normal tracking-normal"><Help label={label} align="right">{children}</Help></span>;
/** the amount one types, in the line of words: a box as wide as its figure. It holds the plain number; at rest "1,000" is drawn over it */
const SaidAmount: FC<{ text: string; /** no amount: it is not drawn as one */ wrong: boolean; children: ReactNode }> = ({ text, wrong, children }) => (
  <label className={`fig relative inline-block cursor-text whitespace-nowrap border-b-2 font-semibold leading-[1.25] hover:bg-raised has-[:focus-visible]:rounded-[3px] has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-offset-2 has-[:focus-visible]:outline-act ${wrong ? "border-short text-short [&_input]:!text-short [&_input~span]:invisible" : "border-act text-act"}`}>$<span className="relative inline-block min-w-[2ch] text-left">{children}<span aria-hidden="true" className="pointer-events-none peer-focus:invisible">{grouped(text) || "0"}</span></span></label>
);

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
const long = (t: string) => { const n = grouped(t).length; return n >= 7 ? "!text-body" : n >= 6 ? /* three dials beside each other */ "max-md:!text-body" : ""; };
/** the box always holds the plain number, so that selecting and typing over it works; at rest "1,000" is drawn over it */
const amountField = (t: string) => `peer ${field} text-transparent focus:text-ink ${long(t)}`;
const Grouped: FC<{ text: string; children: ReactNode }> = ({ text, children }) => (
  <span className="relative block">{children}<span aria-hidden="true" className={`pointer-events-none absolute inset-0 fig flex items-center justify-center text-xl font-semibold text-ink peer-focus:hidden ${long(text)}`}>{grouped(text)}</span></span>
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
  /** the press and what it costs: between the vault and "Details" */ children?: ReactNode;
  /** more for "Details": the steps, the wallet approvals, the token's facts */ more?: ReactNode;
}

/** the steps of the leverage as a staircase: lit up to where this liquidity can take it, the first one is where the market opens */
const Stairs: FC<{ steps: readonly { from: bigint; x100: bigint }[]; reach: bigint }> = ({ steps, reach }) => (
  <ol className="mt-1 flex items-end gap-1" data-testid="launch-stairs" aria-label="Leverage by vault size">
    {steps.map((s, i) => { const on = s.x100 <= reach; return (
      <li key={String(s.from)} data-on={on} className="min-w-0 flex-1">
        <span className={`flex items-start justify-center fig rounded-[3px] border pt-1 text-label font-semibold ${on ? "border-transparent bg-act text-on-act" : "border-dashed border-line-strong text-soft"}`} style={{ height: 14 + Number(s.x100) / 8 }}>{lev(s.x100)}</span>
        <span className="mt-1 block truncate text-center text-label tabular-nums text-soft">{i ? dollars(Number(s.from / U)) : "\u00a0"}</span>
      </li>); })}
  </ol>
);

const Tile: FC<{ label: string; help?: ReactNode; helpAlign?: "left" | "right"; testid: string; children: ReactNode; className?: string }> = ({ label, help, helpAlign, testid, children, className = "" }) => (
  <div data-testid={testid} className={`min-w-0 px-4 py-4 sm:px-5 ${className}`}>
    <dt className={`flex items-center gap-1.5 ${labelCls}`}>{label}{help ? <Help label={label.toLowerCase()} align={helpAlign}>{help}</Help> : null}</dt>
    {children}
  </div>
);

export const LaunchSettings: FC<LaunchSettingsProps> = ({ terms, depthUsd, lp, setLp, buf, setBuf, spreadBps, setSpread, maxLevX100, setMaxLev, split, busy, children, more }) => {
  const lpAtoms = parseUnits(lp, 6) ?? 0n, dials = launchDials(maxLevX100), steps = leverageSteps(dials), reach = leverageFor(lpAtoms, dials), next = steps.find((s) => s.from > lpAtoms), trades = stepsUp(lpAtoms, dials);
  const most = terms ? (terms.oiCapUsd * Number(CAP_SHARE_BPS)) / 10_000 : null, side = most === null ? null : Math.min(most, Number(poolRoom(lpAtoms)) / 1e6);
  const money = split ? openMoney(EXAMPLE_OPEN, BigInt(spreadBps), split) : null;
  const yours = split ? pct(creatorBps(split)) : "…";
  const top = LEVERAGE_STOPS[LEVERAGE_STOPS.length - 1]!, levNow = maxLevX100 === undefined ? top : Number(maxLevX100) / 100;
  const putLev = (x: number) => setMaxLev(x >= top ? undefined : BigInt(x * 100)), putSpread = (pc: number) => setSpread(Math.round(pc * 100));
  const spreadBox = useSnapped(spreadBps / 100, "%", SPREAD_STOPS.map((b) => b / 100), putSpread), levBox = useSnapped(levNow, "×", LEVERAGE_STOPS, putLev);
  const pays = depthUsd === null ? undefined : depthUsd * PUSH_PAYS_SHARE, thin = pays !== undefined && Number(lpAtoms / U) > pays;
  const per100 = split ? openMoney(SAID_OPEN, BigInt(spreadBps), split).net : null, bufAtoms = parseUnits(buf, 6) ?? 0n;
  const above = (
    /* stays in the page while a launch runs, locked */
    <div data-testid="dial-liquidity" className={busy ? "hidden" : ""}>
      <p data-testid="launch-sentence" className="text-market font-medium leading-[36px] tracking-[-0.01em] text-soft max-md:text-xl max-md:leading-[32px] min-h-[144px] max-md:min-h-[192px]">
        You put <SaidAmount text={lp} wrong={!!lp.trim() && parseUnits(lp, 6) === null}><input data-testid="launch-lp" aria-label="Vault in USDC" aria-invalid={(!!lp.trim() && parseUnits(lp, 6) === null) || undefined} inputMode="decimal" autoComplete="off" disabled={busy} value={lp} onFocus={(e) => e.currentTarget.select()} onKeyDown={(e) => { if (e.key === "Enter") e.currentTarget.blur(); }} onChange={(e) => setLp(ungrouped(e.target.value))}
          className="peer absolute inset-0 w-full rounded-[3px] bg-transparent p-0 text-transparent outline-none focus:text-act focus-visible:outline-none disabled:opacity-60" /></SaidAmount> into the vault and <b data-testid="said-insurance" className={said}>{round(bufAtoms)}</b> into its insurance fund. Traders can hold <b data-testid="said-side" className={said}>{side === null ? "…" : side > 0 && side < 1 ? "under $1" : dollars(side)}</b>{terms?.testOnly && side === most ? <span data-testid="launch-test-only"> (test only)</span> : null} on each <span className="whitespace-nowrap">side<Why label="traders can hold" testid="launch-cap">Most positions on each side, short and long. It is a fifth of the vault you put in, and less after a loss. It follows what the token's own pools hold and trade. The room starts small and grows by a tenth of its target each hour. On devnet up to $200 is open at once, for test only.</Why>.</span> You earn <b data-testid="said-earn" className={`${said} ${per100 === null || per100 >= 5_000n ? "!text-long" : per100 <= -5_000n ? "!text-short" : ""}`}>{per100 === null ? "…" : cents(per100)}</b> for every {dollars(Number(SAID_OPEN / U))} they open, before the price <span className="whitespace-nowrap">moves<Why label="what you earn" testid="launch-earned">{money ? (
          <span className="block space-y-1.5">
            <span className="block text-ink">For {dollars(Number(EXAMPLE_OPEN / U))} that traders open</span>
            <span className="flex justify-between gap-3"><span>Spread {spreadBps / 100}%, into your vault</span><span className="whitespace-nowrap tabular-nums">+{cents(money.spread)}</span></span>
            <span className="flex justify-between gap-3"><span>{yours} of the fees, paid to you</span><span className="whitespace-nowrap tabular-nums">+{cents(money.claim)}</span></span>
            {split!.liquidityBps > 0n && <span className="flex justify-between gap-3"><span>{pct(split!.liquidityBps)} of the fees, into your vault</span><span className="whitespace-nowrap tabular-nums">+{cents(money.intoLiquidity)}</span></span>}
            <span className="flex justify-between gap-3"><span>Fee your vault pays as the other side</span><span className="whitespace-nowrap tabular-nums">−{cents(money.poolFee)}</span></span>
            <span className="flex justify-between gap-3 border-t border-line-strong pt-1.5 font-semibold text-ink"><span>You earn</span><span data-testid="launch-earn-net" className="whitespace-nowrap tabular-nums">{money.net < 0n ? "−" : "+"}{cents(money.net < 0n ? -money.net : money.net)}</span></span>
            <span className="block">Before the price moves. Then the price decides: winning traders are paid from your vault. The trading fee is {pct(TOKEN_TERMS.tradeFeeBps)}, only on opening, and the program keeps to this split for as long as the market lives.</span>
          </span>) : "Reading the fee split…"}</Why>.</span> If they win, you can lose <b data-testid="said-loss" className={`${said} !text-short`}>all {round(lpAtoms + bufAtoms)}</b>.
      </p>
      <ValueRuler testid="dial-liquidity-knob" label="Vault" min={LIQUIDITY_STOPS[0]!} max={LIQUIDITY_STOPS[LIQUIDITY_STOPS.length - 1]!} stops={LIQUIDITY_STOPS} value={dialValue(lp)} disabled={busy} onChange={(v) => setLp(String(v))} say={(v) => `${v.toLocaleString("en-US")} USDC`}
        marks={steps.slice(1).map((s) => ({ at: Number(s.from / U), title: lev(s.x100), text: "leverage" }))} warnFrom={pays} className="mt-4 rounded-panel" />
      {thin && <p data-testid="launch-thin" role="note" className="mt-3 text-warn">Too much for this token: above {dollars(pays)} a stranger can push its price and take from your vault (the coin's creator from {dollars(depthUsd! * CREATOR_PUSH_SHARE)}).</p>}
    </div>
  );
  const settings = (
    /* the "?" notes of the dials are kept inside a phone screen */
    <div className="max-w-[720px] [&_button[aria-controls]]:!min-h-0 max-sm:[&_[role=note]]:w-56">
      <div className="grid grid-cols-3 gap-x-2 px-4 py-4">
        <Dial testid="dial-buffer" helpAlign="right" label="Insurance fund" unit="USDC" stops={BUFFER_STOPS} value={dialValue(buf)} disabled={busy} onChange={(v) => setBuf(String(v))} say={(v) => `${v.toLocaleString("en-US")} USDC`}
          help={<span data-testid="launch-buffer-effect">Pays first when a trader owes more than they have. If it runs out, the market closes and everyone is settled. {split ? `It gets ${pct(split.bufferBps)} of the fees, and you can take your part out ${slotsToText(split.bufDelay > split.bufCooldown ? split.bufDelay : split.bufCooldown)} after you ask.` : "It gets a part of the fees."}</span>}>
          <Grouped text={buf}><input data-testid="launch-buffer" aria-label="Insurance fund in USDC" inputMode="decimal" autoComplete="off" className={amountField(buf)} disabled={busy} value={buf} onChange={(e) => setBuf(ungrouped(e.target.value))} /></Grouped>
        </Dial>
        <Dial testid="dial-spread" label="Spread" stops={SPREAD_STOPS} value={spreadBps} disabled={busy} onChange={setSpread} say={(v) => `${v / 100} percent`}
          help={<>What a trader pays on top of the price when they open, never when they close. It goes into your vault. Wider earns more per trade and may draw fewer traders. {terms ? `We suggest ${terms.spreadBps / 100}% for this token` : `We suggest ${WILD_SPREAD_BPS / 100}% for wild tokens`}: {WILD_SPREAD_BPS / 100}% is for one under 7 days old, or whose price swung more than {WILD_DAY_SWING * 100}% in a day. It protects you only partly against people who see the token&apos;s pools move first. Cannot be changed later.</>}>
          <input data-testid="launch-spread" aria-label="Spread in percent" inputMode="decimal" autoComplete="off" className={`${field} text-ink`} disabled={busy} {...spreadBox} />
        </Dial>
        <Dial testid="dial-lev" helpAlign="right" label="Leverage cap" stops={LEVERAGE_STOPS} value={levNow} disabled={busy} onChange={putLev} say={(v) => `at most ${v} times`}
          help={<>The market never goes above this. It opens at {lev(dials.lLaunch)} and rises with trades and your vault. Lower means traders can win and lose less against your vault. {top}× is the most there is: a position needs {Number(TOKEN_TERMS.imBps) / 100}% of its size as margin. Set at launch.</>}>
          <input data-testid="launch-maxlev" aria-label="Highest leverage" inputMode="numeric" autoComplete="off" className={`${field} text-ink`} disabled={busy} {...levBox} />
        </Dial>
      </div>

      <dl data-testid="launch-what" className="grid border-t border-line sm:grid-cols-2">
        <Tile label="Where the fees go" testid="launch-earn" className="">
          {split ? (
            <dd data-testid="launch-split" className="mt-3">
              <span aria-hidden="true" className="flex h-2 gap-0.5">
                <span className="bg-long" style={{ width: pct(split.liquidityBps + creatorBps(split)) }} /><span className="bg-act" style={{ width: pct(split.bufferBps) }} /><span className="bg-mark" style={{ width: pct(split.protocolBps) }} />
              </span>
              <span className="mt-2 block text-soft first-letter:uppercase">{split.liquidityBps > 0n ? `your vault ${pct(split.liquidityBps)}, ` : ""}you {yours}, insurance fund {pct(split.bufferBps)}, protocol {pct(split.protocolBps)}</span>
            </dd>
          ) : <dd className="mt-3 text-soft">…</dd>}
        </Tile>
        <Tile label="Leverage" testid="launch-leverage" className="border-line max-sm:border-t sm:border-l" help={<span data-testid="launch-ladder-why">Every market opens at {lev(dials.lLaunch)}. Each trade adds 1×, at most one step in {slotsToText(dials.epochSlots)}, up to what your vault allows. Without trades our servers add the steps, about every 15 minutes. If losses take the vault under a step, the leverage falls back at once.</span>}>
          <dd><Stairs steps={steps} reach={reach} /></dd>
          <dd data-testid="launch-ladder" className="mt-2 text-label text-ink">
            Opens at {lev(dials.lLaunch)}{trades > 0 ? `, ${lev(reach)} after ${trades} trade${trades === 1 ? "" : "s"}.` : "."}{next ? ` ${lev(next.x100)} needs ${dollars(Number(next.from / U))}.` : reach === dials.lLaunch ? " Your cap." : ""}
          </dd>
        </Tile>
      </dl>
    </div>
  );
  return (
    <div data-testid="launch-settings" className="border-t border-line xl:grid xl:grid-cols-[minmax(0,720px)_minmax(0,1fr)] xl:grid-rows-[auto_1fr]">
      <LaunchRisk wild={!!terms && terms.spreadBps >= WILD_SPREAD_BPS} busy={busy} above={above} beside={settings} more={more}>{children}</LaunchRisk>
    </div>
  );
};

/** what can be lost, in short and always on the page, with the input it belongs to (`above`); after the press (`children`), everything else behind one "Details". `beside`: the other settings, on the right of all this, on a phone after the press */
export const LaunchRisk: FC<{ /** a young token, one with a wild day, or one of which that is not known: the server suggests the wider spread for it (lib/feeds/rules.ts proposedSpreadBps) */ wild?: boolean; busy?: boolean; above?: ReactNode; beside?: ReactNode; children?: ReactNode; more?: ReactNode }> = ({ wild = false, busy = false, above, beside, children, more }) => (
  <>
    <div className="min-w-0 lg:max-w-[720px]">
      <div className={busy ? "hidden" : "px-4 pt-4"}>
        {above}
        {!busy && (
          <Notice tone="warn" className="mt-2">
            <p data-testid="launch-risk" className="text-warn">One open position, however small, keeps your vault locked in.</p>
            {/* 34 of 75 market runs at 1 % and 29 of 75 at 2 % on young or wild tokens: lanes/economics-1225/RESULT-c30.md section 3; the same 34 and 29 on the launch controller feda1b01 */}
            <p data-testid="launch-loss-tests">Worst test, price not pushed: lost $276 of $1,000. If somebody pushes the token&apos;s price, even $1,000 is not safe.</p>
            {wild && <p data-testid="launch-wild" className="text-warn">In 2 of 5 tests the creator lost money.</p>}
          </Notice>
        )}
      </div>
      {children}
    </div>
    {beside ? <div data-testid="launch-beside" className={busy ? "hidden" : "min-w-0 max-xl:border-t max-xl:border-line xl:row-span-2 xl:border-l xl:border-line"}>{beside}</div> : null}
    <details data-testid="launch-know" className="group border-t border-line px-4 text-soft xl:col-start-1">
      <summary className={`flex min-h-11 cursor-pointer select-none list-none items-center gap-1.5 rounded-[3px] text-ink [&::-webkit-details-marker]:hidden ${ring}`}><Icon name="right" size={14} className="transition-transform duration-[120ms] group-open:rotate-90 motion-reduce:transition-none" />What it costs, and the risks</summary>
      {more}
      <ul className="max-w-[70ch] list-disc space-y-1.5 py-3 pl-4">
        <li>Your vault earns the spread, and loses when traders win. {beforeDepositLine} A trader with a few dollars can keep all of it in for as long as they like, and you cannot end that alone today.</li>
        <li data-testid="launch-worst">In our tests at 1%, with nobody pushing the token&apos;s price, 2 of 90 runs on ordinary tokens, up to a week long, ended in a loss for the creator, the worst $53 down on a vault of $1,000. On wild or young ones about 2 in 5 did, the worst $276 down, and 2% does not change that. How much people will trade is not known, so nor is what you earn.</li>
        <li>Small tokens are risky for a vault. Somebody can push a thin token&apos;s price on its DEX, and win a part of your vault with it, again and again: then even $1,000 is not safe, and all of it can be lost. Put in only what you can lose.</li>
        <li>To limit that, each side can hold positions worth a fifth of your vault, and less after a loss. When a fifth of it is lost in a short time, winning positions may be closed at the next price.</li>
        <li>The insurance fund pays when a trader owes more than they have. If it runs out, the market closes and everyone is settled. You can ask for it back; that takes a waiting time.</li>
        <li>The price moves at most 10% every {slotsToText(150n)}. When the token moves faster, new positions wait until it has caught up. After a very large move a big position may have to be closed in parts.</li>
      </ul>
    </details>
  </>
);
