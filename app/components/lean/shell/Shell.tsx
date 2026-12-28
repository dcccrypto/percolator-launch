"use client";
/**
 * The frame of the app: notices, header, the page, the status line, on a phone the four places. All of it stands in the flow, so a notice that comes makes the page smaller and covers nothing.
 * On the trade page the frame is the window: nothing scrolls but what is inside, and a page there is as high as it is given (h-full). Everywhere else the page scrolls and the bars stay.
 */
import type { FC, ReactNode } from "react";
import dynamic from "next/dynamic";
import { Link } from "@/components/lean/kit/link";
import { usePathname } from "next/navigation";
import { Notices } from "./Notices";
import { PositionsRoom } from "./PositionsRoom";
import { PhoneBar, RISK_TEXT, StatusLine } from "./StatusLine";
import { TopBar } from "./TopBar";
import { ring } from "../kit/base";
import { isBare, isTerminal } from "./places";

/** the radio of the old site: on the start page only */
const MusicPlayer = dynamic(() => import("@/components/ui/MusicPlayer").then((m) => m.MusicPlayer), { ssr: false });

/** the first stop of the Tab key, seen only while it has the focus: past the header, and on the trade page straight to the order (there were 52 stops before the amount) */
const Skip: FC<{ to: string; children: ReactNode }> = ({ to, children }) => (
  <a href={`#${to}`} data-testid={`skip-${to}`} onClick={(e) => {
    const box = document.getElementById(to); if (!box) return;
    e.preventDefault(); (box.querySelector<HTMLElement>("input:not([disabled]):not([readonly]):not([type=range])") ?? box).focus();
  }} className={`sr-only focus:not-sr-only focus:fixed! focus:left-2 focus:top-2 focus:z-[90] focus:rounded-btn focus:border focus:border-line-strong focus:bg-raised focus:px-3! focus:py-2! focus:text-ink ${ring}`}>{children}</a>
);

export const Shell: FC<{ children: ReactNode }> = ({ children }) => {
  const path = usePathname(), full = isTerminal(path);
  if (isBare(path)) return <main>{children}</main>;
  return (
    <div data-testid="shell" data-frame={full ? "terminal" : "page"} className={`flex flex-col ${full ? "h-dvh overflow-hidden" : "min-h-dvh"}`}>
      {full ? <Skip to="order">To the order</Skip> : <Skip to="page">To the page</Skip>}
      <Notices />
      <TopBar />
      {full ? null : <PositionsRoom />}
      <main id={full ? undefined : "page"} tabIndex={full ? undefined : -1} className={full ? "relative min-h-0 flex-1 overflow-y-auto overflow-x-hidden" : "flex-1 outline-none"}>{children}</main>
      {full ? null : <p data-testid="lean-beta-footnote" className="px-4 pb-5 pt-1 text-label text-soft md:hidden">{RISK_TEXT()} <Link href="/earn/risk" className="text-act">Risks</Link></p>}
      <StatusLine />
      {path === "/" ? <div className="max-md:hidden"><MusicPlayer /></div> : null /* on a phone it lay over a price of the start page */}
      <PhoneBar />
    </div>
  );
};
