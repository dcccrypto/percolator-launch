"use client";
/**
 * The one link of the Lean app. next/link reads ahead whatever is in sight: with the header's seven places that was 290 KB of other pages' code, fetched while the trade page's chart waited for
 * its own. This one reads ahead when somebody is about to go there: a mouse that rests on it, the keyboard on it, a finger or button going down.
 */
import { forwardRef, useEffect, useRef, useState, type ComponentProps } from "react";
import NextLink from "next/link";

/** a mouse that only passes over it asks for nothing (as hooks/lean/useMarketIntent) */
export const REST_MS = 80;
export const Link = forwardRef<HTMLAnchorElement, ComponentProps<typeof NextLink>>(function Link({ prefetch, onMouseEnter, onMouseLeave, onFocus, onTouchStart, onPointerDown, ...rest }, ref) {
  const [soon, setSoon] = useState(false), rest_ = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(rest_.current), []);
  return (
    <NextLink {...rest} ref={ref} prefetch={prefetch ?? (soon ? null : false)}
      onMouseEnter={(e) => { clearTimeout(rest_.current); rest_.current = setTimeout(() => setSoon(true), REST_MS); onMouseEnter?.(e); }}
      onMouseLeave={(e) => { clearTimeout(rest_.current); onMouseLeave?.(e); }}
      onFocus={(e) => { setSoon(true); onFocus?.(e); }} onTouchStart={(e) => { setSoon(true); onTouchStart?.(e); }} onPointerDown={(e) => { setSoon(true); onPointerDown?.(e); }} />
  );
});
