"use client";

import { useState } from "react";
import { OpenOrdersPanel } from "@/components/lean/addons/resting/OpenOrdersPanel";
import { TpSlDialog } from "@/components/lean/addons/resting/TpSlDialog";
import { LimitSection, ModeSwitch, useAttach } from "@/components/lean/addons/resting/TicketResting";
import { STATES, fixtureView } from "./fixtures";

const usd = (n: number) => BigInt(Math.round(n * 1e6));
function Ticket({ rest }: { rest: ReturnType<typeof fixtureView> }) {
  const [mode, setMode] = useState<"market" | "limit">("limit"), a = useAttach(rest, true);
  return (
    <section data-testid="preview-ticket" className="w-full max-w-[340px] border border-[var(--border)] bg-[var(--panel-bg)] p-3.5">
      <ModeSwitch mode={mode} setMode={setMode} />
      <div className="mb-3 flex gap-1"><span className="flex-1 border border-[var(--long)] py-2.5 text-center text-[12px] font-bold uppercase text-[var(--long)]">Long</span><span className="flex-1 border border-[var(--border)] py-2.5 text-center text-[12px] font-bold uppercase text-[var(--text-secondary)]">Short</span></div>
      {mode === "limit" ? <LimitSection rest={rest} buys asset="NEET" /> : <><p className="text-[12px] text-[var(--text-secondary)]">Market order form (the real one is SeatTicket).</p>{a.fold}</>}
    </section>
  );
}

export function RestingPreview({ state, part, stop, take }: { state: string; part: string; stop?: string; take?: string }) {
  const [said, setSaid] = useState(""), rest = fixtureView(state, setSaid);
  const show = (p: string) => part === "all" || part === p;
  return (
    <main className="mx-auto max-w-[1100px] space-y-4 bg-[var(--bg)] p-2 sm:p-4" data-testid="dev-preview-resting" data-state={state}>
      <p className="text-[11px] uppercase tracking-[0.1em] text-[var(--text-secondary)]">state: {STATES[state]?.why ?? state}{said ? ` · last answer: ${said}` : ""}</p>
      {show("panel") && <section className="border border-[var(--border)] bg-[var(--panel-bg)]"><div className="border-b border-[var(--border)] px-4 py-2.5 text-[11px] font-medium">Orders ({rest.count})</div><div className="pt-3"><OpenOrdersPanel rest={rest} asset="NEET" connected /></div></section>}
      {show("ticket") && <Ticket rest={rest} />}
      {part === "dialog" && <TpSlDialog rest={rest} asset="NEET" position={{ holding: "long", size: usd(10), entry: usd(30) }} onClose={() => {}} initial={{ ...(stop ? { stop } : {}), ...(take ? { take } : {}) }} />}
    </main>
  );
}
