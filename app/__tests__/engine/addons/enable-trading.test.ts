// @vitest-environment node
/** Opening a launcher-created market: dials scale with the market's margin, named refusals, ONE plan that fits a packet, chain-driven resume. No validator. */
import { describe, it, expect, vi } from "vitest";
import { Keypair, PublicKey, Transaction, TransactionInstruction, ComputeBudgetProgram } from "@solana/web3.js";
import { PORTFOLIO_SIZE, companions } from "@percolator/lean";
import { getAssociatedTokenAddressSync } from "@solana/spl-token";
import {
  defaultDials, validateEnable, planOpen, planProvide, planWireSize, tradingStateOf, tradeBlockReason, openTradingFlow, ENABLE_WAIT_TRIES, MAX_TX_BYTES, REFILL_HOLD_MS,
  endedNow, depositUnclear, ENDED_FILLED, MARKET_ENDED_SIGNED,
} from "@/lib/engine/addons/views/enable";
import { addLiquidityFlow } from "@/lib/engine/addons/views/add-liquidity";
import type { AddonsContext, AddonFlowDeps } from "@/lib/engine/addons/context";

const { riskController: RC } = companions;
const k = () => Keypair.generate().publicKey;
const P = { percolator: k(), dex: k(), market: k(), rcProg: k(), mint: k(), vaultKey: k(), tokenProgram: new PublicKey("TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA") };
const creator = Keypair.generate().publicKey;
const U = 1_000_000n;
const M = { imBps: 1000n, mmBps: 500n, tradeFeeBps: 10n };

/** pack what dialsOk of Companions/RiskController.lean checks (the program is the authority; the client mirrors it to name the refusal) */
const dialsOk = (d: ReturnType<typeof defaultDials>, m: typeof M) => validateEnable({ market: m, dials: d, lpAmount: 1000n * U, walletBalance: 10_000n * U }).length === 0;

describe("defaultDials scale with the market's margin (InitRisk refuses a leverage tier above lTier = 1e6 / imBps, 1023)", () => {
  it("the journey's market (im 10%): the journey's dials, authorities = the creator", () => {
    const d = defaultDials(M, creator);
    expect(d.lev).toEqual([300n, 600n, 1000n]);
    expect(d.lLaunch).toBe(200n);
    expect(d.lambdaBps).toBe(10_000n);
    expect(d.riskAuth.equals(creator) && d.lpAuth.equals(creator) && d.riskKey.equals(creator)).toBe(true);
    expect(dialsOk(d, M)).toBe(true);
  });
  it("every im from 1% to 100% yields dials the program's dialsOk accepts (lTier 1e6/im: 10000 .. 100)", () => {
    for (const im of [100n, 250n, 500n, 977n, 1000n, 1500n, 2500n, 5000n, 9000n, 10_000n]) {
      const m = { imBps: im, mmBps: im / 2n, tradeFeeBps: 10n };
      const d = defaultDials(m, creator);
      expect(d.lev[2] <= 1_000_000n / im, `l3 ${d.lev[2]} <= lTier at im ${im}`).toBe(true);
      expect(d.lLaunch >= 100n && d.lLaunch <= d.lev[0], `launch at im ${im}`).toBe(true);
      expect(dialsOk(d, m), `dialsOk at im ${im}`).toBe(true);
    }
  });
  it("a thin im-mm room shrinks spread + util below it (spread + util < im - mm)", () => {
    const m = { imBps: 600n, mmBps: 500n, tradeFeeBps: 10n };
    const d = defaultDials(m, creator);
    expect(d.spreadBps + d.utilMaxBps < 100n).toBe(true);
    expect(dialsOk(d, m)).toBe(true);
  });
  it("the lambda tie holds at the largest fee + margin: lam * (im + fee) <= 1e8", () => {
    const m = { imBps: 10_000n, mmBps: 5000n, tradeFeeBps: 100n };
    const d = defaultDials(m, creator);
    expect(RC.tieOk(d.lambdaBps, m.imBps, m.tradeFeeBps)).toBe(true);
  });
  it("the creator's two choices: spread and max leverage (x100 units); an unreachable choice is kept so it can be named", () => {
    const d = defaultDials(M, creator, { spreadBps: 30n, maxLevX100: 500n });
    expect(d.spreadBps).toBe(30n);
    expect(d.lev).toEqual([300n, 500n, 500n]);
    expect(validateEnable({ market: M, dials: defaultDials(M, creator, { maxLevX100: 1100n }), lpAmount: 1000n * U, walletBalance: 5000n * U }).map((r) => r.name)).toContain("leverageAboveMarketLimit");
  });
});

describe("validateEnable names every refusal the program would give (no wallet prompt wasted)", () => {
  const ok = { market: M, dials: defaultDials(M, creator), lpAmount: 1000n * U, walletBalance: 5000n * U };
  const names = (o: Partial<typeof ok> & { dials?: unknown }) => validateEnable({ ...ok, ...o } as typeof ok).map((r) => r.name);
  it("a valid setup has no refusal", () => expect(validateEnable(ok)).toEqual([]));
  it("leverage tier above lTier", () => expect(names({ dials: { ...ok.dials, lev: [300n, 600n, 1024n] as [bigint, bigint, bigint] } })).toContain("leverageAboveMarketLimit"));
  it("lambda tie", () => expect(names({ dials: { ...ok.dials, lambdaBps: 100_000n } })).toContain("lambdaTie"));
  it("spread + util not below im - mm", () => expect(names({ dials: { ...ok.dials, spreadBps: 400n, utilMaxBps: 100n } })).toContain("spreadTooWide"));
  it("launch leverage below 1x (100) or above the first tier", () => {
    expect(names({ dials: { ...ok.dials, lLaunch: 99n } })).toContain("launchLeverageRange");
    expect(names({ dials: { ...ok.dials, lLaunch: 400n } })).toContain("launchLeverageRange");
  });
  it("tiers must be ordered", () => expect(names({ dials: { ...ok.dials, lev: [600n, 300n, 1000n] as [bigint, bigint, bigint] } })).toContain("leverageTiersOrder"));
  it("epoch 1..216000 and the pad band", () => {
    expect(names({ dials: { ...ok.dials, epochSlots: 0n } })).toContain("epochRange");
    expect(names({ dials: { ...ok.dials, padBps: 1999n } })).toContain("padRange");
  });
  it("a zero LP authority would lock the LP capital for good", () => expect(names({ dials: { ...ok.dials, lpAuth: PublicKey.default } })).toContain("lpAuthZero"));
  it("amounts: LP above zero; wallet must cover the LP deposit", () => {
    expect(names({ lpAmount: 0n })).toContain("lpAmountZero");
    expect(names({ walletBalance: 1000n * U })).toEqual([]); // exactly the deposit is enough
    const r = validateEnable({ ...ok, walletBalance: 999n * U });
    expect(r.map((x) => x.name)).toEqual(["walletBalanceLow"]);
    expect(r[0].text).toMatch(/Providing 1000 USDC needs that much in this wallet; it holds 999 USDC/);
  });
  it("market margin out of range", () => expect(names({ market: { ...M, imBps: 0n } })).toContain("marketMarginRange"));
});

describe("trading state and the reason Buy / Sell are off", () => {
  const cfg = { lpAuth: creator } as never;
  it("no cfg -> not open", () => { const s = tradingStateOf({ cfg: null, lpEquity: 0n }); expect(s.stage).toBe("no-risk"); expect(s.lpAuth).toBeNull(); expect(tradeBlockReason(s)).toMatch(/not open for trading yet/i); });
  it("cfg but no LP money -> no liquidity", () => { const s = tradingStateOf({ cfg, lpEquity: 0n }); expect(s.stage).toBe("no-liquidity"); expect(tradeBlockReason(s)).toMatch(/vault is empty/i); });
  it("cfg and LP money -> ready; no reason", () => { const s = tradingStateOf({ cfg, lpEquity: 500n * U }); expect(s.stage).toBe("ready"); expect(s.lpAuth?.equals(creator)).toBe(true); expect(tradeBlockReason(s)).toBeNull(); });
  it("legacy items without a trading state are not blocked (base deployment markets)", () => expect(tradeBlockReason(undefined)).toBeNull());
});

// ---------------------------------------------------------------- plans
const rent = async (n: number) => (n + 128) * 3_000; // a figure a node could say: inside the band that rent-read.ts takes
/** Core DepositCollateral: [6, amount u64 LE]; the stub carries the real amount so a test can see what a plan deposits */
const depositData = (amount: bigint) => { const b = Buffer.alloc(9); b[0] = 6; b.writeBigUInt64LE(amount, 1); return b; };
const amountOf = (ix: { data: Uint8Array }) => Buffer.from(ix.data).readBigUInt64LE(1);
const mkCtx = (): AddonsContext => ({
  conn: { getMinimumBalanceForRentExemption: rent },
  lean: {
    deployment: { programs: { percolator: P.percolator }, dex: P.dex, quoteMint: P.mint },
    client: {
      deposit: async (a: { portfolio: PublicKey; depositor: PublicKey; sourceToken: PublicKey; amount: bigint }) => [
        // the real Core deposit shape: 8 accounts, 9 data bytes
        new TransactionInstruction({ programId: P.percolator, data: depositData(a.amount), keys: [a.portfolio, a.depositor, a.sourceToken, P.vaultKey, P.mint, P.dex, P.tokenProgram, P.percolator].map((pubkey, i) => ({ pubkey, isSigner: i === 1, isWritable: i !== 7 })) }),
      ],
    },
    isTransientError: () => false, explainError: () => "",
  },
  dep: { risk: { program: P.rcProg } },
}) as never;

/** the bytes sendTx finally puts on the wire (heap frame + CU limit + CU price + the plan), signed by the plan's own keypairs + the wallet */
const wireSize = (ixs: TransactionInstruction[], feePayer: PublicKey) => {
  const tx = new Transaction().add(
    ComputeBudgetProgram.requestHeapFrame({ bytes: 131072 }), ComputeBudgetProgram.setComputeUnitLimit({ units: 1_400_000 }), ComputeBudgetProgram.setComputeUnitPrice({ microLamports: 1_000_000 }), ...ixs);
  tx.feePayer = feePayer; tx.recentBlockhash = PublicKey.default.toBase58();
  const msg = tx.serializeMessage();
  return 1 + 64 * msg[0] + msg.length;
};

describe("the plans (SDK builders) fit one transaction each", () => {
  const dials = defaultDials(M, creator), lpAmount = 1000n * U;
  const [cfg] = RC.deriveRiskCfg(P.rcProg, P.market, creator), [rcPda, bump] = RC.deriveRcPda(P.rcProg, cfg);
  it("opening: prepare the cfg address, create the LP portfolio, InitRisk (7 accounts, 232 B) and the first deposit, signed only by the fresh LP key", async () => {
    const p = await planOpen(mkCtx(), { creator, market: P.market, dials, lpAmount });
    expect(p.instructions).toHaveLength(6);
    expect(p.signers).toHaveLength(1);
    const [fund, prep1, prep2, createLp, init, dep] = p.instructions, lp = p.signers[0].publicKey;
    const want = RC.prepareCfgIxs(P.rcProg, { market: P.market, creator, payer: creator, lamports: await rent(RC.RC_CFG_SIZE) });
    for (const [i, ix] of [fund, prep1, prep2].entries()) { expect(ix.programId.equals(want[i].programId)).toBe(true); expect(Buffer.from(ix.data).equals(Buffer.from(want[i].data))).toBe(true); }
    expect(fund.keys[1].pubkey.equals(cfg)).toBe(true); // the rent goes to the controller's own address
    expect(createLp.programId.toBase58()).toBe("11111111111111111111111111111111");
    expect(createLp.keys[1].pubkey.equals(lp)).toBe(true);
    expect(Buffer.from(createLp.data).readBigUInt64LE(12)).toBe(BigInt(PORTFOLIO_SIZE));
    expect(init.programId.equals(P.rcProg)).toBe(true);
    expect(init.data.length).toBe(232);
    expect(init.keys).toHaveLength(7);
    expect(init.keys[0].pubkey.equals(cfg) && !init.keys[0].isSigner).toBe(true);
    expect(init.keys[1].pubkey.equals(creator) && init.keys[1].isSigner).toBe(true);
    expect(init.keys[5].pubkey.equals(lp) && init.keys[5].isSigner).toBe(true);
    expect(init.keys[6].pubkey.equals(rcPda)).toBe(true);
    expect(init.data[1]).toBe(bump);
    expect(p.created?.equals(cfg)).toBe(true);
    expect(dep.keys[0].pubkey.equals(lp)).toBe(true);
    expect(dep.keys[1].pubkey.equals(creator)).toBe(true);
    expect(dep.keys[2].pubkey.equals(getAssociatedTokenAddressSync(P.mint, creator))).toBe(true);
    expect(amountOf(dep)).toBe(lpAmount);
    expect(planWireSize(p, creator)).toBe(wireSize(p.instructions, creator));
    expect(wireSize(p.instructions, creator)).toBeLessThanOrEqual(MAX_TX_BYTES);
  });
  it("a launched market: the Launcher MarketRecord is the READ-ONLY 8th account of InitRisk, the creator signs as payer, one transaction still", async () => {
    const record = k();
    const p = await planOpen(mkCtx(), { creator, market: P.market, dials, lpAmount, record });
    const init = p.instructions[4];
    expect(init.keys).toHaveLength(8);
    expect(init.keys[1].pubkey.equals(creator) && init.keys[1].isSigner).toBe(true);
    expect(init.keys[7].pubkey.equals(record) && !init.keys[7].isSigner && !init.keys[7].isWritable).toBe(true);
    expect(init.data.length).toBe(232);
    expect(wireSize(p.instructions, creator)).toBeLessThanOrEqual(MAX_TX_BYTES);
    expect((await planOpen(mkCtx(), { creator, market: P.market, dials, lpAmount, record: null })).instructions[4].keys).toHaveLength(7);
  });
  it("more liquidity: one deposit into the LP portfolio, no extra signer", async () => {
    const lpPortfolio = k();
    const p = await planProvide(mkCtx(), { creator, lpPortfolio, lpAmount });
    expect(p.instructions).toHaveLength(1);
    expect(p.signers).toHaveLength(0);
    expect(p.instructions[0].keys[0].pubkey.equals(lpPortfolio)).toBe(true);
    expect(amountOf(p.instructions[0])).toBe(lpAmount);
  });
});

// ---------------------------------------------------------------- the flow resumes from chain state
describe("openTradingFlow is chain-driven", () => {
  type Send = { plan: { label: string; instructions: TransactionInstruction[] }; wallet: { signTransaction: (t: unknown) => Promise<unknown> } };
  type Read = { stage: string; lpAuth?: PublicKey; market?: typeof M; walletBalance?: bigint; closed?: boolean; notice?: { end: bigint; ran: boolean }; lpEquity?: bigint };
  /** `reads` is what each chain read returns, in order (the last one repeats); `sent` records each send's plan */
  const harness = (reads: Read[]) => {
    const lpPortfolio = k();
    let n = 0;
    const read = vi.fn(async () => { const r = reads[Math.min(n++, reads.length - 1)]; return { stage: r.stage, cfg: r.stage === "no-risk" ? null : { lpAuth: r.lpAuth ?? creator, lpPortfolio }, cfgAddress: null, market: r.market ?? M, lpEquity: r.lpEquity ?? 0n, lpAuth: null, walletBalance: r.walletBalance ?? 5000n * U, closed: r.closed, notice: r.notice }; });
    const sent: { label: string; instructions: TransactionInstruction[] }[] = [];
    const sender = vi.fn(async ({ plan, wallet }: Send) => { await wallet.signTransaction({}); sent.push(plan); return `sig${sent.length}`; });
    const d = { ctx: mkCtx(), wallet: { publicKey: creator, signTransaction: async (t: unknown) => t }, sender, sleep: async () => {} } as unknown as AddonFlowDeps;
    const run = (o: Partial<Parameters<typeof openTradingFlow>[1]> = {}, r: unknown = read) => openTradingFlow(d, { market: P.market, creator, lpAmount: 1000n * U, ...o }, { read: r as never });
    /** the market's launch record on chain, with this `verified` byte; null = the node does not have it */
    const record = (verified: number | null) => { (d.ctx.conn as unknown as Record<string, unknown>).getAccountInfo = async () => { if (verified === null) return null; const b = Buffer.alloc(companions.launcher.MARKET_RECORD_SIZE); b.writeUInt32LE(0x524d4c50, 0); b[5] = verified; return { data: b }; }; };
    return { d, read, sent, sender, lpPortfolio, run, record };
  };
  it("refuses a wallet that did not create the market", async () => {
    const h = harness([{ stage: "no-risk" }]);
    await expect(h.run({ creator: k() })).rejects.toThrow(/only the market's creator/i);
    expect(h.read).not.toHaveBeenCalled();
  });
  it("refuses to deposit under another LP authority: names it, before any prompt", async () => {
    const h = harness([{ stage: "no-liquidity", lpAuth: k() }]);
    await expect(h.run()).rejects.toThrow(/belongs to another wallet/i);
    expect(h.sender).not.toHaveBeenCalled();
  });
  it("an open market is left alone", async () => {
    const h = harness([{ stage: "ready" }]);
    const r = await h.run();
    expect(r.signatures).toEqual([]);
    expect(h.sender).not.toHaveBeenCalled();
  });
  it("not open: ONE send that carries InitRisk and the deposit, then it waits for ready", async () => {
    const h = harness([{ stage: "no-risk" }, { stage: "no-liquidity" }, { stage: "ready" }]);
    const r = await h.run({ lpAmount: 1234n * U });
    expect(h.sent.map((x) => x.label)).toEqual(["open the market"]);
    expect(h.sent[0].instructions.filter((i) => i.programId.equals(P.rcProg) && i.data[0] === 0)).toHaveLength(1);
    expect(h.sent[0].instructions.filter((i) => i.programId.equals(P.percolator)).map(amountOf)).toEqual([1234n * U]);
    expect(r.signatures).toEqual(["sig1"]);
    expect(r.state.stage).toBe("ready");
  });
  it("Add liquidity on an emptied market: one deposit of the chosen amount into its LP portfolio, no InitRisk", async () => {
    const h = harness([{ stage: "no-liquidity" }, { stage: "ready" }]);
    await h.run({ lpAmount: 1234n * U, refill: true });
    expect(h.sent.map((x) => x.label)).toEqual(["add to your vault"]);
    expect(h.sent[0].instructions).toHaveLength(1);
    expect(h.sent[0].instructions[0].keys[0].pubkey.equals(h.lpPortfolio)).toBe(true);
    expect(amountOf(h.sent[0].instructions[0])).toBe(1234n * U);
  });
  it("InitRisk's dial refusals stop an opening, but not adding liquidity to a controller that already exists", async () => {
    const tight = { imBps: 600n, mmBps: 500n, tradeFeeBps: 80n }; // fee too high for the margin gap
    const open = harness([{ stage: "no-risk", market: tight }]);
    await expect(open.run()).rejects.toThrow(/too high for the gap/);
    expect(open.sender).not.toHaveBeenCalled();
    const provide = harness([{ stage: "no-liquidity", market: tight }, { stage: "ready" }]);
    await provide.run({ refill: true });
    expect(provide.sent).toHaveLength(1);
  });
  it.each(["no-risk", "no-liquidity"])("stage %s with too little in the wallet: refused before any prompt, naming the amounts", async (stage) => {
    const h = harness([{ stage, walletBalance: 500n * U }]);
    await expect(h.run({ refill: true })).rejects.toThrow(/Providing 1000 USDC needs that much in this wallet; it holds 500 USDC/);
    expect(h.sender).not.toHaveBeenCalled();
  });
  it("if the market never reads ready after the send, nothing more is sent: the press ends with 'not shown yet'", async () => {
    const h = harness([{ stage: "no-risk" }]);
    await expect(h.run()).rejects.toThrow(/not shown it yet/);
    expect(h.sent).toHaveLength(1);
    expect(h.read).toHaveBeenCalledTimes(2 + ENABLE_WAIT_TRIES); // the first read, the one after the signature that looks for an ended market (#4255), then the same waits as before
  });
  it("after a send, a read that fails (rate limit) is tried again: the press still ends done, with the one send", async () => {
    const h = harness([{ stage: "no-risk" }, { stage: "ready" }]);
    let calls = 0; const inner = h.read;
    const flaky = async () => { calls++; if (calls === 2 || calls === 3) throw new Error("429 Too Many Requests"); return inner(); };
    const r = await h.run({}, flaky);
    expect(h.sent).toHaveLength(1);
    expect(r.state.stage).toBe("ready");
    expect(calls).toBeGreaterThanOrEqual(4);
  });
  it("after a send, reads that always fail end the press with the 'not shown yet' message (not the raw error), and nothing more is sent", async () => {
    const h = harness([{ stage: "no-risk" }]);
    let calls = 0; const inner = h.read;
    const dead = async () => { if (calls++ === 0) return inner(); throw new Error("429 Too Many Requests"); };
    await expect(h.run({}, dead)).rejects.toThrow(/not shown it yet/);
    expect(h.sent).toHaveLength(1);
  });
  it("waits about 30 s for the chain to show a step (a cached program scan lags 15 s)", async () => {
    const h = harness([...Array.from({ length: 41 }, () => ({ stage: "no-risk" })), { stage: "ready" }]); // shown on the 41st read after the send (20 s at 500 ms)
    expect((await h.run()).state.stage).toBe("ready");
    expect(h.sent).toHaveLength(1);
    expect(ENABLE_WAIT_TRIES * 500).toBe(30_000);
  });
  it("the market's Launcher record is passed to InitRisk (the creator proves the fee recipient through it)", async () => {
    const record = k(), h = harness([{ stage: "no-risk" }, { stage: "ready" }]);
    h.record(2);
    await h.run({ record });
    const init = h.sent[0].instructions.find((i) => i.programId.equals(P.rcProg) && i.data[0] === 0)!;
    expect(init.keys).toHaveLength(8);
    expect(init.keys[7].pubkey.equals(record)).toBe(true);
  });
  // PRE-READ 1 of council r3: a late read makes an opened market look empty; the press then paid the liquidity a second time
  it("a press on Finish opening never sends a plain deposit: a controller that exists ends the press", async () => {
    const h = harness([{ stage: "no-liquidity" }, { stage: "ready" }]);
    await expect(h.run()).rejects.toThrow(/was opened before and has an empty vault now. Nothing was sent/);
    expect(h.sender).not.toHaveBeenCalled();
  });
  it("a deposit whose result is not shown yet blocks the next one until it can no longer land; a declined one does not", async () => {
    vi.useFakeTimers();
    try {
      const h = harness([{ stage: "no-liquidity" }]);
      await expect(h.run({ refill: true })).rejects.toThrow(/not shown it yet/);
      await expect(h.run({ refill: true })).rejects.toThrow(/last deposit is not confirmed yet, so nothing more was sent/);
      expect(h.sent).toHaveLength(1);
      vi.setSystemTime(Date.now() + REFILL_HOLD_MS);
      const sign = h.d.wallet.signTransaction, refuse = (m: string) => { h.d.wallet.signTransaction = async () => { h.d.wallet.signTransaction = sign; throw new Error(m); }; };
      for (const m of ["User rejected the request.", "User exited the modal before submitting the transaction", "Popup closed"]) { refuse(m); await expect(h.run({ refill: true })).rejects.toThrow(m); } // the wallet signed nothing
      h.sender.mockRejectedValueOnce(new Error("429 Too Many Requests")); // before the wallet was asked: nothing was sent, nothing is held
      await expect(h.run({ refill: true })).rejects.toThrow(/429/);
      for (const m of ["Confirmation timeout (90s) — tx may still land.", "Transaction confirmation cancelled by user. Note: transaction may still land on-chain."]) {
        h.sender.mockImplementationOnce(async (a: Send) => { await a.wallet.signTransaction({}); throw new Error(m); });
        await expect(h.run({ refill: true })).rejects.toThrow(/may still land/);
        await expect(h.run({ refill: true })).rejects.toThrow(/not confirmed yet/);
        vi.setSystemTime(Date.now() + REFILL_HOLD_MS); // it can no longer land (and nothing is left behind for the next test)
      }
    } finally { vi.useRealTimers(); }
  });
  it("a market whose price step has not landed is not opened: no money goes into a market without a price", async () => {
    for (const [verified, why] of [[0, /has no price yet, so nothing was sent. Press Finish launch/], [null, /has not shown this market yet, so nothing was sent/]] as const) {
      const h = harness([{ stage: "no-risk" }, { stage: "ready" }]);
      h.record(verified);
      await expect(h.run({ record: k() })).rejects.toThrow(why);
      expect(h.sender).not.toHaveBeenCalled();
    }
  });
  // #4255: a market that ends while the wallet asks, or after the money went in
  it("(a) the market ends after the wallet signed and before the sending: nothing is broadcast, and the press says nothing was sent", async () => {
    const h = harness([{ stage: "no-risk", closed: false }, { stage: "no-risk", closed: true }]);
    const signed = vi.fn(async (t: unknown) => t); h.d.wallet.signTransaction = signed;
    await expect(h.run()).rejects.toThrow(MARKET_ENDED_SIGNED);
    expect(signed).toHaveBeenCalledTimes(1);
    expect(h.sent).toEqual([]);
  });
  it("(b) the market ends only after the money went in: one send, and the press says the USDC is in the vault", async () => {
    const h = harness([{ stage: "no-risk", closed: false }, { stage: "no-risk", closed: false }, { stage: "ready", closed: true }]);
    await expect(h.run()).rejects.toThrow(ENDED_FILLED);
    expect(h.sent).toHaveLength(1);
  });
  const said = async (reads: Read[], o: { refill?: boolean } = {}) => harness(reads).run({ ...o, market: k() }).then(() => "", (e: Error) => e.message); // a market of its own: no deposit hold of a case before it
  const end = 1_800_000_000n, first = (over: Partial<Read>): Read[] => [{ stage: "no-risk" }, { stage: "no-risk" }, { stage: "ready", closed: true, ...over }];
  it("who adds to a vault is not told the market ended while they were opening it", async () => {
    expect(await said([{ stage: "no-liquidity" }, { stage: "no-liquidity" } /* the look after the signature */, { stage: "ready", closed: true }], { refill: true })).toBe("This market ended while you were adding to it. Your USDC is in its vault. Press Manage on it under My markets: a locked vault pays 7 days after you give notice there and once nobody has a position.");
  });
  it("once the notice has run out there are no 7 days and no notice to give", async () => {
    for (const [reads, o] of [[first({ notice: { end, ran: true } }), {}], [[{ stage: "no-liquidity" }, { stage: "no-liquidity" }, { stage: "ready", closed: true, notice: { end, ran: true } }], { refill: true }]] as const) {
      const m = await said([...reads], o);
      expect(m).toContain("Your USDC is in its vault. Press Manage on it under My markets to see what you can take out.");
      expect(m).not.toMatch(/7 days|notice/);
    }
  });
  it("with the notice given and still running, its date is named and not a notice to give", async () => {
    const m = await said(first({ notice: { end, ran: false } }));
    expect(m).toContain("a locked vault pays from "); expect(m).toMatch(/2027.* and once nobody has a position\.$/); expect(m).not.toMatch(/7 days|give notice/);
  });
  it("a press on a closed market that has money in its vault names where that is; an unfilled one says what it said before", async () => {
    expect(await said([{ stage: "ready", closed: true, lpEquity: 1000n * U }])).toBe("This market has closed, so nothing was sent. The USDC in your vault on it is under My markets.");
    expect(await said([{ stage: "no-risk", closed: true }])).toBe("This market has closed, so nothing was sent. You can launch a new one.");
  });
  it("(c) a read after the signature that fails: the opening goes out as today", async () => {
    const h = harness([{ stage: "no-risk" }, { stage: "ready" }]);
    let calls = 0; const inner = h.read;
    const flaky = async () => { if (calls++ === 1) throw new Error("429 Too Many Requests"); return inner(); };
    const r = await h.run({}, flaky);
    expect(h.sent).toHaveLength(1);
    expect(r.signatures).toEqual(["sig1"]);
    expect(r.state.stage).toBe("ready");
  });
  it("(c) a read after the signature that never answers: 2 seconds at most, then the opening goes out as today", async () => {
    vi.useFakeTimers();
    try {
      const h = harness([{ stage: "no-risk" }, { stage: "ready" }]);
      let calls = 0; const inner = h.read;
      const silent = async () => (calls++ === 1 ? new Promise<never>(() => {}) : inner());
      const t0 = Date.now();
      const p = h.run({}, silent as never);
      for (let i = 0; i < 50 && h.sent.length === 0; i++) await vi.advanceTimersByTimeAsync(100);
      expect(Date.now() - t0).toBeGreaterThanOrEqual(2_000);
      expect((await p).state.stage).toBe("ready");
      expect(h.sent).toHaveLength(1);
    } finally { vi.useRealTimers(); }
  });
  it("the page is left while it looks: what was signed is not sent, with a press of the page and without one", async () => {
    for (const how of ["press", "stopped"] as const) {
      const h = harness([{ stage: "no-risk" }, { stage: "no-risk" }, { stage: "ready" }]); let left = false, n = 0; const inner = h.read;
      const look = async () => { if (n++ === 1) left = true; return inner(); };
      if (how === "stopped") h.d.stopped = () => left; else h.d.press = { check: () => { if (left) throw new Error("You left the page."); }, changed: () => left } as never;
      await expect(h.run({}, look as never)).rejects.toThrow(how === "press" ? /left the page/ : /Nothing more was sent/); expect(h.sent).toEqual([]);
    }
  });
  it("a wallet whose key is a getter reaches the sender with it", async () => {
    const h = harness([{ stage: "no-risk" }, { stage: "no-risk" }, { stage: "ready" }]); class W { get publicKey() { return creator; } async signTransaction(t: unknown) { return t; } }
    h.d.wallet = new W() as never; await h.run(); expect((h.sender.mock.calls[0]![0] as unknown as { wallet: { publicKey: PublicKey } }).wallet.publicKey.equals(creator)).toBe(true);
  });
});

describe("endedNow: whether the market has ended while the wallet asked (#4255)", () => {
  const d = { ctx: mkCtx(), wallet: { publicKey: creator } } as never as Pick<AddonFlowDeps, "ctx" | "wallet">;
  const answers = (r: unknown) => vi.fn(async () => r as never);
  it("true only for a market that reads closed", async () => {
    expect(await endedNow(d, P.market, answers({ closed: true }))).toBe(true);
    expect(await endedNow(d, P.market, answers({ closed: false }))).toBe(false);
    expect(await endedNow(d, P.market, answers({ stage: "ready" }))).toBe(false);
  });
  it("a read that fails says false", async () => {
    expect(await endedNow(d, P.market, vi.fn(async () => { throw new Error("429 Too Many Requests"); }) as never)).toBe(false);
  });
  it("a read that never answers, or answers after 2 seconds, says false", async () => {
    vi.useFakeTimers();
    try {
      const never = endedNow(d, P.market, (() => new Promise(() => {})) as never);
      const late = endedNow(d, P.market, (() => new Promise((ok) => setTimeout(() => ok({ closed: true }), 2_500))) as never);
      await vi.advanceTimersByTimeAsync(2_000);
      expect(await never).toBe(false);
      expect(await late).toBe(false);
    } finally { vi.useRealTimers(); }
  });
});

describe("money into a vault: a market that ends while the wallet asks gets nothing sent, also on a vault that is filled again", () => {
  const signedThen = async (closed: boolean, how: "open flow" | "add flow") => {
    const market = k(), lpPortfolio = k(), reads = [{ closed: false }, { closed }, { closed: false }]; let n = 0;
    const read = vi.fn(async () => ({ stage: n > 1 ? "ready" : "no-liquidity", cfg: { lpAuth: creator, lpPortfolio }, cfgAddress: null, market: M, lpEquity: 0n, lpAuth: null, walletBalance: 5000n * U, closed: reads[Math.min(n++, reads.length - 1)]!.closed }));
    const sent: string[] = [], sender = vi.fn(async ({ plan, wallet }: { plan: { label: string }; wallet: { signTransaction: (t: unknown) => Promise<unknown> } }) => { await wallet.signTransaction({}); sent.push(plan.label); return "sig"; });
    const d = { ctx: mkCtx(), wallet: { publicKey: creator, signTransaction: async (t: unknown) => t }, sender, sleep: async () => {} } as unknown as AddonFlowDeps;
    const run = how === "add flow" ? addLiquidityFlow(d, { market, amount: 10n * U }, read as never) : openTradingFlow(d, { market, creator, lpAmount: 10n * U, refill: true }, { read: read as never });
    return { said: await run.then(() => "", (e: Error) => e.message), sent, d, market };
  };
  it.each(["add flow", "open flow"] as const)("%s: ended after the signature, nothing is broadcast, and a next press is not held back", async (how) => {
    const first = await signedThen(true, how);
    expect(first.said).toBe(MARKET_ENDED_SIGNED); expect(first.sent).toEqual([]); expect(depositUnclear(first.market)).toBe(false);
  });
  it.each(["add flow", "open flow"] as const)("%s: a market that is still open is sent to as before", async (how) => { expect((await signedThen(false, how)).sent).toEqual(["add to your vault"]); });
});
