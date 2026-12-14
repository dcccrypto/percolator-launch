// @vitest-environment node
/** Launcher add-on unit tests (no validator): plan shape, transaction size, client-side validation, fee split. */
import { describe, it, expect } from "vitest";
import { Keypair, PublicKey, Transaction } from "@solana/web3.js";
import { MARKET_SIZE } from "@percolator/lean";
import { buildLaunchPlans, newLaunchSession, validateLaunch, feeSplit, DEFAULT_LAUNCH, type LaunchEnv, type LaunchInputs } from "@/lib/engine/addons/launcher/plans";
import { LAUNCHER_CFG_SIZE, MARKET_RECORD_SIZE } from "@/lib/engine/addons/vendor/launcher";

const k = () => Keypair.generate().publicKey;
const creator = k();
const inputs: LaunchInputs = { feed: { label: "BTC price feed", symbol: "BTC", feed: k(), feedType: 1, owner: k(), feedId: Buffer.alloc(32, 7), adapterCfg: k() }, initPrice: 100_000_000n, ...DEFAULT_LAUNCH };
const cfg = { protocolBps: 2000n, bufferBps: 1200n, lpBps: 3200n, minTradeFeeBps: 5n, bufCooldown: 0n, bufDelay: 300n } as LaunchEnv["cfg"];
const env: LaunchEnv = { launcher: k(), cfgKey: k(), cfg, percolator: k(), dex: k(), quoteMint: k(), oracleAdapter: k(), insuranceModule: k(), rent: { record: 1, market: 2, adapter: 3 } };

describe("launcher plans", () => {
  it("builds 3 plans; each fits one transaction (1232 B) with the wallet + fresh-account signers", () => {
    const s = newLaunchSession(inputs, creator);
    const plans = buildLaunchPlans(s, env);
    expect(plans).toHaveLength(3);
    expect(plans.map((p) => p.signers.length)).toEqual([2, 1, 0]);
    for (const p of plans) {
      const tx = new Transaction({ feePayer: creator, recentBlockhash: PublicKey.default.toBase58() }).add(...p.instructions);
      const size = tx.serialize({ requireAllSignatures: false, verifySignatures: false }).length + 64 * (p.signers.length + 1);
      expect(size, p.label).toBeLessThanOrEqual(1232 - 100); // headroom for the compute-budget instructions sendTx prepends
    }
  });
  it("creates the record and the market with the sizes the programs expect, owned by the launcher and Core", () => {
    const s = newLaunchSession(inputs, creator);
    const [launch] = buildLaunchPlans(s, env);
    const ci = launch.instructions.slice(0, 2).map((i) => ({ space: Number(i.data.readBigUInt64LE(12)), owner: new PublicKey(i.data.subarray(20, 52)) }));
    expect(ci[0]).toEqual({ space: MARKET_RECORD_SIZE, owner: env.launcher });
    expect(ci[1]).toEqual({ space: MARKET_SIZE, owner: env.percolator });
    expect(LAUNCHER_CFG_SIZE).toBe(480);
  });
  it("a second session never reuses accounts", () => {
    const a = newLaunchSession(inputs, creator), b = newLaunchSession(inputs, creator);
    expect(a.market.publicKey.equals(b.market.publicKey)).toBe(false);
  });
});

describe("validateLaunch / feeSplit", () => {
  it("defaults pass; floor, zero, over-100% and mm >= im are flagged", () => {
    expect(validateLaunch(inputs, cfg)).toEqual([]);
    expect(validateLaunch({ ...inputs, tradeFeeBps: 4n }, cfg)[0]).toMatch(/at least 0.05%/);
    expect(validateLaunch({ ...inputs, initPrice: 0n }, cfg)[0]).toMatch(/Starting price/);
    expect(validateLaunch({ ...inputs, liqFeeBps: 10_001n }, cfg)[0]).toMatch(/100%/);
    expect(validateLaunch({ ...inputs, mmBps: 1000n }, cfg)[0]).toMatch(/below initial/);
    expect(validateLaunch({}, cfg)).toContain("Pick a price feed");
  });
  it("fee split: protocol 20% / stakers 12% / Earn vault 32% / creator 36%", () => {
    expect(feeSplit(cfg)).toEqual({ protocolBps: 2000n, bufferBps: 1200n, lpBps: 3200n, creatorBps: 3600n });
  });
});
