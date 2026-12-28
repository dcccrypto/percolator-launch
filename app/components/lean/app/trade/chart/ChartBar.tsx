"use client";

/** The row over the chart: the bar size, indicators, what the two prices are, and the full screen with every tool. On a phone the sizes are a menu. As high as the pressed end of the ruler beside it. */
import type { FC, ReactNode } from "react";
import { Icon, IconButton, Menu, menuItemCls, ringIn } from "../../../kit";
import { PHONE, useMedia } from "../../terminal/kept";
import { SIZES, useSize } from "./sizes";

const word = `relative -mb-px flex h-[46px] shrink-0 cursor-pointer items-center border-b-2 font-medium transition-colors duration-[120ms] disabled:cursor-not-allowed disabled:opacity-50 ${ringIn}`;
export const ChartBar: FC<{ head: ReactNode; onSize?: (res: string) => void; onIndicators?: () => void; onFull?: () => void; ready?: boolean }> = ({ head, onSize, onIndicators, onFull, ready = true }) => {
  const { kept, set } = useSize(), phone = useMedia(PHONE);
  return (
    <div className="flex h-[46px] shrink-0 items-center gap-4 border-b border-line px-4 group-data-[low]/stage:hidden max-md:gap-2 max-md:pr-2">
      {phone ? <SizeMenu /> : <div role="group" aria-label="Bar size" className="flex shrink-0 items-center gap-4">
        {SIZES.map((x) => <button key={x.res} data-k="size" type="button" data-testid={`chart-size-${x.label}`} aria-pressed={kept === x.res} onClick={() => { set(x.res); onSize?.(x.res); }} className={`${word} ${kept === x.res ? "border-act text-ink" : "border-transparent text-soft hover:text-ink"}`}>{x.label}</button>)}
      </div>}
      {onIndicators && !phone ? <><span aria-hidden="true" className="h-3.5 w-px shrink-0 bg-line-strong" /><button data-k="indicators" type="button" data-testid="chart-indicators" disabled={!ready} onClick={onIndicators} className={`${word} border-transparent text-soft hover:text-ink`}>Indicators</button></> : null}
      <span className="ml-auto flex min-w-0 items-center gap-2">{head}</span>
      {onFull ? <IconButton icon="out" size="s" label="Full-screen chart with drawing tools and layouts" data-testid="chart-expand" onClick={onFull} /> : null}
    </div>
  );
};
/** "15m ⌄": the bar size on a phone */
export const SizeMenu: FC = () => {
  const { kept, set } = useSize();
  return (
    <Menu label="Bar size" align="left" width={120} button={({ props }) => <button data-k="size-menu" type="button" data-testid="chart-size-menu" {...props} className={`relative flex h-10 cursor-pointer items-center gap-1 text-soft before:absolute before:-inset-x-2 before:inset-y-0 before:content-[''] ${ringIn}`}>{SIZES.find((x) => x.res === kept)?.label ?? kept}<Icon name="down" size={12} /></button>}>
      {(shut) => SIZES.map((x) => <button key={x.res} data-k="size" type="button" data-testid={`chart-size-${x.label}`} aria-pressed={kept === x.res} onClick={() => { set(x.res); shut(); }} className={`${menuItemCls} ${kept === x.res ? "text-ink" : ""}`}>{x.label}{kept === x.res ? <Icon name="check" size={14} className="ml-auto text-act" /> : null}</button>)}
    </Menu>
  );
};
