"use client";

/** /try: how to try the devnet app in five minutes: wallet on devnet, test funds, a first trade, what is limited today, and a way to tell us what broke. */
import Link from "next/link";
import { useState } from "react";
import { Button } from "@/components/ui/Button";
import { Notice, PageShell, Panel } from "../ui";

type Kind = "bug" | "idea" | "other";
const STEP = "mt-3 list-decimal space-y-2 pl-5 text-[13px] text-[var(--text-secondary)]";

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
        placeholder="What did you do, what did you expect, what happened? Include the market name if there is one."
        className="w-full rounded-sm border border-[var(--border)] bg-transparent p-3 text-[13px] text-[var(--text)] placeholder:text-[var(--text-dim)]" />
      <div className="flex items-center gap-3">
        <Button variant="glow" size="md" data-testid="lean-feedback-send" loading={busy} disabled={busy || message.trim().length < 8} onClick={() => void send()}>Send</Button>
        {note && <span data-testid="lean-feedback-note" role="status" className={`text-[13px] ${note.ok ? "text-[var(--long)]" : "text-[var(--short)]"}`}>{note.text}</span>}
      </div>
    </div>
  );
}

export default function LeanTry() {
  return (
    <PageShell testid="lean-try-page" eyebrow="DEVNET" title="Try it in five minutes" subtitle="Percolator is trading perpetuals on Solana devnet. Everything here uses test money. Nothing is real, and things will break: that is what this is for.">
      <Panel title="1. Put your wallet on devnet" testid="lean-try-wallet">
        <p className="text-[13px] text-[var(--text-secondary)]">The app talks to Solana devnet. If your wallet is on mainnet it will show confusing warnings or refuse to sign. Switch it first. Menu names change between versions; look for &ldquo;network&rdquo; or &ldquo;testnet mode&rdquo;.</p>
        <ul className="mt-3 space-y-2 text-[13px] text-[var(--text-secondary)]">
          <li><b className="text-[var(--text)]">Phantom:</b> Settings, Developer Settings, turn on Testnet Mode, then pick Solana Devnet as the network.</li>
          <li><b className="text-[var(--text)]">Solflare:</b> Settings, Network, choose Devnet.</li>
          <li><b className="text-[var(--text)]">Backpack:</b> Settings, Preferences, Solana, RPC Connection, choose Devnet.</li>
        </ul>
        <p className="mt-3 text-[12px] text-[var(--text-dim)]">Tip: use a fresh wallet just for this. You only ever sign test transactions here, but a separate wallet keeps it simple.</p>
      </Panel>
      <Panel title="2. Get test funds" testid="lean-try-funds">
        <ol className={STEP}>
          <li>Press <b>Connect Wallet</b> (top right) and pick your wallet.</li>
          <li>Open the <Link className="underline" href="/faucet">Faucet</Link> page and press the claim button. You get test USDC and a little devnet SOL for fees.</li>
          <li>If it says &ldquo;busy&rdquo;, wait a few minutes and try again. If it says your wallet already holds test USDC, you are set.</li>
          <li>Need more devnet SOL? <a className="underline" href="https://faucet.solana.com" target="_blank" rel="noreferrer">faucet.solana.com</a> hands out more.</li>
        </ol>
      </Panel>
      <Panel title="3. Make a first trade" testid="lean-try-trade">
        <ol className={STEP}>
          <li>Open <Link className="underline" href="/markets">Markets</Link> and pick one marked <b>Trading</b>. Markets marked Paused or Closes only have no fresh price right now.</li>
          <li>Deposit some test USDC as collateral (the first deposit opens your trading account, one wallet prompt).</li>
          <li>Choose long or short, a size, and open. Close it from the same page or from <Link className="underline" href="/portfolio">Portfolio</Link>.</li>
          <li>Withdraw when you are done, or leave it open and come back.</li>
        </ol>
      </Panel>
      <Panel title="What is limited today" testid="lean-try-limits">
        <ul className="list-disc space-y-1 pl-5 text-[13px] text-[var(--text-secondary)]">
          <li>Test network only. Balances and markets can be reset without notice. Beta software, not audited.</li>
          <li>Majors first: BTC, SOL and ETH markets have live prices. A market with no recent price pauses by itself.</li>
          <li>Markets other people launched can be thin or have no fresh price. Check the label (Trading, Paused, Closes only) before you trade.</li>
          <li>The network can get busy. If a button says so, wait a few seconds and press it again. Your funds are not touched when it says that.</li>
          <li>Withdrawing from Earn takes a few minutes (request, then complete).</li>
          <li>Each market shows its own maximum leverage and open-interest cap.</li>
        </ul>
      </Panel>
      <Panel title="Tell us what broke" testid="lean-try-feedback">
        <p className="mb-3 text-[13px] text-[var(--text-secondary)]">Short is fine. We read these directly.</p>
        <FeedbackBox />
      </Panel>
      <Notice tone="info">Questions or ideas in public: <a className="underline" href="https://x.com/PercolatorTrade" target="_blank" rel="noreferrer">@PercolatorTrade</a> on X.</Notice>
    </PageShell>
  );
}
