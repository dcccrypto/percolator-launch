"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import useSWR from "swr";
import { usePrivy, useLoginWithEmail } from "@privy-io/react-auth";
import { useWallets, useSignMessage } from "@privy-io/react-auth/solana";
import { usePrivyAvailable } from "@/hooks/usePrivySafe";
import { resolveActiveWallet, usePreferredWallet } from "@/hooks/usePreferredWallet";
import { useWaitlistWhoami, type WhoamiState } from "@/hooks/useWaitlistWhoami";
import { TurnstileGate } from "@/components/waitlist/TurnstileGate";
import { InfoTabs } from "@/components/waitlist/InfoTabs";
import { MainnetSignup, mainnetSignupOffered } from "@/components/waitlist/MainnetSignup";
import { ctaPrimary, ctaSecondary } from "@/components/waitlist/styles";
import bs58 from "bs58";

type State =
  | { kind: "idle" }
  | { kind: "connecting" }
  | { kind: "ready" }
  | { kind: "signing" }
  | { kind: "submitting" }
  | {
      kind: "done";
      position: number | null;
      referralCode: string | null;
    }
  | { kind: "error"; reason: string };

const MESSAGE_PREFIX = "Joining the Percolator waitlist at ";
const buildMessage = (pubkey: string) =>
  `${MESSAGE_PREFIX}${new Date().toISOString()} | ${pubkey}`;

// ============================================================================
// PAGE
// ============================================================================

export default function WaitlistPage() {
  // The card for people who signed up before is not on the public page. They find it
  // at /waitlist, which middleware sends to /waitlist?member=1 on percolator.trade.
  const [member, setMember] = useState(false);
  useEffect(() => {
    setMember(new URL(window.location.href).searchParams.has("member"));
  }, []);

  return (
    <div className="relative min-h-[calc(100dvh-48px)] overflow-hidden">
      <BackdropArt />

      <main className="relative mx-auto max-w-[1100px] px-6 pt-6 pb-24 sm:pt-20">
        <section className="grid items-start gap-x-12 gap-y-12 lg:grid-cols-[1.1fr_1fr]">
          <Hero />
          {member && (
            <div id="reserve" className="flex scroll-mt-20 justify-start lg:justify-end lg:pt-2">
              <MemberCard />
            </div>
          )}
        </section>
        <SeparatorMono label="More about Percolator" />
        <MoreInfo member={member} />
        <Footer />
      </main>
    </div>
  );
}

// ============================================================================
// BACKDROP — single subtle aurora + grid, no card-y noise
// ============================================================================

function BackdropArt() {
  return (
    <>
      {/* Solana-purple wash, top-left → fade. One light source, not a glow farm. */}
      <div
        aria-hidden
        className="pointer-events-none absolute -top-[20%] left-[-15%] h-[700px] w-[700px] rounded-full opacity-50 blur-[140px]"
        style={{
          background:
            "radial-gradient(closest-side, rgba(153,69,255,0.55), rgba(153,69,255,0) 75%)",
        }}
      />
      <div
        aria-hidden
        className="pointer-events-none absolute right-[-10%] top-[30%] h-[600px] w-[600px] rounded-full opacity-40 blur-[160px]"
        style={{
          background:
            "radial-gradient(closest-side, rgba(20,241,149,0.35), rgba(20,241,149,0) 70%)",
        }}
      />
      {/* Faint grid only above the fold */}
      <div
        aria-hidden
        className="pointer-events-none absolute inset-x-0 top-0 h-[640px] opacity-[0.07]"
        style={{
          backgroundImage:
            "linear-gradient(to right, var(--text) 1px, transparent 1px), linear-gradient(to bottom, var(--text) 1px, transparent 1px)",
          backgroundSize: "48px 48px",
          maskImage:
            "linear-gradient(to bottom, black 30%, transparent 100%)",
          WebkitMaskImage:
            "linear-gradient(to bottom, black 30%, transparent 100%)",
        }}
      />
    </>
  );
}

// ============================================================================
// MONO SEPARATOR — terminal-style section delimiters
// ============================================================================

function SeparatorMono({ label }: { label: string }) {
  return (
    <div className="mt-24 mb-10 flex items-center gap-4 sm:mt-28 sm:mb-12">
      <span className="font-mono text-[10px] uppercase tracking-[0.3em] text-[var(--text-secondary)]">
        ── {label}
      </span>
      <span className="h-px flex-1 bg-gradient-to-r from-[var(--border)] via-[var(--border)] to-transparent" />
    </div>
  );
}

// ============================================================================
// HERO — devnet first, then the one field for mainnet
// ============================================================================

function Hero() {
  return (
    <div className="max-w-[600px]">
      {/* Top status row */}
      <div className="mb-4 flex flex-wrap items-center gap-2 font-mono text-[11px] uppercase tracking-[0.18em] sm:mb-8 text-[var(--text-secondary)]">
        <span className="inline-block h-1.5 w-1.5 animate-pulse rounded-full bg-[var(--cyan)]" />
        <span className="text-[var(--cyan)]">devnet v2 live</span>
        <span className="text-[var(--text-dim)]">/</span>
        <span>mainnet: no date yet</span>
      </div>

      <h1
        className="text-[40px] font-bold leading-[1.04] tracking-[-0.025em] text-[var(--text)] sm:text-[54px] md:text-[64px]"
        style={{ fontFamily: "var(--font-heading)" }}
      >
        Perps for Solana tokens,{" "}
        <span
          className="bg-clip-text text-transparent"
          style={{
            backgroundImage:
              "linear-gradient(110deg, #B97AFF 0%, #9945FF 35%, #14F195 100%)",
          }}
        >
          listed by anyone
        </span>
        .
      </h1>

      <p className="mt-4 max-w-[540px] sm:mt-6 text-[16px] leading-[1.6] text-[var(--text-secondary)] sm:text-[17px]">
        Any Solana token with an active pool on a supported DEX can have a leveraged market, with no listing
        approval. Trade it long or short, or provide liquidity and earn its fees.
      </p>

      <p className="mt-4 font-mono text-[11px] uppercase tracking-[0.14em] text-[var(--text-secondary)] sm:mt-6">
        Open source · Built on{" "}
        <span className="text-[var(--text)]">Anatoly Yakovenko&apos;s</span> Percolator · External audit before mainnet
      </p>

      <p className="mt-6 text-[16px] font-semibold leading-[1.6] text-[var(--text)] sm:mt-8 sm:text-[17px]">
        Devnet is open. Trade or launch a market with test money.
      </p>
      <div className="mt-4 max-w-[280px]">
        <a className={ctaPrimary} href="https://devnet.percolator.trade">
          Open devnet
        </a>
      </div>

      {mainnetSignupOffered() && <MainnetSignup />}
    </div>
  );
}

// ============================================================================
// MEMBER CARD — people who signed up before look up their place and code
// ============================================================================

function MemberCard() {
  const privyAvailable = usePrivyAvailable();
  const [tab, setTab] = useState<"wallet" | "email">("wallet");
  // Cloudflare Turnstile token — set by the widget callback once the
  // user has solved (or auto-passed through) the challenge. Both
  // signup flows below receive it via props and include it in their
  // POST body; the server-side verifier in `lib/waitlist/turnstile.ts`
  // is the actual trust boundary.
  //
  // `turnstileNonce` is incremented after a captcha-failed server
  // response so the widget remounts and the user gets a fresh
  // challenge (Turnstile tokens are single-use).
  const [turnstileToken, setTurnstileToken] = useState<string | null>(null);
  const [turnstileNonce, setTurnstileNonce] = useState(0);
  const resetCaptcha = useCallback(() => {
    setTurnstileToken(null);
    setTurnstileNonce((n) => n + 1);
  }, []);
  // Mount-time wall clock. Captured ONCE on first render via useState's
  // lazy initialiser so React StrictMode's double-mount in dev doesn't
  // jitter the value; both flows below send this back to the server as
  // `mounted_at` so the route can enforce a minimum dwell time before
  // accepting the submit. Raw-HTTP bots that never load the page omit
  // the field; lazy scripted bots send 0 or hardcoded values that fail
  // the server's bounds. See `/api/waitlist/signup/route.ts` for the
  // floor + stale-cap.
  const [mountedAt] = useState<number>(() => Date.now());

  // Auto-detect: if the visitor is already a Privy user *and* already on
  // the waitlist (by DID / wallet / email), skip the signup form entirely
  // and surface their existing referral code. Returns "idle" / "checking"
  // / "not-found" / "found" — we only intercept the rendering on "found".
  const whoami = useWaitlistWhoami();
  const { logout } = usePrivy();

  return (
    <div className="relative w-full max-w-[460px]">
      {/* Static accent gradient halo behind the card — gives it presence */}
      <div
        aria-hidden
        className="pointer-events-none absolute -inset-px rounded-md opacity-60 blur-sm"
        style={{
          background:
            "linear-gradient(135deg, rgba(153,69,255,0.55), rgba(20,241,149,0.30) 70%)",
        }}
      />
      <div
        className="relative w-full rounded-md border border-[var(--border)] bg-[var(--panel-bg)]/95 p-5 backdrop-blur-sm"
        style={{
          boxShadow:
            "0 24px 48px -24px rgba(0,0,0,0.6), 0 1px 0 rgba(255,255,255,0.04) inset",
        }}
      >
        {/* Top frame label — terminal-window aesthetic */}
        <div className="mb-4 flex items-center justify-between border-b border-[var(--border)] pb-3">
          <div className="flex items-center gap-2">
            <span className="block h-2 w-2 rounded-full bg-[var(--short)]/70" />
            <span className="block h-2 w-2 rounded-full bg-[#fbbf24]/70" />
            <span className="block h-2 w-2 rounded-full bg-[var(--cyan)]/80" />
            <span className="ml-3 font-mono text-[10.5px] uppercase tracking-[0.18em] text-[var(--text-secondary)]">
              waitlist · v1
            </span>
          </div>
          {whoami.status === "found" ? (
            <span className="inline-flex items-center gap-1.5 rounded-sm border border-[var(--cyan)]/50 bg-[var(--cyan)]/[0.12] px-2 py-0.5 font-mono text-[9.5px] uppercase tracking-[0.18em] text-[var(--cyan)]">
              ✓ on the list
            </span>
          ) : (
            <span className="inline-flex items-center gap-1.5 rounded-sm border border-[var(--accent)]/50 bg-[var(--accent)]/[0.12] px-2 py-0.5 font-mono text-[9.5px] uppercase tracking-[0.18em] text-[var(--accent)]">
              Sign in
            </span>
          )}
        </div>

        {whoami.status === "found" ? (
          <WelcomeBackPanel
            referralCode={whoami.referralCode}
            position={whoami.position}
            onSignOut={() => void logout().catch(() => {})}
          />
        ) : (
          <>
            <p className="mb-4 text-[12.5px] leading-relaxed text-[var(--text-secondary)]">
              Signed up before? See your place and your code. Sign in the way you signed up.
            </p>

            {/* Tab selector */}
            <div className="mb-4 grid grid-cols-2 gap-1 rounded-md border border-[var(--border)] bg-[var(--bg)] p-1">
              <TabButton active={tab === "wallet"} onClick={() => setTab("wallet")}>
                Wallet
              </TabButton>
              <TabButton active={tab === "email"} onClick={() => setTab("email")}>
                Email
              </TabButton>
            </div>

            {whoami.status === "checking" && (
              <div className="mb-3 flex items-center gap-2 font-mono text-[10.5px] uppercase tracking-[0.18em] text-[var(--text-dim)]">
                <span className="inline-block h-1.5 w-1.5 animate-pulse rounded-full bg-[var(--accent)]" />
                checking_session...
              </div>
            )}

            {/* Bot challenge — visible before either path can submit.
                The widget renders even in the wallet-tab to keep the
                gate consistent regardless of which path the user
                picks. `turnstileNonce` forces a remount when the
                parent calls resetCaptcha() after a captcha-rejected
                server response. */}
            <div className="mb-4">
              <TurnstileGate
                key={turnstileNonce}
                onToken={setTurnstileToken}
              />
            </div>

            {tab === "wallet" ? (
              privyAvailable ? (
                <WalletSignIn
                  turnstileToken={turnstileToken}
                  resetCaptcha={resetCaptcha}
                  mountedAt={mountedAt}
                />
              ) : (
                <StatusErr>Wallet provider not configured. Reload the page.</StatusErr>
              )
            ) : (
              <EmailSignIn whoami={whoami} turnstileToken={turnstileToken} />
            )}
          </>
        )}
      </div>
    </div>
  );
}

/**
 * Returning-user UI. Shown when /api/waitlist/whoami resolves to "found"
 * via Privy session — usually a single fetch after page load, no manual
 * sign / submit step required from the user.
 *
 * Reuses ReferralCard for the code + share link block so the visual
 * language matches the post-signup state of the existing flows.
 */
function WelcomeBackPanel({
  referralCode,
  position,
  onSignOut,
}: {
  referralCode: string | null;
  position: number | null;
  onSignOut?: () => void;
}) {
  const shareUrl = `https://percolator.trade/r/${referralCode}`;
  return (
    <div className="space-y-3.5">
      <PromptLine prefix="$" text="welcome_back" status="ok" />
      <div className="rounded-md border border-[var(--cyan)]/25 bg-[var(--cyan)]/[0.05] p-3.5">
        <div className="font-mono text-[11px] uppercase tracking-[0.12em] text-[var(--cyan)]">
          ✓ already on the list
        </div>
        {position ? (
          <div
            className="mt-1.5 font-mono text-[28px] font-bold leading-none text-[var(--text)]"
            style={{ fontVariantNumeric: "tabular-nums" }}
          >
            #{position.toLocaleString()}
          </div>
        ) : null}
        <p className="mt-2 text-[12.5px] leading-relaxed text-[var(--text-secondary)]">
          Signed up with an email? There is nothing more to do. With a wallet only? Leave an email too, under
          &quot;Get told when mainnet opens&quot;: that is how we can reach you.
        </p>
      </div>
      {referralCode && <ReferralCard code={referralCode} shareUrl={shareUrl} />}
      {referralCode && <a
        className={ctaSecondary}
        href={`https://x.com/intent/post?text=${encodeURIComponent(
          `Just got my Percolator waitlist code: ${referralCode}. Permissionless perp futures on Solana. ${shareUrl}`,
        )}`}
        target="_blank"
        rel="noopener noreferrer"
      >
        → Share on X
      </a>}
      {onSignOut && (
        <button
          type="button"
          onClick={onSignOut}
          className="text-[11px] font-mono uppercase tracking-[0.12em] text-[var(--text-secondary)] transition-colors hover:text-[var(--accent)]"
        >
          Signed up another way? Sign out
        </button>
      )}
    </div>
  );
}

function TabButton({
  active,
  onClick,
  children,
}: {
  active: boolean;
  onClick: () => void;
  children: React.ReactNode;
}) {
  return (
    <button
      onClick={onClick}
      className={
        active
          ? "rounded-sm bg-[var(--bg-elevated)] px-3 py-2 text-[12px] font-semibold uppercase tracking-[0.12em] text-[var(--text)] shadow-[0_1px_0_rgba(255,255,255,0.04)_inset] transition-all"
          : "rounded-sm bg-transparent px-3 py-2 text-[12px] font-semibold uppercase tracking-[0.12em] text-[var(--text-secondary)] transition-colors hover:text-[var(--text)]"
      }
    >
      {children}
    </button>
  );
}

// ============================================================================
// SIGN IN BY EMAIL — a Privy code proves the address, whoami finds the row
// ============================================================================

type EmailState =
  | { kind: "idle" }
  | { kind: "sending-code"; email: string }
  | { kind: "awaiting-code"; email: string }
  | { kind: "verifying"; email: string }
  | { kind: "checking"; email: string }
  | { kind: "error"; reason: string };

function EmailSignIn({
  whoami,
  turnstileToken,
}: {
  whoami: WhoamiState;
  turnstileToken: string | null;
}) {
  const [email, setEmail] = useState("");
  const [code, setCode] = useState("");
  const [state, setState] = useState<EmailState>({ kind: "idle" });

  const { sendCode, loginWithCode } = useLoginWithEmail({
    onError: (err) => {
      setState({ kind: "error", reason: typeof err === "string" ? err : "login failed" });
    },
  });
  const { user, ready, authenticated, logout } = usePrivy();

  const onSendCode = useCallback(async () => {
    const trimmed = email.trim().toLowerCase();
    if (!trimmed || !/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(trimmed)) {
      setState({ kind: "error", reason: "that email looks off" });
      return;
    }
    setState({ kind: "sending-code", email: trimmed });
    try {
      // A session from an earlier attempt would make Privy refuse a new login.
      if (authenticated) await logout();
      await sendCode({ email: trimmed });
      setState({ kind: "awaiting-code", email: trimmed });
    } catch (e: unknown) {
      const msg = e instanceof Error ? e.message : "could not send code";
      setState({ kind: "error", reason: msg });
    }
  }, [email, sendCode, authenticated, logout]);

  const onVerifyCode = useCallback(async () => {
    if (state.kind !== "awaiting-code") return;
    if (!code || code.length < 4) {
      setState({ kind: "error", reason: "enter the 6-digit code from your inbox" });
      return;
    }
    setState({ kind: "verifying", email: state.email });
    try {
      await loginWithCode({ code: code.trim() });
    } catch (e: unknown) {
      const msg = e instanceof Error ? e.message : "code didn't verify";
      setState({ kind: "error", reason: msg });
    }
  }, [code, state, loginWithCode]);

  // The code was right: the verified session drives whoami, which swaps in the
  // welcome-back card or lands in the effect below.
  useEffect(() => {
    if (state.kind !== "verifying" || !ready || !authenticated || !user) return;
    setState({ kind: "checking", email: user.email?.address?.trim().toLowerCase() ?? state.email });
  }, [state, ready, authenticated, user]);

  // No row (or the check failed): say so, and drop the session so the next attempt
  // can use a different address.
  useEffect(() => {
    if (state.kind !== "checking") return;
    if (whoami.status !== "not-found" && whoami.status !== "error") return;
    const reason =
      whoami.status === "not-found"
        ? `We don't see ${state.email} on the list. Check it's the exact address you signed up with. To be told when mainnet opens, leave it under "Get told when mainnet opens".`
        : "Couldn't check the list right now. Try again in a minute.";
    setState({ kind: "error", reason });
    void logout().catch(() => {});
  }, [state, whoami.status, logout]);

  if (state.kind === "awaiting-code" || state.kind === "verifying") {
    const busy = state.kind === "verifying";
    return (
      <div className="space-y-3.5">
        <PromptLine prefix="$" text={`code_sent ${state.email}`} status="pending" />
        <div className="space-y-1.5">
          <label
            htmlFor="otp-code"
            className="font-mono text-[10px] uppercase tracking-[0.18em] text-[var(--text-secondary)]"
          >
            6-digit code
          </label>
          <input
            id="otp-code"
            type="text"
            inputMode="numeric"
            pattern="[0-9]*"
            autoComplete="one-time-code"
            className="w-full rounded-md border border-[var(--border)] bg-[var(--bg)] px-3 py-2.5 font-mono text-[15px] tracking-[0.4em] text-[var(--text)] outline-none transition-colors placeholder:text-[var(--text-muted)] focus:border-[var(--accent)]/50 focus:ring-1 focus:ring-[var(--accent)]/15"
            placeholder="000000"
            value={code}
            onChange={(e) => setCode(e.target.value.replace(/\D/g, "").slice(0, 6))}
            disabled={busy}
            maxLength={6}
            autoFocus
          />
        </div>
        <button className={ctaPrimary} onClick={onVerifyCode} disabled={busy || code.length < 6}>
          {busy ? "Verifying…" : "Verify & sign in"}
        </button>
        <button
          className="text-[11px] font-mono uppercase tracking-[0.12em] text-[var(--text-secondary)] transition-colors hover:text-[var(--accent)]"
          onClick={() => setState({ kind: "idle" })}
        >
          ← change email
        </button>
      </div>
    );
  }

  if (state.kind === "checking") {
    return (
      <div className="space-y-3">
        <PromptLine prefix="$" text="checking_list" status="pending" />
        <p className="font-mono text-[11px] leading-relaxed text-[var(--text-secondary)]">
          Verified {state.email}. Looking up your spot.
        </p>
      </div>
    );
  }

  if (state.kind === "error") {
    return (
      <div className="space-y-3.5">
        <button className={ctaPrimary} onClick={() => setState({ kind: "idle" })}>
          Try again
        </button>
        <StatusErr>{state.reason}</StatusErr>
      </div>
    );
  }

  const sending = state.kind === "sending-code";
  return (
    <div className="space-y-3.5">
      <PromptLine prefix="$" text="email_sign_in" status="idle" />
      <div className="space-y-1.5">
        <label
          htmlFor="signup-email"
          className="font-mono text-[10px] uppercase tracking-[0.18em] text-[var(--text-secondary)]"
        >
          email
        </label>
        <input
          id="signup-email"
          type="email"
          autoComplete="email"
          inputMode="email"
          className="w-full rounded-md border border-[var(--border)] bg-[var(--bg)] px-3 py-2.5 font-mono text-[13px] text-[var(--text)] outline-none transition-colors placeholder:text-[var(--text-muted)] focus:border-[var(--accent)]/50 focus:ring-1 focus:ring-[var(--accent)]/15 disabled:opacity-50"
          placeholder="you@domain.com"
          value={email}
          onChange={(e) => setEmail(e.target.value)}
          disabled={sending}
          maxLength={254}
        />
      </div>
      <button
        className={ctaPrimary}
        onClick={onSendCode}
        disabled={sending || !turnstileToken || email.trim().length < 3}
      >
        {sending ? "Sending code…" : !turnstileToken ? "Complete the captcha above" : "Send 6-digit code →"}
      </button>
    </div>
  );
}

// ============================================================================
// SIGN IN BY WALLET — one signed message proves the wallet
// ============================================================================

function WalletSignIn({
  turnstileToken,
  resetCaptcha,
  mountedAt,
}: {
  turnstileToken: string | null;
  resetCaptcha: () => void;
  mountedAt: number;
}) {
  const { ready, authenticated, login } = usePrivy();
  const { wallets } = useWallets();
  const { signMessage } = useSignMessage();
  const { preferredAddress } = usePreferredWallet();

  const activeWallet = useMemo(
    () => resolveActiveWallet(wallets, preferredAddress),
    [wallets, preferredAddress],
  );
  const pubkey = activeWallet?.address ?? null;

  const [state, setState] = useState<State>({ kind: "idle" });

  const onConnect = useCallback(() => {
    setState({ kind: "connecting" });
    login();
  }, [login]);

  const onSign = useCallback(async () => {
    if (!activeWallet || !pubkey) {
      setState({ kind: "error", reason: "no wallet active" });
      return;
    }
    setState({ kind: "signing" });
    try {
      const message = buildMessage(pubkey);
      const { signature } = await signMessage({
        message: new TextEncoder().encode(message),
        wallet: activeWallet,
      });
      setState({ kind: "submitting" });
      const res = await fetch("/api/waitlist/signup", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          pubkey,
          signature: bs58.encode(signature),
          message,
          turnstile_token: turnstileToken ?? undefined,
          mounted_at: mountedAt,
        }),
      });
      const json = (await res.json()) as {
        ok?: boolean;
        error?: string;
        position?: number | null;
        referral_code?: string | null;
      };
      if (!res.ok || !json.ok) {
        // A captcha token works once: remount the widget for the next try.
        resetCaptcha();
        setState({ kind: "error", reason: json.error ?? `HTTP ${res.status}` });
        return;
      }
      setState({
        kind: "done",
        position: json.position ?? null,
        referralCode: json.referral_code ?? null,
      });
    } catch (e: unknown) {
      const msg = e instanceof Error ? e.message : "sign cancelled";
      setState({ kind: "error", reason: msg });
    }
  }, [activeWallet, pubkey, signMessage, turnstileToken, resetCaptcha, mountedAt]);

  useEffect(() => {
    if (state.kind === "connecting" && ready && authenticated && pubkey) {
      setState({ kind: "ready" });
    }
  }, [state, ready, authenticated, pubkey]);

  if (state.kind === "done") {
    return <WelcomeBackPanel referralCode={state.referralCode} position={state.position} />;
  }

  if (state.kind === "ready" || state.kind === "signing" || state.kind === "submitting") {
    return (
      <div className="space-y-3.5">
        <PromptLine prefix="$" text={`connected ${pubkey?.slice(0, 6)}…${pubkey?.slice(-4)}`} status="ok" />
        <button className={ctaPrimary} onClick={onSign} disabled={state.kind !== "ready" || !turnstileToken}>
          {state.kind === "signing"
            ? "Signing in your wallet…"
            : state.kind === "submitting"
              ? "Looking you up…"
              : !turnstileToken
                ? "Complete the captcha above"
                : "Sign to see your place →"}
        </button>
      </div>
    );
  }

  if (state.kind === "error") {
    return (
      <div className="space-y-3.5">
        <button className={ctaPrimary} onClick={() => setState({ kind: "idle" })}>
          Try again
        </button>
        <StatusErr>{state.reason}</StatusErr>
      </div>
    );
  }

  return (
    <div className="space-y-3.5">
      <PromptLine
        prefix="$"
        text={state.kind === "connecting" ? "connecting…" : "connect_wallet"}
        status={state.kind === "connecting" ? "pending" : "idle"}
      />
      <button
        className={ctaPrimary}
        onClick={onConnect}
        disabled={state.kind === "connecting" || !turnstileToken}
      >
        {state.kind === "connecting"
          ? "Connecting…"
          : !turnstileToken
            ? "Complete the captcha above"
            : "Connect wallet →"}
      </button>
      <p className="font-mono text-[11px] leading-relaxed text-[var(--text-secondary)]">
        Phantom · Solflare · Backpack · Jupiter
        <br />
        sign-only · no gas
      </p>
    </div>
  );
}
function PromptLine({
  prefix,
  text,
  status,
}: {
  prefix: string;
  text: string;
  status: "ok" | "pending" | "idle" | "err";
}) {
  const color =
    status === "ok"
      ? "text-[var(--cyan)]"
      : status === "pending"
        ? "text-[#fbbf24]"
        : status === "err"
          ? "text-[var(--short)]"
          : "text-[var(--text-secondary)]";
  return (
    <div className="font-mono text-[12px] leading-none">
      <span className="text-[var(--text-dim)]">{prefix} </span>
      <span className={color}>{text}</span>
      {status === "pending" && (
        <span className="ml-1 inline-block h-3 w-1.5 animate-pulse bg-[var(--text-secondary)] align-middle" />
      )}
    </div>
  );
}

function StatusErr({ children }: { children: React.ReactNode }) {
  return (
    <div className="rounded-md border border-[var(--short)]/25 bg-[var(--short)]/[0.05] px-3 py-2.5 font-mono text-[12px] leading-relaxed text-[var(--text-secondary)]">
      {children}
    </div>
  );
}

function ReferralCard({ code, shareUrl }: { code: string; shareUrl: string }) {
  const [copied, setCopied] = useState<"none" | "code" | "link">("none");
  const copy = async (which: "code" | "link", value: string) => {
    try {
      await navigator.clipboard.writeText(value);
      setCopied(which);
      window.setTimeout(() => setCopied("none"), 1600);
    } catch {
      // Clipboard API unavailable (insecure context / older browser).
      // The values are visible in the UI — user can select-and-copy manually.
    }
  };

  // Personal referral count. Polls every 30s so the user can paste their
  // link in Discord, refresh, and watch the number climb. Failure is
  // silent: the row hides rather than showing a confusing zero state.
  const { data: countData } = useSWR<{ count: number }>(
    code ? `/api/waitlist/my-referrals?code=${encodeURIComponent(code)}` : null,
    swrFetcher,
    { refreshInterval: 30_000, revalidateOnFocus: true, dedupingInterval: 5_000 },
  );
  const referralCount = countData?.count ?? null;

  return (
    <div className="rounded-md border border-[var(--accent)]/25 bg-[var(--accent)]/[0.05] p-3.5">
      <div className="flex items-center justify-between">
        <span className="font-mono text-[10px] uppercase tracking-[0.18em] text-[var(--accent)]">
          your referral code
        </span>
        <button
          onClick={() => copy("code", code)}
          className="font-mono text-[10px] uppercase tracking-[0.12em] text-[var(--text-secondary)] transition-colors hover:text-[var(--accent)]"
        >
          {copied === "code" ? "copied ✓" : "copy"}
        </button>
      </div>
      <div
        className="mt-1.5 font-mono text-[22px] font-bold leading-none tracking-[0.08em] text-[var(--text)]"
        style={{ fontVariantNumeric: "tabular-nums" }}
      >
        {code}
      </div>
      <div className="mt-3 flex items-center justify-between gap-2">
        <a
          href={shareUrl}
          target="_blank"
          rel="noopener noreferrer"
          className="truncate font-mono text-[11.5px] text-[var(--text-secondary)] underline-offset-2 hover:text-[var(--accent)] hover:underline"
        >
          {shareUrl.replace(/^https?:\/\//, "")}
        </a>
        <button
          onClick={() => copy("link", shareUrl)}
          className="shrink-0 font-mono text-[10px] uppercase tracking-[0.12em] text-[var(--text-secondary)] transition-colors hover:text-[var(--accent)]"
        >
          {copied === "link" ? "copied ✓" : "copy link"}
        </button>
      </div>
      {referralCount !== null && (
        <div className="mt-3 flex items-center justify-between border-t border-[var(--accent)]/15 pt-3">
          <span className="font-mono text-[10px] uppercase tracking-[0.18em] text-[var(--text-dim)]">
            joined with your code before 2027
          </span>
          <span
            className="font-mono text-[14px] font-bold text-[var(--accent)]"
            style={{ fontVariantNumeric: "tabular-nums" }}
          >
            {referralCount.toLocaleString()}
          </span>
        </div>
      )}
    </div>
  );
}

const swrFetcher = (url: string) =>
  fetch(url).then((r) => (r.ok ? r.json() : Promise.reject(r.status)));

// ============================================================================
// MORE INFO — everything beyond the hero, behind one-at-a-time tabs
// ============================================================================

/**
 * Every claim here is checked against the code or the team's stated timeline
 * (2026-10-13). Things that change, re-check before editing:
 *  - Roadmap: no dates on the page until the team commits to them.
 *  - Oracle: no Pyth. Live markets price from the token's DEX pool (oracle keeper).
 *  - Supported DEXes: lib/dex-constants.ts SUPPORTED_DEX_IDS.
 *  - Program features: percolator-prog v18 (LP vault, Token-2022 position NFTs,
 *    insurance fund). v12-era features (dispute resolution, audit crank) are
 *    NOT in the current program — don't reintroduce them.
 *  - No proof counts until the current Kani run publishes its final summary.
 */
function MoreInfo({ member }: { member: boolean }) {
  return (
    <InfoTabs
      tabs={[
        { id: "how", label: "How it works", content: <HowItWorks /> },
        { id: "roadmap", label: "Roadmap", content: <Roadmap /> },
        { id: "security", label: "Security", content: <Security member={member} /> },
        { id: "origin", label: "Origin", content: <Origin /> },
        // "Updates" is only about the list, so only the member view has it.
        ...(member ? [{ id: "updates", label: "Updates", content: <Updates /> }] : []),
        { id: "faq", label: "FAQ", content: <FAQ member={member} /> },
      ]}
    />
  );
}

function InfoRow({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <div className="grid gap-1 border-b border-[var(--border)] py-3.5 first:pt-0 last:border-b-0 last:pb-0 sm:grid-cols-[180px_1fr] sm:gap-6">
      <div className="text-[14px] font-semibold leading-snug text-[var(--text)]">{title}</div>
      <div className="text-[13.5px] leading-[1.65] text-[var(--text-secondary)]">{children}</div>
    </div>
  );
}

function ExtLink({ href, children }: { href: string; children: React.ReactNode }) {
  return (
    <a href={href} target="_blank" rel="noopener noreferrer" className="text-[var(--accent)] hover:underline">
      {children}
    </a>
  );
}

function HowItWorks() {
  return (
    <div>
      <InfoRow title="Launch a market">
        Anyone can open a perpetual futures market for an SPL token that trades on PumpSwap, Raydium or Meteora. It
        needs no listing approval.
      </InfoRow>
      <InfoRow title="Trade">
        Go long or short with leverage. Each market&apos;s price comes from the token&apos;s own DEX pool, read on chain
        and smoothed before it is used.
      </InfoRow>
      <InfoRow title="Earn">
        Deposit into a market&apos;s LP vault to take the other side of its trades and earn a share of its fees. Each
        vault belongs to one market, so its risk stays with that market.
      </InfoRow>
      <InfoRow title="Insurance fund">
        Every market has its own insurance fund to cover losses a liquidated position can&apos;t pay.
      </InfoRow>
      <InfoRow title="Transferable positions">
        An open position can be wrapped as a Token-2022 NFT and moved to another wallet.
      </InfoRow>
    </div>
  );
}

function Roadmap() {
  const steps: [string, string, boolean][] = [
    ["Devnet v2", "Open to everyone", true],
    ["External audit", "Before mainnet", false],
    ["Mainnet beta", "No date yet", false],
    ["Mainnet v1", "After the beta", false],
  ];
  return (
    <ol className="grid gap-3 sm:grid-cols-4">
      {steps.map(([name, when, live]) => (
        <li key={name} className="rounded-md border border-[var(--border)] p-4">
          <div className="flex items-center gap-2">
            <span
              aria-hidden
              className={`inline-block h-1.5 w-1.5 rounded-full ${live ? "animate-pulse bg-[var(--cyan)]" : "bg-[var(--text-dim)]"}`}
            />
            <span className="text-[14px] font-semibold text-[var(--text)]">{name}</span>
          </div>
          <div className={`mt-1.5 font-mono text-[12px] ${live ? "text-[var(--cyan)]" : "text-[var(--text-secondary)]"}`}>
            {when}
          </div>
        </li>
      ))}
    </ol>
  );
}

function Security({ member }: { member: boolean }) {
  return (
    <div>
      <InfoRow title="Open source">
        The trading program, risk engine, SDK, indexer and this app are public under Apache 2.0 at{" "}
        <ExtLink href="https://github.com/dcccrypto">github.com/dcccrypto</ExtLink>.
      </InfoRow>
      <InfoRow title="Formal verification">
        The risk engine and program are checked with Kani, a model checker that proves a property holds for every
        possible input rather than only the cases a test happens to try.
      </InfoRow>
      <InfoRow title="External audit">Planned before mainnet; no date yet.</InfoRow>
      {member && (
        <InfoRow title="Signing in is safe">
          The wallet path asks you to sign a short message, never a transaction. No gas, no token approvals, and we
          never see your private key.
        </InfoRow>
      )}
    </div>
  );
}

function Origin() {
  return (
    <div className="space-y-3 text-[13.5px] leading-[1.7]">
      <p>
        Percolator began as an open-source perpetual futures risk engine and reference program by{" "}
        <span className="text-[var(--text)]">Anatoly Yakovenko</span>, co-founder of Solana (
        <ExtLink href="https://github.com/aeyakovenko/percolator-prog">aeyakovenko/percolator-prog</ExtLink>).
      </p>
      <p>
        We forked it and built it into a product: per-market LP vaults and transferable NFT positions, plus the
        SDK, indexer, keepers and this app around it.
      </p>
      <p className="text-[var(--text)]">
        Our co-founders won 6 of the 7 public bounties he posted for Percolator.
      </p>
    </div>
  );
}

function Updates() {
  return (
    <div>
      <InfoRow title="Wallet signups">
        We may send a memo-only transaction from our project wallet for major news. It carries a short message and
        a link, no value and no approval request.
      </InfoRow>
      <InfoRow title="Email signups">An email when mainnet opens. No marketing campaigns.</InfoRow>
    </div>
  );
}

function FAQ({ member }: { member: boolean }) {
  const mainnet: [string, React.ReactNode] = [
    "When does mainnet open?",
    <>There is no date yet. An external audit comes first, and we&apos;ll announce mainnet on X{mainnetSignupOffered() ? " and by email to those who asked" : ""}.</>,
  ];
  const noMail: [string, React.ReactNode] = [
    "I asked to be told about mainnet, and no mail came",
    <>
      Look in spam first. If it isn&apos;t there, enter your address once more, or write to{" "}
      <a href="mailto:contact@percolator.trade" className="text-[var(--accent)] hover:underline">
        contact@percolator.trade
      </a>
      . A mailbox gets at most one such mail a month, and we write to you about mainnet only after you press its
      button. If you gave us your address before 2027, you are on the list and get no new mail.
    </>,
  ];
  const different: [string, React.ReactNode] = [
    "How is this different from other perp exchanges?",
    <>
      On most perp venues, the venue decides which markets exist. On Percolator, anyone can launch a market for
      any SPL token with a supported DEX pool.
    </>,
  ];
  const forMembers: [string, React.ReactNode][] = [
    [
      "How do I see my place and my code?",
      <>
        Sign in the way you signed up. Wallet: connect it and sign once, which is free and sends nothing on chain.
        Email: enter the address and a 6-digit code.
      </>,
    ],
    [
      "How do I leave the waitlist?",
      <>
        Message <ExtLink href="https://x.com/percolatortrade">@percolatortrade</ExtLink> on X or email{" "}
        <a href="mailto:contact@percolator.trade" className="text-[var(--accent)] hover:underline">
          contact@percolator.trade
        </a>
        .
      </>,
    ],
  ];
  const items = [
    mainnet,
    ...(mainnetSignupOffered() ? [noMail] : []),
    ...(member ? forMembers : []),
    different,
  ];
  return (
    <div>
      {items.map(([q, a]) => (
        <details
          key={q}
          className="group border-b border-[var(--border)] py-3.5 first:pt-0 last:border-b-0 last:pb-0 [&_summary::-webkit-details-marker]:hidden"
        >
          <summary className="flex cursor-pointer items-start justify-between gap-4 text-[14px] font-semibold leading-snug text-[var(--text)] transition-colors hover:text-[var(--accent)]">
            <span>{q}</span>
            <span
              aria-hidden
              className="mt-0.5 shrink-0 font-mono text-[15px] leading-none text-[var(--accent)] transition-transform group-open:rotate-45"
            >
              +
            </span>
          </summary>
          <div className="mt-2.5 max-w-3xl text-[13.5px] leading-[1.65] text-[var(--text-secondary)]">{a}</div>
        </details>
      ))}
    </div>
  );
}

// ============================================================================
// FOOTER — status pill + contacts, mono-styled (waitlist count intentionally
// hidden from the public page)
// ============================================================================

function Footer() {
  return (
    <div className="mt-24 grid gap-y-3 border-t border-[var(--border)] pt-6 sm:flex sm:items-center sm:justify-between">
      <div className="flex items-center gap-3 font-mono">
        <span className="inline-block h-1.5 w-1.5 animate-pulse rounded-full bg-[var(--cyan)]" />
        <span className="text-[10.5px] uppercase tracking-[0.18em] text-[var(--text-secondary)]">
          devnet v2 live · mainnet: no date yet
        </span>
      </div>
      <div className="font-mono text-[11.5px]">
        <a
          href="https://x.com/percolatortrade"
          target="_blank"
          rel="noopener noreferrer"
          className="text-[var(--text-secondary)] transition-colors hover:text-[var(--accent)]"
        >
          @percolatortrade
        </a>
        <span className="mx-2 text-[var(--text-dim)]">·</span>
        <a
          href="mailto:contact@percolator.trade"
          className="text-[var(--text-secondary)] transition-colors hover:text-[var(--accent)]"
        >
          contact@percolator.trade
        </a>
        <span className="mx-2 text-[var(--text-dim)]">·</span>
        <a
          href="https://github.com/dcccrypto"
          target="_blank"
          rel="noopener noreferrer"
          className="text-[var(--text-secondary)] transition-colors hover:text-[var(--accent)]"
        >
          github
        </a>
      </div>
    </div>
  );
}

