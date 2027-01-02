// @vitest-environment happy-dom
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

describe("browser reporter", () => {
  let fetchSpy: ReturnType<typeof vi.fn>;
  beforeEach(() => { vi.resetModules(); delete (window as unknown as { __percObs?: unknown }).__percObs; localStorage.clear(); fetchSpy = vi.fn(async () => new Response(null, { status: 204 })); vi.stubGlobal("fetch", fetchSpy); });
  afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs(); });

  it("sends nothing and installs nothing when the switch is off", async () => {
    vi.stubEnv("NEXT_PUBLIC_LEAN_ERROR_FALLBACK", "");
    const add = vi.spyOn(window, "addEventListener");
    const m = await import("@/lib/obs/client-error-browser");
    m.installClientErrorReporter(); m.reportClientError(new Error("boom"), "boundary");
    expect(fetchSpy).not.toHaveBeenCalled(); expect(add).not.toHaveBeenCalled();
  });
  it("on: each distinct error is sent once and scrubbed, noise dropped, never throws", async () => {
    vi.stubEnv("NEXT_PUBLIC_LEAN_ERROR_FALLBACK", "1");
    vi.useFakeTimers();
    try {
      const m = await import("@/lib/obs/client-error-browser");
      m.installClientErrorReporter();
      window.dispatchEvent(new ErrorEvent("error", { error: new Error("bad 2m4oenaj1LGcVt8EbL3TgvpEZAdr9m9YeDxfnm35GHWR") }));
      window.dispatchEvent(new ErrorEvent("error", { error: new Error("bad 2m4oenaj1LGcVt8EbL3TgvpEZAdr9m9YeDxfnm35GHWR") })); // same error again
      m.reportClientError(new Error("User rejected the request."), "rejection");
      await vi.advanceTimersByTimeAsync(2_000); // errors of one moment go together
      expect(fetchSpy).toHaveBeenCalledTimes(1);
      const [url, init] = fetchSpy.mock.calls[0] as [string, { body: string; keepalive: boolean }];
      expect(url).toBe("/api/lean/client-error"); expect(init.keepalive).toBe(true);
      expect(init.body).not.toContain("2m4oenaj1LGcVt8EbL3TgvpEZAdr9m9YeDxfnm35GHWR");
      const sent = JSON.parse(init.body).events;
      expect(sent).toHaveLength(1); expect(sent[0]).toMatchObject({ n: 2, msg: "bad 2m4o…GHWR" });
      fetchSpy.mockImplementation(() => { throw new Error("offline"); });
      expect(() => m.reportClientError(new Error("another failure"), "error")).not.toThrow();
      await vi.advanceTimersByTimeAsync(2_000);
    } finally { vi.useRealTimers(); }
  });
});
