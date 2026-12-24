"use client";

import { createContext, useContext, useCallback, useState, type ReactNode } from "react";
import { createElement } from "react";

export interface ToastItem {
  id: string;
  message: string;
  type: "success" | "error" | "info" | "warning";
  /** ux-1209: a key another toast can replace (e.g. the close sweep's "Approve once more…" prompt). */
  key?: string;
}

/** ux-1209: `key` names this toast; `replaces` removes the toast with that key (the step it answers). */
export interface ToastOptions {
  key?: string;
  replaces?: string;
}

interface ToastContextValue {
  toasts: ToastItem[];
  toast: (message: string, type?: ToastItem["type"], opts?: ToastOptions) => void;
  dismiss: (id: string) => void;
}

const ToastContext = createContext<ToastContextValue | null>(null);

let counter = 0;

export function ToastProvider({ children }: { children: ReactNode }) {
  const [toasts, setToasts] = useState<ToastItem[]>([]);

  const dismiss = useCallback((id: string) => {
    setToasts((prev) => prev.filter((t) => t.id !== id));
  }, []);

  // ux-1209 F8: stacked toasts covered the order ticket right after a close. At most 3 now, but an error is never
  // pushed out by newer toasts (council ux1209-4038 r1 #3): only non-error toasts are dropped, oldest first.
  const MAX_TOASTS = 3;

  const toast = useCallback((message: string, type: ToastItem["type"] = "info", opts?: ToastOptions) => {
    const id = `toast-${++counter}-${Date.now()}`;
    setToasts((prev) => {
      // ux-1209 F8: a toast replaces only the one it names (never a blanket "success retires info"). Applied BEFORE the
      // dedupe, so a result identical to one already showing still retires its prompt (council r2 G).
      const kept = opts?.replaces ? prev.filter((t) => t.key !== opts.replaces) : prev;
      // Deduplicate: skip if same message+type already visible
      if (kept.some((t) => t.message === message && t.type === type)) return kept.length === prev.length ? prev : kept;
      const updated: ToastItem[] = [...kept, { id, message, type, ...(opts?.key ? { key: opts.key } : {}) }];
      // Over the cap: drop the oldest SUCCESS first (a confirmation already read), then the oldest info / warning (a
      // partial-close "the rest of your position is still open" outlives confirmations; council r2 G). Errors never.
      const dropOrder: ToastItem["type"][] = ["success", "info", "warning"];
      while (updated.length > MAX_TOASTS) {
        let i = -1;
        for (const ty of dropOrder) { i = updated.findIndex((t, k) => t.type === ty && k !== updated.length - 1); if (i >= 0) break; }
        if (i < 0) break; // only errors (and the new toast) left: keep them all
        updated.splice(i, 1);
      }
      return updated;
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
