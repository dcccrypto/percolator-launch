"use client";
/**
 * On every page: what the connected wallet pressed on the page before and what had not ended when that page went away (lib/engine/press-left.ts), said once. Draws nothing itself.
 * Another wallet hears nothing of it: neither its title nor its amount, and the Portfolio that the line points to would not show it.
 */
import { useEffect, type FC } from "react";
import { useWalletCompat } from "@/hooks/useWalletCompat";
import { takeLeft } from "@/lib/engine/press-left";
import { dismissToast, say } from "../../kit/toast";

export const LEFT_TEXT = "You left the page before this was over, so how it ended is not known here. Look at your Portfolio before you press again.";
const said = new Map<string, string>(), place = (of: string) => of.split("/").slice(0, 2).join("/"), take = (at: string) => { const id = said.get(at); if (id) { said.delete(at); dismissToast(id); } };
/** somebody knows better by now how the press on this wallet and market ended: what was said goes, and what was not said yet is not said any more */
export const knownNow = (of: string): void => { takeLeft(place(of)); take(place(of)); };
export const LeftPress: FC = () => {
  const me = useWalletCompat().publicKey?.toBase58() ?? null;
  useEffect(() => {
    if (!me) return;
    for (const at of [...said.keys()]) if (!at.startsWith(`${me}/`)) take(at);
    const tell = () => { for (const x of takeLeft(me)) said.set(place(x.of), say(x.title, "failed", LEFT_TEXT)); };
    tell();
    // Back can bring an earlier page back as it was (the browser's own cache): nothing is mounted again there, only this event tells
    const back = (e: PageTransitionEvent) => { if (e.persisted) tell(); };
    window.addEventListener("pageshow", back); return () => window.removeEventListener("pageshow", back);
  }, [me]);
  return null;
};
