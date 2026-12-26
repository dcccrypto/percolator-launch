"use client";

/** /try: how to try the devnet app in five minutes: wallet on devnet, test funds, a first trade, what is limited today, and a way to tell us what broke. */
import { useState } from "react";
import { BusyButton } from "../kit";
import { ButtonLink } from "@/components/ui/Button";
import { Notice, PageShell, Panel } from "../ui";

type Kind = "bug" | "idea" | "other";

/** the page the visitor came from, when it is on this site (where the problem was), else this page */
function cameFrom(): string {
  try { const r = new URL(document.referrer); return r.host === window.location.host ? r.pathname.slice(0, 120) : "/try"; } catch { return "/try"; }
}

export function FeedbackBox() {
  const [kind, setKind] = useState<Kind>("bug");
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<{ ok: boolean; text: string } | null>(null);
  async function send() {
    setBusy(true); setNote(null);
    try {
      const r = await fetch("/api/lean/feedback", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ message, kind, page: cameFrom() }) });
      const j = (await r.json().catch(() => ({}))) as { error?: string };
      if (r.ok) { setNote({ ok: true, text: "Thanks, we read every one." }); setMessage(""); } else setNote({ ok: false, text: j.error ?? "Could not send it. Please try again." });
    } catch { setNote({ ok: false, text: "Could not send it. Please try again." }); } finally { setBusy(false); }
  }
  return (
    <div data-testid="lean-feedback" className="space-y-3">
      <div className="flex gap-2 text-[12px]">
        {(["bug", "idea", "other"] as Kind[]).map((k) => (
          <button key={k} type="button" data-testid={`lean-feedback-kind-${k}`} onClick={() => setKind(k)} aria-pressed={kind === k}
            className={`rounded-sm border px-3 py-1 ${kind === k ? "border-[var(--accent)] text-[var(--text)]" : "border-[var(--border)] text-[var(--text-secondary)]"}`}>{k === "bug" ? "Something broke" : k === "idea" ? "An idea" : "Other"}</button>
        ))}
      </div>
      <textarea data-testid="lean-feedback-text" aria-label="Your message" value={message} onChange={(e) => setMessage(e.target.value.slice(0, 1500))} rows={4} maxLength={1500}
        placeholder="What did you do, and what happened?"
        className="w-full rounded-sm border border-[var(--border)] bg-transparent p-3 text-[13px] text-[var(--text)] placeholder:text-[var(--text-dim)]" />
      <div className="flex items-center gap-3">
        <BusyButton variant="glow" size="md" data-testid="lean-feedback-send" busy={busy} disabled={busy || message.trim().length < 8} onClick={() => void send()}>Send</BusyButton>
        {note && <span data-testid="lean-feedback-note" role="status" className={`text-[13px] ${note.ok ? "text-[var(--long)]" : "text-[var(--short)]"}`}>{note.text}</span>}
      </div>
    </div>
  );
}

export default function LeanTry() {
  return (
    <PageShell testid="lean-try-page" eyebrow="DEVNET" title="Try it in five minutes" subtitle="Perpetuals on Solana devnet, with test money.">
      <Panel title="1. Put your wallet on devnet" testid="lean-try-wallet">
        <ul className="space-y-2 text-[13px] text-[var(--text-secondary)]">
          <li><b className="text-[var(--text)]">Phantom:</b> Settings, Developer Settings, Testnet Mode, Solana Devnet.</li>
          <li><b className="text-[var(--text)]">Solflare:</b> Settings, Network, Devnet.</li>
          <li><b className="text-[var(--text)]">Backpack:</b> Settings, Preferences, Solana, RPC Connection, Devnet.</li>
        </ul>
      </Panel>
      <Panel title="2. Get test funds" testid="lean-try-funds" right={<ButtonLink href="/faucet" size="sm" variant="glow">Open faucet</ButtonLink>}>
        <p className="text-[13px] text-[var(--text-secondary)]">Connect your wallet and claim test USDC, plus a little devnet SOL for fees.</p>
      </Panel>
      <Panel title="3. Make a trade" testid="lean-try-trade" right={<ButtonLink href="/markets" size="sm" variant="glow">Pick a market</ButtonLink>}>
        <p className="text-[13px] text-[var(--text-secondary)]">Deposit, open a long or a short, close it, withdraw.</p>
      </Panel>
      <Panel title="4. Launch your own market" testid="lean-try-launch" right={<ButtonLink href="/create" size="sm" variant="glow">Launch</ButtonLink>}>
        <p className="text-[13px] text-[var(--text-secondary)]">Pick a token and set the dials. It opens for trading in about a minute.</p>
      </Panel>
      <details data-testid="lean-try-limits" className="text-[13px] text-[var(--text-secondary)]">
        <summary className="cursor-pointer">Good to know</summary>
        <ul className="mt-2 list-disc space-y-1 pl-5">
          <li>Test network only. Balances and markets can be reset without notice. Beta software, not audited.</li>
          <li>A market with no recent price pauses by itself, until a price lands.</li>
          <li>If the network is busy, wait a few seconds and press again. Your funds are not touched.</li>
          <li>More devnet SOL: <a className="underline" href="https://faucet.solana.com" target="_blank" rel="noreferrer">faucet.solana.com</a></li>
        </ul>
      </details>
      <Panel title="Tell us what broke" testid="lean-try-feedback">
        <FeedbackBox />
      </Panel>
      <Notice tone="info">Questions or ideas in public: <a className="underline" href="https://x.com/PercolatorTrade" target="_blank" rel="noreferrer">@PercolatorTrade</a> on X.</Notice>
    </PageShell>
  );
}
