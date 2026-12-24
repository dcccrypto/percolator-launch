// @vitest-environment node
/** "Enable trading" for a launcher-created market: dials scale with the market's margin, named refusals, 3 plans that fit a packet, chain-driven resume. No validator. */
import { describe, it, expect, vi } from "vitest";
import { Keypair, PublicKey, Transaction, TransactionInstruction, ComputeBudgetProgram } from "@solana/web3.js";
import { PORTFOLIO_SIZE, companions } from "@percolator/lean";
import { getAssociatedTokenAddressSync } from "@solana/spl-token";
import {
  defaultDials, validateEnable, planInitRisk, planInitReceivers, planProvide, planReceiversAndProvide, planWireSize, tradingStateOf, tradeBlockReason, RX_DEPOSIT, enableTradingFlow, MAX_TX_BYTES,
} from "@/lib/engine/addons/views/enable";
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
  it("amounts: LP above zero; wallet must cover LP + the two receivers", () => {
    expect(names({ lpAmount: 0n })).toContain("lpAmountZero");
    const r = validateEnable({ ...ok, walletBalance: 1000n * U });
    expect(r.map((x) => x.name)).toContain("walletBalanceLow");
    expect(r.find((x) => x.name === "walletBalanceLow")!.text).toMatch(/1010/); // 1000 + 2 x 5
  });
  it("market margin out of range", () => expect(names({ market: { ...M, imBps: 0n } })).toContain("marketMarginRange"));
});

describe("trading state and the reason Buy / Sell are off", () => {
  const cfg = (o: Record<string, unknown> = {}) => ({ rxLong: k(), rxShort: k(), lpAuth: creator, ...o }) as never;
  it("no cfg -> not initialised", () => { const s = tradingStateOf({ cfg: null, lpEquity: 0n, rx: null }); expect(s.stage).toBe("no-risk"); expect(tradeBlockReason(s)).toMatch(/not open for trading yet/i); });
  it("cfg with receivers unset -> receivers pending", () => expect(tradingStateOf({ cfg: cfg({ rxLong: PublicKey.default, rxShort: PublicKey.default }), lpEquity: 0n, rx: null }).stage).toBe("no-receivers"));
  it("receivers set, no LP money or no receiver money -> no liquidity", () => {
    expect(tradingStateOf({ cfg: cfg(), lpEquity: 0n, rx: { long: RX_DEPOSIT, short: RX_DEPOSIT } }).stage).toBe("no-liquidity");
    expect(tradingStateOf({ cfg: cfg(), lpEquity: 500n * U, rx: { long: 0n, short: RX_DEPOSIT } }).stage).toBe("no-liquidity");
  });
  it("LP and both receivers funded -> ready; no reason", () => { const s = tradingStateOf({ cfg: cfg(), lpEquity: 500n * U, rx: { long: RX_DEPOSIT, short: RX_DEPOSIT } }); expect(s.stage).toBe("ready"); expect(tradeBlockReason(s)).toBeNull(); });
  it("legacy items without a trading state are not blocked (base deployment markets)", () => expect(tradeBlockReason(undefined)).toBeNull());
});

// ---------------------------------------------------------------- plans
const rent = async (n: number) => 1_000_000 + n * 7;
/** Core op 6 (DepositCollateral): [6, amount u64 LE]; the stub carries the real amount so a test can see what a plan deposits */
const depositData = (amount: bigint) => { const b = Buffer.alloc(9); b[0] = 6; b.writeBigUInt64LE(amount, 1); return b; };
const amountOf = (ix: { data: Uint8Array }) => Buffer.from(ix.data).readBigUInt64LE(1);
const mkCtx = (extra: Partial<AddonsContext["conn"]> = {}): AddonsContext => ({
  conn: { getMinimumBalanceForRentExemption: rent, ...extra },
  lean: {
    deployment: { programs: { percolator: P.percolator }, dex: P.dex, quoteMint: P.mint },
    client: {
      deposit: async (a: { portfolio: PublicKey; depositor: PublicKey; sourceToken: PublicKey; amount: bigint }) => [
        // the real Core op 6 instruction shape: 8 accounts, 9 data bytes
        new TransactionInstruction({ programId: P.percolator, data: depositData(a.amount), keys: [a.portfolio, a.depositor, a.sourceToken, P.vaultKey, P.mint, P.dex, P.tokenProgram, P.percolator].map((pubkey, i) => ({ pubkey, isSigner: i === 1, isWritable: i !== 7 })) }),
      ],
    },
  },
  dep: { risk: { program: P.rcProg } },
}) as never;

/** the bytes sendTx finally puts on the wire (heap frame + CU limit + CU price + the plan), signed by the plan's own keypairs + the wallet */
const wireSize = (ixs: import("@solana/web3.js").TransactionInstruction[], feePayer: PublicKey) => {
  const tx = new Transaction().add(
    ComputeBudgetProgram.requestHeapFrame({ bytes: 131072 }), ComputeBudgetProgram.setComputeUnitLimit({ units: 1_400_000 }), ComputeBudgetProgram.setComputeUnitPrice({ microLamports: 1_000_000 }), ...ixs);
  tx.feePayer = feePayer; tx.recentBlockhash = PublicKey.default.toBase58();
  const msg = tx.serializeMessage();
  return 1 + 64 * msg[0] + msg.length;
};

describe("the three plans (SDK builders, journey S3 account lists) fit one transaction each", () => {
  const dials = defaultDials(M, creator);
  it("InitRisk: create RC cfg + create LP portfolio + InitRisk(7 accounts, 232 B), signed by the two fresh keys", async () => {
    const p = await planInitRisk(mkCtx(), { creator, market: P.market, dials });
    expect(p.instructions).toHaveLength(3);
    expect(p.signers).toHaveLength(2);
    const [create1, create2, init] = p.instructions;
    expect(create1.programId.toBase58()).toBe("11111111111111111111111111111111");
    expect(create2.programId.toBase58()).toBe("11111111111111111111111111111111");
    expect(init.programId.equals(P.rcProg)).toBe(true);
    expect(init.data.length).toBe(232);
    expect(init.keys).toHaveLength(7);
    const cfg = p.signers[0].publicKey, lp = p.signers[1].publicKey;
    expect(init.keys[0].pubkey.equals(cfg) && init.keys[0].isSigner).toBe(true);
    expect(init.keys[1].pubkey.equals(creator) && init.keys[1].isSigner).toBe(true);
    expect(init.keys[5].pubkey.equals(lp)).toBe(true);
    expect(init.keys[6].pubkey.equals(RC.deriveRcPda(P.rcProg, cfg)[0])).toBe(true);
    // the bump is the PDA's
    expect(init.data[1]).toBe(RC.deriveRcPda(P.rcProg, cfg)[1]);
    expect(p.created?.equals(cfg)).toBe(true);
    // space of the two created accounts
    expect(Buffer.from(create1.data).readBigUInt64LE(12)).toBe(BigInt(RC.RC_CFG_SIZE));
    expect(Buffer.from(create2.data).readBigUInt64LE(12)).toBe(BigInt(PORTFOLIO_SIZE));
    expect(wireSize(p.instructions, creator)).toBeLessThanOrEqual(MAX_TX_BYTES);
  });
  it("InitRisk of a launched market (RC v8c): the Launcher MarketRecord is the READ-ONLY 8th account, the creator signs as payer, one transaction still", async () => {
    const record = k();
    const p = await planInitRisk(mkCtx(), { creator, market: P.market, dials, record });
    const init = p.instructions[2];
    expect(init.keys).toHaveLength(8);
    expect(init.keys[1].pubkey.equals(creator) && init.keys[1].isSigner).toBe(true);
    expect(init.keys[7].pubkey.equals(record) && !init.keys[7].isSigner && !init.keys[7].isWritable).toBe(true);
    expect(init.data.length).toBe(232);
    expect(wireSize(p.instructions, creator)).toBeLessThanOrEqual(MAX_TX_BYTES);
    expect((await planInitRisk(mkCtx(), { creator, market: P.market, dials, record: null })).instructions[2].keys).toHaveLength(7);
  });
  it("InitReceiver x2: 2 creates + 2 ops [12, 1] [12, 2]", async () => {
    const cfg = k();
    const p = await planInitReceivers(mkCtx(), { creator, cfg });
    expect(p.instructions).toHaveLength(4);
    expect(p.signers).toHaveLength(2);
    const ops = p.instructions.slice(2);
    expect([...ops[0].data]).toEqual([12, 1]);
    expect([...ops[1].data]).toEqual([12, 2]);
    expect(ops[0].keys[3].pubkey.equals(p.signers[0].publicKey)).toBe(true);
    expect(ops[1].keys[3].pubkey.equals(p.signers[1].publicKey)).toBe(true);
    expect(ops[0].keys[4].pubkey.equals(RC.deriveRcPda(P.rcProg, cfg)[0])).toBe(true);
    expect(wireSize(p.instructions, creator)).toBeLessThanOrEqual(MAX_TX_BYTES);
  });
  it("LP provision: deposits of the LP amount and 5 USDC into each receiver, in ONE transaction", async () => {
    const rc = { lpPortfolio: k(), rxLong: k(), rxShort: k() };
    const p = await planProvide(mkCtx(), { creator, rc, lpAmount: 1000n * U, need: { lp: true, rxLong: true, rxShort: true } });
    expect(p.instructions).toHaveLength(3);
    expect(p.signers).toHaveLength(0);
    expect(p.instructions[0].keys[0].pubkey.equals(rc.lpPortfolio)).toBe(true);
    expect(p.instructions[1].keys[0].pubkey.equals(rc.rxLong)).toBe(true);
    expect(p.instructions[2].keys[0].pubkey.equals(rc.rxShort)).toBe(true);
    expect(wireSize(p.instructions, creator)).toBeLessThanOrEqual(MAX_TX_BYTES);
  });
  it("only the missing deposits are sent (a resumed flow never deposits twice)", async () => {
    const rc = { lpPortfolio: k(), rxLong: k(), rxShort: k() };
    const p = await planProvide(mkCtx(), { creator, rc, lpAmount: 1000n * U, need: { lp: false, rxLong: true, rxShort: false } });
    expect(p.instructions).toHaveLength(1);
    expect(p.instructions[0].keys[0].pubkey.equals(rc.rxLong)).toBe(true);
  });
});

describe("receivers + liquidity in ONE transaction (ux-speed-1223: 3 wallet prompts -> 2)", () => {
  const cfg = k(), lpPortfolio = k();
  it("4 receiver instructions then 3 deposits, the deposits name the receivers' fresh keys, the signers are those two keys, and it fits the packet", async () => {
    const p = await planReceiversAndProvide(mkCtx(), { creator, cfg, lpPortfolio, lpAmount: 1000n * U, needLp: true });
    expect(p.label).toBe("set up receivers and add liquidity");
    expect(p.instructions).toHaveLength(7);
    expect(p.signers).toHaveLength(2);
    const [xl, xs] = p.signers.map((s) => s.publicKey);
    expect([...p.instructions[2].data]).toEqual([12, 1]);
    expect([...p.instructions[3].data]).toEqual([12, 2]);
    const deps = p.instructions.slice(4);
    expect(deps[0].keys[0].pubkey.equals(lpPortfolio)).toBe(true);
    expect(deps[1].keys[0].pubkey.equals(xl)).toBe(true);
    expect(deps[2].keys[0].pubkey.equals(xs)).toBe(true);
    expect(planWireSize(p, creator)).toBeLessThanOrEqual(MAX_TX_BYTES);
    // and it is what the two separate plans carried (same instruction bytes in the same order), nothing added or dropped
    const sepIxs = [...(await planInitReceivers(mkCtx(), { creator, cfg })).instructions, ...(await planProvide(mkCtx(), { creator, rc: { lpPortfolio, rxLong: xl, rxShort: xs }, lpAmount: 1000n * U, need: { lp: true, rxLong: true, rxShort: true } })).instructions];
    // the two separate plans' instructions, byte for byte, in the same order (receivers' keys are fresh per call, so compare the deposits and the non-key parts)
    expect(p.instructions.map((i) => Buffer.from(i.data).toString("hex")).slice(4)).toEqual(sepIxs.map((i) => Buffer.from(i.data).toString("hex")).slice(4));
    expect(p.instructions.slice(0, 4).map((i) => Buffer.from(i.data).toString("hex"))).toEqual(sepIxs.slice(0, 4).map((i) => Buffer.from(i.data).toString("hex")));
    // the amounts and where they go: the LP gets the chosen amount, each receiver RX_DEPOSIT, from the creator's token account
    expect(deps.map(amountOf)).toEqual([1000n * U, RX_DEPOSIT, RX_DEPOSIT]);
    for (const dep of deps) expect(dep.keys[1].pubkey.equals(creator)).toBe(true);
    expect(deps[0].keys[2].pubkey.equals(getAssociatedTokenAddressSync(P.mint, creator))).toBe(true);
    expect(p.instructions[2].keys.some((kk) => kk.pubkey.equals(cfg))).toBe(true); expect(p.instructions[3].keys.some((kk) => kk.pubkey.equals(cfg))).toBe(true); // both InitReceivers are for THIS market's cfg
  });
  it("an LP that already has money is not deposited into again: only the two receivers get a deposit", async () => {
    const p = await planReceiversAndProvide(mkCtx(), { creator, cfg, lpPortfolio, lpAmount: 1000n * U, needLp: false });
    expect(p.instructions).toHaveLength(6);
    expect(p.instructions.slice(4).every((i) => !i.keys[0].pubkey.equals(lpPortfolio))).toBe(true);
  });
  it("if the two ever stop fitting one packet, only the receivers go (the liquidity follows in a second step of the same press, as before)", async () => {
    const fat = mkCtx(); // a deposit with a lot of extra accounts: over the packet limit
    (fat.lean as unknown as { client: { deposit: unknown } }).client.deposit = async (a: { portfolio: PublicKey; depositor: PublicKey }) => [new TransactionInstruction({ programId: P.percolator, data: Buffer.alloc(9), keys: [a.portfolio, a.depositor, ...Array.from({ length: 40 }, k)].map((pubkey) => ({ pubkey, isSigner: false, isWritable: true })) })];
    const p = await planReceiversAndProvide(fat, { creator, cfg, lpPortfolio, lpAmount: 1000n * U, needLp: true });
    expect(p.label).toBe("set up receivers");
    expect(p.instructions).toHaveLength(4);
  });
  it("a transaction that web3.js CAN encode but whose signed size is over 1232 bytes also falls back (the size check itself, not only the encoder's error)", async () => {
    // grow the deposits' account lists until the signed wire size is just over the limit while the message still encodes (3 signatures = 193 bytes outside the message)
    let sizeSeen = 0, extra = 0;
    for (extra = 1; extra < 40; extra++) {
      const c = mkCtx();
      (c.lean as unknown as { client: { deposit: unknown } }).client.deposit = async (a: { portfolio: PublicKey; depositor: PublicKey }) => [new TransactionInstruction({ programId: P.percolator, data: Buffer.alloc(9), keys: [a.portfolio, a.depositor, ...Array.from({ length: extra }, k)].map((pubkey) => ({ pubkey, isSigner: false, isWritable: true })) })];
      const p = await planReceiversAndProvide(c, { creator, cfg, lpPortfolio, lpAmount: 1000n * U, needLp: true });
      const merged = p.label === "set up receivers and add liquidity";
      if (!merged) { sizeSeen = planWireSize({ ...p, label: "x", instructions: [...(await planInitReceivers(c, { creator, cfg })).instructions, ...(await planProvide(c, { creator, rc: { lpPortfolio, rxLong: p.signers[0].publicKey, rxShort: p.signers[1].publicKey }, lpAmount: 1000n * U, need: { lp: true, rxLong: true, rxShort: true } })).instructions] }, creator); break; }
    }
    // the first extra count that no longer fits: its merged form must be over the limit but still encodable (finite), i.e. the comparison decided, not the encoder
    expect(sizeSeen).toBeGreaterThan(MAX_TX_BYTES);
    expect(Number.isFinite(sizeSeen)).toBe(true);
  });
});

// ---------------------------------------------------------------- the flow resumes from chain state
describe("enableTradingFlow is chain-driven", () => {
  it("refuses a wallet that did not create the market", async () => {
    const d = { ctx: mkCtx(), wallet: { publicKey: k() } } as unknown as AddonFlowDeps;
    await expect(enableTradingFlow(d, { market: P.market, creator, lpAmount: 1000n * U })).rejects.toThrow(/only the market's creator/i);
  });
  it("refuses to deposit under another LP authority (a front-run InitRisk): names it", async () => {
    const state = { stage: "no-liquidity" as const, cfg: { lpAuth: k() }, cfgAddress: k(), rc: { lpPortfolio: k(), rxLong: k(), rxShort: k() }, market: M, lpEquity: 0n, rx: { long: 0n, short: 0n }, walletBalance: 5000n * U };
    const d = { ctx: mkCtx(), wallet: { publicKey: creator } } as unknown as AddonFlowDeps;
    await expect(enableTradingFlow(d, { market: P.market, creator, lpAmount: 1000n * U }, { read: async () => state as never, paused: false })).rejects.toThrow(/different LP authority/i);
  });
  it("stage no-receivers: ONE send for the receivers and the liquidity (no InitRisk, no second prompt)", async () => {
    const cfgAddress = k(), rc = { lpPortfolio: k(), rxLong: k(), rxShort: k() };
    const stages: string[] = ["no-receivers", "ready"];
    let i = 0;
    const read = async () => ({ stage: stages[Math.min(i, stages.length - 1)], cfg: { lpAuth: creator }, cfgAddress, rc, market: M, lpEquity: 0n, rx: { long: 0n, short: 0n }, walletBalance: 5000n * U });
    const sent: string[] = [];
    const sender = vi.fn(async ({ plan }: { plan: { label: string } }) => { sent.push(plan.label); i++; return `sig${sent.length}`; });
    const d = { ctx: { ...mkCtx(), lean: { ...mkCtx().lean, isTransientError: () => false, explainError: () => "" } }, wallet: { publicKey: creator }, sender, sleep: async () => {} } as unknown as AddonFlowDeps;
    const r = await enableTradingFlow(d, { market: P.market, creator, lpAmount: 1000n * U }, { read: read as never, paused: false });
    expect(sent).toEqual(["set up receivers and add liquidity"]);
    expect(r.signatures).toEqual(["sig1"]);
  });
  /** a flow harness: `reads` is what each chain read returns, in order (the last one repeats); `sent` records what each send carried */
  const harness = (reads: { stage: string; lpEquity?: bigint; lpAuth?: PublicKey; rx?: { long: bigint; short: bigint } }[], ctxOver: Partial<AddonsContext> = {}) => {
    const cfgAddress = k(), rc = { lpPortfolio: k(), rxLong: k(), rxShort: k() };
    let n = 0;
    const read = async () => { const r = reads[Math.min(n++, reads.length - 1)]; return { stage: r.stage, cfg: { lpAuth: r.lpAuth ?? creator }, cfgAddress, rc, market: M, lpEquity: r.lpEquity ?? 0n, rx: r.rx ?? { long: 0n, short: 0n }, walletBalance: 5000n * U }; };
    const sent: { label: string; deposits: { to: string; amount: bigint }[]; initReceiversFor: string[][] }[] = [];
    const sender = vi.fn(async ({ plan }: { plan: { label: string; instructions: TransactionInstruction[] } }) => {
      sent.push({ label: plan.label, initReceiversFor: plan.instructions.filter((i) => i.data[0] === 12).map((i) => i.keys.map((x) => x.pubkey.toBase58())), deposits: plan.instructions.filter((i) => i.data[0] === 6 && i.data.length === 9).map((i) => ({ to: i.keys[0].pubkey.toBase58(), amount: amountOf(i) })) });
      return `sig${sent.length}`;
    });
    const base = { ...mkCtx(), ...ctxOver } as AddonsContext;
    const d = { ctx: { ...base, lean: { ...base.lean, isTransientError: () => false, explainError: () => "" } }, wallet: { publicKey: creator }, sender, sleep: async () => {} } as unknown as AddonFlowDeps;
    return { d, read: read as never, sent, sender, cfgAddress, rc, reads: () => n };
  };
  it("F1: after the merged send, a read that shows the receivers but not yet the deposit does NOT make the press deposit again; it waits for ready", async () => {
    const h = harness([{ stage: "no-receivers" }, { stage: "no-liquidity", rx: { long: 5n * U, short: 5n * U } }, { stage: "no-liquidity", rx: { long: 5n * U, short: 5n * U } }, { stage: "ready", lpEquity: 1000n * U, rx: { long: 5n * U, short: 5n * U } }]);
    const r = await enableTradingFlow(h.d, { market: P.market, creator, lpAmount: 1000n * U }, { read: h.read, paused: false });
    expect(h.sent).toHaveLength(1);
    expect(r.signatures).toEqual(["sig1"]);
    expect(r.state.stage).toBe("ready");
  });
  it("F1: if the market never reads ready after the merged send, nothing more is sent: the press ends with 'not shown yet' and the next press starts from a fresh read", async () => {
    const h = harness([{ stage: "no-receivers" }, { stage: "no-liquidity", rx: { long: 5n * U, short: 5n * U } }]);
    await expect(enableTradingFlow(h.d, { market: P.market, creator, lpAmount: 1000n * U }, { read: h.read, paused: false })).rejects.toThrow(/not shown it yet/);
    expect(h.sent).toHaveLength(1);
  });
  it("F2: the merged step deposits the chosen amount into the LP portfolio and 5 USDC into each receiver, once; an LP that already has money gets nothing more", async () => {
    const h = harness([{ stage: "no-receivers" }, { stage: "ready" }]);
    await enableTradingFlow(h.d, { market: P.market, creator, lpAmount: 1234n * U }, { read: h.read, paused: false });
    expect(h.sent[0].deposits.map((x) => x.amount)).toEqual([1234n * U, RX_DEPOSIT, RX_DEPOSIT]);
    expect(h.sent[0].deposits[0].to).toBe(h.rc.lpPortfolio.toBase58());
    expect(h.sent[0].initReceiversFor).toHaveLength(2);
    for (const keys of h.sent[0].initReceiversFor) expect(keys).toContain(h.cfgAddress.toBase58()); // both InitReceivers are for the market's own cfg
    const funded = harness([{ stage: "no-receivers", lpEquity: 7n * U }, { stage: "ready" }]);
    await enableTradingFlow(funded.d, { market: P.market, creator, lpAmount: 1234n * U }, { read: funded.read, paused: false });
    expect(funded.sent[0].deposits.map((x) => x.amount)).toEqual([RX_DEPOSIT, RX_DEPOSIT]);
    expect(funded.sent[0].deposits.some((x) => x.to === funded.rc.lpPortfolio.toBase58())).toBe(false);
  });
  it("F3: another LP authority is refused at stage no-receivers too (it deposits there now), before any prompt", async () => {
    const h = harness([{ stage: "no-receivers", lpAuth: k() }]);
    await expect(enableTradingFlow(h.d, { market: P.market, creator, lpAmount: 1000n * U }, { read: h.read, paused: false })).rejects.toThrow(/different LP authority/i);
    expect(h.sender).not.toHaveBeenCalled();
  });
  it("a merged step that did not fit one packet sends the receivers only, then the liquidity in a second step (one deposit each)", async () => {
    const fatCtx = mkCtx();
    (fatCtx.lean as unknown as { client: { deposit: unknown } }).client.deposit = async (a: { portfolio: PublicKey; depositor: PublicKey; amount: bigint }) => [new TransactionInstruction({ programId: P.percolator, data: depositData(a.amount), keys: [a.portfolio, a.depositor, ...Array.from({ length: 40 }, k)].map((pubkey) => ({ pubkey, isSigner: false, isWritable: true })) })];
    const h = harness([{ stage: "no-receivers" }, { stage: "no-liquidity", rx: { long: 5n * U, short: 5n * U } }, { stage: "ready" }], { lean: fatCtx.lean });
    const r = await enableTradingFlow(h.d, { market: P.market, creator, lpAmount: 1000n * U }, { read: h.read, paused: false });
    expect(h.sent.map((x) => x.label)).toEqual(["set up receivers", "add liquidity"]);
    expect(h.sent[1].deposits).toHaveLength(1); expect(h.sent[1].deposits[0].amount).toBe(1000n * U);
    expect(r.signatures).toHaveLength(2);
  });
  it("G1: after the merged send, a read that shows the LP deposit but not the receivers' does NOT count as done and is not deposited again", async () => {
    const h = harness([{ stage: "no-receivers" }, { stage: "no-receivers", lpEquity: 1000n * U }, { stage: "ready", lpEquity: 1000n * U, rx: { long: 5n * U, short: 5n * U } }]);
    await enableTradingFlow(h.d, { market: P.market, creator, lpAmount: 1000n * U }, { read: h.read, paused: false });
    expect(h.sent).toHaveLength(1);
  });
  it("G2: the liquidity-only step deposits the chosen amount into the LP portfolio only; funded LP with empty receivers (read as no-liquidity) gets 5 + 5 only", async () => {
    const rx = { long: 5n * U, short: 5n * U };
    const a = harness([{ stage: "no-liquidity", rx }, { stage: "ready" }]);
    await enableTradingFlow(a.d, { market: P.market, creator, lpAmount: 1234n * U }, { read: a.read, paused: false });
    expect(a.sent[0].deposits).toEqual([{ to: a.rc.lpPortfolio.toBase58(), amount: 1234n * U }]);
    const b = harness([{ stage: "no-liquidity", lpEquity: 9n * U }, { stage: "ready" }]);
    await enableTradingFlow(b.d, { market: P.market, creator, lpAmount: 1234n * U }, { read: b.read, paused: false });
    expect(b.sent[0].deposits.map((x) => [x.to, x.amount])).toEqual([[b.rc.rxLong.toBase58(), RX_DEPOSIT], [b.rc.rxShort.toBase58(), RX_DEPOSIT]]);
  });
  it("G3: after the liquidity-only send, an empty scan (no-risk) or an old read does not count as done: one deposit, then it waits for ready", async () => {
    const rx = { long: 5n * U, short: 5n * U };
    const h = harness([{ stage: "no-liquidity", rx }, { stage: "no-risk" }, { stage: "no-liquidity", rx }, { stage: "ready", lpEquity: 1000n * U, rx }]);
    await enableTradingFlow(h.d, { market: P.market, creator, lpAmount: 1000n * U }, { read: h.read, paused: false });
    expect(h.sent).toHaveLength(1);
  });
  it("after a send, a read that fails (rate limit) is tried again: the press still ends done, with the one send", async () => {
    const h = harness([{ stage: "no-receivers" }, { stage: "ready", lpEquity: 1000n * U, rx: { long: 5n * U, short: 5n * U } }]);
    let calls = 0; const inner = h.read as unknown as () => Promise<unknown>;
    const flaky = (async () => { calls++; if (calls === 2 || calls === 3) throw new Error("429 Too Many Requests"); return inner(); }) as never;
    const r = await enableTradingFlow(h.d, { market: P.market, creator, lpAmount: 1000n * U }, { read: flaky, paused: false });
    expect(h.sent).toHaveLength(1);
    expect(r.state.stage).toBe("ready");
    expect(calls).toBeGreaterThanOrEqual(4);
  });
  it("after a send, reads that always fail end the press with the 'not shown yet' message (not the raw error), and nothing more is sent", async () => {
    const h = harness([{ stage: "no-receivers" }]);
    let calls = 0; const inner = h.read as unknown as () => Promise<unknown>;
    const dead = (async () => { if (calls++ === 0) return inner(); throw new Error("429 Too Many Requests"); }) as never;
    await expect(enableTradingFlow(h.d, { market: P.market, creator, lpAmount: 1000n * U }, { read: dead, paused: false })).rejects.toThrow(/not shown it yet/);
    expect(h.sent).toHaveLength(1);
  });
  it("stage no-liquidity (a market an older version left half-way): the liquidity-only step, as before", async () => {
    const cfgAddress = k(), rc = { lpPortfolio: k(), rxLong: k(), rxShort: k() };
    const stages: string[] = ["no-liquidity", "ready"]; let i = 0;
    const read = async () => ({ stage: stages[Math.min(i, stages.length - 1)], cfg: { lpAuth: creator }, cfgAddress, rc, market: M, lpEquity: 0n, rx: { long: 5n * U, short: 5n * U }, walletBalance: 5000n * U });
    const sent: string[] = [];
    const sender = vi.fn(async ({ plan }: { plan: { label: string } }) => { sent.push(plan.label); i++; return "sig"; });
    const d = { ctx: { ...mkCtx(), lean: { ...mkCtx().lean, isTransientError: () => false, explainError: () => "" } }, wallet: { publicKey: creator }, sender, sleep: async () => {} } as unknown as AddonFlowDeps;
    await enableTradingFlow(d, { market: P.market, creator, lpAmount: 1000n * U }, { read: read as never, paused: false });
    expect(sent).toEqual(["add liquidity"]);
  });
  it("stage no-receivers with too little in the wallet: refused before any prompt, naming the amounts (the deposits are in this transaction now)", async () => {
    const cfgAddress = k(), rc = { lpPortfolio: k(), rxLong: k(), rxShort: k() };
    const read = async () => ({ stage: "no-receivers", cfg: { lpAuth: creator }, cfgAddress, rc, market: M, lpEquity: 0n, rx: { long: 0n, short: 0n }, walletBalance: 500n * U });
    const sender = vi.fn(async () => "sig");
    const d = { ctx: { ...mkCtx(), lean: { ...mkCtx().lean, isTransientError: () => false, explainError: () => "" } }, wallet: { publicKey: creator }, sender, sleep: async () => {} } as unknown as AddonFlowDeps;
    await expect(enableTradingFlow(d, { market: P.market, creator, lpAmount: 1000n * U }, { read: read as never, paused: false })).rejects.toThrow(/takes 1010 USDC; this wallet holds 500 USDC/);
    expect(sender).not.toHaveBeenCalled();
  });
  it("waits about 30 s for the chain to show a step (a cached program scan lags 15 s), then gives up with the retry message", async () => {
    const cfgAddress = k(), rc = { lpPortfolio: k(), rxLong: k(), rxShort: k() };
    let sentN = 0, reads = 0; const lagReads = 40; // the new stage shows only on the 41st read after the send (20 s at 500 ms)
    const read = async () => { reads++; const shown = sentN > 0 && reads > lagReads + 1; return { stage: sentN === 0 || !shown ? "no-receivers" : "ready", cfg: { lpAuth: creator }, cfgAddress, rc, market: M, lpEquity: 0n, rx: { long: 0n, short: 0n }, walletBalance: 5000n * U }; };
    const sender = vi.fn(async () => { sentN++; return "sig1"; });
    const d = { ctx: { ...mkCtx(), lean: { ...mkCtx().lean, isTransientError: () => false, explainError: () => "" } }, wallet: { publicKey: creator }, sender, sleep: async () => {} } as unknown as AddonFlowDeps;
    const r = await enableTradingFlow(d, { market: P.market, creator, lpAmount: 1000n * U }, { read: read as never, paused: false });
    expect(r.state.stage).toBe("ready");
    // and a step that never shows gives up after ENABLE_WAIT_TRIES reads
    sentN = 0; reads = -1000;
    await expect(enableTradingFlow(d, { market: P.market, creator, lpAmount: 1000n * U }, { read: read as never, paused: false })).rejects.toThrow(/not shown it yet/);
  });
  it("step 1 passes the market's Launcher record to InitRisk (RC v8c: the creator proves the fee recipient through it)", async () => {
    const record = k(); const stages: string[] = ["no-risk", "ready"]; let i = 0;
    const read = async () => ({ stage: stages[Math.min(i, stages.length - 1)], cfg: null, cfgAddress: null, rc: null, market: M, lpEquity: 0n, rx: { long: 0n, short: 0n }, walletBalance: 5000n * U });
    const plans: { label: string; instructions: TransactionInstruction[] }[] = [];
    const sender = vi.fn(async ({ plan }: { plan: { label: string; instructions: TransactionInstruction[] } }) => { plans.push(plan); i++; return "sig1"; });
    const d = { ctx: { ...mkCtx(), lean: { ...mkCtx().lean, isTransientError: () => false, explainError: () => "" } }, wallet: { publicKey: creator }, sender, sleep: async () => {} } as unknown as AddonFlowDeps;
    await enableTradingFlow(d, { market: P.market, creator, lpAmount: 1000n * U, record }, { read: read as never, paused: false });
    const init = plans[0].instructions[2];
    expect(init.keys).toHaveLength(8);
    expect(init.keys[7].pubkey.equals(record)).toBe(true);
  });
});
