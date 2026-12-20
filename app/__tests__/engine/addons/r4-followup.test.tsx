// @vitest-environment happy-dom
/** Review round 4 on #4051 (N1..N3 + the limitPx 0n guard): per-case no-prices line, launcher re-check at two commitments and after a wait, 0n limit, custody mint error text. No validator. */
import { describe, it, expect, vi, afterEach } from "vitest";
import { render, screen, cleanup } from "@testing-library/react";
import { Keypair, PublicKey, TransactionInstruction } from "@solana/web3.js";
import { companions } from "@percolator/lean";
import { tradeGate, noPricesLine, NO_PRICES_LINE, NO_PRICES_LINE_CLOSE_ON } from "@/lib/engine/addons/views/quote";
import { MarketLimitsList } from "@/components/lean/addons/MarketLimitsPanel";
import { limitsView } from "@/lib/engine/addons/views/limits";
import { fundingView } from "@/lib/engine/addons/views/funding";
import { rcTradeFlow } from "@/lib/engine/addons/views/rc";
import { launchMarketFlow } from "@/lib/engine/addons/launcher/flows";
import { newLaunchSession, DEFAULT_LAUNCH } from "@/lib/engine/addons/launcher/plans";
import { memoryLaunchStore } from "@/lib/engine/addons/launcher/store";
import { mintPositionFlow } from "@/lib/engine/addons/custody/flows";
import type { AddonFlowDeps, AddonsContext } from "@/lib/engine/addons/context";
import type { MarketItem } from "@/lib/engine/addons/views/read";
import type { RelayCfg } from "@/lib/engine/addons/views/types";
import { fixtureLimits } from "./limits-fixture";
import { ata, k as kk, nftWorld } from "./m5c-chain";

vi.mock("@/hooks/useWalletCompat", () => ({ useWalletCompat: () => ({ publicKey: null }), useConnectionCompat: () => ({ connection: null }) }));
vi.mock("@/lib/engine/addons/launcher/plans", async (orig) => {
  const m = await orig<typeof import("@/lib/engine/addons/launcher/plans")>();
  return { ...m, launchEnv: async () => ({ launcher: (globalThis as never as { __L: PublicKey }).__L, cfgKey: (globalThis as never as { __C: PublicKey }).__C }), buildLaunchPlans: () => [{ label: "create", instructions: [], signers: [] }, { label: "init", instructions: [], signers: [] }] };
});
afterEach(() => { cleanup(); });
const U = 1_000_000n;
const k = () => Keypair.generate().publicKey;

describe("N1: the no-prices line says what is true about Close", () => {
  it("tradeGate: position known -> the line does not say Close is off; unknown -> it does", () => {
    expect(tradeGate(null, true, U, false, true).block).toBe(NO_PRICES_LINE_CLOSE_ON);
    expect(tradeGate(null, true, U).block).toBe(NO_PRICES_LINE);
    expect(NO_PRICES_LINE_CLOSE_ON).toMatch(/Close position still works/); expect(NO_PRICES_LINE_CLOSE_ON).not.toMatch(/Close are off/);
    expect(NO_PRICES_LINE).toMatch(/Close are off/); expect(noPricesLine(true)).toBe(NO_PRICES_LINE_CLOSE_ON);
  });
  const fm = { markPrice: 100n * U, lastOracleSlot: 1000n, maxMoveBps: 5n, fundingCfg: 0n, oiLong: 0n, oiShort: 0n, rawBasisLong: 0n, rawBasisShort: 0n, maxStaleness: 600n, premiumRaw: 0n as never };
  const item = (o: Partial<MarketItem>): MarketItem => ({
    address: new PublicKey("11111111111111111111111111111112"), label: "Test", markPrice: 100n * U, funding: fundingView(null as unknown as RelayCfg, fm as never, 1040n), relayCfg: null,
    limits: limitsView(fixtureLimits), limitsInput: fixtureLimits, riskCfg: k(), position: null, nowSlot: 300n, ...o,
  });
  const noop = async () => {};
  const data = (items: MarketItem[]) => ({ items, error: null, status: null, actionError: null, busy: null, updateFunding: noop, updateLimits: noop, trade: noop, closePosition: noop });
  it("panel: with a position Close is on and the line says so; without one Close is off and the line says so", () => {
    render(<MarketLimitsList connected data={data([item({ limitsInput: null, limits: null, position: { side: "long", notional: 1n } })])} />);
    expect(screen.getByTestId("trade-close-111111")).toBeEnabled();
    expect(screen.getByTestId("trade-no-quote-111111").textContent).toBe(NO_PRICES_LINE_CLOSE_ON);
    cleanup();
    render(<MarketLimitsList connected data={data([item({ limitsInput: null, limits: null, position: null })])} />);
    expect(screen.getByTestId("trade-close-111111")).toBeDisabled();
    expect(screen.getByTestId("trade-no-quote-111111").textContent).toBe(NO_PRICES_LINE);
  });
});

describe("N2: the launcher re-checks the record at processed and confirmed and once more after a wait", () => {
  const launcher = k(), cfgKey = k(), creator = k();
  (globalThis as never as { __L: PublicKey }).__L = launcher; (globalThis as never as { __C: PublicKey }).__C = cfgKey;
  const inputs = { feed: { label: "BTC", symbol: "BTC", feed: k(), feedType: 1, feedId: Buffer.alloc(32, 7), shard: 0 }, initPrice: 100_000_000n, ...DEFAULT_LAUNCH };
  const mkRec = (market: PublicKey, c: PublicKey) => { const b = Buffer.alloc(companions.launcher.MARKET_RECORD_SIZE); b.writeUInt32LE(0x524d4c50, 0); b[5] = 0; market.toBuffer().copy(b, 40); c.toBuffer().copy(b, 72); return { owner: launcher, data: b }; };
  const inUse = () => Object.assign(new Error("Transaction simulation failed"), { logs: ["Allocate: account Address { address: X, base: None } already in use"] });
  it("the first re-check (both commitments) misses, the read after the wait sees our record: step 2 goes out, one wait", async () => {
    const store = memoryLaunchStore(), s = newLaunchSession(inputs as never, creator);
    const seen: string[] = [], waits: number[] = []; let sends = 0, phase = 0;
    const conn = { getMultipleAccountsInfo: async (_k: unknown, c: string) => { seen.push(c); return [phase === 1 ? mkRec(s.market.publicKey, creator) : null]; } };
    const sender = async () => { if (++sends === 1) { phase = 0; throw inUse(); } return { signature: "s2" }; };
    const ctx = { conn, lean: { isTransientError: () => false, explainError: () => "x" }, dep: {} };
    const sleep = async (ms: number) => { waits.push(ms); phase = 1; };
    const r = await launchMarketFlow({ ctx: ctx as never, wallet: { publicKey: creator } as never, sender: sender as never, sleep }, inputs as never, s, store);
    expect(seen).toEqual(["confirmed", "processed", "confirmed", "processed"]); // resume read, then the re-check

    expect(waits).toEqual([1500]);
    expect(sends).toBe(2); expect(r.session.done).toEqual([true, true]);
  });
  it("a record that is not ours after the wait too: the session is dropped (no extra wait forever)", async () => {
    const store = memoryLaunchStore(), waits: number[] = [];
    const conn = { getMultipleAccountsInfo: async () => [{ owner: k(), data: Buffer.alloc(0) }] };
    const ctx = { conn, lean: { isTransientError: () => false, explainError: () => "x" }, dep: {} };
    await expect(launchMarketFlow({ ctx: ctx as never, wallet: { publicKey: creator } as never, sender: (async () => { throw inUse(); }) as never, sleep: async (ms: number) => { waits.push(ms); } }, inputs as never, undefined, store)).rejects.toThrow(/already|in use|start/i);
    expect(waits).toEqual([1500]);
  });
});

describe("hardening: a passed limitPx of 0n is never sent as 'no limit' on an opening order", () => {
  it("falls back to the derived limit", async () => {
    const sent: Array<bigint | undefined> = [];
    const d = { ctx: { lean: { findAccount: async () => ({ address: k() }), isTransientError: () => false, explainError: () => "x" }, dep: {} } as never, wallet: { publicKey: k() } as never, sender: (async () => ({ signature: "s" })) as never, sleep: async () => {} };
    const io = { read: (async () => ({ input: fixtureLimits, marketAddress: k() })) as never, plan: (async (_c: unknown, p: { limitPx?: bigint }) => { sent.push(p.limitPx); return { label: "x", signers: [], instructions: [] }; }) as never };
    await rcTradeFlow(d as never, { cfgAddress: k(), buys: true, qty: U, limitPx: 0n }, io);
    expect(sent[0]).toBeGreaterThan(0n);
  });
});

describe("custody mint: a failed transaction 2 says which step failed (no resume)", () => {
  const setup = (step2Error: string, quoteFails = false) => {
    const w = nftWorld(), sent: string[] = [];
    const ctx = {
      conn: w.chain, dep: { custody: { program: w.program } },
      lean: { deployment: { programs: { percolator: w.core }, dex: w.dex, quoteMint: w.quote }, isTransientError: () => false, explainError: () => "x", info: async () => ({ quoteDecimals: 6 }), quoteTokenAccount: async (o: PublicKey) => { if (quoteFails) throw new Error("rpc down"); return ata(w.quote, o); }, planDeposit: async () => ({ label: "deposit", signers: [], instructions: [] }) },
    } as unknown as AddonsContext;
    const d = { ctx, wallet: { publicKey: w.holder.publicKey, signTransaction: vi.fn(async (tx: never) => tx) }, sleep: async () => {}, sender: async ({ plan }: { plan: { label: string } }) => { if (plan.label === "mint position NFT") throw new Error(step2Error); sent.push(plan.label); return "SIG"; } } as unknown as AddonFlowDeps;
    return { d, sent };
  };
  it("tx 1 lands, tx 2 fails: the error names step 2, says the NFT was prepared but not minted, promises no resume; nothing is kept", async () => {
    const { d, sent } = setup("blockhash expired");
    const err = await mintPositionFlow(d, { deposit: 5_000_000n }).catch((e) => e as Error);
    expect(err.message).toMatch(/Step 2 of 2 failed.*prepared.*step 1 of 2.*not minted.*blockhash expired/s);
    expect(err.message).not.toMatch(/Press Mint again|continue|resume|already landed/i);
    expect(sent).toEqual(["prepare position NFT"]);
  });

  it("a confirmation timeout in step 2 is worded as 'may not have gone through', never 'not minted' (R7-1)", async () => {
    const { d } = setup("Confirmation timeout (60s) \u2014 tx may still land. Check explorer: SIG");
    const err = await mintPositionFlow(d, { deposit: 5_000_000n }).catch((e) => e as Error);
    expect(err.message).toMatch(/may not have gone through.*prepared.*step 1 of 2.*Check your wallet.*before pressing Mint again/s);
    expect(err.message).not.toMatch(/but not minted/);
  });

  it("the wallet-never-said timeout is worded the same way (R7-1)", async () => {
    const { d } = setup("Confirmation timeout: your wallet did not say whether this transaction was sent, so it may still land. Check your wallet activity or balance before trying again.");
    const err = await mintPositionFlow(d, {}).catch((e) => e as Error);
    expect(err.message).toMatch(/may not have gone through/);
    expect(err.message).not.toMatch(/but not minted/);
  });

  it("a failure reading the quote token account after step 1 says step 1 already landed (R7-2)", async () => {
    const { d, sent } = setup("unused", true);
    const err = await mintPositionFlow(d, { deposit: 5_000_000n }).catch((e) => e as Error);
    expect(err.message).toMatch(/Step 2 of 2 failed.*prepared.*step 1 of 2.*rpc down/s);
    expect(sent).toEqual(["prepare position NFT"]);
  });
});
void kk;
