/** Every press that moves money speaks in one toast (kit/toast.tsx): what it is, approve, done; or why not, and whether money moved. */
import { orderToast } from "@/components/lean/kit/toast";
import { outcomeOf } from "@/hooks/lean/useTypedAmount";
import { friendlyRpcError } from "@/lib/engine/friendly-error";

export interface MoneyToast {
  /** what is happening meanwhile */ step: (text: string) => void;
  done: (text: string, tx?: string | null) => void;
  /** a refusal or an error; `moved`: null = it may still go through */ fail: (text: string, moved: boolean | null) => void;
  /** the same from what was thrown */ error: (e: unknown) => string;
}
export function moneyToast(title: string): MoneyToast {
  const t = orderToast(title);
  return {
    step: (text) => t.sign(text),
    done: (text, tx) => t.done(text, { tx }),
    fail: (text, moved) => t.fail(text, { moved }),
    error: (e) => { const text = friendlyRpcError(e); t.fail(text, { moved: outcomeOf(e) === "unknown" ? null : false }); return text; },
  };
}
