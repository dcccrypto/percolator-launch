/** Where one can go from the frame of the app. */
import { getNetwork } from "@/lib/config";
import { isBetaGateBlockedPath, isBetaGateEnabled } from "@/lib/v22/beta-gate-flag";
import type { IconName } from "../kit/base";

export interface Place { href: string; label: string; icon: IconName; /** the paths that belong to it */ on: readonly string[] }
export const MAIN: readonly Place[] = [
  { href: "/trade", label: "Trade", icon: "chart", on: ["/trade"] }, { href: "/markets", label: "Markets", icon: "list", on: ["/markets"] },
  { href: "/create", label: "Launch", icon: "rocket", on: ["/create"] }, { href: "/stake", label: "Stake", icon: "safe", on: ["/stake"] }, { href: "/portfolio", label: "Portfolio", icon: "person", on: ["/portfolio", "/wallet", "/my-markets"] },
];
/** the order of the thumb: the list first */
export const PHONE: readonly Place[] = [MAIN[1]!, MAIN[0]!, MAIN[2]!, MAIN[3]!, MAIN[4]!];
export const MORE: readonly { href: string; label: string }[] = [
  { href: "/faucet", label: "Get test money" }, { href: "/analytics", label: "Statistics" }, { href: "/leaderboard", label: "Leaderboard" }, { href: "/earn/risk", label: "Risks" }, { href: "/developers", label: "Developers" },
];
export const OUTSIDE: readonly { href: string; label: string }[] = [
  { href: "https://discord.gg/fJa4BDBxPN", label: "Discord" }, { href: "https://x.com/PercolatorTrade", label: "X" }, { href: "https://t.me/+fFHf5lGRAbk4OGEx", label: "Telegram" }, { href: "https://github.com/dcccrypto/percolator-launch", label: "GitHub" },
];
/** the project's own token */
export const TOKEN = "8PzFWyLpCVEmbZmVJcaRTU5r69XKJx1rd7YGpWvnpump";

export const isAt = (path: string | null, on: readonly string[]): boolean => !!path && on.some((p) => path === p || path.startsWith(`${p}/`));
/** test money is no place on mainnet; a gated deployment does not offer what the chain refuses */
export const open = <T extends { href: string }>(list: readonly T[]): T[] => list.filter((p) => !(p.href === "/faucet" && getNetwork() === "mainnet") && !isBetaGateBlockedPath(p.href, isBetaGateEnabled()));
/** the terminal is the window: its page does not scroll and has no foot */
export const isTerminal = (path: string | null): boolean => isAt(path, ["/trade"]);
/** pages with a screen of their own */
export const isBare = (path: string | null): boolean => isAt(path, ["/waitlist", "/locked"]);
