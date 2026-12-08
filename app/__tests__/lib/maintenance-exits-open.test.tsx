/**
 * v22dev item 15: the maintenance switch never blocks an exit, and the incident banner can be switched at runtime.
 *
 * - Risk-increasing hooks call assertOpensAllowed() (source scan below); exit paths never reference the pause.
 * - The runtime incident (/api/incident -> setRuntimeIncident) merges with the build-time env.
 * - The runtime JSON is validated; anything malformed reads as "no incident".
 */
import { describe, it, expect, vi, afterEach } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { render, screen, act } from "@testing-library/react";
import {
  assertOpensAllowed,
  getMaintenanceConfig,
  MaintenanceError,
  MAX_INCIDENT_MESSAGE_CHARS,
  parseRuntimeIncident,
  setRuntimeIncident,
  DEFAULT_MAINTENANCE_MESSAGE,
} from "@/lib/maintenance";
import { incidentSourceUrl, readIncident, resetIncidentMemo } from "@/lib/incident-source";
import { humanizeError, userFacingMessage } from "@/lib/errorMessages";
import { resolveUserMessage } from "@/lib/limits/user-message";
import { isPositionReducing } from "@/hooks/useTrade";
import { MaintenanceBanner, pollIncidentOnce } from "@/components/layout/MaintenanceBanner";

const APP = join(__dirname, "..", "..");
const src = (rel: string) => readFileSync(join(APP, rel), "utf8");

afterEach(() => {
  vi.unstubAllEnvs();
  setRuntimeIncident(null);
  resetIncidentMemo();
});

describe("exits are never paused (source contract)", () => {
  // Every risk-increasing entry point checks the pause before anything is built or signed.
  const RISK = [
    "hooks/useFirstTrade.ts",
    "hooks/useDeposit.ts",
    "hooks/useInitUser.ts",
    "hooks/useCreateMarket.ts",
    "hooks/useInsuranceLP.ts",
    "hooks/useJuniorTranche.ts",
    "hooks/useStakeFirstLoss.ts",
    "hooks/useBondV22.ts",
    "hooks/useStakeDepositByPool.ts",
    "hooks/useStakeDepositJunior.ts",
    "hooks/useTrade.ts",
  ];
  // Close / reduce / withdraw / claim paths, and the shared sender: none may reference the pause.
  const EXITS = [
    "lib/tx.ts",
    "hooks/useWithdraw.ts",
    "hooks/useClosePosition.ts",
    "hooks/useResolvedExit.ts",
    "hooks/useCreatorClaim.ts",
    "hooks/useStakeWithdrawByPool.ts",
    "hooks/useCloseTradingAccount.ts",
    "hooks/useRecoverToStakers.ts",
    "hooks/useBurnPositionNft.ts",
    "hooks/useEmergencyBurn.ts",
    "hooks/useEarnExitV22.ts",
    "hooks/useAdlWindDown.ts",
    "hooks/useStaleResolve.ts",
    "lib/limits/rebalance-close.ts",
  ];
  it.each(RISK)("%s checks the pause", (f) => {
    expect(src(f)).toMatch(/assertOpensAllowed\(\)/);
  });
  it.each(EXITS)("%s never references the pause", (f) => {
    expect(src(f)).not.toMatch(/assertOpensAllowed|MaintenanceError|getMaintenanceConfig|blockWrites/);
  });
  it("files with both deposit and withdraw paths guard only the deposit", () => {
    const lp = src("hooks/useInsuranceLP.ts");
    expect(lp.match(/assertOpensAllowed\(\)/g)).toHaveLength(1);
    const dep = lp.indexOf("const deposit = useCallback");
    expect(lp.indexOf("assertOpensAllowed()")).toBeGreaterThan(dep);
    expect(lp.indexOf("assertOpensAllowed()")).toBeLessThan(lp.indexOf("useCallback", dep + 30));
    expect(src("hooks/useJuniorTranche.ts")).toMatch(/if \(kind === 'deposit'\) assertOpensAllowed\(\)/);
    expect(src("hooks/useBondV22.ts").match(/assertOpensAllowed\(\)/g)).toHaveLength(1);
  });
  it("useTrade lets a close (exit flag) or a reducing order through; useClosePosition sets the flag", () => {
    expect(src("hooks/useTrade.ts")).toMatch(/if \(!params\.exit && !isPositionReducing\(takerBeforeQ, params\.size\)\) assertOpensAllowed\(\);/);
    expect(src("hooks/useClosePosition.ts")).toMatch(/exit: true/);
  });
});

describe("isPositionReducing (only used to let an order through the pause)", () => {
  it.each([
    [10n, -10n, true],
    [10n, -4n, true],
    [-10n, 3n, true],
    [10n, -11n, false], // flips: opens the other side
    [10n, 1n, false], // grows
    [0n, -1n, false], // flat: an open
    [null, -1n, false], // unknown: treated as an open
    [10n, 0n, false],
  ] as const)("before %s, order %s -> %s", (before, size, want) => {
    expect(isPositionReducing(before, size)).toBe(want);
  });
});

describe("runtime incident (no redeploy)", () => {
  it("NEGATIVE CONTROL: nothing set -> off", () => {
    expect(getMaintenanceConfig()).toEqual({ active: false, message: DEFAULT_MAINTENANCE_MESSAGE, blockWrites: false });
    expect(() => assertOpensAllowed()).not.toThrow();
  });
  it("a runtime incident turns on the banner and, with pauseOpens, the opens pause", () => {
    setRuntimeIncident({ active: true, message: "Price feed delayed.", pauseOpens: false });
    expect(getMaintenanceConfig()).toEqual({ active: true, message: "Price feed delayed.", blockWrites: false });
    expect(() => assertOpensAllowed()).not.toThrow();
    setRuntimeIncident({ active: true, message: "Price feed delayed.", pauseOpens: true });
    expect(getMaintenanceConfig().blockWrites).toBe(true);
    expect(() => assertOpensAllowed()).toThrow(MaintenanceError);
  });
  it("runtime off never overrides a build-time pause", () => {
    vi.stubEnv("NEXT_PUBLIC_MAINTENANCE", "1");
    vi.stubEnv("NEXT_PUBLIC_MAINTENANCE_BLOCK_WRITES", "1");
    setRuntimeIncident({ active: false, message: null, pauseOpens: false });
    expect(getMaintenanceConfig().blockWrites).toBe(true);
  });
  it("parseRuntimeIncident: malformed reads as off, message capped", () => {
    for (const bad of [null, "x", 1, [], {}, { active: "true" }, { active: 1, pauseOpens: true }]) {
      expect(parseRuntimeIncident(bad)).toEqual({ active: false, message: null, pauseOpens: false });
    }
    expect(parseRuntimeIncident({ active: true })).toEqual({ active: true, message: null, pauseOpens: false });
    expect(parseRuntimeIncident({ active: true, pauseOpens: "yes" }).pauseOpens).toBe(false);
    expect(parseRuntimeIncident({ active: true, message: "a".repeat(5000) }).message).toHaveLength(MAX_INCIDENT_MESSAGE_CHARS);
  });
  it("the MaintenanceError copy says exits still work, through every resolver", () => {
    const e = new MaintenanceError();
    expect(e.message).toMatch(/still close, reduce, withdraw and claim/);
    expect(e.message).not.toMatch(/may still have gone through/);
    expect(humanizeError(e.message)).toBe(e.message);
    expect(userFacingMessage(e)).toBe(e.message);
    const u = resolveUserMessage(e, {});
    expect(u.kind).toBe("maintenance");
    expect(u.body).toBe(e.message);
  });
});

describe("incident source (server)", () => {
  it("only an https INCIDENT_CONFIG_URL is used", () => {
    expect(incidentSourceUrl({})).toBeNull();
    expect(incidentSourceUrl({ INCIDENT_CONFIG_URL: "  " })).toBeNull();
    expect(incidentSourceUrl({ INCIDENT_CONFIG_URL: "http://example.com/i.json" })).toBeNull();
    expect(incidentSourceUrl({ INCIDENT_CONFIG_URL: "file:///etc/passwd" })).toBeNull();
    expect(incidentSourceUrl({ INCIDENT_CONFIG_URL: "not a url" })).toBeNull();
    expect(incidentSourceUrl({ INCIDENT_CONFIG_URL: "https://example.com/i.json" })).toBe("https://example.com/i.json");
  });
  it("reads and validates the JSON; failures read as off; memoised briefly", async () => {
    const ok = vi.fn().mockResolvedValue(new Response(JSON.stringify({ active: true, message: "m", pauseOpens: true })));
    expect(await readIncident("https://x/i.json", ok as never, 1_000)).toEqual({ active: true, message: "m", pauseOpens: true });
    expect(await readIncident("https://x/i.json", ok as never, 2_000)).toEqual({ active: true, message: "m", pauseOpens: true });
    expect(ok).toHaveBeenCalledTimes(1);
    resetIncidentMemo();
    const down = vi.fn().mockRejectedValue(new Error("timeout"));
    expect((await readIncident("https://x/i.json", down as never)).active).toBe(false);
    resetIncidentMemo();
    const bad = vi.fn().mockResolvedValue(new Response("{not json"));
    expect((await readIncident("https://x/i.json", bad as never)).active).toBe(false);
    resetIncidentMemo();
    const big = vi.fn().mockResolvedValue(new Response(JSON.stringify({ active: true, message: "a".repeat(10_000) })));
    expect((await readIncident("https://x/i.json", big as never)).active).toBe(false);
    resetIncidentMemo();
    const e500 = vi.fn().mockResolvedValue(new Response("{}", { status: 500 }));
    expect((await readIncident("https://x/i.json", e500 as never)).active).toBe(false);
    expect(await readIncident(null)).toEqual({ active: false, message: null, pauseOpens: false });
  });
});

describe("MaintenanceBanner reads the runtime incident", () => {
  it("shows the runtime message and the exits-open line when opens are paused", async () => {
    const f = vi.fn().mockResolvedValue(new Response(JSON.stringify({ active: true, message: "Keeper delayed.", pauseOpens: true })));
    vi.stubGlobal("fetch", f);
    render(<MaintenanceBanner />);
    await act(async () => {
      await pollIncidentOnce(f as never);
    });
    expect(screen.getByTestId("maintenance-banner").textContent).toBe("Keeper delayed. You can still close, reduce, withdraw and claim.");
    expect(screen.getByTestId("maintenance-banner").getAttribute("data-block-writes")).toBe("1");
    vi.unstubAllGlobals();
  });
  it("a failed poll keeps the last state", async () => {
    setRuntimeIncident({ active: true, message: "Still on.", pauseOpens: false });
    await pollIncidentOnce(vi.fn().mockRejectedValue(new Error("offline")) as never);
    expect(getMaintenanceConfig().message).toBe("Still on.");
  });
});
