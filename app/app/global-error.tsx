"use client";

import "./globals.css";
import * as Sentry from "@/lib/obs/sentry-later";
import { reportClientError } from "@/lib/obs/client-error-browser";
import { useEffect } from "react";

/**
 * Global error boundary for Next.js App Router.
 * Catches errors that occur during page rendering.
 * Reports to Sentry automatically.
 */
export default function GlobalError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  useEffect(() => {
    // Report to Sentry
    reportClientError(error, "boundary");
    Sentry.captureException(error, {
      tags: {
        errorBoundary: "global",
      },
    });
  }, [error]);

  // the last boundary: the layout itself failed, so nothing of the app's code is used here but its colours
  return (
    <html lang="en">
      {/* the two colours stand here too: the style sheet may be what failed */}
      <body data-theme="dark" style={{ background: "#0a0a0f", color: "#e8e8ee" }}>
        <div className="mx-auto flex min-h-dvh max-w-[460px] flex-col items-start justify-center gap-2 px-4">
          <h1 className="text-title font-medium">Percolator stopped</h1>
          <p className="text-soft">Your money and your positions are on the chain and are not touched by this. If you had just sent a transaction, check your portfolio before repeating it.</p>
          <button data-k="button" type="button" onClick={reset} className="mt-3 h-10 cursor-pointer rounded-btn bg-act px-4 font-medium text-on-act">Try again</button>
          {/* a full load, not a change of route: the app itself is what failed */}
          <a href="/" className="py-2 text-soft underline underline-offset-2 hover:text-ink">Start page</a>
        </div>
      </body>
    </html>
  );
}
