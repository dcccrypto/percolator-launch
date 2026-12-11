/**
 * ux-1209 F9: "The market is catching up with the latest prices. New positions wait until it has." gave a first-timer
 * no idea how long, whether to refresh, or whether anything is wrong (devnet crank lag on a new or quiet market).
 */
import { describe, it, expect } from "vitest";
import { PRICE_CATCHING_UP } from "@/lib/limits/price-stall";
import { marketHeaderStatus } from "@/lib/market-header-status";

describe("catching-up copy (F9)", () => {
  it("says what is happening and that the ticket unlocks by itself", () => {
    expect(PRICE_CATCHING_UP.body).toMatch(/catching up/i);
    expect(PRICE_CATCHING_UP.body).not.toMatch(/minute|seconds?|usually/i); // no duration promise (market-health-p0-honesty)
    expect(PRICE_CATCHING_UP.body).toMatch(/unlock once it has/);
    expect(PRICE_CATCHING_UP.body).not.toMatch(/by themselves/); // r2 I: the unlock needs the crank
    expect(PRICE_CATCHING_UP.body).not.toMatch(/no need to refresh/i); // RC12: it sits next to a Reconnecting bar
  });
  it("never promises that closing works while the engine is behind (the close form waits too)", () => {
    expect(PRICE_CATCHING_UP.body).not.toMatch(/clos/i);
    // council r1 #10: names no cause (the loss-stale lock can be on while the price is fresh)
    expect(PRICE_CATCHING_UP.body).not.toMatch(/pause in updates/);
  });
  it("the header status uses the same words", () => {
    const st = marketHeaderStatus({ badges: [{ id: "loss-stale", label: "" }] } as never, Date.now(), { oracleStale: false, priceAgeSecs: 5 } as never);
    expect(st?.body).toBe(PRICE_CATCHING_UP.body);
  });
});
