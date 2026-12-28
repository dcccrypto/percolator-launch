"use client";
/** A market as people know it: its picture and its name. Never an address in place of a name. */
import { useEffect, useState, type FC, type ReactNode } from "react";
import { Link } from "@/components/lean/kit/link";
import type { MarketItem } from "@/lib/engine/addons/views/read";
import { MarketImg, MarketName, TokenImg, marketFacts } from "../app/TokenImg";
import { explorerAddr, shortKey } from "../app/words";
import { ring } from "./base";

export { MarketImg, MarketName, TokenImg, marketFacts };
const TEXT = { s: "text-body", m: "text-lead", l: "text-market" } as const;
/** picture and name, and what is said beside it. `href` makes the name the link to its page */
export const MarketLabel: FC<{ it: Partial<Pick<MarketItem, "mint" | "official" | "asset" | "label">> | null | undefined; name: string; href?: string; size?: number; /** s in a table, m in a list, l over a chart */ text?: keyof typeof TEXT; /** beside the name */ side?: ReactNode; /** under it */ sub?: ReactNode; testid?: string }> = ({ it, name, href, size = 24, text = "m", side, sub, testid }) => {
  const cls = `truncate font-semibold text-ink ${TEXT[text]}`;
  return (
    <div className={`flex min-w-0 items-center ${size > 28 ? "gap-3" : "gap-2"}`}>
      <MarketImg it={it ?? { label: name }} size={size} />
      <div className="min-w-0">
        <div className="flex min-w-0 items-center gap-2">
          {href ? <Link href={href} data-testid={testid} title={name} className={`-my-2.5 rounded-[3px] py-2.5 transition-colors duration-[120ms] hover:text-act ${cls} ${ring}`}><MarketName name={name} /></Link> : <span data-testid={testid} title={name} className={cls}><MarketName name={name} /></span>}
          {side}
        </div>
        {sub ? <div className="truncate text-label text-soft">{sub}</div> : null}
      </div>
    </div>
  );
};

/** an address for the few who need it: one press copies it, the arrow opens the explorer. Never in place of a name */
export const AddressLine: FC<{ address: string; label?: string; /** without its letters: under a name, where the word is enough */ bare?: boolean; testid?: string }> = ({ address, label = "Market address", bare, testid }) => {
  const [done, setDone] = useState(false);
  useEffect(() => { if (!done) return; const t = setTimeout(() => setDone(false), 1_500); return () => clearTimeout(t); }, [done]);
  return (
    <span className="inline-flex items-center gap-1 whitespace-nowrap text-[12px] text-soft">
      <button data-k="copy" type="button" data-testid={testid} title={address} aria-label={`Copy ${label.toLowerCase()} ${address}`} onClick={() => { void navigator.clipboard?.writeText(address).then(() => setDone(true), () => {}); }}
        className={`relative cursor-pointer rounded-[3px] transition-colors duration-[120ms] before:absolute before:-inset-x-1 before:-inset-y-3 before:content-[''] hover:text-ink ${ring}`}>{label}{bare ? (done ? " copied" : " ⧉") : <> <span className="fig">{done ? "copied" : shortKey(address)}</span></>}</button>
      <a href={explorerAddr(address)} target="_blank" rel="noreferrer" aria-label={`Open ${label.toLowerCase()} in the explorer`} className={`relative rounded-[3px] px-1 before:absolute before:-inset-y-3 before:-left-1 before:-right-3 before:content-[''] hover:text-act ${ring}`}>↗</a>
    </span>
  );
};
