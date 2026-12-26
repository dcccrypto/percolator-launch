// @vitest-environment node
/** percolator-lean#20: a market whose funding never fades. Every market made here fades; one that does not is opened, finished, filled up and traded by nobody through this app, while what is owed there can always be taken out. */
import { describe, expect, it, vi } from "vitest";
import { Keypair, PublicKey } from "@solana/web3.js";
const k = () => Keypair.generate().publicKey, env = { cfgKey: k(), pushFeed: k(), launcher: k(), cfg: {} } as never;
const now = vi.hoisted(() => ({ st: null as unknown, asked: 0 }));
vi.mock("@/lib/engine/addons/token-launch/plans", async (o) => ({ ...(await o<object>()), tokenLaunchEnv: async () => env, rentsAhead: () => {} }));
vi.mock("@/lib/engine/addons/token-launch/state", async (o) => ({ ...(await o<object>()), readTokenLaunch: async () => now.st }));
vi.mock("@/lib/engine/addons/views/enable", async (o) => ({ ...(await o<object>()), readWalletQuote: async () => 10_000_000_000n, readEnableChain: async () => ({ stage: "no-risk", cfg: null }) }));
vi.mock("@/lib/engine/addons/context", async (o) => ({ ...(await o<object>()), runPlan: async () => { now.asked++; throw new Error("the wallet was asked"); } }));
vi.mock("@/lib/tx", async (o) => ({ ...(await o<object>()), prewarmTxLanding: () => {} }));
import { fundingCfgFields } from "@/lib/engine/addons/views/funding";
import { FUNDING_CFG } from "@/lib/engine/addons/launcher/plans";
import { COSTS_MORE, FUNDING_FADE_SLOTS, FUNDING_STAYS, MAX_FUNDING_BPS, TOKEN_COSTS, costBlock, fundingStays, marketCostsMore } from "@/lib/engine/addons/launcher/token-costs";
import { TOKEN_TERMS } from "@/lib/engine/addons/token-launch/terms";
import { OLD_TERMS, OLD_TERMS_BUFFERED, launchTokenFlow } from "@/lib/engine/addons/token-launch/flow";
import { keepPending, pendingLaunches } from "@/lib/engine/addons/token-launch/state";
import { DEFAULT_BUFFER, DEFAULT_LIQUIDITY } from "@/lib/engine/addons/token-launch/terms";
import { openTradingFlow } from "@/lib/engine/addons/views/enable";
const cfg = (bps: bigint, fade: bigint) => (fade << 48n) | (bps << 32n), POOL = { spreadBps: 100n, utilMaxBps: 200n };

describe("the terms", () => {
  it("both kinds of market made here fade, in the number of slots that is written down", () => {
    for (const c of [FUNDING_CFG, TOKEN_TERMS.fundingCfg]) expect(fundingCfgFields(c)).toMatchObject({ maxFund8hBps: MAX_FUNDING_BPS, decaySlots: FUNDING_FADE_SLOTS, baseIntE6: 0n });
    expect(FUNDING_FADE_SLOTS).toBe(3_600n); expect(fundingStays(TOKEN_TERMS)).toBe(false); expect(marketCostsMore(TOKEN_TERMS, null)).toBe(false);
  });
  it("never, or slower than here: not shown. Faster, or no funding at all: fine", () => {
    for (const fade of [0n, 3_601n, 65_535n]) { expect(fundingStays({ fundingCfg: cfg(5n, fade) })).toBe(true); expect(marketCostsMore({ ...TOKEN_COSTS, fundingCfg: cfg(5n, fade) }, POOL)).toBe(true); }
    for (const c of [0n, cfg(5n, 1n), cfg(5n, 300n), cfg(1n, 3_600n)]) { expect(fundingStays({ fundingCfg: c })).toBe(false); expect(marketCostsMore({ ...TOKEN_COSTS, fundingCfg: c }, POOL)).toBe(false); }
  });
  it("an order that opens says why, also in one of the deployment's own markets; what costs more says that", () => {
    const at = (fundingCfg: bigint, imBps = 2_000n) => ({ market: { ...TOKEN_COSTS, imBps, fundingCfg }, cfg: POOL });
    for (const listed of [true, false]) { expect(costBlock(listed, at(cfg(5n, 0n)))).toBe(FUNDING_STAYS); expect(costBlock(listed, at(FUNDING_CFG))).toBeNull(); }
    expect(costBlock(false, at(FUNDING_CFG, 9_000n))).toBe(COSTS_MORE); expect(costBlock(true, null)).toBeNull(); // our own markets need no terms to be read
  });
});
describe("a market that was made before", () => {
  const m = new Map<string, string>(), store = { get: (x: string) => m.get(x) ?? null, set: (x: string, v: string) => void m.set(x, v), remove: (x: string) => void m.delete(x) }, me = k(), at = (env as { cfgKey: PublicKey }).cfgKey;
  const conn = { getBalance: async () => 5e9, getBlockHeight: async () => 1_000, getSlot: async () => 1_000 }, ctx = { conn, lean: { isTransientError: () => false, explainError: String }, dep: { launcher: { cfg: at, program: k() }, feedRelay: k() } } as never;
  const wallet = { publicKey: me, signTransaction: async (t: unknown) => t } as never;
  it.each([[false, OLD_TERMS], [true, OLD_TERMS_BUFFERED]])("a half finished launch is not finished, and the wallet is not asked (buffer in it: %s)", async (buffered, said) => {
    const relay = Keypair.generate(), record = k(); now.asked = 0; now.st = { stage: buffered ? "priced" : "market", market: k(), relay: relay.publicKey, maxOi: 1n, buffered, oldTerms: true };
    keepPending(store, at, me, { record: record.toBase58(), market: k().toBase58(), mint: k().toBase58(), symbol: "X", relay: [...relay.secretKey.subarray(0, 32)], at: 0, until: 1 });
    await expect(launchTokenFlow({ ctx, store, wallet, sender: async () => "s", feed: async () => { throw new Error("no feed"); } } as never, { mint: k().toBase58(), symbol: "X", choices: { spreadBps: 100n, lpAmount: DEFAULT_LIQUIDITY, bufAmount: DEFAULT_BUFFER }, resume: record } as never)).rejects.toThrow(said);
    expect(now.asked).toBe(0); expect(pendingLaunches(store, at, me)).toEqual([]); // and it is not offered again
  });
  it("no first liquidity goes into it and none after that", async () => {
    const dials = { imBps: 2_000n, mmBps: 1_000n, tradeFeeBps: 10n, maxMoveBps: 90n }, st = { stage: "no-risk", closed: false, cfg: null, cfgAddress: null, market: dials, walletBalance: 10_000_000_000n }, go = (more: object, refill = false) =>
      openTradingFlow({ ctx, wallet } as never, { market: k(), creator: me, lpAmount: DEFAULT_LIQUIDITY, spreadBps: 100n, refill }, { priced: true, read: async () => ({ ...st, ...more }) as never });
    now.asked = 0; await expect(go({ stays: true })).rejects.toThrow(FUNDING_STAYS); await expect(go({ stays: true, stage: "no-liquidity", cfg: { lpAuth: me, lpPortfolio: k() } }, true)).rejects.toThrow(FUNDING_STAYS); expect(now.asked).toBe(0);
    await expect(go({})).rejects.toThrow("the wallet was asked"); expect(now.asked).toBe(1); // control
  });
});
