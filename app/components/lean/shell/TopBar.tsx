"use client";
import { useEffect, useState, type FC } from "react";
import dynamic from "next/dynamic";
import Image from "next/image";
import { usePathname } from "next/navigation";
import { useMaintenance } from "@/components/layout/MaintenanceBanner";
import { useTheme } from "@/components/ui/ThemeToggle";
import { ConnectButton as HereButton } from "@/components/wallet/ConnectButton";
import { ConnectButton as LaterButton } from "@/components/wallet/ConnectButtonLazy";
import { getNetwork } from "@/lib/config";
import { Figure, Icon, IconButton, Menu, MenuItem, Sheet, menuItemCls, ring } from "../kit";
import { useLeanAccount } from "../app/LeanAppProvider";
import { AheadLink as Link } from "./Ahead";
import { buildLine } from "./Notices";
import { MAIN, MORE, OUTSIDE, isAt, open } from "./places";

/** the header's button comes with the frame: a file of its own is asked for only once the frame has run, behind the page's code. Privy's build keeps that way: its button brings the account window with it */
const ConnectButton = process.env.NEXT_PUBLIC_PRIVY_APP_ID ? LaterButton : HereButton;

/** what needs the owner (app/OwnerNotices.tsx): its own chunk, so the header does not wait for it */
const OwnerNotices = dynamic(() => import("../app/OwnerNotices"), { ssr: false });
/** percolator.trade is the site and not the app: no page of the app is offered there (middleware.ts refuses them too). Known only in the browser */
export function useSiteOnly(): boolean {
  const [site, setSite] = useState(false);
  useEffect(() => { const h = window.location.hostname.toLowerCase(); setSite(h === "percolator.trade" || h === "www.percolator.trade"); }, []);
  return site;
}

/** everything that is not one of the four main places */
const MoreItems: FC<{ path: string | null; close: () => void; site: boolean }> = ({ path, close, site }) => (
  <>
    {open(MORE).filter((p) => !site || p.href === "/developers").map((p) => <Link key={p.href} href={p.href} onClick={close} aria-current={isAt(path, [p.href]) ? "page" : undefined} className={menuItemCls}>{p.label}</Link>)}
    <div className="my-1 h-px bg-line" />
    {OUTSIDE.map((p) => <a key={p.href} href={p.href} target="_blank" rel="noopener noreferrer" onClick={close} className={menuItemCls}>{p.label}<Icon name="out" size={12} className="ml-auto" /></a>)}
  </>
);

/** that the money is not real, always in sight: a press says what that means. Below a desktop's width there is no room for both words: "Devnet" keeps its place unseen, so the chip is as wide as it always was, and "Test money" stands over it in two lines */
const NetworkChip: FC = () => {
  const line = buildLine(useMaintenance());
  const a = useLeanAccount();
  if (getNetwork() !== "devnet") return null;
  /* no test money in sight: no wallet, or one that holds none */
  const bare = !a.wallet || a.tokenBalance === 0n;
  return (
    <span className="flex items-center gap-1"><Menu label="About this network" align="left" width={280} testid="devnet-note" button={({ props }) => (
      <button data-k="chip" type="button" data-testid="devnet-chip" {...props} className={`flex h-8 shrink-0 cursor-pointer items-center gap-1.5 whitespace-nowrap rounded-panel border border-warn/35 px-2.5 text-warn transition-colors duration-[120ms] hover:border-warn/70 max-md:h-7 max-md:px-2 max-lg:relative max-md:before:absolute max-md:before:-inset-1.5 max-md:before:content-[''] ${ring}`}><b className="font-semibold max-lg:invisible">Devnet</b><span className="max-lg:absolute max-lg:left-1/2 max-lg:top-1/2 max-lg:w-min max-lg:-translate-x-1/2 max-lg:-translate-y-1/2 max-lg:whitespace-normal max-lg:text-center max-lg:text-label max-lg:font-semibold max-lg:leading-none max-lg:first-letter:uppercase">test money</span></button>
    )}>
      {(close) => <div className="p-2 text-soft">
        <p className="text-ink">{line ?? "This is Solana devnet: test money only. Prices are real, the money is not."}</p>
        <p className="mt-1.5">Not audited: you can lose all your test money.</p>
        <div className="mt-2 flex gap-4"><Link href="/faucet" onClick={close} className="py-1 text-act hover:underline">Get test money</Link><Link href="/earn/risk" onClick={close} className="py-1 text-act hover:underline">Risks</Link></div>
      </div>}
    </Menu>
    {/* on a phone the way to test money is in sight, not in a menu (under 359 px there is no room beside the menu button: it is behind the chip).
        On a wider screen it is in sight for who has none. The same short word: a longer one does not fit at 768 px, nor at 1024 beside the wallet's money */}
    <Link href="/faucet" data-testid="phone-faucet" className={`relative flex h-7 items-center rounded-panel px-1.5 text-label font-medium text-act before:absolute before:-inset-y-1.5 before:inset-x-0 before:content-[''] whitespace-nowrap ${bare ? "" : "md:hidden"} max-[359px]:hidden ${ring}`}>Faucet</Link></span>
  );
};

/** the money that is free to use, in the wallet */
const Free: FC = () => {
  const a = useLeanAccount();
  if (!a.wallet) return null;
  return <Link href="/portfolio" title="USDC in your wallet, free to use" className={`flex h-8 shrink-0 items-center gap-2 rounded-panel border border-line px-2.5 transition-colors duration-[120ms] hover:border-line-strong max-lg:hidden ${ring}`}><span className="text-soft">Wallet</span><Figure testid="shell-free" kind="money" v={a.tokenBalance} /></Link>;
};

export const TopBar: FC = () => {
  const path = usePathname(), site = useSiteOnly(), { theme, toggle } = useTheme(), [menu, setMenu] = useState(false);
  useEffect(() => setMenu(false), [path]);
  const other = theme === "dark" ? "light" : "dark";
  return (
    <header className="sticky top-0 z-50 flex h-12 shrink-0 items-center gap-1 border-b border-page bg-panel px-3 max-md:gap-2.5 max-md:px-3.5">
      <Link href="/" aria-label="Percolator, start page" className={`flex h-10 shrink-0 items-center gap-2 rounded-panel md:mr-3 ${ring}`}>
        <Image src="/images/logo-icon.png" unoptimized alt="" width={20} height={20} priority /><span className="font-display text-lead font-semibold max-lg:hidden">Percolator</span>
      </Link>
      <nav aria-label="Main navigation" className="flex items-center gap-1 max-md:hidden">
        {site ? null : open(MAIN).map((p) => { const on = isAt(path, p.on); return <Link key={p.href} href={p.href} aria-current={on ? "page" : undefined} className={`flex h-[30px] items-center rounded-panel px-[11px] font-medium transition-colors duration-[120ms] ${on ? "bg-raised text-ink" : "text-soft hover:text-ink"} ${ring}`}>{p.label}</Link>; })}
        <Menu label="More pages" width={250} button={({ open: on, props }) => <button data-k="nav" type="button" {...props} className={`flex h-[30px] cursor-pointer items-center gap-1 rounded-panel px-[11px] font-medium transition-colors duration-[120ms] ${on || isAt(path, MORE.map((p) => p.href)) ? "bg-raised text-ink" : "text-soft hover:text-ink"} ${ring}`}>More<Icon name="down" size={12} /></button>}>{(close) => <MoreItems path={path} close={close} site={site} />}</Menu>
      </nav>
      <div className="flex-1 max-md:order-2" />
      <div className="max-md:order-1"><NetworkChip /></div>
      <div className="flex items-center gap-1 max-md:order-3">
        <OwnerNotices />
        <Free />
        <IconButton icon={theme === "dark" ? "sun" : "moon"} label={`Switch to ${other} mode`} onClick={toggle} className="max-md:hidden" />
        <div className="flex [&_[data-k=wallet]]:h-8 max-md:[&_[data-k=wallet]]:h-9"><ConnectButton /></div>
        <IconButton icon="menu" label="Open menu" aria-haspopup="dialog" aria-expanded={menu} onClick={() => setMenu(true)} className="md:hidden" />
      </div>
      <Sheet open={menu} onClose={() => setMenu(false)} title="More" testid="more-sheet">
        <MenuItem onClick={toggle}><Icon name={theme === "dark" ? "sun" : "moon"} size={14} />{other === "light" ? "Light" : "Dark"} colours</MenuItem>
        <MoreItems path={path} close={() => setMenu(false)} site={site} />
      </Sheet>
    </header>
  );
};
