"use client";

/** /try: how to try the devnet app in five minutes: wallet on devnet, test funds, a first trade, what is limited today, and a way to tell us what broke. */
import { useState } from "react";
import type { FC, ReactNode } from "react";
import { Button, ButtonLink, Card, Icon, Page, Segmented, TextArea, ring } from "../../kit";

type Kind = "bug" | "idea" | "other";
const KINDS: readonly { id: Kind; label: string; testid: string }[] = [{ id: "bug", label: "A fault", testid: "lean-feedback-kind-bug" }, { id: "idea", label: "An idea", testid: "lean-feedback-kind-idea" }, { id: "other", label: "Other", testid: "lean-feedback-kind-other" }];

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
      <Segmented label="What it is about" value={kind} onChange={setKind} options={KINDS} />
      <TextArea testid="lean-feedback-text" label="Your message" value={message} onChange={(t) => setMessage(t.slice(0, 1500))} rows={4} maxLength={1500} placeholder="What did you do, and what happened?" />
      <div className="flex items-center gap-3">
        <Button kind="act" data-testid="lean-feedback-send" busy={busy} busyText="Sending" why={message.trim().length < 8 ? "Write a few words" : undefined} onClick={() => void send()}>Send</Button>
        {note && <span data-testid="lean-feedback-note" role="status" className={`${note.ok ? "text-long" : "text-short"}`}>{note.text}</span>}
      </div>
    </div>
  );
}

/** one thing to do: its number, what it is, and the way there right under the words, never at the far end of a wide screen */
const Step: FC<{ n: number; title: string; testid: string; children: ReactNode; go?: ReactNode }> = ({ n, title, testid, children, go }) => (
  <section data-testid={testid} className="grid grid-cols-[28px_minmax(0,1fr)] border-t border-line px-4 py-4">
    <span aria-hidden="true" className="fig text-lead font-semibold text-soft">{n}</span>
    <div className="min-w-0"><h2 className="text-lead font-semibold text-ink"><span className="sr-only">{n}. </span>{title}</h2><div className="mt-1 text-soft">{children}</div>{go ? <div className="mt-3">{go}</div> : null}</div>
  </section>
);

export default function LeanTry() {
  return (
    <Page testid="lean-try-page" title="Try it in five minutes" sub="Perpetuals on Solana devnet, with test money." width="text">
      <Step n={1} title="Put your wallet on devnet" testid="lean-try-wallet">
        <ul className="space-y-2 text-soft">
          <li><b className="text-ink">Phantom:</b> Settings, Developer Settings, Testnet Mode, Solana Devnet.</li>
          <li><b className="text-ink">Solflare:</b> Settings, Network, Devnet.</li>
          <li><b className="text-ink">Backpack:</b> Settings, Preferences, Solana, RPC Connection, Devnet.</li>
        </ul>
      </Step>
      <Step n={2} title="Get test money" testid="lean-try-funds" go={<ButtonLink href="/faucet" kind="act">Get test money</ButtonLink>}>Connect your wallet and take test USDC, with a little devnet SOL for fees.</Step>
      <Step n={3} title="Make a trade" testid="lean-try-trade" go={<ButtonLink href="/markets">Pick a market</ButtonLink>}>Put in an amount, open a long or a short, and close it. The money goes back to your wallet.</Step>
      <Step n={4} title="Launch your own market" testid="lean-try-launch" go={<ButtonLink href="/create">Launch a market</ButtonLink>}>Pick a token and put an amount in its vault. It opens for trading in about a minute.</Step>
      <details data-testid="lean-try-limits" className="group border-t border-line px-4 py-2 text-soft">
        <summary className={`flex min-h-10 cursor-pointer select-none list-none items-center gap-1.5 rounded-[3px] text-lead font-semibold text-ink hover:text-act [&::-webkit-details-marker]:hidden ${ring}`}><Icon name="right" size={14} className="transition-transform duration-[120ms] group-open:rotate-90 motion-reduce:transition-none" />Good to know</summary>
        <ul className="list-disc space-y-1 pb-3 pl-5">
          <li>Test network only. Balances and markets can be reset without notice. Beta software, not audited.</li>
          <li>A market with no recent price pauses by itself, until a price lands.</li>
          <li>If the network is busy, wait a few seconds and press again. Your funds are not touched.</li>
          <li>More devnet SOL: <a className="text-act hover:underline" href="https://faucet.solana.com" target="_blank" rel="noreferrer">faucet.solana.com</a></li>
        </ul>
      </details>
      <Card title="Tell us what broke" testid="lean-try-feedback" pad><FeedbackBox /></Card>
      <p className="px-4 text-soft">Questions or ideas in public: <a className="text-act hover:underline" href="https://x.com/PercolatorTrade" target="_blank" rel="noreferrer">@PercolatorTrade</a> on X.</p>
    </Page>
  );
}
