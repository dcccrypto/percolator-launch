import type { Metadata } from "next";
import { cohortCutoff, judgeAccessCode } from "@/lib/playground-access";
import { isDevnetV22Enabled } from "@/lib/v22/flag";
import { Button, ButtonLink } from "@/components/lean/kit";
import { lockedCopy, PLAYGROUND_CHECK_SPOT_URL } from "@/lib/locked-copy";

/**
 * /locked — where the devnet v2 waitlist gate (middleware.ts, PLAYGROUND_GATE_ENABLED)
 * sends anyone without a playground session. Deliberately static and self-contained:
 * no app chrome (ChromeGate hides it), no data fetches, nothing behind the lock.
 */

export const metadata: Metadata = {
  title: "Devnet v2 — waitlist access",
  description: "Devnet v2 is open to the first 1,000 on the Percolator waitlist.",
  robots: { index: false, follow: false },
};

const CHECK_SPOT_URL = PLAYGROUND_CHECK_SPOT_URL;
const WAITLIST_URL = "https://percolator.trade/waitlist";

// Read per request: the judge form shows only while the judge door is open (env, can change without a build).
export const dynamic = "force-dynamic";

export default function LockedPage() {
  const judgeDoorOpen = judgeAccessCode(process.env) !== null;
  const cutoff = cohortCutoff().toLocaleString("en-US");
  const copy = lockedCopy(isDevnetV22Enabled(), cutoff);
  return (
    <div className="mx-auto flex min-h-[100dvh] w-full max-w-[460px] flex-col items-start justify-center gap-1.5 px-4 py-10">
      <img src="/images/logo-icon.png" alt="" width={32} height={32} className="mb-2" />
      <p className="text-label text-soft">{copy.eyebrow}</p>
      <h1 className="font-display text-title font-medium text-ink">{copy.title}</h1>
      <p className="text-soft">{copy.body}</p>
      <div className="mt-4 flex flex-wrap gap-2">
        {copy.requestAccess ? <ButtonLink kind="act" href={copy.requestAccess.href}>{copy.requestAccess.label}</ButtonLink> : null}
        {copy.showWaitlistLinks ? <><ButtonLink here kind="act" href={CHECK_SPOT_URL}>Check my spot</ButtonLink><ButtonLink here href={WAITLIST_URL}>Join the waitlist</ButtonLink></> : null}
      </div>
      {copy.playgroundNote ? (
        <p className="mt-3 text-label text-soft">
          {copy.playgroundNote.before}
          <a href={copy.playgroundNote.link.href} className="text-ink underline underline-offset-2">{copy.playgroundNote.link.label}</a>
          {copy.playgroundNote.after}
        </p>
      ) : null}
      {judgeDoorOpen ? (
        // POST only: the judge code must never ride in a URL (history, logs, Referer). /enter refuses GET ?judge=.
        <form method="post" action="/enter" autoComplete="off" className="mt-6 w-full border-t border-line pt-4">
          <label htmlFor="judge-code" className="mb-1 block text-soft">Judge access code</label>
          <div className="flex gap-2">
            <input id="judge-code" name="judge" type="password" required autoComplete="off" className="h-10 min-w-0 flex-1 rounded-btn border border-line bg-raised px-[11px] text-body text-ink outline-none hover:border-line-strong focus:border-act" />
            <Button type="submit" className="!h-10">Enter</Button>
          </div>
        </form>
      ) : null}
    </div>
  );
}
