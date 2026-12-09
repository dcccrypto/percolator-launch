"use client";

import { createContext, useContext, useCallback, useState, type ReactNode } from "react";
import { createElement } from "react";

export interface ToastItem {
  id: string;
  message: string;
  type: "success" | "error" | "info" | "warning";
}

interface ToastContextValue {
  toasts: ToastItem[];
  toast: (message: string, type?: ToastItem["type"]) => void;
  dismiss: (id: string) => void;
}

const ToastContext = createContext<ToastContextValue | null>(null);

let counter = 0;

export function ToastProvider({ children }: { children: ReactNode }) {
  const [toasts, setToasts] = useState<ToastItem[]>([]);

  const dismiss = useCallback((id: string) => {
    setToasts((prev) => prev.filter((t) => t.id !== id));
  }, []);

  // ux-1209 F8: three stacked toasts covered the order ticket right after a close. At most 3 now.
  const MAX_TOASTS = 3;

  const toast = useCallback((message: string, type: ToastItem["type"] = "info") => {
    const id = `toast-${++counter}-${Date.now()}`;
    setToasts((prev) => {
      // Deduplicate: skip if same message+type already visible
      if (prev.some((t) => t.message === message && t.type === type)) return prev;
      // ux-1209 F8: a success retires the pending "next step" info notices it answers
      // ("Approve once more to move … back" is done once "… is back in your wallet" arrives).
      const kept = type === "success" ? prev.filter((t) => t.type !== "info") : prev;
      // Cap at MAX_TOASTS — remove oldest first
      const updated = [...kept, { id, message, type }];
      return updated.length > MAX_TOASTS ? updated.slice(-MAX_TOASTS) : updated;
    });
    // UX WP-10 (UI-1): timing is per type in the toast itself (components/ui/Toast.tsx
    // TOAST_DURATION_MS): an error stays until it is dismissed.
  }, []);

  return createElement(
    ToastContext.Provider,
    { value: { toasts, toast, dismiss } },
    children,
  );
}

export function useToast() {
  const ctx = useContext(ToastContext);
  if (!ctx) throw new Error("useToast must be used within ToastProvider");
  return { toast: ctx.toast, toasts: ctx.toasts };
}

export function useToastContext() {
  const ctx = useContext(ToastContext);
  if (!ctx) throw new Error("useToastContext must be used within ToastProvider");
  return ctx;
}

/** The toast function, or a no-op outside a ToastProvider (hooks used in tests / isolated trees). */
export function useOptionalToast(): ToastContextValue["toast"] {
  const ctx = useContext(ToastContext);
  return ctx?.toast ?? noopToast;
}
const noopToast: ToastContextValue["toast"] = () => {};
