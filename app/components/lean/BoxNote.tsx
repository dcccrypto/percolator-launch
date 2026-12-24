"use client";
import type { FC } from "react";
import { UNCLEAR_TEXT, type TypedAmount } from "@/hooks/lean/useTypedAmount";

/** a reload forgets the lock, so it is only for a request that can no longer land: whatever was signed lands or runs out within two minutes, and that shows */
export const STILL_OUT_TEXT = "Your last request is not finished. If your wallet asks, answer there. If nothing happens for two minutes, reload this page and type the amount again.";
/**
 * Why an amount box is locked, when nothing else on the page says so: its last answer was unclear, or the page was left and opened again while a press was still out
 * (`busy` = the page itself shows that an action is running).
 */
export const BoxNote: FC<{ boxes: TypedAmount[]; busy: boolean; testid: string }> = ({ boxes, busy, testid }) => {
  const text = boxes.some((b) => b.waiting) ? UNCLEAR_TEXT : !busy && boxes.some((b) => b.locked) ? STILL_OUT_TEXT : null;
  return text && <p data-testid={testid} role="status" className="mt-2 text-[12px] text-[var(--warning)]">{text}</p>;
};
