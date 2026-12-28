"use client";
/** A page that stopped, or is not there: what happened in one line, that nothing was lost, and the next step. The number for a report, if there is one, stands under it. */
import { useEffect, type FC, type ReactNode } from "react";
import * as Sentry from "@/lib/obs/sentry-later";
import { reportClientError } from "@/lib/obs/client-error-browser";
import { Button, ButtonLink } from "../kit";

export const Fault: FC<{ title: string; children: ReactNode; actions: ReactNode }> = ({ title, children, actions }) => (
  <div className="mx-auto flex min-h-[60vh] w-full max-w-[460px] flex-col items-start justify-center gap-1.5 px-4 py-10">
    <img src="/images/logo-icon.png" alt="" width={32} height={32} className="mb-2" />
    <h1 className="font-display text-title font-medium text-ink">{title}</h1>
    <div className="text-soft">{children}</div>
    <div className="mt-4 flex flex-wrap gap-2">{actions}</div>
  </div>
);
export const PageFault: FC<{ error: Error & { digest?: string }; reset: () => void; /** which page, for the report */ where: string; back?: { href: string; label: string } }> = ({ error, reset, where, back = { href: "/markets", label: "All markets" } }) => {
  useEffect(() => {
    console.error(`[${where}]`, error);
    reportClientError(error, "boundary");
    Sentry.captureException(error, { tags: { errorBoundary: where } });
  }, [error, where]);
  return (
    <Fault title="This page stopped" actions={<><Button kind="act" onClick={reset}>Try again</Button><ButtonLink href={back.href}>{back.label}</ButtonLink></>}>
      <p>Your money and your positions are on the chain and are not touched by this. If you had just sent a transaction, check your portfolio before repeating it.</p>
      {/* never error.message: it is a developer's text. The console and the report have it */}
      {error.digest ? <p className="mt-2 text-label">For a report: <span className="fig">{error.digest}</span></p> : null}
    </Fault>
  );
};
