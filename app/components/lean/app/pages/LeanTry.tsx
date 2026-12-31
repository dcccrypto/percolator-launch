"use client";

/** /try: how to try the devnet app in five minutes: wallet on devnet, test funds, a first trade, what is limited today, and a way to tell us what broke. */
import { useState } from "react";
import { Button, ButtonLink, Icon, Segmented, TextArea, ring } from "../../kit";
import { PageShell, Panel } from "../ui";

type Kind = "bug" | "idea" | "other";
const KINDS: readonly { id: Kind; label: string; testid: string }[] = [{ id: "bug", label: "A fault", testid: "lean-feedback-kind-bug" }, { id: "idea", label: "An idea", testid: "lean-feedback-kind-idea" }, { id: "other", label: "Other", testid: "lean-feedback-kind-other" }];

const WALLETS = [{ name: "Phantom", url: "https://phantom.com/download" }, { name: "Solflare", url: "https://solflare.com/download" }, { name: "Backpack", url: "https://backpack.app/download" }] as const;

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

export default function LeanTry() {
  return (
    <PageShell testid="lean-try-page" title="Try it in five minutes" subtitle="Perpetuals on Solana devnet, with test money.">
      <Panel title="1. Get a wallet and put it on devnet" testid="lean-try-wallet">
        <div className="mb-3 space-y-2 text-soft">
          <p>No wallet yet? Install {WALLETS.map((w, i) => <span key={w.name}>{i === 0 ? "" : i === WALLETS.length - 1 ? " or " : ", "}<a className="text-act hover:underline" href={w.url} target="_blank" rel="noreferrer">{w.name}</a></span>)}: on a computer as a browser extension, on a phone as an app. A new, empty wallet is enough.</p>
          <p><b className="text-ink">On a phone,</b> open this site inside the wallet&apos;s own browser: press Connect wallet, then Open in Phantom or Open in Solflare.</p>
          <p>Then switch the wallet to devnet. While it is on Mainnet it checks what you sign against the wrong network and may warn you. A transaction from this site cannot run on Mainnet.</p>
        </div>
        <ul className="space-y-2 text-soft">
          <li><b className="text-ink">Phantom:</b> Settings, Developer Settings, Testnet Mode, Solana Devnet.</li>
          <li><b className="text-ink">Solflare:</b> Settings, Network, Devnet.</li>
          <li><b className="text-ink">Backpack:</b> Settings, Preferences, Solana, RPC Connection, Devnet.</li>
          <li><b className="text-ink">MetaMask:</b> it may check what you sign on Mainnet whatever this site says, and warn you. Use one of the three wallets above.</li>
        </ul>
      </Panel>
      <Panel title="2. Get test funds" testid="lean-try-funds" right={<ButtonLink href="/faucet" kind="act" size="s">Open faucet</ButtonLink>}>
        <p className="text-soft">Connect your wallet and claim test USDC, plus a little devnet SOL for fees.</p>
      </Panel>
      <Panel title="3. Make a trade" testid="lean-try-trade" right={<ButtonLink href="/markets" size="s">Pick a market</ButtonLink>}>
        <p className="text-soft">Put in an amount, open a long or a short, and close it. What is left goes back to your wallet.</p>
        <p className="mt-2 text-soft"><b className="text-ink">Long:</b> you gain when the price rises and lose when it falls. <b className="text-ink">Short:</b> the other way round. A perpetual is such a trade without an end date. Leverage makes gains and losses larger, and a loss can take all you put in.</p>
      </Panel>
      <Panel title="4. Launch your own market" testid="lean-try-launch" right={<ButtonLink href="/create" size="s">Launch</ButtonLink>}>
        <p className="text-soft">Pick a token that trades on Solana Mainnet and set the dials. It opens for trading in about a minute.</p>
      </Panel>
      <details data-testid="lean-try-limits" className="group rounded-panel bg-panel px-3 text-soft">
        <summary className={`flex min-h-10 cursor-pointer select-none list-none items-center gap-1.5 rounded-[3px] text-lead font-semibold text-ink hover:text-act [&::-webkit-details-marker]:hidden ${ring}`}><Icon name="right" size={14} className="transition-transform duration-[120ms] group-open:rotate-90 motion-reduce:transition-none" />Good to know</summary>
        <ul className="list-disc space-y-1 pb-3 pl-5">
          <li>Test network only. Balances and markets can be reset without notice. Beta software, not audited.</li>
          <li>A market with no recent price pauses by itself, until a price lands.</li>
          <li>If the network is busy, wait a few seconds. Look at your position before you press again.</li>
          <li>More devnet SOL: <a className="text-act hover:underline" href="https://faucet.solana.com" target="_blank" rel="noreferrer">faucet.solana.com</a></li>
        </ul>
      </details>
      <Panel title="Tell us what broke" testid="lean-try-feedback">
        <FeedbackBox />
      </Panel>
      <p className="px-3 pt-2 text-soft">Questions or ideas in public: <a className="text-act hover:underline" href="https://x.com/PercolatorTrade" target="_blank" rel="noreferrer">@PercolatorTrade</a> on X.</p>
    </PageShell>
  );
}
