"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { TurnstileGate } from "@/components/waitlist/TurnstileGate";
import { ctaSecondary } from "@/components/waitlist/styles";
import { track } from "@/lib/analytics";
import { ANALYTICS_EVENTS } from "@/lib/analytics-config";

/**
 * "Get told when mainnet opens": one field, one press, no wallet and no code.
 *
 * The answer is the same for an address that is new and one that is on the list
 * already, so the page never tells a stranger which addresses we know.
 */

type State = "idle" | "sending" | "done" | "done-mail-later" | "wrong" | "provider" | "human" | "busy" | "down";

const MESSAGES: Partial<Record<State, string>> = {
  wrong: "That doesn't look like an email address. Check it and press again.",
  provider: "Throwaway addresses don't work here. Use one you keep.",
  human: "We couldn't check that you're a person. Press again; if it stays, reload the page or switch off your ad blocker.",
  busy: "Too many tries from this network today. Try again tomorrow or from another connection.",
  down: "That didn't go through. Press again in a minute.",
};

const EMAIL_SHAPE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const CHECK_WAIT_MS = 30_000;
const ANSWER_WAIT_MS = 20_000;

/**
 * Where the form can work: not on the mainnet app, which is built from the same
 * code but has no list behind it, and not without the key of the person check.
 */
export function mainnetSignupOffered(): boolean {
  if (process.env.NEXT_PUBLIC_DEFAULT_NETWORK?.trim() === "mainnet") return false;
  return Boolean(process.env.NEXT_PUBLIC_TURNSTILE_SITE_KEY) || process.env.NODE_ENV !== "production";
}

export function MainnetSignup() {
  const [email, setEmail] = useState("");
  const [state, setState] = useState<State>("idle");
  // The person check loads Cloudflare's script. It starts when somebody uses the
  // field, so a visitor who only reads loads nothing from a third party for it.
  const [touched, setTouched] = useState(false);
  const [checkRound, setCheckRound] = useState(0);
  const token = useRef<string | null>(null);
  const waiting = useRef<((t: string | null) => void) | null>(null);
  const inFlight = useRef(false);
  const mountedAt = useRef(0);
  useEffect(() => {
    mountedAt.current = performance.now();
    return () => waiting.current?.(null);
  }, []);

  const onToken = useCallback((t: string | null) => {
    token.current = t;
    if (t) waiting.current?.(t);
  }, []);

  const personCheck = useCallback((): Promise<string | null> => {
    if (token.current) return Promise.resolve(token.current);
    return new Promise((resolve) => {
      const done = (t: string | null) => {
        clearTimeout(timer);
        waiting.current = null;
        resolve(t);
      };
      const timer = setTimeout(() => done(null), CHECK_WAIT_MS);
      waiting.current = done;
    });
  }, []);

  const send = useCallback(async (): Promise<State> => {
    const needsCheck = Boolean(process.env.NEXT_PUBLIC_TURNSTILE_SITE_KEY);
    const turnstile_token = needsCheck ? await personCheck() : null;
    if (needsCheck && !turnstile_token) return "human";
    try {
      const res = await fetch("/api/waitlist/signup", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        signal: AbortSignal.timeout(ANSWER_WAIT_MS),
        body: JSON.stringify({
          email: email.trim(),
          referred_by_code: new URL(window.location.href).searchParams.get("referrer") ?? undefined,
          turnstile_token: turnstile_token ?? undefined,
          dwell_ms: Math.round(performance.now() - mountedAt.current),
        }),
      });
      const json = (await res.json().catch(() => null)) as {
        ok?: boolean;
        mail?: string;
        reason?: string;
        captcha?: string;
      } | null;
      if (res.ok && json?.ok) return json.mail === "later" ? "done-mail-later" : "done";
      if (json?.captcha) return "human";
      if (json?.reason === "email") return "wrong";
      if (json?.reason === "provider") return "provider";
      return res.status === 429 ? "busy" : "down";
    } catch {
      return "down";
    }
  }, [email, personCheck]);

  const onSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (inFlight.current) return;
    if (!EMAIL_SHAPE.test(email.trim())) {
      setState("wrong");
      return;
    }
    inFlight.current = true;
    setTouched(true);
    setState("sending");
    const next = await send();
    inFlight.current = false;
    setState(next);
    if (next === "done" || next === "done-mail-later") {
      track(ANALYTICS_EVENTS.WAITLIST_JOINED, { method: "email" });
      return;
    }
    // A token works once: get a fresh one for the next press.
    token.current = null;
    setCheckRound((n) => n + 1);
  };

  const done = state === "done" || state === "done-mail-later";
  const sending = state === "sending";
  const message = MESSAGES[state];

  return (
    <section className="mt-12 max-w-[460px]" aria-labelledby="mainnet-signup-title">
      <h2
        id="mainnet-signup-title"
        className="text-[16px] font-semibold leading-[1.6] text-[var(--text)] sm:text-[17px]"
      >
        Get told when mainnet opens.
      </h2>

      {done ? (
        <div
          role="status"
          className="mt-4 rounded-md border border-[var(--cyan)]/25 bg-[var(--cyan)]/[0.05] p-3.5 text-[13.5px] leading-[1.65] text-[var(--text-secondary)]"
        >
          <p className="font-semibold text-[var(--text)]">You&apos;re on the list.</p>
          <p className="mt-1">
            {state === "done"
              ? "If this address is new, we mail it once, with a button to press (once a month for all spellings of a mailbox). Until you press it we can't write to you about mainnet. No mail after some minutes? Look in spam, then reload this page and enter it again, or write to contact@percolator.trade. Pressed it already, or signed up with this address before 2027? Nothing more to do."
              : "If this address is new, we still have to confirm it by mail, and can't send that right now. Enter it here again tomorrow. Confirmed it already, or signed up with this address before 2027? Nothing more to do."}
          </p>
        </div>
      ) : (
        <form onSubmit={onSubmit} noValidate className="mt-4">
          <div className="flex flex-col gap-2 sm:flex-row">
            <label htmlFor="mainnet-email" className="sr-only">
              Email
            </label>
            {/* 16px on phones: iOS zooms the page into smaller fields. No name: a press
                before the script has loaded must not put the address into the URL. */}
            <input
              id="mainnet-email"
              type="email"
              inputMode="email"
              autoComplete="email"
              placeholder="you@domain.com"
              maxLength={254}
              value={email}
              onFocus={() => setTouched(true)}
              onChange={(e) => {
                setTouched(true);
                setEmail(e.target.value);
                if (!sending) setState("idle");
              }}
              readOnly={sending}
              aria-invalid={state === "wrong" || state === "provider"}
              aria-describedby="mainnet-signup-message mainnet-signup-use"
              className="w-full min-w-0 flex-1 rounded-md border border-[var(--border)] bg-[var(--bg)] px-3 py-2.5 font-mono text-[16px] text-[var(--text)] outline-none transition-colors placeholder:text-[var(--text-muted)] focus:border-[var(--accent)]/50 focus:ring-1 focus:ring-[var(--accent)]/15 sm:text-[13px]"
            />
            <button type="submit" disabled={sending} className={`${ctaSecondary} disabled:opacity-50 sm:w-[140px]`}>
              {sending ? "Sending…" : "Tell me"}
            </button>
          </div>
          {touched && (
            <div className="mt-2">
              <TurnstileGate key={checkRound} onToken={onToken} />
            </div>
          )}
          <p id="mainnet-signup-message" role="alert" className="text-[13px] leading-[1.6] text-[var(--short)]">
            {message}
          </p>
        </form>
      )}

      <p id="mainnet-signup-use" className="mt-3 text-[12.5px] leading-[1.6] text-[var(--text-secondary)]">
        No date yet; an external audit comes first. We use your address to tell you when mainnet opens, and for
        nothing else. To be taken off the list, write to{" "}
        <a href="mailto:contact@percolator.trade" className="text-[var(--accent)] hover:underline">
          contact@percolator.trade
        </a>
        .
      </p>
    </section>
  );
}
