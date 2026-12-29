"use client";
/** On every page, once after it was loaded: what was pressed on the page before and had not ended when that page went away (lib/engine/press-left.ts). Draws nothing itself. */
import { useEffect, type FC } from "react";
import { takeLeft } from "@/lib/engine/press-left";
import { dismissToast, say } from "../../kit/toast";

export const LEFT_TEXT = "You left the page before this was over, so how it ended is not known here. Look at your Portfolio before you press again.";
const said = new Map<string, string>(), place = (of: string) => of.split("/").slice(0, 2).join("/");
/** somebody knows better by now how the press on this wallet and market ended */
export const knownNow = (of: string): void => { const id = said.get(place(of)); if (id) { said.delete(place(of)); dismissToast(id); } };
export const LeftPress: FC = () => {
  useEffect(() => { for (const x of takeLeft()) said.set(place(x.of), say(x.title, "failed", LEFT_TEXT)); }, []);
  return null;
};
