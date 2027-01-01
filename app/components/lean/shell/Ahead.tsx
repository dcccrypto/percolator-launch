"use client";
/** A link of the frame: the page behind it is fetched ahead as Next does it, on a visit that opens on the trade page only once the chart stands (lib/chart-first.ts). A press goes there at any time, and asks for the page's code itself. */
import { useSyncExternalStore, type ComponentProps, type FC, type MouseEvent } from "react";
import Link from "next/link";
import { mayFetchAhead, onFetchAhead, pressed } from "@/lib/chart-first";

const notYet = () => false;
/** not where the press opens another tab or was taken by somebody else */
const goes = (e: MouseEvent): boolean => !(e.defaultPrevented || e.button || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey);
export const AheadLink: FC<Omit<ComponentProps<typeof Link>, "prefetch">> = ({ onClick, ...p }) => (
  <Link {...p} prefetch={useSyncExternalStore(onFetchAhead, mayFetchAhead, notYet) ? null : false} onClick={(e) => { onClick?.(e); if (typeof p.href === "string" && goes(e)) pressed(p.href); }} />
);
