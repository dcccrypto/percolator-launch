"use client";

/** Opening a launched market: the form used on /trade and /my-markets. */
import { FC } from "react";
import Link from "next/link";
import type { PublicKey } from "@solana/web3.js";
import { defaultDials, validateEnable, stageLine, DEFAULT_LP_DEPOSIT, lTierOf, type EnableArgs } from "@/lib/engine/addons/views/enable";
import type { MarketItem } from "@/lib/engine/addons/views/read";
import { EXIT_WINDOW_TEXT } from "@/lib/engine/addons/views/limits";
import { parseUnits, formatUnits } from "@/lib/engine/units";
import { beforeDepositLine } from "@/lib/engine/addons/views/lp-withdraw";
import { useTypedAmount, type Settle } from "@/hooks/lean/useTypedAmount";
import { BoxNote } from "@/components/lean/BoxNote";
import { BusyButton } from "@/components/lean/app/kit";
import { useLeanAccount } from "@/components/lean/app/LeanAppProvider";

const field = "min-h-10 w-28 rounded-sm border border-[var(--border)] bg-transparent px-3 text-[13px]";
const btn = "min-h-10 rounded-sm border border-[var(--border)] px-4 text-[13px] font-medium disabled:opacity-50";

/** Opens a launched market whose opening did not finish, or puts liquidity back into an empty one: one approval, resumable from where the chain is. */
export const EnableTradingBox: FC<{ item: MarketItem; id: string; busy: boolean; connected: boolean; wallet: PublicKey | null | undefined; onEnable?: (a: EnableArgs, settle: Settle) => void }> = ({ item, id, busy, connected, wallet, onEnable }) => {
  const t = item.trading!, m = item.margins, account = useLeanAccount();
  const isCreator = !!wallet && !!item.creator && wallet.equals(item.creator);
  // an unclear answer keeps the amount where the program takes the opening once per market; more liquidity is a plain deposit, so there the box is emptied
  const of = item.address.toBase58(), lpBox = useTypedAmount(`open-lp:${of}`, "", t.stage !== "no-liquidity"), spreadBox = useTypedAmount(`open-spread:${of}`), levBox = useTypedAmount(`open-lev:${of}`);
  // more liquidity has no start amount: after it landed the button must not offer the same deposit again
  const more = t.stage === "no-liquidity", lp = lpBox.text ?? (more ? "" : formatUnits(DEFAULT_LP_DEPOSIT, 6, 6));
  const spread = spreadBox.text ?? (m ? formatUnits(defaultDials(m, item.creator ?? wallet!).spreadBps, 2, 2) : "0.2");
  const lev = levBox.text ?? (m ? String(Number(lTierOf(m.imBps) < 1000n ? lTierOf(m.imBps) : 1000n) / 100) : "10");
  if (t.stage === "ready") return <p data-testid={`enable-state-${id}`} className="text-[13px]">{stageLine(t)}</p>;
  // a token's market is opened where its rules are (1% to 3% spread, liquidity by the depth of its pools): this form knows neither, and a spread cannot be changed later
  if (item.mint && t.stage === "no-risk") return (
    <div data-testid={`enable-${id}`} data-stage={t.stage} className="mt-3 flex flex-wrap items-center gap-3 rounded-sm border border-[var(--border)] p-3">
      <p data-testid={`enable-state-${id}`} className="text-[13px] font-medium">{stageLine(t)}</p>
      {isCreator ? <Link data-testid={`enable-finish-${id}`} className={`${btn} inline-flex items-center`} href="/create">Finish launch</Link> : <p data-testid={`enable-creator-only-${id}`} className="text-[12px] text-[var(--text-muted)]">Its creator can open it.</p>}
    </div>
  );
  const lpAmount = parseUnits(lp, 6), spreadBps = parseUnits(spread, 2), levX100 = parseUnits(lev, 2);
  const refusals: { name: string; text: string }[] = [];
  if (isCreator && m) {
    if (lpAmount === null && lp.trim() !== "") refusals.push({ name: "lpAmountInvalid", text: "Liquidity must be a number of USDC (up to 6 decimals)." });
    if (spreadBps === null) refusals.push({ name: "spreadInvalid", text: "The spread must be a percentage with at most 2 decimals, for example 0.2." });
    if (levX100 === null) refusals.push({ name: "leverageInvalid", text: "The top leverage must be a number (up to 2 decimals)." });
    if (lpAmount !== null && spreadBps !== null && levX100 !== null) {
      refusals.push(...validateEnable({ market: m, dials: defaultDials(m, item.creator!, { spreadBps, maxLevX100: levX100 }), lpAmount, /* a balance that could not be read is not taken for none: the program refuses what is not there */ walletBalance: account.tokenBalance ?? 2n ** 63n }));
    }
  }
  const canSend = isCreator && connected && !busy && !lpBox.resting && !!onEnable && !!m && lpAmount !== null && refusals.length === 0;
  return (
    <div data-testid={`enable-${id}`} data-stage={t.stage} className="mt-3 rounded-sm border border-[var(--border)] p-3">
      <p data-testid={`enable-state-${id}`} className="text-[13px] font-medium">{stageLine(t)}</p>
      {!isCreator && <p data-testid={`enable-creator-only-${id}`} className="text-[12px] text-[var(--text-muted)]">Its creator can open it.</p>}
      {isCreator && m && (
        <div data-testid={`enable-form-${id}`} className="mt-2 flex flex-col gap-2">
          <div className="flex flex-wrap items-end gap-2">
            <label className="text-[12px]">Liquidity (USDC)<input data-testid={`enable-lp-${id}`} className={field} inputMode="decimal" value={lp} readOnly={lpBox.locked} onChange={(e) => lpBox.type(e.target.value)} /></label>
            <BusyButton size="sm" variant="secondary" data-testid={`enable-submit-${id}`} disabled={!canSend} busy={busy && lpBox.locked} busyText={t.stage === "no-liquidity" ? "Adding" : "Opening"} title={t.stage === "no-liquidity" ? "Adds your liquidity to this market." : "Adds your liquidity and opens the market."}
              onClick={() => canSend && onEnable!({ market: item.address, creator: item.creator!, record: item.record ?? null, lpAmount: lpAmount!, spreadBps: spreadBps!, maxLevX100: levX100!, refill: t.stage === "no-liquidity" }, lpBox.sending(lp))}>{t.stage === "no-liquidity" ? "Add liquidity" : "Finish opening"}</BusyButton>
          </div>
          <BoxNote boxes={[lpBox]} busy={busy} testid={`enable-wait-${id}`} />
          <p data-testid={`enable-lock-${id}`} className="text-[12px]">You cannot take liquidity out while anyone has an open position here. There is no time limit.</p>
          <details className="text-[12px] text-[var(--text-muted)]">
            <summary className="cursor-pointer select-none">Options and withdrawal rules</summary>
            <div className="mt-2 flex flex-wrap items-end gap-2">
              <label className="text-[12px]">Spread (%)<input data-testid={`enable-spread-${id}`} className={field} inputMode="decimal" value={spread} readOnly={lpBox.locked} onChange={(e) => spreadBox.type(e.target.value)} /></label>
              <label className="text-[12px]">Top leverage (x)<input data-testid={`enable-lev-${id}`} className={field} inputMode="decimal" value={lev} readOnly={lpBox.locked} onChange={(e) => levBox.type(e.target.value)} /></label>
            </div>
            <div data-testid={`enable-withdraw-rules-${id}`} className="mt-2 flex flex-col gap-1">
              <p>{beforeDepositLine}</p>
              <p data-testid={`enable-exit-window-${id}`}>{EXIT_WINDOW_TEXT}</p>
            </div>
          </details>
          {refusals.length > 0 && <ul data-testid={`enable-refusals-${id}`} className="list-disc pl-5 text-[12px] text-[var(--danger,#c0392b)]">{refusals.map((r) => <li key={r.name} data-refusal={r.name}>{r.text}</li>)}</ul>}
        </div>
      )}
    </div>
  );
};
