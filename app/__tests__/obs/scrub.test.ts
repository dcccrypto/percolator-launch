import { describe, it, expect } from "vitest";
import { scrubEvent, scrubUrl, buildSentryOptions, IGNORE_ERRORS } from "@/lib/obs/scrub";

describe("scrubUrl", () => {
  it("redacts api-key/token/key params, keeps others", () => {
    expect(scrubUrl("https://x.io/rpc?api-key=SECRET&slab=abc&token=t0&key=k#h")).toBe(
      "https://x.io/rpc?api-key=[redacted]&slab=abc&token=[redacted]&key=[redacted]#h",
    );
  });
  it("leaves urls without query alone", () => {
    expect(scrubUrl("https://x.io/a")).toBe("https://x.io/a");
  });
});

describe("scrubEvent", () => {
  it("strips auth headers, cookies, body, query strings", () => {
    const ev = scrubEvent<any>({
      request: {
        url: "https://a.b/c?token=zzz&x=1",
        query_string: "token=zzz",
        headers: { Authorization: "Bearer s", Cookie: "a=b", "X-Obs-Token": "t", Accept: "*/*" },
        cookies: { a: "b" },
        data: { secret: 1 },
      },
      message: "fail https://rpc/?api-key=ABC123 now",
    })!;
    expect(ev.request!.url).toBe("https://a.b/c?token=[redacted]&x=1");
    expect(ev.request!.query_string).toBeUndefined();
    expect(ev.request!.headers).toEqual({ Accept: "*/*" });
    expect(ev.request!.cookies).toBeUndefined();
    expect(ev.request!.data).toBe("[removed]");
    expect(ev.message).not.toContain("ABC123");
  });
  it("truncates giant strings and drops heavy parts of giant events", () => {
    const big = "x".repeat(500_000);
    const ev = scrubEvent<any>({ message: big, extra: Object.fromEntries(Array.from({ length: 200 }, (_, i) => [`k${i}`, big])), breadcrumbs: [{ message: big }] })!;
    expect((ev.message as string).length).toBeLessThan(2100);
    expect(ev.extra).toBeUndefined();
    expect(ev.breadcrumbs).toBeUndefined();
  });
  it("scrubs breadcrumb urls", () => {
    const ev = scrubEvent<any>({ breadcrumbs: [{ data: { url: "https://r/?api-key=Q" } }] })!;
    expect(JSON.stringify(ev)).not.toContain("=Q");
  });
});

describe("buildSentryOptions", () => {
  it("is null without a DSN (inert)", () => {
    expect(buildSentryOptions({})).toBeNull();
    expect(buildSentryOptions({ dsn: "  " })).toBeNull();
  });
  it("derives environment from network and tags the component", () => {
    const o = buildSentryOptions({ dsn: "https://k@o/1", network: "devnet", release: "abc" })!;
    expect(o.environment).toBe("devnet");
    expect(o.release).toBe("abc");
    expect(o.initialScope.tags).toEqual({ component: "app", network: "devnet" });
    expect(buildSentryOptions({ dsn: "d", network: "mainnet" })!.environment).toBe("production");
    expect(buildSentryOptions({ dsn: "d", network: "devnet", obsEnv: "staging" })!.environment).toBe("staging");
  });
  it("samples errors fully, traces low, no pii", () => {
    const o = buildSentryOptions({ dsn: "d" })!;
    expect(o.sampleRate).toBe(1);
    expect(o.tracesSampleRate).toBeLessThanOrEqual(0.05);
    expect(o.sendDefaultPii).toBe(false);
  });
  it("ignore list matches known noise only", () => {
    const hit = (m: string) => IGNORE_ERRORS.some((r) => (typeof r === "string" ? m.includes(r) : r.test(m)));
    expect(hit("ResizeObserver loop completed with undelivered notifications")).toBe(true);
    expect(hit("User rejected the request.")).toBe(true);
    expect(hit("AbortError: signal aborted")).toBe(true);
    expect(hit("TypeError: x is undefined")).toBe(false);
  });
});

import { findPublicRpcKeyLeaks } from "@/lib/public-env-guard";

describe("public-env-guard and the Sentry DSN", () => {
  it("lets a NEXT_PUBLIC_SENTRY_DSN ingest URL through (public by design) but not look-alikes", () => {
    const dsn = "https://0123abcd@o123.ingest.de.sentry.io/456";
    expect(findPublicRpcKeyLeaks({ NEXT_PUBLIC_SENTRY_DSN: dsn })).toEqual([]);
    expect(findPublicRpcKeyLeaks({ NEXT_PUBLIC_SENTRY_DSN: "https://0123abcd@evil.example/456" })).toHaveLength(1);
    expect(findPublicRpcKeyLeaks({ NEXT_PUBLIC_OTHER: dsn })).toHaveLength(1);
  });
});

import { sentryConnectSrc } from "@/lib/obs/sentry-csp";

describe("sentryConnectSrc", () => {
  it("allows exactly the DSN ingest host, nothing else", () => {
    expect(sentryConnectSrc("https://k@o1.ingest.de.sentry.io/2")).toBe("https://o1.ingest.de.sentry.io ");
    expect(sentryConnectSrc(undefined)).toBe("");
    expect(sentryConnectSrc("https://k@evil.example/2")).toBe("");
    expect(sentryConnectSrc("http://k@o1.ingest.sentry.io/2")).toBe("");
  });
});
