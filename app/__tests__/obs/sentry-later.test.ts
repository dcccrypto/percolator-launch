/** Sentry comes after the page, and nothing that went wrong before it is lost, doubled or sent unscrubbed. */
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { LATEST_MS, __resetQuietForTest, mainShown } from "@/lib/quiet";
import { __resetSentryLaterForTest, captureException, setUser, source, startSentry } from "@/lib/obs/sentry-later";

const lib = { init: vi.fn(), captureException: vi.fn(), setUser: vi.fn(), captureRouterTransitionStart: vi.fn() };
const load = vi.spyOn(source, "load"), settle = async () => { for (let i = 0; i < 5; i++) await Promise.resolve(); };
beforeEach(() => { vi.useFakeTimers(); vi.stubEnv("NEXT_PUBLIC_SENTRY_DSN", "https://k@o1.ingest.sentry.io/1"); vi.stubEnv("NEXT_PUBLIC_OBS_ENV", "production"); __resetSentryLaterForTest(); __resetQuietForTest(); vi.clearAllMocks(); load.mockImplementation(async () => lib as never); });
afterEach(() => { vi.useRealTimers(); vi.unstubAllEnvs(); __resetSentryLaterForTest(); });
/** as a script of another origin fails: a message and no error object (with an object the test runner reports it as its own once nobody listens) */
const mute = (m: string) => window.dispatchEvent(new ErrorEvent("error", { message: m }));
const boom = (e: Error) => window.dispatchEvent(new ErrorEvent("error", { error: e, message: e.message }));

it("is not fetched before the page's own part stands, and then once", async () => {
  startSentry(); setUser({ id: "u" }); await settle(); expect(load).not.toHaveBeenCalled();
  mainShown(); await settle(); expect(load).toHaveBeenCalledTimes(1); expect(lib.init).toHaveBeenCalledTimes(1); expect(lib.setUser).toHaveBeenCalledWith({ id: "u" });
  captureException(new Error("later")); expect(lib.captureException).toHaveBeenCalledTimes(1); expect(load).toHaveBeenCalledTimes(1);
});
it("comes in the end also on a page that never says it stands", async () => { startSentry(); vi.advanceTimersByTime(LATEST_MS); await settle(); expect(load).toHaveBeenCalledTimes(1); });
it("an error nobody caught, before the library is there, fetches it at once and is handed over once, as not handled", async () => {
  startSentry(); const e = new Error("early"); boom(e); await settle();
  expect(lib.captureException.mock.calls).toEqual([[e, { mechanism: { handled: false } }]]);
  mute("second"); expect(lib.captureException).toHaveBeenCalledTimes(1); // from here on it is Sentry's own listener that hears it
});
it("an error that comes as words only is handed over too", async () => { startSentry(); mute("Script error."); await settle(); expect((lib.captureException.mock.calls[0]![0] as Error).message).toBe("Script error."); });
it("starts with the scrubbing in place", async () => { startSentry(); mainShown(); await settle(); expect(Object.keys(lib.init.mock.calls[0]![0])).toEqual(expect.arrayContaining(["beforeSend", "beforeSendTransaction", "dsn"])); });
it("a library that could not be fetched is asked for again with the next error, and gets both", async () => {
  load.mockRejectedValueOnce(new Error("offline")); startSentry(); captureException(new Error("a")); await settle(); expect(lib.init).not.toHaveBeenCalled();
  captureException(new Error("b")); await settle(); expect(lib.captureException).toHaveBeenCalledTimes(2);
});
it("without a DSN nothing is fetched or kept", async () => { vi.stubEnv("NEXT_PUBLIC_SENTRY_DSN", ""); startSentry(); mute("x"); captureException(new Error("y")); mainShown(); await settle(); expect(load).not.toHaveBeenCalled(); });
