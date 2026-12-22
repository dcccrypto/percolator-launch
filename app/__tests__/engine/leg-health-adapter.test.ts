// @vitest-environment node
/** The adapter carries each position's own health and the account figure, read from a real captured chain state ("opened" fixture). */
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { deploymentFromManifest } from "@percolator/lean";
import { LeanAdapter } from "@/lib/engine/lean";
import { accountFigure, portfolioHealth } from "@/lib/engine/leg-health";
import { FixtureConnection, loadFixture } from "./helpers/fixture-connection";

const deployment = deploymentFromManifest(JSON.parse(readFileSync(join(__dirname, "fixtures", "manifest.public.json"), "utf8")));
const adapter = new LeanAdapter(new FixtureConnection(loadFixture("opened")).asConnection(), deployment);

describe("EngineAccount.health", () => {
  it("every open position has its own health and a liquidation price; the account figure is the old equity", async () => {
    const rows = await adapter.client.findPortfolios();
    const holder = rows.find((r) => r.data.legs.some((l) => l.rawBasis > 0n))!;
    const acct = (await adapter.findAccount(holder.data.owner))!;
    expect(acct.positions.length).toBeGreaterThan(0);
    for (const p of acct.positions) {
      expect(p.health, p.symbol).toBeDefined();
      expect(p.health!.side).toBe(p.side);
      expect(p.health!.maintenance).toBe(p.maintenanceMargin);
      expect(p.marketAddress).toBe(p.health!.market);
      if (p.health!.status !== "unknown") expect(p.health!.liqPrice === null || p.health!.liqPrice > 0n).toBe(true);
    }
    expect(acct.health!.account.equity).toBe(acct.equity);
    expect(acct.health!.account.maintenance).toBe(acct.totalMaintenanceMargin);
    // the stored state reproduces the same figures
    expect(accountFigure(acct.healthState!).equity).toBe(acct.equity);
    expect(portfolioHealth(acct.healthState!).legs.map((l) => l.status)).toEqual(acct.positions.map((p) => p.health!.status));
  });
  it("an account with no open position has no health (nothing to show)", async () => {
    const rows = await adapter.client.findPortfolios();
    const flat = rows.find((r) => !r.data.legs.some((l) => l.rawBasis > 0n));
    if (!flat) return; // the fixture may have none
    const acct = (await adapter.findAccount(flat.data.owner))!;
    expect(acct.health).toBeUndefined();
  });
});
