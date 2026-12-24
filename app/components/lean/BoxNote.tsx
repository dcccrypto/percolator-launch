"use client";
import type { FC } from "react";
import { UNCLEAR_TEXT, type TypedAmount } from "@/hooks/lean/useTypedAmount";

export const NO_ANSWER_TEXT = "Your wallet has not answered yet. If its window is gone, reload this page.";
/**
 * Why an amount box is locked, when nothing else on the page says so: its last answer was unclear, or the page was left and opened again while the wallet was still asked
 * (`busy` = the page itself shows that an action is running).
 */
export const BoxNote: FC<{ boxes: TypedAmount[]; busy: boolean; testid: string }> = ({ boxes, busy, testid }) => {
  const text = boxes.some((b) => b.waiting) ? UNCLEAR_TEXT : !busy && boxes.some((b) => b.locked) ? NO_ANSWER_TEXT : null;
  return text && <p data-testid={testid} role="status" className="mt-2 text-[12px] text-[var(--warning)]">{text}</p>;
};
