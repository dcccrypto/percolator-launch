"use client";

/** Opening a launched market: the form used on /trade and /my-markets. */
import { FC } from "react";
import type { PublicKey } from "@solana/web3.js";
import { defaultDials, validateEnable, stageLine, DEFAULT_LP_DEPOSIT, lTierOf, type EnableArgs } from "@/lib/engine/addons/views/enable";
import type { MarketItem } from "@/lib/engine/addons/views/read";
import { EXIT_WINDOW_TEXT } from "@/lib/engine/addons/views/limits";
import { parseUnits, formatUnits } from "@/lib/engine/units";
import { beforeDepositLine, lockedDepositLine } from "@/lib/engine/addons/views/lp-withdraw";
import { useProgramRules } from "@/hooks/lean/addons/useProgramRules";
import type { AddonsContext } from "@/lib/engine/addons/context";
import { companions } from "@percolator/lean";
import { LOCK_REFILL, LOCK_START, START_REFILL, START_STAYS } from "@/lib/engine/addons/views/start-money";
import { asksWallet, busyWord } from "@/lib/engine/wallet-words";
import { useTypedAmount, type Settle } from "@/hooks/lean/useTypedAmount";
import { BoxNote } from "@/components/lean/BoxNote";
import { Button, ButtonLink, Field, TextField, moneyText } from "@/components/lean/kit";


/** Opens a launched market whose opening did not finish, or puts liquidity back into an empty one: one approval, resumable from where the chain is. */
export const EnableTradingBox: FC<{ item: MarketItem; id: string; busy: boolean; connected: boolean; wallet: PublicKey | null | undefined; onEnable?: (a: EnableArgs, settle: Settle) => void; /** the wallet's USDC; null or absent: not read */ walletBalance?: bigint | null; /** what its press says now */ status?: string | null; /** to ask the chain which rule a new vault gets; without it the form says it is locked */ ctx?: AddonsContext | null }> = ({ item, id, busy, connected, wallet, onEnable, walletBalance, status, ctx }) => {
  const rules = useProgramRules(ctx);
  const t = item.trading!, m = item.margins;
  const isCreator = !!wallet && !!item.creator && wallet.equals(item.creator);
  // an unclear answer keeps the amount where the program takes the opening once per market; more liquidity is a plain deposit, so there the box is emptied
  const of = item.address.toBase58(), lpBox = useTypedAmount(`open-lp:${of}`, "", t.stage !== "no-liquidity"), spreadBox = useTypedAmount(`open-spread:${of}`), levBox = useTypedAmount(`open-lev:${of}`);
  // more liquidity has no start amount: after it landed the button must not offer the same deposit again
  const more = t.stage === "no-liquidity", lp = lpBox.text ?? (more ? "" : formatUnits(DEFAULT_LP_DEPOSIT, 6, 6));
  const spread = spreadBox.text ?? (m ? formatUnits(defaultDials(m, item.creator ?? wallet!).spreadBps, 2, 2) : "0.2");
  const lev = levBox.text ?? (m ? String(Number(lTierOf(m.imBps) < 1000n ? lTierOf(m.imBps) : 1000n) / 100) : "10");
  // a pool that is there says itself whether it is locked. One still to be made is, where the program on the chain locks and the market is a user's (not a public feed's); a step that is not known is taken for one
  const usersMarket = m?.maxMoveBps === undefined || companions.riskController.isUserMarket({ maxMoveBps: m.maxMoveBps });
  const locked = !!item.lock || (!item.riskCfg && usersMarket && rules.lock);
  if (t.stage === "ready") return <p data-testid={`enable-state-${id}`}>{stageLine(t)}</p>;
  // a token's market is opened where its rules are (1% to 3% spread, liquidity by the depth of its pools): this form knows neither, and a spread cannot be changed later
  if (item.mint && t.stage === "no-risk") return (
    <div data-testid={`enable-${id}`} data-stage={t.stage} className="mt-3 flex flex-wrap items-center gap-3 rounded-btn border border-line p-3">
      <p data-testid={`enable-state-${id}`} className="font-medium">{stageLine(t)}</p>
      {isCreator ? <ButtonLink data-testid={`enable-finish-${id}`} href="/create">Finish launch</ButtonLink> : <p data-testid={`enable-creator-only-${id}`} className="text-label text-soft">Its creator can open it.</p>}
    </div>
  );
  const lpAmount = parseUnits(lp, 6), spreadBps = parseUnits(spread, 2), levX100 = parseUnits(lev, 2);
  const refusals: { name: string; text: string }[] = [];
  if (isCreator && m) {
    if (lpAmount === null && lp.trim() !== "") refusals.push({ name: "lpAmountInvalid", text: "The vault must be a number of USDC (up to 6 decimals)." });
    if (spreadBps === null) refusals.push({ name: "spreadInvalid", text: "The spread must be a percentage with at most 2 decimals, for example 0.2." });
    if (levX100 === null) refusals.push({ name: "leverageInvalid", text: "The top leverage must be a number (up to 2 decimals)." });
    if (lpAmount !== null && spreadBps !== null && levX100 !== null) {
      refusals.push(...validateEnable({ market: m, dials: defaultDials(m, item.creator!, { spreadBps, maxLevX100: levX100 }), lpAmount, /* a balance that could not be read is not taken for none: the program refuses what is not there */ walletBalance: walletBalance ?? 2n ** 63n }));
    }
  }
  const canSend = isCreator && connected && !busy && !lpBox.resting && !!onEnable && !!m && lpAmount !== null && refusals.length === 0;
  return (
    <div data-testid={`enable-${id}`} data-stage={t.stage} className="mt-3 rounded-btn border border-line p-3">
      <p data-testid={`enable-state-${id}`} className="font-medium">{stageLine(t)}</p>
      {!isCreator && <p data-testid={`enable-creator-only-${id}`} className="text-label text-soft">Its creator can open it.</p>}
      {isCreator && m && (
        <div data-testid={`enable-form-${id}`} className="mt-2 flex flex-col gap-2">
          <Field label="Vault" unit="USDC" testid={`enable-lp-${id}`} value={lp} readOnly={lpBox.locked} onChange={lpBox.type} note={typeof walletBalance === "bigint" ? `${moneyText(walletBalance)} in wallet` : undefined} />
          <Button kind="act" full data-testid={`enable-submit-${id}`} disabled={!canSend} busy={busy && lpBox.locked} busyText={busyWord(!!status && asksWallet(status), t.stage === "no-liquidity" ? "Adding" : "Opening")} title={t.stage === "no-liquidity" ? "Adds USDC to your vault." : "Fills your vault and opens the market."}
            onClick={() => canSend && onEnable!({ market: item.address, creator: item.creator!, record: item.record ?? null, lpAmount: lpAmount!, spreadBps: spreadBps!, maxLevX100: levX100!, refill: t.stage === "no-liquidity", ...(!item.riskCfg && usersMarket && !rules.lock ? { saidUnlocked: true } : {}) }, lpBox.sending(lp))}>{t.stage === "no-liquidity" ? "Add to your vault" : "Finish opening"}</Button>
          <BoxNote boxes={[lpBox]} busy={busy} testid={`enable-wait-${id}`} />
          <p data-testid={`enable-lock-${id}`} className="text-label text-soft">{locked ? `${LOCK_START}${t.stage === "no-liquidity" ? ` ${LOCK_REFILL}` : ""}` : <>{START_STAYS}{t.stage === "no-liquidity" ? ` ${START_REFILL}` : ""} And you cannot take money out of your vault while anyone has an open position here. There is no time limit.</>}</p>
          <details className="text-label text-soft">
            <summary className="cursor-pointer select-none">Options and withdrawal rules</summary>
            <div className="mt-2 flex flex-wrap gap-2">
              <TextField label="Spread" unit="%" figure inputMode="decimal" testid={`enable-spread-${id}`} value={spread} readOnly={lpBox.locked} onChange={spreadBox.type} />
              <TextField label="Top leverage" unit="×" figure inputMode="decimal" testid={`enable-lev-${id}`} value={lev} readOnly={lpBox.locked} onChange={levBox.type} />
            </div>
            <div data-testid={`enable-withdraw-rules-${id}`} className="mt-2 flex flex-col gap-1">
              <p>{locked ? lockedDepositLine : beforeDepositLine}</p>
              <p data-testid={`enable-exit-window-${id}`}>{EXIT_WINDOW_TEXT}</p>
            </div>
          </details>
          {refusals.length > 0 && <ul data-testid={`enable-refusals-${id}`} className="list-disc pl-5 text-label text-short">{refusals.map((r) => <li key={r.name} data-refusal={r.name}>{r.text}</li>)}</ul>}
        </div>
      )}
    </div>
  );
};
