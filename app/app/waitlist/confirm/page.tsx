"use client";

import { useEffect, useState } from "react";
import { ctaPrimary } from "@/components/waitlist/styles";
import { isRowId } from "@/lib/waitlist/mainnet-list";

type State = "reading" | "ready" | "sending" | "done" | "unknown" | "down";

/**
 * Where the button in our mail leads. The id is behind "#", and nothing happens
 * until somebody presses: mail scanners open links by themselves.
 */
export default function ConfirmPage() {
  const [id, setId] = useState("");
  const [state, setState] = useState<State>("reading");
  useEffect(() => {
    const fromLink = window.location.hash.slice(1);
    setId(fromLink);
    setState(isRowId(fromLink) ? "ready" : "unknown");
  }, []);

  const confirm = async () => {
    if (state === "sending") return;
    setState("sending");
    try {
      const res = await fetch("/api/waitlist/confirm", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        signal: AbortSignal.timeout(20_000),
        body: JSON.stringify({ id }),
      });
      setState(res.ok ? "done" : res.status === 404 ? "unknown" : "down");
    } catch {
      setState("down");
    }
  };

  const [title, text] = {
    reading: ["Confirm your address", ""],
    ready: ["Confirm your address", "Press the button and we'll write to you when mainnet opens."],
    sending: ["Confirm your address", "Press the button and we'll write to you when mainnet opens."],
    done: ["Your address is confirmed", "We'll write to you when mainnet opens. There is no date yet; an external audit comes first."],
    unknown: ["This link doesn't work", "Open it straight from our mail. If it still doesn't work, write to contact@percolator.trade."],
    down: ["That didn't go through", "Press again in a minute."],
  }[state];

  return (
    <main className="mx-auto min-h-[calc(100dvh-48px)] max-w-[1100px] px-6 pt-16 pb-24 sm:pt-20">
      <div className="max-w-[460px]">
        <h1
          className="text-[32px] font-bold leading-[1.1] tracking-[-0.02em] text-[var(--text)] sm:text-[40px]"
          style={{ fontFamily: "var(--font-heading)" }}
        >
          {title}
        </h1>
        <p role="status" className="mt-4 text-[16px] leading-[1.6] text-[var(--text-secondary)]">
          {text}
        </p>
        <div className="mt-6 max-w-[280px]">
          {state === "done" || state === "unknown" ? (
            <a className={ctaPrimary} href="/">
              To percolator.trade
            </a>
          ) : (
            <button className={ctaPrimary} onClick={confirm} disabled={state === "reading" || state === "sending"}>
              {state === "sending" ? "Sending…" : "Yes, tell me"}
            </button>
          )}
        </div>
      </div>
    </main>
  );
}
