/** RC12 LOWs (council r3 #4-#5): landing words, catching-up copy, stalled copy, create-wizard Retry, 0.00 close net. */
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { PRICE_CATCHING_UP, PRICE_STALLED } from "@/lib/limits/price-stall";
import { ORACLE_CHECK_FAILED_COPY } from "@/lib/create-pool-status";
import { closeNetCaveat, closeNetQualifier } from "@/components/trade/ClosePositionForm";

const src = (p: string) => readFileSync(join(__dirname, "../..", p), "utf8");

describe("RC12 copy", () => {
  it("landing: no 'Perps' or 'DEX pool' in the headline or the value sentence", () => {
    const page = src("app/RustPage.tsx");
    const hero = page.slice(page.indexOf("<h1"), page.indexOf("reveal-up\" style={{ animationDelay: \"0.18s\""));
    expect(hero).not.toMatch(/Perps|DEX pool/);
  });
  it("catching-up never says 'no need to refresh' (a Reconnecting bar can be on screen)", () => {
    expect(PRICE_CATCHING_UP.body).not.toMatch(/no need to refresh/i);
  });
  it("stalled copy also covers a market that is settled instead of reopening", () => {
    expect(PRICE_STALLED.body(3600)).toMatch(/settled/i);
    expect(PRICE_STALLED.ticketBody(3600)).toMatch(/settled/i);
  });
  it("'couldn't check' has a Retry wired from the hook to the step", () => {
    expect(ORACLE_CHECK_FAILED_COPY).toMatch(/Retry/);
    expect(src("components/create/StepTokenSelect.tsx")).toContain("token-pool-status-retry");
    expect(src("components/create/CreateMarketWizard.tsx")).toContain("onRetryPoolStatus={quickLaunch.retryOracleResolve}");
    expect(src("hooks/useQuickLaunch.ts")).toMatch(/oracleRetryTick/);
  });
  it("a 0.00 close net with a left-out cost is qualified", () => {
    expect(closeNetQualifier(0n, { netExclSpread: true })).toBe("about ");
    expect(closeNetCaveat(0n, { netExclSpread: true })).toBe("(could be less)");
    expect(closeNetQualifier(0n, {})).toBe("");
    expect(closeNetCaveat(0n, {})).toBe("");
  });
  it("the stale 'at least' comment is gone", () => {
    expect(src("components/trade/ClosePositionForm.tsx")).not.toMatch(/floor \("at least"\)/);
  });
});
