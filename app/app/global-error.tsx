"use client";

import * as Sentry from "@sentry/nextjs";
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

  return (
    <html lang="en">
      <body style={{ margin: 0, background: "#0a0a0f", color: "#e8e8ee" }}>
        <div style={{
          display: "flex",
          flexDirection: "column",
          alignItems: "center",
          justifyContent: "center",
          minHeight: "100vh",
          padding: "2rem",
          textAlign: "center",
          fontFamily: "system-ui, sans-serif"
        }}>
          <h1 style={{ fontSize: "2rem", fontWeight: "bold", marginBottom: "1rem" }}>
            Something went wrong
          </h1>
          {/* never error.message: it is a developer's text. The error report has it */}
          <p style={{ color: "#a0a0ad", marginBottom: "2rem", maxWidth: "28rem" }}>
            This page hit an error. Try again, or go home. If you had just sent a transaction, check your portfolio before repeating it.
          </p>
          <div style={{ display: "flex", gap: "0.75rem" }}>
            <button
              onClick={reset}
              style={{
                padding: "0.75rem 1.5rem",
                border: "1px solid #9945ff",
                borderRadius: "0.25rem",
                background: "transparent",
                color: "inherit",
                cursor: "pointer"
              }}
            >
              Try again
            </button>
            {/* a full load, not a client route change: the app itself is what failed */}
            <a href="/" style={{ padding: "0.75rem 1.5rem", border: "1px solid #33333d", borderRadius: "0.25rem", color: "inherit", textDecoration: "none" }}>
              Go home
            </a>
          </div>
        </div>
      </body>
    </html>
  );
}
