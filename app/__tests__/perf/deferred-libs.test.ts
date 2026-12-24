import { beforeEach, describe, expect, it, vi } from "vitest";

const gsap = { to: vi.fn() };
const sentry = { init: vi.fn(), captureException: vi.fn(), captureRouterTransitionStart: vi.fn() };
vi.mock("gsap", () => ({ default: gsap }));
vi.mock("@sentry/nextjs", () => sentry);

const flush = () => new Promise((r) => setTimeout(r, 20));

describe("gsap on demand", () => {
  beforeEach(() => vi.resetModules());

  it("runs when the library arrives, then at once", async () => {
    const { withGsap } = await import("@/lib/gsap-lazy");
    const run = vi.fn();
    withGsap(run);
    expect(run).not.toHaveBeenCalled();
    await flush();
    expect(run).toHaveBeenCalledWith(gsap);
    const again = vi.fn();
    withGsap(again);
    expect(again).toHaveBeenCalledWith(gsap);
  });

  it("a cancelled call never runs", async () => {
    const { withGsap } = await import("@/lib/gsap-lazy");
    const run = vi.fn();
    withGsap(run)();
    await flush();
    expect(run).not.toHaveBeenCalled();
  });
});

describe("Sentry on demand", () => {
  beforeEach(() => { vi.resetModules(); vi.clearAllMocks(); vi.unstubAllEnvs(); });

  it("without a DSN the client never starts it", async () => {
    vi.stubEnv("NEXT_PUBLIC_SENTRY_DSN", "");
    await import("@/instrumentation-client");
    window.dispatchEvent(new Event("load"));
    await new Promise((r) => setTimeout(r, 1_700));
    expect(sentry.init).not.toHaveBeenCalled();
  });

  it("an error thrown before the SDK is here is sent once it is", async () => {
    vi.stubEnv("NEXT_PUBLIC_SENTRY_DSN", "https://key@o1.ingest.sentry.io/1");
    await import("@/instrumentation-client");
    const early = new Error("early");
    window.dispatchEvent(new ErrorEvent("error", { error: early }));
    expect(sentry.captureException).not.toHaveBeenCalled();
    window.dispatchEvent(new Event("load"));
    await new Promise((r) => setTimeout(r, 1_700));
    expect(sentry.init).toHaveBeenCalledTimes(1);
    expect(sentry.captureException).toHaveBeenCalledWith(early);
  });
});
