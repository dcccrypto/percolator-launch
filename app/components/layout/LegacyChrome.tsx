"use client";

/**
 * The older engine's frame, code-split. A client module: next/dynamic in the (server) layout would not split client components, and a static import
 * there puts all of this (and the animation library under it) in the Lean build's first load although Lean renders components/lean/shell/Shell only.
 * Still server-rendered where it is rendered.
 */
import dynamic from "next/dynamic";

export const Header = dynamic(() => import("@/components/layout/Header").then((m) => m.Header));
export const Footer = dynamic(() => import("@/components/layout/Footer").then((m) => m.Footer));
export const MobileBottomNav = dynamic(() => import("@/components/layout/MobileBottomNav").then((m) => m.MobileBottomNav));
export const TickerBanner = dynamic(() => import("@/components/layout/TickerBanner").then((m) => m.TickerBanner));
export const MusicPlayer = dynamic(() => import("@/components/ui/MusicPlayer").then((m) => m.MusicPlayer));
export const ConnectionBar = dynamic(() => import("@/components/layout/ConnectionBar").then((m) => m.ConnectionBar));
export const MainnetBetaBanner = dynamic(() => import("@/components/layout/MainnetBetaBanner").then((m) => m.MainnetBetaBanner));
export const MaintenanceBanner = dynamic(() => import("@/components/layout/MaintenanceBanner").then((m) => m.MaintenanceBanner));
export const BetaGateBanner = dynamic(() => import("@/components/beta/BetaGateBanner").then((m) => m.BetaGateBanner));
export const WalletChrome = dynamic(() => import("@/components/layout/WalletChrome").then((m) => m.WalletChrome));
