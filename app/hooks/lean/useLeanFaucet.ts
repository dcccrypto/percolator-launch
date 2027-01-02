"use client";

/** Devnet "Get test USDC": asks GET /api/lean/faucet whether the server faucet is on; claim() POSTs the wallet and the quote mint. */
import { useCallback, useEffect, useRef, useState } from "react";
import { isDevnetCluster, leanCluster } from "@/lib/engine/cluster";
import { countStep } from "@/lib/obs/steps";

/** the faucet is a devnet feature: a build for any other cluster never asks the server, whatever the server says */
const devnetBuild = (): boolean => { try { return isDevnetCluster(leanCluster()); } catch { return false; } };

export function faucetOkMessage(j: { solLamports?: string; solNote?: string }): string {
  let sol = 0n; try { sol = BigInt(j.solLamports ?? "0"); } catch { /* ignore */ }
  if (sol > 0n) return `Test USDC sent, plus ${(Number(sol) / 1e9).toFixed(2)} SOL for fees.`;
  return j.solNote ? `Test USDC sent. ${j.solNote}` : "Test USDC sent.";
}
const defaultFetch: typeof fetch = (...a) => fetch(...a);
/** "is the faucet on" is asked by every panel with a button for it: those that ask at the same moment share one request */
const asked = new WeakMap<typeof fetch, Promise<{ enabled?: boolean }>>();
function faucetState(fetcher: typeof fetch): Promise<{ enabled?: boolean }> {
  let p = asked.get(fetcher);
  if (!p) {
    p = fetcher("/api/lean/faucet").then((r) => { if (r.ok === false) throw new Error("no answer"); return r.json() as Promise<{ enabled?: boolean }>; });
    asked.set(fetcher, p);
    const drop = () => { asked.delete(fetcher); };
    void p.then(drop, drop);
  }
  return p;
}
export function useLeanFaucet(wallet: string | null, mint: string | null, fetcher: typeof fetch = defaultFetch) {
  const [enabled, setEnabled] = useState(false);
  /** the server has said yes or no: until then nobody is told that the faucet is off */
  const [checked, setChecked] = useState(!devnetBuild());
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  // until the button is there: no answer is asked for again (later each time), and a wallet that connects asks once more. A "no" is an answer and is not asked on a timer
  const on = useRef(false);
  useEffect(() => {
    let live = true, again: ReturnType<typeof setTimeout> | undefined;
    if (!devnetBuild()) { on.current = false; setEnabled(false); return; }
    if (on.current) return;
    const ask = (wait: number) => {
      faucetState(fetcher)
        .then((j) => { if (live) { on.current = j.enabled === true; setEnabled(on.current); setChecked(true); } })
        .catch(() => { if (live) again = setTimeout(() => ask(Math.min(wait * 2, 30_000)), wait); });
    };
    ask(2_000);
    return () => { live = false; clearTimeout(again); };
  }, [fetcher, wallet]);
  // what was given to one wallet is not said to the next
  const who = useRef(wallet), asking = useRef(new Set<string>()); who.current = wallet;
  useEffect(() => { setMsg(null); setBusy(!!wallet && asking.current.has(wallet)); }, [wallet]);
  const claim = useCallback(async () => {
    if (!wallet || !mint || asking.current.has(wallet) || !devnetBuild()) return;
    asking.current.add(wallet); setBusy(true); setMsg(null);
    countStep("faucet_pressed");
    const say = (text: string) => { if (who.current === wallet) setMsg(text); };
    try {
      const r = await fetcher("/api/lean/faucet", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ wallet, mint }) });
      const j = (await r.json()) as { error?: string; solLamports?: string; solNote?: string };
      if (r.ok) countStep("faucet_given");
      say(r.ok ? faucetOkMessage(j) : j.error ?? "The faucet refused.");
    } catch { say("The faucet could not be reached."); } finally { asking.current.delete(wallet); if (who.current === wallet) setBusy(false); }
  }, [wallet, mint, fetcher]);
  return { enabled, checked, busy, msg, claim };
}
