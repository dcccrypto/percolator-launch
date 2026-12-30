"use client";

/** What a trader asks before trading here, each question with the figure that answers it and one line under it. The rest stands behind "Details" (MarketInfo). */
import type { FC, ReactNode } from "react";
import Link from "next/link";
import { fundingLine } from "@/lib/engine/addons/views/funding";
import type { MarketItem } from "@/lib/engine/addons/views/read";
import { pct } from "@/lib/engine/addons/seat/cost";
import { PoolBar, ring } from "../../kit";
import { shortKey, usd } from "../ui";
import { leverX, sidesOpen, type Answers } from "./market-answers";

const Row: FC<{ q: string; a: ReactNode; testid: string; children?: ReactNode }> = ({ q, a, testid, children }) => (
  <div data-testid={testid} className="border-t border-line py-2 first:border-t-0 first:pt-0">
    <div className="flex items-baseline justify-between gap-3"><dt className="shrink-0 text-soft">{q}</dt><dd className="min-w-0 text-right text-lead font-semibold text-ink">{a}</dd></div>
    {children ? <dd className="mt-0.5 text-soft">{children}</dd> : null}
  </div>
);
const Fig: FC<{ children: ReactNode }> = ({ children }) => <span className="fig text-ink">{children}</span>;

export const MarketAnswers: FC<{ it: MarketItem; a: Answers }> = ({ it, a }) => {
  const sides = sidesOpen(a), lever = a.leverX100 === null ? null : leverX(a.leverX100), by = it.creator ? shortKey(it.creator) : null;
  const go = a.shut ? "Not now" : sides === null || lever === null ? "–" : sides === "none" ? "No room now" : `${sides === "both" ? "Yes" : sides === "long" ? "Only long" : "Only short"}, up to ${lever} leverage`;
  return (
    <dl data-testid="lean-market-answers">
      <Row q="Can I get in?" testid="answer-in" a={go}>
        {a.shut ? <p>{a.shut}</p> : <>
          <PoolBar h={6} className="my-1.5" longUsed={a.longUsed} longRoom={a.roomLong} shortUsed={a.shortUsed} shortRoom={a.roomShort} />
          <span data-testid="info-room">{a.roomLong === null ? "–" : <><span className="text-long">Long</span> up to <Fig>{usd(a.roomLong, 0)}</Fig> more, <span className="text-short">short</span> up to <Fig>{usd(a.roomShort, 0)}</Fig> more.</>}</span>
          {sides === null || sides === "none" || lever === null ? null : <> Less leverage if crowded.</>}
        </>}
      </Row>
      <Row q="What does it cost?" testid="answer-cost" a={a.openBps === null ? "–" : <>from <span className="fig">{pct(a.openBps)}</span> to open</>}>
        {a.openBps === null ? null : <>{a.example === null || lever === null ? "Of the whole position, not of your money." : <>From <Fig>{usd(a.example.cost)}</Fig> on {usd(a.example.money, 0)} at {lever}.</>} </>}
        <span data-testid="lean-funding-line" title="When there is funding, longs and shorts pay it to each other, to keep the price near the index.">{fundingLine(it.funding, it.position)}</span>{it.funding.kind === "relay" ? "." : null}
      </Row>
      <Row q="How much can I lose?" testid="answer-loss" a={it.bySeat ? "All you put in, not more" : "All your money here"}>
        {a.move === null || lever === null ? null : <>At {lever}, about <Fig>{a.move}%</Fig> against you can end it. A fast move may leave nothing.</>}
      </Row>
      <Row q="Can I get out?" testid="answer-out" a={a.ended ? "At the last price" : a.noPrice ? "Once there is a price" : it.bySeat ? "Without a fee" : "Not always"}>
        {a.ended ? "The market has ended. Take your position out at its last price." : a.noPrice ? (it.bySeat ? "You can ask now. If no fresh price comes soon, ask again." : "A close needs a fresh price.") : !it.bySeat ? "The vault may be too small to take your position: see Details." : <>At the worse of live and market price. With price jumps or a thin vault: minutes, or only part.{a.earlyClose ? " The market can close you early: see Details." : null}</>}
      </Row>
      <Row q="Who is behind it?" testid="answer-who" a={by && it.creator ? <Link className={`relative rounded-[3px] underline decoration-line-strong underline-offset-4 before:absolute before:-inset-x-2 before:-inset-y-2.5 before:content-[''] hover:text-act ${ring}`} href={`/trader/${it.creator.toBase58()}`}><span className="fig">{by}</span></Link> : "–"}>
        <span data-testid="info-liquidity">{a.vault === null ? "–" : <>{by ? "The creator's" : "The"} vault of <Fig>{usd(a.vault, 0)}</Fig> takes the other side.</>}</span>{a.insurance === null ? null : <> Insurance: <Fig>{usd(a.insurance, 0)}</Fig>.</>}
      </Row>
    </dl>
  );
};
