"use client";

/** The row over the plain chart: the bar size and what the two prices are (TradingView has its own header). A phone has the sizes in a menu beside its tabs (terminal/Phone). */
import type { FC, ReactNode } from "react";
import { Icon, Menu, menuItemCls, ringIn } from "../../../kit";
import { SIZES, useSize } from "./sizes";

const word = `relative -mb-px flex h-[35px] shrink-0 cursor-pointer items-center border-b-2 font-medium transition-colors duration-[120ms] disabled:cursor-not-allowed disabled:opacity-50 ${ringIn}`;
export const ChartBar: FC<{ head: ReactNode; /** what else has to be seen: the liquidation price is off the screen */ edge?: ReactNode }> = ({ head, edge }) => {
  const { kept, set } = useSize();
  return (
    <div className="flex h-[35px] shrink-0 items-center gap-4 overflow-hidden border-b border-line px-3 max-md:hidden">
      <div role="group" aria-label="Bar size" className="flex shrink-0 items-center gap-4">
        {SIZES.map((x) => <button key={x.res} data-k="size" type="button" data-testid={`chart-size-${x.label}`} aria-pressed={kept === x.res} onClick={() => set(x.res)} className={`${word} ${kept === x.res ? "border-act text-ink" : "border-transparent text-soft hover:text-ink"}`}>{x.label}</button>)}
      </div>
      <span className="ml-auto flex min-w-0 items-center gap-2">{edge}{head}</span>
    </div>
  );
};
/** "15m ⌄": the bar size on a phone */
export const SizeMenu: FC = () => {
  const { kept, set } = useSize();
  return (
    <Menu label="Bar size" align="right" width={120} button={({ props }) => <button data-k="size-menu" type="button" data-testid="chart-size-menu" {...props} className={`relative flex h-10 cursor-pointer items-center gap-1 text-soft before:absolute before:-inset-x-2 before:inset-y-0 before:content-[''] ${ringIn}`}>{SIZES.find((x) => x.res === kept)?.label ?? kept}<Icon name="down" size={12} /></button>}>
      {(shut) => SIZES.map((x) => <button key={x.res} data-k="size" type="button" data-testid={`chart-size-${x.label}`} aria-pressed={kept === x.res} onClick={() => { set(x.res); shut(); }} className={`${menuItemCls} ${kept === x.res ? "text-ink" : ""}`}>{x.label}{kept === x.res ? <Icon name="check" size={14} className="ml-auto text-act" /> : null}</button>)}
    </Menu>
  );
};
