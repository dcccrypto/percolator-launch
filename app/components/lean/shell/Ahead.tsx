"use client";
/** A link of the frame: the page behind it is fetched ahead as Next does it, on a visit that opens on the trade page only once the chart stands (lib/chart-first.ts). A press goes there at any time. */
import { useSyncExternalStore, type ComponentProps, type FC } from "react";
import Link from "next/link";
import { mayFetchAhead, onFetchAhead } from "@/lib/chart-first";

const notYet = () => false;
export const AheadLink: FC<Omit<ComponentProps<typeof Link>, "prefetch">> = (p) => <Link {...p} prefetch={useSyncExternalStore(onFetchAhead, mayFetchAhead, notYet) ? null : false} />;
