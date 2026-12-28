"use client";
import { useSyncExternalStore, type FC } from "react";
import { Link } from "@/components/lean/kit/link";
import { usePathname } from "next/navigation";
import { getNetwork } from "@/lib/config";
import { rpcHealth } from "@/lib/rpc-health";
import { Icon, StatusWord, ring, ringIn } from "../kit";
import { statusWords, useShellStatus } from "./status";
import { OUTSIDE, PHONE, isAt, open } from "./places";
import { useSiteOnly } from "./TopBar";
import { Radio } from "./Radio";

const onLine = (f: () => void) => { window.addEventListener("online", f); window.addEventListener("offline", f); return () => { window.removeEventListener("online", f); window.removeEventListener("offline", f); }; };
/** the sentence that is never hidden: on a wide screen here, on a phone at the end of each page and behind the chip "Devnet" */
export const RISK_TEXT = (): string => `${getNetwork() === "mainnet" ? "Beta, not audited." : "Test network, not audited."} You can lose everything you put in.`;
const link = `rounded-[2px] hover:text-ink ${ring}`;

/** one line at the foot of the window, from a tablet up */
export const StatusLine: FC = () => {
  const s = useShellStatus(), failing = useSyncExternalStore(rpcHealth.subscribe, rpcHealth.getSnapshot, rpcHealth.getServerSnapshot), online = useSyncExternalStore(onLine, () => navigator.onLine !== false, () => true), w = online ? statusWords(s, failing) : { text: "No internet connection", tone: "warn" as const };
  return (
    <footer data-testid="status-line" className="sticky bottom-0 z-40 flex h-[26px] shrink-0 items-center gap-[18px] whitespace-nowrap border-t border-line bg-page px-4 text-label text-soft max-md:hidden">
      <StatusWord testid="shell-status" tone={w.tone}><span className="text-soft">{w.text}</span></StatusWord>
      <span className="flex-1" />
      <Radio />
      <span data-testid="shell-risk" className="truncate">{RISK_TEXT()}</span>
      <Link href="/earn/risk" className={link}>Risks</Link><Link href="/developers" className={link}>Developers</Link>
      {OUTSIDE.slice(0, 2).map((p) => <a key={p.href} href={p.href} target="_blank" rel="noopener noreferrer" className={link}>{p.label}</a>)}
    </footer>
  );
};

/** the four places, under the thumb */
export const PhoneBar: FC = () => {
  const path = usePathname();
  if (useSiteOnly()) return null;
  return (
    <nav aria-label="Bottom tab bar" className="sticky bottom-0 z-40 shrink-0 border-t border-line bg-page pb-[env(safe-area-inset-bottom)] md:hidden">
      <div className="grid h-14 auto-cols-fr grid-flow-col">
        {open(PHONE).map((p) => { const on = isAt(path, p.on); return <Link key={p.href} href={p.href} aria-current={on ? "page" : undefined} className={`flex flex-col items-center justify-center gap-0.5 text-label ${on ? "font-semibold text-ink shadow-[inset_0_2px_var(--text)]" : "text-soft active:text-ink"} ${ringIn}`}><Icon name={p.icon} size={18} />{p.label}</Link>; })}
      </div>
    </nav>
  );
};
