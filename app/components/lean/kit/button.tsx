"use client";
/**
 * The one button. `kind` says what it does: act (purple) the step of this page that is neither long nor short, long and short an order, plain everything else, quiet a word that can be pressed,
 * danger what gives something up. One act, long or short in view at a time.
 * Only a button as wide as its place (`full`) may cut its words, a token's name can have any length; any other never gets narrower than they are.
 * It never changes its size: while it works its label keeps the place, and what stops it is said in it (`why`), not beside it.
 */
import { forwardRef, type ButtonHTMLAttributes, type FC, type ReactNode } from "react";
import { Link } from "@/components/lean/kit/link";
import { Icon, Spinner, reach, ring, type IconName } from "./base";

export type ButtonKind = "act" | "long" | "short" | "plain" | "quiet" | "danger";
export type ButtonSize = "s" | "m" | "l";
const KIND: Record<ButtonKind, string> = {
  act: "bg-act text-on-act hover:bg-act-hover", long: "bg-long text-on-long hover:bg-long-hover", short: "bg-short text-on-short hover:bg-short-hover",
  plain: "border border-line text-ink hover:border-mark", quiet: "text-soft hover:text-ink hover:bg-raised", danger: "border border-short/40 text-short hover:bg-short/10",
};
const OFF = "disabled:cursor-not-allowed disabled:border-transparent disabled:bg-raised disabled:text-soft";
/** s 28 px for a row of a table (its press area is 40), m 36 (40 on a phone), l 50 for the one that decides */
const SIZE: Record<ButtonSize, string> = {
  s: "h-7 px-2.5 text-[12px] font-medium relative before:absolute before:-inset-y-1.5 before:inset-x-0 before:content-['']", m: "h-9 px-3.5 text-body font-medium max-md:h-10", l: "h-[50px] px-4 text-[16px] leading-5 font-semibold",
};
export const buttonCls = (kind: ButtonKind = "plain", size: ButtonSize = "m", full?: boolean): string =>
  `inline-flex shrink-0 cursor-pointer select-none items-center font-sans tracking-normal justify-center gap-1.5 whitespace-nowrap rounded-btn transition-[background-color,border-color,color,opacity] duration-[120ms] active:opacity-85 ${KIND[kind]} ${SIZE[size]} ${full ? "w-full min-w-0" : ""} ${ring}`;

export interface ButtonProps extends Omit<ButtonHTMLAttributes<HTMLButtonElement>, "children"> {
  kind?: ButtonKind; size?: ButtonSize; full?: boolean; icon?: IconName; children: ReactNode;
  /** it works: it cannot be pressed, and keeps its size */ busy?: boolean; /** what it is doing, short: "Approve in wallet" */ busyText?: string; /** the same for a screen reader only, where the button is too narrow for it: "Withdrawing" */ busyLabel?: string;
  /** why it cannot be pressed, in the button instead of its label: "Enter an amount". Given = off */ why?: string | null;
}
export const Button = forwardRef<HTMLButtonElement, ButtonProps>(({ kind, size, full, icon, busy = false, busyText, busyLabel = "Working", why, disabled, children, className = "", type = "button", ...rest }, ref) => (
  <button data-k="button" {...rest} ref={ref} type={type} disabled={disabled || busy || !!why} aria-busy={busy || undefined} className={`${buttonCls(kind, size, full)} ${busy ? "relative cursor-progress" : OFF} ${className}`}>
    <span className="grid min-w-0 place-items-center [&>*]:col-start-1 [&>*]:row-start-1">
      <span className={`inline-flex min-w-0 max-w-full items-center gap-1.5 ${busy ? "invisible" : ""}`}>{icon ? <Icon name={icon} size={size === "s" ? 14 : 16} /> : null}<span className={full ? "truncate" : undefined}>{why || children}</span></span>
      {busy ? <span className="flex min-w-0 max-w-full items-center justify-center gap-2">{busyText ? <span className="truncate">{busyText}</span> : <><Spinner /><span className="sr-only">{busyLabel}</span></>}</span> : null}
    </span>
    {/* work is on its way: ticks run along its lower edge, on the ruler's own measure */}
    {busy && busyText ? <span aria-hidden="true" className="k-ticks pointer-events-none absolute inset-x-0 bottom-0 rounded-b-btn opacity-70" /> : null}
  </button>
));
Button.displayName = "Button";

/** the same button where the press goes to another page. Another site opens in a new tab, unless the way leads back (`here`) */
export const ButtonLink: FC<{ href: string; kind?: ButtonKind; size?: ButtonSize; full?: boolean; icon?: IconName; className?: string; here?: boolean; children: ReactNode; "data-testid"?: string; onClick?: () => void }> = ({ href, kind, size, full, icon, here, className = "", children, ...rest }) => {
  const cls = `${buttonCls(kind, size, full)} ${className}`, inside = <>{icon ? <Icon name={icon} size={size === "s" ? 14 : 16} /> : null}<span className="truncate">{children}</span></>;
  return /^https?:/.test(href) ? <a data-k="button" href={href} {...(here ? {} : { target: "_blank", rel: "noopener noreferrer" })} className={cls} {...rest}>{inside}</a> : <Link data-k="button" href={href} className={cls} {...rest}>{inside}</Link>;
};

/** a button that is only a picture: `label` is what it does, for a screen reader and as its title */
export const IconButton = forwardRef<HTMLButtonElement, Omit<ButtonHTMLAttributes<HTMLButtonElement>, "children" | "aria-label"> & { icon: IconName; label: string; /** chosen: a star that is set, a menu that is open */ on?: boolean; size?: "s" | "m" }>(({ icon, label, on, size = "m", className = "", ...rest }, ref) => (
  <button data-k="icon" title={label} {...rest} ref={ref} type="button" aria-label={label} className={`${reach} inline-flex shrink-0 cursor-pointer items-center justify-center rounded-btn transition-colors duration-[120ms] hover:bg-raised hover:text-ink disabled:cursor-not-allowed disabled:opacity-50 ${on ? "text-act" : "text-soft"} ${size === "s" ? "size-7" : "size-8"} ${ring} ${className}`}><Icon name={icon} size={size === "s" ? 14 : 16} filled={on && icon === "star"} /></button>
));
IconButton.displayName = "IconButton";

/** a word in a line of words that does something here (a link goes somewhere): it has the size and colour of its line, and a press area as high as a finger */
export const WordButton: FC<Omit<ButtonHTMLAttributes<HTMLButtonElement>, "type">> = ({ className = "", children, ...rest }) => (
  <button data-k="word" {...rest} type="button" className={`relative cursor-pointer rounded-[2px] before:absolute before:-inset-x-2 before:-inset-y-3 before:content-[''] hover:text-ink ${ring} ${className}`}>{children}</button>
);

/** the button of the older pages, by its older words. New pages: Button with `busy` */
export const BusyButton: FC<Omit<ButtonProps, "kind" | "size" | "full"> & { variant?: "primary" | "secondary" | "destructive" | "glow"; size?: "sm" | "md" | "lg"; fullWidth?: boolean }> = ({ variant = "secondary", size = "md", fullWidth, ...rest }) => (
  <Button {...rest} kind={variant === "primary" ? "act" : variant === "destructive" ? "danger" : "plain"} size={size === "sm" ? "s" : size === "lg" ? "l" : "m"} full={fullWidth} />
);
