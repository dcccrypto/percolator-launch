"use client";

/**
 * The older engine's frame, code-split. A client module: next/dynamic in the (server) layout would not split client components, and a static import
 * there puts all of this (and the animation library under it) in the Lean build's first load although Lean renders components/lean/shell/Shell only.
 * Still server-rendered where it is rendered.
 */
import dynamic from "next/dynamic";

/** a part whose code cannot be had (a tab left open across a deploy) is left out: it must not take the page with it */
const gone = () => () => null;

export const Header = dynamic(() => import("@/components/layout/Header").then((m) => m.Header).catch(gone));
export const Footer = dynamic(() => import("@/components/layout/Footer").then((m) => m.Footer).catch(gone));
export const MobileBottomNav = dynamic(() => import("@/components/layout/MobileBottomNav").then((m) => m.MobileBottomNav).catch(gone));
export const TickerBanner = dynamic(() => import("@/components/layout/TickerBanner").then((m) => m.TickerBanner).catch(gone));
export const MusicPlayer = dynamic(() => import("@/components/ui/MusicPlayer").then((m) => m.MusicPlayer).catch(gone));
export const ConnectionBar = dynamic(() => import("@/components/layout/ConnectionBar").then((m) => m.ConnectionBar).catch(gone));
export const MainnetBetaBanner = dynamic(() => import("@/components/layout/MainnetBetaBanner").then((m) => m.MainnetBetaBanner).catch(gone));
export const MaintenanceBanner = dynamic(() => import("@/components/layout/MaintenanceBanner").then((m) => m.MaintenanceBanner).catch(gone));
export const BetaGateBanner = dynamic(() => import("@/components/beta/BetaGateBanner").then((m) => m.BetaGateBanner).catch(gone));
export const WalletChrome = dynamic(() => import("@/components/layout/WalletChrome").then((m) => m.WalletChrome).catch(gone));
