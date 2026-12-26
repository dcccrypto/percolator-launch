// @vitest-environment node
import { describe, it, expect } from "vitest";
import { cleanBatch, cleanEvent, cleanPath, cleanText, shortAddresses } from "@/lib/obs/report/sanitize";
import { txFailure } from "@/lib/obs/report/press";

const ADDR = "2m4oenaj1LGcVt8EbL3TgvpEZAdr9m9YeDxfnm35GHWR";
const SIG = "5VERv8NMvzbJMEkV8xnrLkEaWRtSz9CosKDYjCJjBRnbJLgp8uirBgmQpjKhoR4tjF3ZpRzrFmBV6UjKdiSZkQUW";
const NOW = 1_800_000_000_000;

describe("nothing private is kept", () => {
  it("a wallet address is cut to 4 and 4, also inside a path and a relay name", () => {
    expect(shortAddresses(`for ${ADDR}.`)).toBe("for 2m4o…GHWR.");
    expect(cleanPath(`https://x.example/trade/${ADDR}?owner=${ADDR}#a`)).toBe("x.example/trade/2m4o…GHWR");
    expect(cleanText(`ALARM relay-${ADDR} stale`, 100)).toBe("ALARM relay-2m4o…GHWR stale");
  });
  it("keys, signed bytes, e-mails, internet addresses and query strings never pass", () => {
    const bytes = "Qm9vbS9zaWduYXR1cmUrZGF0YTEyMzQ1Njc4OTBBQkNERUZHSElK+/Zm9v";
    const t = cleanText(`key=abc123secret ${SIG} msg ${bytes} me@example.com from 203.0.113.9 at https://rpc.example/v1?api-key=SECRET99 [${Array(64).fill(7).join(",")}]`, 1000);
    for (const bad of ["abc123secret", SIG, bytes.slice(0, 30), "me@example.com", "203.0.113.9", "SECRET99", "7,7,7,7"]) expect(t).not.toContain(bad);
  });
  it("one line, no control or direction characters, no mention", () => {
    const t = cleanText("a\r\nFAKE [obs] line\u001b[31m\u202e @everyone", 300);
    expect(t).not.toMatch(/[\u0000-\u001f\u007f\u202e]/);
    expect(t).not.toContain("@everyone");
  });
  it("an event keeps only its named fields; unknown kinds, huge numbers and a false signature do not pass", () => {
    const e = cleanEvent({ msg: "x", kind: "rm -rf", level: "panic", ip: "203.0.113.9", cookie: "c", n: 1e12, t: 5, sig: "not a signature", visit: "../../etc", req: { path: `/api/a/${ADDR}`, status: 4_000_000, headers: { a: 1 } } }, NOW)!;
    expect(Object.keys(e).sort()).toEqual(["kind", "level", "msg", "n", "req", "t"]);
    expect(e).toMatchObject({ kind: "error", level: "error", n: 100_000, t: NOW, req: { path: "/api/a/2m4o…GHWR", status: 4999 } });
    expect(cleanEvent({ msg: "could not connect", kind: "ws", req: { path: "x.example", status: 1006 } }, NOW)!.req!.status).toBe(1006);
    expect(cleanEvent({ msg: "x", sig: SIG }, NOW)!.sig).toBe(SIG);
  });
  it("a batch is bounded and must be one", () => {
    expect(cleanBatch({ v: 2, events: [{ msg: "a" }] })).toBeNull();
    expect(cleanBatch({ v: 1, events: [] })).toBeNull();
    expect(cleanBatch("x")).toBeNull();
    expect(cleanBatch({ v: 1, events: Array.from({ length: 100 }, () => ({ msg: "a" })) })!.events).toHaveLength(25);
  });
});

describe("what stopped a transaction", () => {
  const err = (message: string, extra: Record<string, unknown> = {}) => Object.assign(new Error(message), extra);
  it("names the stage, the program's error and the signature", () => {
    expect(txFailure(err("User rejected the request."))).toMatchObject({ stage: "wallet", code: "declined" });
    expect(txFailure(err("refused", { name: "SimulationRefusal", logs: ["Program x failed: custom program error: 0x415"] }))).toMatchObject({ stage: "simulate", code: "1045" });
    expect(txFailure(err(`Confirmation timeout after 60s. Check explorer: ${SIG}`))).toMatchObject({ stage: "confirm", sig: SIG });
    expect(txFailure(err("fetch failed"))).toMatchObject({ stage: "send", code: null });
    expect(txFailure(err("stopped", { name: "TxCancelledError" }))).toBeNull();
  });
});
