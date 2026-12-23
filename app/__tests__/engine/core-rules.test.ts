// @vitest-environment node
/** NEXT_PUBLIC_LEAN_CORE_RULES: parsing, the words for each rule, and the early deposit refusal. */
import { describe, it, expect, vi, afterEach } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { Keypair } from "@solana/web3.js";
import { deploymentFromManifest } from "@percolator/lean";
import { assertCoreRules, parseAppCoreRules, vaultDepositBlocked, VAULT_DEPOSIT_QUEUED } from "@/lib/engine/core-rules";
import { LeanAdapter } from "@/lib/engine/lean";
import type { LegHealth } from "@/lib/engine/leg-health-types";
import { FixtureConnection, loadFixture } from "./helpers/fixture-connection";

afterEach(() => { vi.unstubAllEnvs(); vi.resetModules(); });

const copyFor = async (rules: string) => { vi.stubEnv("NEXT_PUBLIC_LEAN_CORE_RULES", rules); vi.resetModules(); return import("@/lib/engine/leg-health-copy"); };
const leg = (o: Partial<LegHealth>): LegHealth => ({ legIndex: 0, market: "M", side: "long", equity: 2_000_000n, maintenance: 5_000_000n, surplus: -3_000_000n, liquidatable: true, bankrupt: false, liqPrice: 90_000_000n, liqPriceTogether: 90_000_000n, liqDistanceBps: 0n, liqDistanceTogetherBps: 0n, status: "liquidatable", ...o });
const account = { equity: 30_000_000n, maintenance: 9_000_000n, looksFine: true };

describe("core rules", () => {
  it("unset is leg-v1; an unknown value is an error, never silently leg-v1", () => {
    expect(parseAppCoreRules(undefined)).toBe("leg-v1");
    expect(parseAppCoreRules("")).toBe("leg-v1");
    expect(parseAppCoreRules("portfolio-v1")).toBe("portfolio-v1");
    expect(() => parseAppCoreRules("portfolio")).toThrow(/must be/);
  });
  it("a manifest that names other rules than the build stops the app; one that names none is taken as it is", () => {
    for (const [m, build, ok] of [[{ coreRules: "portfolio-v1" }, "portfolio-v1", true], [{ coreRules: "portfolio-v1" }, "", false], [{ coreRules: "leg-v1" }, "portfolio-v1", false], [{ coreRules: "leg-v1" }, "", true], [{}, "portfolio-v1", true]] as const) {
      vi.stubEnv("NEXT_PUBLIC_LEAN_CORE_RULES", build); const f = () => assertCoreRules(m); if (ok) expect(f).not.toThrow(); else expect(f).toThrow(/manifest says coreRules/);
    }
  });
  it("leg-v1 words are the ones it always used", async () => {
    const c = await copyFor("leg-v1");
    expect(c.ACCOUNT_MM_HINT).toContain("not when the total does");
    expect(c.healthFigures(leg({}))).toBe("$2.00 of $5.00 needed");
    expect(c.hiddenRiskText(leg({}), "BTC", account)).toContain("Each position is judged on its own");
  });
  it("portfolio-v1 words name both tests and never claim each position is judged alone", async () => {
    const c = await copyFor("portfolio-v1");
    expect(c.ACCOUNT_MM_HINT).toContain("half of its own maintenance margin");
    expect(c.healthFigures(leg({ basis: "account" }))).toBe("Account: $2.00 of $5.00 needed");
    expect(c.healthFigures(leg({ basis: "half" }))).toBe("Position: $2.00, minimum $5.00");
    for (const t of [c.hiddenRiskText(leg({ basis: "half" }), "BTC", account), c.ACCOUNT_EQUITY_HINT, c.POSITION_HEALTH_HINT, c.LIQ_PRICE_HINT]) expect(t).not.toMatch(/on its own|one position at a time|paid out/);
    expect(c.hiddenRiskText(leg({ basis: "half" }), "BTC", account)).toContain("less than half");
  });
  it("a queued vault exit blocks a deposit before anything is built, under portfolio-v1 only", async () => {
    expect(vaultDepositBlocked(1n, "leg-v1")).toBe(false);
    expect(vaultDepositBlocked(0n, "portfolio-v1")).toBe(false);
    const deployment = deploymentFromManifest(JSON.parse(readFileSync(join(__dirname, "fixtures", "manifest.public.json"), "utf8")));
    const base = new LeanAdapter(new FixtureConnection(loadFixture("opened")).asConnection(), deployment);
    const a = Object.create(base) as LeanAdapter;
    (a as unknown as { receiptOf: unknown }).receiptOf = async () => ({ address: Keypair.generate().publicKey, data: { shares: 10n, pendingWithdrawShares: 5n } });
    const args = { owner: Keypair.generate().publicKey, sourceToken: Keypair.generate().publicKey, amount: 1_000_000n, minSharesOut: 1n };
    await expect(base.planVaultDeposit.call(a, args)).resolves.toBeTruthy();
    vi.stubEnv("NEXT_PUBLIC_LEAN_CORE_RULES", "portfolio-v1");
    await expect(a.planVaultDeposit(args)).rejects.toThrow(VAULT_DEPOSIT_QUEUED);
  });
});
