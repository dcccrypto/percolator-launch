"use client";

/**
 * What a creator decides about a new market. One choice is on the page: the vault, with what can be lost of it under it. The other three dials (loss buffer, spread, highest leverage), what these
 * numbers make of the market and whatever else explains are behind one "Details". The numbers come from the dials the launch sends and the split on chain
 * (lib/engine/addons/token-launch/explain.ts). What stands between a person and a loss stays on the page.
 */
import { HELD_RULE, STAKE_RULE } from "@/lib/engine/addons/views/opening-stake";
import { useLayoutEffect, useRef, useState, type FC, type ReactNode } from "react";
import { poolRoom } from "@/lib/engine/addons/views/limits";
import { POOL_LOOK_LINE } from "@/lib/engine/addons/views/user-price";
import { beforeDepositLine, lockedDepositLine } from "@/lib/engine/addons/views/lp-withdraw";
import { LOCK_PLAIN } from "@/lib/engine/addons/views/start-money";
import { CAP_SHARE_BPS, CREATOR_PUSH_SHARE, MIN_BUFFER, MIN_LAUNCH_LIQUIDITY, PUSH_PAYS_SHARE, SPREAD, TOKEN_TERMS } from "@/lib/engine/addons/token-launch";
import { launchDials, leverageFor, leverageSteps, LEVERAGE_CHOICES, openMoney, stepsUp } from "@/lib/engine/addons/token-launch/explain";
import type { FeeSplit } from "@/lib/engine/addons/launcher/earnings";
import { creatorBps } from "@/lib/engine/addons/launcher/split";
import { pct } from "./fee-words";
import { slotsToText } from "@/lib/engine/slot-time";
import { formatUnits, parseUnits } from "@/lib/engine/units";
import type { FeedOffer } from "@/lib/feeds/client";
import { WILD_DAY_SWING, WILD_SPREAD_BPS } from "@/lib/feeds/rules";
import { Button, Help, Notice, labelCls } from "@/components/lean/kit";
import { Dial, nearestStop } from "./Dial";

const field = "block min-h-10 w-full fig rounded-btn bg-transparent text-center text-xl font-semibold focus:outline-none focus-visible:outline-2 focus-visible:outline-act disabled:opacity-60";
const U = 1_000_000n;
export const dollars = (n: number) => `$${Math.floor(n).toLocaleString("en-US")}`;
/** quote atoms with cents */
export const cents = (a: bigint) => `$${Number(formatUnits(a, 6, 6)).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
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
const long = (t: string) => (grouped(t).length >= 7 ? "!text-body" : "");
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
  /** the vault that a pool sum read late allows. Where it is larger than the one on the dial a button sets it, and nothing else does */ allows?: string; onAllows?: () => void;
  lp: string; setLp: (v: string) => void;
  buf: string; setBuf: (v: string) => void;
  spreadBps: number; setSpread: (v: number) => void;
  /** undefined = automatic */ maxLevX100: bigint | undefined; setMaxLev: (v: bigint | undefined) => void;
  /** from the launcher's config on chain; null while it is not read */ split: FeeSplit | null;
  busy: boolean; /** a question about these numbers stands: they are not changed under it */ held?: boolean; /** LaunchRisk */ named?: boolean; /** LaunchRisk */ locks?: boolean; /** the insurance stake goes into the program's lock */ stakeLocked?: boolean;
  /** the press and what it costs: between the vault and "Details" */ children?: ReactNode;
  /** the "?" beside the lock's sentence */ lockHelp?: ReactNode;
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
const big = "fig mt-1 text-price font-semibold text-ink";

export const LaunchSettings: FC<LaunchSettingsProps> = ({ terms, depthUsd, allows, onAllows, lp, setLp, buf, setBuf, spreadBps, setSpread, maxLevX100, setMaxLev, split, busy, held = false, named, children, more, locks, stakeLocked = false, lockHelp }) => {
  const lpAtoms = parseUnits(lp, 6) ?? 0n, dials = launchDials(maxLevX100), steps = leverageSteps(dials), reach = leverageFor(lpAtoms, dials), next = steps.find((s) => s.from > lpAtoms), trades = stepsUp(lpAtoms, dials);
  const most = terms ? (terms.oiCapUsd * Number(CAP_SHARE_BPS)) / 10_000 : null, side = most === null ? null : Math.min(most, Number(poolRoom(lpAtoms)) / 1e6);
  const money = split ? openMoney(EXAMPLE_OPEN, BigInt(spreadBps), split) : null;
  const yours = split ? pct(creatorBps(split)) : "…";
  const top = LEVERAGE_STOPS[LEVERAGE_STOPS.length - 1]!, levNow = maxLevX100 === undefined ? top : Number(maxLevX100) / 100;
  const putLev = (x: number) => setMaxLev(x >= top ? undefined : BigInt(x * 100)), putSpread = (pc: number) => setSpread(Math.round(pc * 100));
  const spreadBox = useSnapped(spreadBps / 100, "%", SPREAD_STOPS.map((b) => b / 100), putSpread), levBox = useSnapped(levNow, "×", LEVERAGE_STOPS, putLev);
  const pays = depthUsd === null ? undefined : depthUsd * PUSH_PAYS_SHARE, thin = pays !== undefined && Number(lpAtoms / U) > pays, larger = !!allows && (parseUnits(allows, 6) ?? 0n) > lpAtoms;
  const width = side === null || !most ? 0 : Math.max(6, Math.sqrt(side / most) * 100);
  const above = (
    <>
      {/* stays in the page while a launch runs, locked */}
      <div className={busy ? "hidden" : "flex flex-col items-center"}>
        <div className="w-full max-w-[220px]">
        <Dial testid="dial-liquidity" label="Vault" unit="USDC" stops={LIQUIDITY_STOPS} value={dialValue(lp)} disabled={busy || held} onChange={(v) => setLp(String(v))} say={(v) => `${v.toLocaleString("en-US")} USDC`} marks={steps.slice(1).map((s) => ({ at: Number(s.from / U), text: lev(s.x100) }))} warnFrom={pays}>
          <Grouped text={lp}><input data-testid="launch-lp" aria-label="Vault in USDC" inputMode="decimal" autoComplete="off" className={amountField(lp)} disabled={busy || held} value={lp} onChange={(e) => setLp(ungrouped(e.target.value))} /></Grouped>
        </Dial>
        </div>
      </div>
      {/* its place is kept also while there is nothing to warn of: nothing moves when it comes under a hand that turns the dial */}
      {depthUsd === null && !busy && <p data-testid="launch-depth-unread" role="note" className="mt-3 text-warn">What this token&apos;s pools hold could not be read, so {Number(MIN_LAUNCH_LIQUIDITY / U)} USDC is offered. With more than they can carry, a stranger can push the price and take from your vault.</p>}
      {allows && !busy && !held && (
        <div data-testid="launch-depth-read" role="status" className="mt-3 flex flex-wrap items-center justify-between gap-2">
          <p className="text-ink">This token&apos;s pools have now been read. For them {grouped(allows)} USDC is offered.</p>
          {/* its place is kept while it is off: nothing moves under a hand that turns the dial */}
          <Button className={larger ? "" : "invisible"} disabled={!larger} onClick={() => { setLp(allows); onAllows?.(); }}>Use {grouped(allows)} USDC</Button>
        </div>
      )}
      {pays !== undefined && !busy && <p data-testid={thin ? "launch-thin" : undefined} role={thin ? "note" : undefined} aria-hidden={thin ? undefined : true} className={`mt-3 text-warn ${thin ? "" : "invisible"}`}>Too much for this token: above {dollars(pays)} a stranger can push its price and take from your vault (the coin's creator from {dollars(depthUsd! * CREATOR_PUSH_SHARE)}).</p>}
    </>
  );
  const settings = (
    /* the "?" notes of the dials are kept inside a phone screen */
    <div className="[&_button[aria-controls]]:!min-h-0 max-sm:[&_[role=note]]:w-56">
      <div className="grid grid-cols-2 gap-x-3 gap-y-6 py-4 md:grid-cols-3">
        <Dial testid="dial-buffer" helpAlign="right" label="Insurance fund" unit="USDC" stops={BUFFER_STOPS} value={dialValue(buf)} disabled={busy || held} onChange={(v) => setBuf(String(v))} say={(v) => `${v.toLocaleString("en-US")} USDC`}
          help={<span data-testid="launch-buffer-effect">Pays first when a trader owes more than they have. If losses use it up, the market closes and everyone is settled. {split ? `It gets ${pct(split.bufferBps)} of the fees.` : "It gets a part of the fees."} {stakeLocked ? HELD_RULE : "What you put in at launch stays in while the market runs, a rule of this site for now."}{split && !stakeLocked ? ` What it is worth above that you can ask for, and take out ${slotsToText(split.bufDelay > split.bufCooldown ? split.bufDelay : split.bufCooldown)} later.` : ""}</span>}>
          <Grouped text={buf}><input data-testid="launch-buffer" aria-label="Insurance fund in USDC" inputMode="decimal" autoComplete="off" className={amountField(buf)} disabled={busy || held} value={buf} onChange={(e) => setBuf(ungrouped(e.target.value))} /></Grouped>
        </Dial>
        <Dial testid="dial-spread" label="Spread" stops={SPREAD_STOPS} value={spreadBps} disabled={busy || held} onChange={setSpread} say={(v) => `${v / 100} percent`}
          help={<>What a trader pays on top of the price when they open, never when they close. It goes into your vault. Wider earns more per trade and may draw fewer traders. {terms ? `We suggest ${terms.spreadBps / 100}% for this token` : `We suggest ${WILD_SPREAD_BPS / 100}% for wild tokens`}: {WILD_SPREAD_BPS / 100}% is for one under 7 days old, or whose price swung more than {WILD_DAY_SWING * 100}% in a day. It protects you only partly against people who see the token&apos;s pools move first. Cannot be changed later.</>}>
          <input data-testid="launch-spread" aria-label="Spread in percent" inputMode="decimal" autoComplete="off" className={`${field} text-ink`} disabled={busy || held} {...spreadBox} />
        </Dial>
        <Dial testid="dial-lev" helpAlign="right" label="Leverage cap" marks={[{ at: Number(dials.lLaunch) / 100, text: "opens" }]} stops={LEVERAGE_STOPS} value={levNow} disabled={busy || held} onChange={putLev} say={(v) => `at most ${v} times`}
          help={<>The market never goes above this. It opens at {lev(dials.lLaunch)} and rises with trades and your vault. Lower means traders can win and lose less against your vault. {top}× is the most there is: a position needs {Number(TOKEN_TERMS.imBps) / 100}% of its size as margin. Set at launch.</>}>
          <input data-testid="launch-maxlev" aria-label="Highest leverage" inputMode="numeric" autoComplete="off" className={`${field} text-ink`} disabled={busy || held} {...levBox} />
        </Dial>
      </div>

      <dl data-testid="launch-what" className="grid grid-cols-2 border-t border-line sm:grid-cols-3">
        <Tile label="Traders can hold" testid="launch-cap" help="Most positions on each side, short (red) and long (green). It depends on your vault, and is less after a loss. It also depends on how much the token's own pools hold and trade, up to a limit that is set at launch in tokens and does not follow the price. On devnet the pools' part has a floor, for test only.">
          <dd className={big}>{side === null ? "…" : side > 0 && side < 1 ? "under $1" : dollars(side)} <span className="text-body font-normal text-soft">a side</span></dd>
          {terms?.testOnly && side === most ? <dd data-testid="launch-test-only" className="text-label text-soft">test only</dd> : null}
          <dd aria-hidden="true" className="mt-3 grid grid-cols-2 gap-0.5">
            <span className="flex h-3 justify-end rounded-l-full bg-raised"><span className="rounded-l-full bg-short transition-[width] duration-200 motion-reduce:transition-none" style={{ width: `${width}%` }} /></span>
            <span className="flex h-3 rounded-r-full bg-raised"><span className="rounded-r-full bg-long transition-[width] duration-200 motion-reduce:transition-none" style={{ width: `${width}%` }} /></span>
          </dd>
        </Tile>
        <Tile label="You earn" testid="launch-earn" helpAlign="right" className="border-l border-line" help={money ? (
          <span className="block space-y-1.5">
            <span className="flex justify-between gap-3"><span>Spread {spreadBps / 100}%, into your vault</span><span className="whitespace-nowrap tabular-nums">+{cents(money.spread)}</span></span>
            <span className="flex justify-between gap-3"><span>{yours} of the fees, paid to you</span><span className="whitespace-nowrap tabular-nums">+{cents(money.claim)}</span></span>
            {split!.liquidityBps > 0n && <span className="flex justify-between gap-3"><span>{pct(split!.liquidityBps)} of the fees, into your vault</span><span className="whitespace-nowrap tabular-nums">+{cents(money.intoLiquidity)}</span></span>}
            <span className="flex justify-between gap-3"><span>Fee your vault pays as the other side</span><span className="whitespace-nowrap tabular-nums">−{cents(money.poolFee)}</span></span>
            <span className="block border-t border-line-strong pt-1.5">Before the price moves. Then the price decides: winning traders are paid from your vault. The trading fee is {pct(TOKEN_TERMS.tradeFeeBps)}, only on opening, and the program keeps to the split below for as long as the market lives.</span>
          </span>) : "Reading the fee split…"}>
          <dd className={`${big} !text-long`}><span data-testid="launch-earn-net">{money ? `+${cents(money.net)}` : "…"}</span></dd>
          <dd className="text-label text-ink">per {dollars(Number(EXAMPLE_OPEN / U))} traders open, before price moves</dd>
          {split && (
            <dd data-testid="launch-split" className="mt-3">
              <span aria-hidden="true" className="flex h-2 gap-0.5 overflow-hidden rounded-full">
                <span className="bg-long" style={{ width: pct(split.liquidityBps + creatorBps(split)) }} /><span className="bg-act" style={{ width: pct(split.bufferBps) }} /><span className="bg-mark" style={{ width: pct(split.protocolBps) }} />
              </span>
              <span className="mt-1 block text-label text-soft">Fees: {split.liquidityBps > 0n ? `your vault ${pct(split.liquidityBps)}, ` : ""}you {yours}, insurance fund {pct(split.bufferBps)}, protocol {pct(split.protocolBps)}</span>
            </dd>
          )}
        </Tile>
        <Tile label="Leverage" testid="launch-leverage" className="border-line max-sm:col-span-2 max-sm:border-t sm:border-l" help={<span data-testid="launch-ladder-why">Every market opens at {lev(dials.lLaunch)}. Each trade adds 1×, at most one step in {slotsToText(dials.epochSlots)}, up to what your vault allows. Without trades it can stay lower than your vault allows. If losses take the vault under a step, the leverage falls back at once.</span>}>
          <dd><Stairs steps={steps} reach={reach} /></dd>
          <dd data-testid="launch-ladder" className="mt-2 text-label text-ink">
            Opens at {lev(dials.lLaunch)}{trades > 0 ? `, ${lev(reach)} after ${trades} trade${trades === 1 ? "" : "s"}.` : "."}{next ? ` ${lev(next.x100)} needs ${dollars(Number(next.from / U))}.` : reach === dials.lLaunch ? " Your cap." : ""}
          </dd>
        </Tile>
      </dl>
      {more}
    </div>
  );
  return (
    <div data-testid="launch-settings" className="flex flex-col gap-1">
      <LaunchRisk wild={!!terms && terms.spreadBps >= WILD_SPREAD_BPS} busy={busy} above={above} named={named} locks={locks} stakeLocked={stakeLocked} lockHelp={lockHelp} more={settings}>{children}</LaunchRisk>
    </div>
  );
};

/** what can be lost, in short and always on the page, with the input it belongs to (`above`); after the press (`children`), everything else behind one "Details" */
export const LaunchRisk: FC<{ /** a young token, one with a wild day, or one of which that is not known: the server suggests the wider spread for it (lib/feeds/rules.ts proposedSpreadBps) */ wild?: boolean; busy?: boolean; /** a new pool gets the program's lock (useProgramRules) */ locks?: boolean; stakeLocked?: boolean; /** its pools are let in by name (lib/feeds/by-name.ts): nobody looks at their owners, so nothing is said about such a look */ named?: boolean; above?: ReactNode; children?: ReactNode; more?: ReactNode; lockHelp?: ReactNode }> = ({ wild = false, busy = false, named = false, locks = true, stakeLocked = false, above, children, more, lockHelp }) => (
  <>
    <div className={busy ? "hidden" : "rounded-panel bg-panel px-3 py-3 sm:px-5"}>
      {above}
      {!busy && (
        <Notice tone="warn" className="mt-3">
          <p className="text-warn"><span data-testid="launch-risk">Traders can win all of your vault. {locks ? LOCK_PLAIN : "One open position, however small, keeps it locked in."}</span>{locks && lockHelp ? <span className="ml-1 inline-flex align-middle">{lockHelp}</span> : null}</p>
          {/* 34 of 75 market runs at 1 % and 29 of 75 at 2 % on young or wild tokens: lanes/economics-1225/RESULT-c30.md section 3; the same 34 and 29 on the launch controller feda1b01 */}
          <p data-testid="launch-loss-tests" className="mt-1">Worst test, price not pushed: lost $276 of $1,000. If somebody pushes the price, you can lose all of it.</p>
          {wild && <p data-testid="launch-wild" className="mt-1 text-warn">In 2 of 5 tests the creator lost money.</p>}
        </Notice>
      )}
    </div>
    {children}
    <details data-testid="launch-know" className="rounded-panel bg-panel px-3 text-soft sm:px-5">
      <summary className="flex min-h-11 cursor-pointer select-none items-center justify-center text-ink underline decoration-line-strong underline-offset-4">Details</summary>
      {more}
      <ul className="max-w-[70ch] list-disc space-y-1.5 py-3 pl-4">
        <li>Your vault earns the spread, and loses when traders win. {locks ? lockedDepositLine : `${beforeDepositLine} A trader with a few dollars can keep all of it in for as long as they like, and you cannot end that alone today.`}</li>
        <li data-testid="launch-worst">In our tests at 1%, with nobody pushing the token&apos;s price, 2 of 90 runs on ordinary tokens, up to a week long, ended in a loss for the creator, the worst $53 down on a vault of $1,000. On wild or young ones about 2 in 5 did, the worst $276 down, and 2% does not change that. How much people will trade is not known, so nor is what you earn.</li>
        <li>Small tokens are risky for a vault. Somebody can push a thin token&apos;s price on its DEX, and win a part of your vault with it, again and again: all of it can be lost, and a larger vault makes a push pay more. Put in only what you can lose.</li>
        <li>To limit that, traders can hold only so much on each side. How much depends on your vault and on the token&apos;s own pools, and is less after a loss. When a fifth of the vault is lost in a short time, winning positions may be closed at the next price.</li>
        {!named && <li data-testid="launch-pool-look">{POOL_LOOK_LINE}</li>}
        <li>The insurance fund pays when a trader owes more than they have. If losses use it up, the market closes and everyone is settled. {stakeLocked ? HELD_RULE : STAKE_RULE} Asking it back takes a waiting time.</li>
        <li>While positions are open, the price moved by up to 13.4% in {slotsToText(150n)} in our tests; the rule allows 14.3%. When the token moves faster, new positions wait until it has caught up. After a very large move a big position may have to be closed in parts.</li>
      </ul>
    </details>
  </>
);
