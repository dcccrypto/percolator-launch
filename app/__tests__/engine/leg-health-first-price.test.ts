// @vitest-environment node
/**
 * Accounts with several positions, taken from random runs of the real programs (fixtures/leg-health/fuzz_multi_leg.json: which positions the upgraded Core let a
 * keeper liquidate, and which not). Checked here: the liquidation price on screen is the FIRST one going away from the mark, and what the adapter feeds the rule.
 */
import { afterEach, describe, it, expect, vi } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { PublicKey } from "@solana/web3.js";
import { deploymentFromManifest, marketState, portfolioState, type MktState } from "@percolator/lean";
import { LeanAdapter } from "@/lib/engine/lean";
import { legHealth, moveMarketTo, scenarioMove, type HealthInput } from "@/lib/engine/leg-health";
import { FixtureConnection, loadFixture } from "./helpers/fixture-connection";

const read = (f: string) => JSON.parse(readFileSync(join(__dirname, "fixtures", f), "utf8"));
interface Case { name: string; slot: string; markets: Record<string, string>; portfolios: { key: string; b64: string; accepted: string[]; refused: string[] }[] }
const cases = (read("leg-health/fuzz_multi_leg.json") as { cases: Case[] }).cases;
const b = (s: string) => Buffer.from(s, "base64");
const marketsOf = (c: Case) => new Map<string, MktState>(Object.entries(c.markets).map(([k, x]) => [k, marketState(k, b(x))]));
const openLegs = (i: HealthInput) => i.portfolio.legs.filter((l) => l.side !== 0 && l.rawBasis > 0n);

describe("the liquidation price is the first one", () => {
  for (const rules of ["leg-v1", "portfolio-v1"] as const) for (const together of [false, true]) {
    it(`${rules}, ${together ? "all markets move together" : "only this market moves"}: nothing nearer liquidates, that price does`, () => {
      let checked = 0;
      for (const c of cases) for (const pf of c.portfolios) {
        const i: HealthInput = { portfolio: portfolioState(pf.key, b(pf.b64)), markets: marketsOf(c), curSlot: BigInt(c.slot), rules };
        for (const l of openLegs(i)) {
          const h = legHealth(i, l.index), what = `${c.name} ${pf.key} leg ${l.index}`;
          if (h.status === "unknown" || h.liquidatable) continue;
          const mark = i.markets.get(l.market)!.markPrice, long = l.side === 1, shown = together ? h.liqPriceTogether : h.liqPrice;
          // the markets really moved there, and then the plain question "liquidatable now?"
          const at = (p: bigint) => {
            const move = scenarioMove(i.markets, l.market, p, together, rules);
            const markets = new Map([...i.markets].map(([k, m]) => { const to = move(k, m); return [k, to === null ? m : moveMarketTo(m, to, i.curSlot)] as const; }));
            return legHealth({ ...i, markets }, l.index, { prices: false }).liquidatable;
          };
          for (let n = 1n; n <= 250n; n++) {
            const p = long ? mark - (mark * n) / 500n : mark + (mark * n) / 500n;
            if (shown !== null && (long ? p <= shown : p >= shown)) break;
            if (at(p)) expect.fail(`${what}: liquidatable at ${p}, the screen says ${shown} (mark ${mark})`);
          }
          if (shown !== null) expect([at(shown), at(long ? shown + 1n : shown - 1n)], what).toEqual([true, false]);
          checked++;
        }
      }
      expect(checked).toBeGreaterThan(100);
    });
  }

  it("two shorts that a joint move of 6 % liquidates are 'near', not 'ok' (the old search said 36.5 %)", () => {
    const c = cases.find((x) => x.name === "fuzz-4-2")!;
    const pf = c.portfolios.find((x) => x.key === "Cf2mC4MBF8UwQoyoyE4VLCK7ToMLNADfznU4p1v3hJ41")!;
    const h = legHealth({ portfolio: portfolioState(pf.key, b(pf.b64)), markets: marketsOf(c), curSlot: BigInt(c.slot), rules: "portfolio-v1" }, 0);
    expect(h.status).toBe("near");
    expect(h.liqDistanceTogetherBps! > 500n && h.liqDistanceTogetherBps! <= 600n).toBe(true);
  });
});

describe("cheap markets: a price of a few atoms moves in whole atoms, so the rule can hold for two or three prices only", () => {
  const big = (x: unknown): unknown => Array.isArray(x) ? x.map(big) : x && typeof x === "object" ? Object.fromEntries(Object.entries(x).map(([k, v]) => [k, big(v)])) : typeof x === "string" && /^-?\d+n$/.test(x) ? BigInt(x.slice(0, -1)) : x;
  const cheap = (big(read("leg-health/cheap_markets.json")) as { cases: { c: number; rules: "leg-v1" | "portfolio-v1"; leg: number; first: bigint; slot: bigint; portfolio: HealthInput["portfolio"]; markets: MktState[] }[] }).cases;
  it.each(cheap.map((x) => [x.c, x.rules, x] as const))("account %s, %s: the first price is found", (_c, rules, x) => {
    expect(legHealth({ portfolio: x.portfolio, markets: new Map(x.markets.map((m) => [m.key, m])), curSlot: x.slot, rules }, x.leg).liqPriceTogether).toBe(x.first);
  });
});

describe("what the adapter feeds the rule (portfolio-v1)", () => {
  afterEach(() => vi.unstubAllEnvs());
  const deployment = deploymentFromManifest(read("manifest.public.json")), core = deployment.programs.percolator.toBase58();
  const accountAt = (slot: number, portfolio: { key: string; data: Buffer }, markets: [string, Buffer][]) => {
    vi.stubEnv("NEXT_PUBLIC_LEAN_CORE_RULES", "portfolio-v1");
    const fx = loadFixture("opened"), acct = (address: string, data: Buffer) => ({ address, owner: core, program: "percolator", lamports: 1, b64: data.toString("base64") });
    // the deployment's own markets have an older price than these, so they do not decide the slot
    const conn = new FixtureConnection({ ...fx, slot, accounts: [...fx.accounts, acct(portfolio.key, portfolio.data), ...markets.map(([k, d]) => acct(k, d))] });
    return new LeanAdapter(conn.asConnection(), deployment).getAccount(new PublicKey(portfolio.key));
  };

  it("the real slot: a gain that is too old does not count, also when no market has had a newer price", async () => {
    const g = read("leg-health/golden_stale_gain.json");
    // both other markets last priced at 340, which is still in time for them at the slot of the program run (361)
    const markets = Object.entries(g.markets as Record<string, string>).map(([k, h]): [string, Buffer] => {
      const d = Buffer.from(h, "hex"), last = marketState(k, d).lastOracleSlot;
      if (k !== g.staleMarket) for (let o = 0; o <= d.length - 8; o += 8) if (d.readBigUInt64LE(o) === last) { d.writeBigUInt64LE(340n, o); if (marketState(k, d).lastOracleSlot === 340n) break; d.writeBigUInt64LE(last, o); }
      return [k, d];
    });
    expect(markets.filter(([k, d]) => marketState(k, d).lastOracleSlot === 340n)).toHaveLength(2);
    const pf = { key: g.portfolio.key as string, data: Buffer.from(g.portfolio.hex, "hex") };
    const target = async (slot: number) => (await accountAt(slot, pf, markets))!.positions.find((p) => p.marketAddress === g.targetMarket)!.health!.liquidatable;
    expect(g.accepted).toBe(true);
    expect(await target(Number(g.slot))).toBe(true);
    const stale = marketState(g.staleMarket, Buffer.from(g.markets[g.staleMarket], "hex"));
    expect(await target(Number(stale.lastOracleSlot + stale.maxStaleness))).toBe(false);
  });

  it("the unpaid gain of a closed position counts: its market is read too, and the answer is the program's", async () => {
    let seen = 0;
    for (const c of cases) for (const pf of c.portfolios) {
      const p = portfolioState(pf.key, b(pf.b64));
      const closed = p.legs.filter((l) => l.side === 0 && l.posPnl > 0n && !p.legs.some((x) => x.side !== 0 && x.market === l.market));
      if (!closed.length) continue;
      const a = (await accountAt(Number(c.slot), { key: pf.key, data: b(pf.b64) }, Object.entries(c.markets).map(([k, x]) => [k, b(x)])))!;
      for (const l of closed) expect(a.healthState!.markets.has(l.market), `${c.name} ${l.market}`).toBe(true);
      for (const x of a.positions) {
        if (x.health!.status === "unknown") continue;
        if (pf.accepted.includes(x.marketAddress!)) expect(x.health!.liquidatable, `${c.name} ${pf.key}`).toBe(true);
        if (pf.refused.includes(x.marketAddress!)) { expect(x.health!.liquidatable, `${c.name} ${pf.key}`).toBe(false); seen++; }
      }
    }
    expect(seen).toBeGreaterThan(3);
  });
});
