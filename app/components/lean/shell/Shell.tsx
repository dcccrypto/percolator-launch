"use client";
/**
 * The frame of the app: notices, header, the page, the status line, on a phone the four places. All of it stands in the flow, so a notice that comes makes the page smaller and covers nothing.
 * On the trade page the frame is the window: nothing scrolls but what is inside, and a page there is as high as it is given (h-full). Everywhere else the page scrolls and the bars stay.
 */
import type { FC, ReactNode } from "react";
import dynamic from "next/dynamic";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { Notices } from "./Notices";
import { PositionsRoom } from "./PositionsRoom";
import { PhoneBar, RISK_TEXT, StatusLine } from "./StatusLine";
import { TopBar } from "./TopBar";
import { isBare, isTerminal } from "./places";
// the list of pages asks for the code of the page that is open as soon as it runs; the app asks for the list before this frame is drawn (app/providers.tsx), and it is part of the frame too
import "../app/pages";

/** the radio of the old site: on the start page only */
const MusicPlayer = dynamic(() => import("@/components/ui/MusicPlayer").then((m) => m.MusicPlayer), { ssr: false });

export const Shell: FC<{ children: ReactNode }> = ({ children }) => {
  const path = usePathname(), full = isTerminal(path);
  if (isBare(path)) return <main>{children}</main>;
  return (
    <div data-testid="shell" data-frame={full ? "terminal" : "page"} className={`flex flex-col ${full ? "h-dvh overflow-hidden" : "min-h-dvh"}`}>
      <Notices />
      <TopBar />
      {full ? null : <PositionsRoom />}
      <main className={full ? "relative min-h-0 flex-1 overflow-y-auto overflow-x-hidden" : "flex-1"}>{children}</main>
      {full ? null : <p data-testid="lean-beta-footnote" className="px-4 pb-5 pt-1 text-label text-soft md:hidden">{RISK_TEXT()} <Link href="/earn/risk" className="text-act">Risks</Link> · <Link href="/developers" className="text-act">Developers</Link></p>}
      <StatusLine />
      {path === "/" ? <div className="max-md:hidden"><MusicPlayer /></div> : null /* on a phone it lay over a price of the start page */}
      <PhoneBar />
    </div>
  );
};
