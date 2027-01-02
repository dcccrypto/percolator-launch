"use client";
/** What the wallet button and other shared parts say through the old toast is said by the kit's one: there is one kind of message in the app, in one place. */
import { useEffect, type FC } from "react";
import { useToastContext } from "@/hooks/useToast";
import { say } from "../kit/toast";

export const OneToast: FC = () => {
  const { toasts, dismiss } = useToastContext();
  useEffect(() => { for (const t of toasts) { say(t.message, t.type === "error" || t.type === "warning" ? "failed" : "done"); dismiss(t.id); } }, [toasts, dismiss]);
  return null;
};
