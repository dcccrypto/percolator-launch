import { NextResponse } from "next/server";
import { selftestAllowed } from "@/lib/obs/selftest-gate";

export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  if (!selftestAllowed(req.headers.get("x-obs-token"), process.env.OBS_SELFTEST_TOKEN)) {
    return new NextResponse("Not Found", { status: 404 });
  }
  const kind = new URL(req.url).searchParams.get("kind");
  const stamp = new Date().toISOString();
  if (kind === "throw") throw new Error(`obs-selftest: injected server error ${stamp}`);
  if (kind === "reject") {
    // Deliberately unhandled; Sentry's global handler reports it.
    void Promise.reject(new Error(`obs-selftest: injected unhandled rejection ${stamp}`));
    return NextResponse.json({ ok: true, kind });
  }
  if (kind === "message") {
    const { Sentry } = await import("@/lib/obs/sentry-server");
    const id = Sentry.captureMessage(`obs-selftest: injected message ${stamp}`);
    await Sentry.flush(2000);
    return NextResponse.json({ ok: true, kind, eventId: id });
  }
  return NextResponse.json({ error: "kind must be throw|reject|message" }, { status: 400 });
}
