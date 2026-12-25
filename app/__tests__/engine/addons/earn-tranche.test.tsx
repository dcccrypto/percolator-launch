// @vitest-environment happy-dom
/**
 * Earn panel + flows on the SDK's EarnTranche layer: discovery and verification against this deployment's pins, class prices, one wallet prompt per
 * action, refusals in plain words BEFORE anything is sent, program errors named by their own table, and the panel's states.
 */
import { describe, it, expect, vi, afterEach } from "vitest";
import { render, screen, fireEvent, cleanup } from "@testing-library/react";
import { Keypair, PublicKey, Transaction } from "@solana/web3.js";
import { TOKEN_PROGRAM_ID } from "@solana/spl-token";
import { companions, readTrancheView, readUserEarn, type TrancheView } from "@percolator/lean";

vi.mock("@/hooks/useWalletCompat", () => ({ useWalletCompat: () => ({ publicKey: null }), useConnectionCompat: () => ({ connection: null }) }));

import type { AddonFlowDeps, AddonsContext } from "@/lib/engine/addons/context";
import { readTranches, earnPins, EarnClass, type TrancheCard, type TicketRow } from "@/lib/engine/addons/earn/tranche";
import { earnDepositFlow, earnRequestExitFlow, earnCancelExitFlow, earnLaunchBatchFlow, earnCollectFlow, earnCloseBatchFlow, VALUE_MOVED } from "@/lib/engine/addons/earn/tranche-flows";
import { EarnTrancheList, groupThousands } from "@/components/lean/addons/EarnTranchePanel";
import { Chain, earnWorld, ata, k, tokenAcct, ticketAcct, type Earn, type EarnOpts } from "./m5c-chain";
import { earnExec } from "./earn-program";

/** the Core and the Earn program that go together (a new Earn on the upgraded Core, today's on today's) */
const setRules = (r: string) => { vi.stubEnv("NEXT_PUBLIC_LEAN_CORE_RULES", r); vi.stubEnv("NEXT_PUBLIC_LEAN_EARN_RULES", r); };

const { earnTranche: earn } = companions;
const mkCtx = (w: Earn) => ({
  conn: w.chain, dep: { earn: { program: w.program } },
  lean: { deployment: { programs: { percolator: w.core, percolatorVault: w.pv }, dex: w.dex, quoteMint: w.quote }, isTransientError: () => false, explainError: () => "base-explained", info: async () => ({ quoteDecimals: 6 }), quoteTokenAccount: async (o: PublicKey) => ata(w.quote, o) },
}) as unknown as AddonsContext;
const user = Keypair.generate().publicKey;
const world = (o: EarnOpts = {}, balance = 5_000_000n) => { const w = earnWorld(o); w.chain.put(ata(w.quote, user), TOKEN_PROGRAM_ID, tokenAcct(w.quote, user, balance)); return w; };
const deps = (ctx: AddonsContext, sent: { label: string; instructions: { programId: PublicKey; data: Buffer; keys: { pubkey: PublicKey; isSigner: boolean }[] }[]; signers: Keypair[] }[], over: Partial<AddonFlowDeps> = {}) =>
  ({ ctx, wallet: { publicKey: user }, sender: async ({ plan }: { plan: never }) => { sent.push(plan); earnExec(ctx.conn as unknown as Chain, ctx.dep.earn!.program, (plan as { instructions: never[] }).instructions); return "SIG"; }, sleep: async () => {}, ...over }) as unknown as AddonFlowDeps;
const view = (w: Earn) => readTrancheView(w.chain as never, w.program, w.cfg, earnPins(mkCtx(w)));
afterEach(() => cleanup());

describe("readTranches", () => {
  it("lists the vault that matches the pins with prices and the wallet's holdings, and a foreign vault as not verified (no view, no user)", async () => {
    const w = world(); const foreign = k(), fb = Buffer.from(w.chain.accts.get(w.cfg.toBase58())!.data); k().toBuffer().copy(fb, 104); w.chain.put(foreign, w.program, fb);
    w.chain.put(ata(w.sMint, user), TOKEN_PROGRAM_ID, tokenAcct(w.sMint, user, 120_000n));
    const cards = await readTranches(mkCtx(w), user);
    expect(cards.map((c) => [c.entry.address.equals(w.cfg), !!c.view, !!c.user])).toEqual([[true, true, true], [false, false, false]]);
    const c = cards[0];
    expect([c.view!.senior.priceE6, c.view!.junior.priceE6, c.user!.seniorShares, c.user!.seniorValue]).toEqual([1_000_000n, 1_000_000n, 120_000n, 120_000n]);
    expect(cards[1].entry.problems.join("|")).toMatch(/PV/);
  });
  it("without a wallet there is no user part", async () => { expect((await readTranches(mkCtx(world()), null))[0].user).toBeNull(); });
});

describe("flows: one prompt each, checks first", () => {
  it("deposit: ONE plan [share account, approve, deposit] with a 1 % floor on the shares; a closed vault, a missing receipt, open trades or too little USDC send nothing", async () => {
    const w = world(), ctx = mkCtx(w), sent: never[] = [];
    const r = await earnDepositFlow(deps(ctx, sent), await view(w), { cls: EarnClass.senior, amount: 100_000n });
    expect(sent).toHaveLength(1);
    const ix = (sent[0] as { instructions: { programId: PublicKey; data: Buffer }[] }).instructions;
    expect(ix.map((i) => i.programId.toBase58().slice(0, 4)).length).toBe(3);
    expect([ix[2].programId.equals(w.program), ix[2].data[0], ix[2].data.readBigUInt64LE(8), ix[2].data.readBigUInt64LE(16)]).toEqual([true, 1, 100_000n, 99_000n]);
    expect(r.minSharesOut).toBe(99_000n);
    for (const [o, re] of [[{ receipt: false }, /not been opened/], [{ legs: 1 }, /open trades/]] as const) {
      const w2 = world(o), s2: never[] = [];
      await expect(earnDepositFlow(deps(mkCtx(w2), s2), await view(w2), { cls: 0, amount: 10_000n })).rejects.toThrow(re);
      expect(s2).toHaveLength(0);
    }
    const w3 = world({}, 10n), s3: never[] = [];
    await expect(earnDepositFlow(deps(mkCtx(w3), s3), await view(w3), { cls: 0, amount: 100_000n })).rejects.toThrow(/not have enough USDC/);
    await expect(earnDepositFlow(deps(ctx, s3), await view(w), { cls: 0, amount: 0n })).rejects.toThrow(/more than 0/);
    expect(s3).toHaveLength(0);
  });
  it("request exit: ONE plan, the new ticket key signs; refused (nothing sent) for a vault with open trades", async () => {
    const w = world(), sent: never[] = []; w.chain.put(ata(w.jMint, user), TOKEN_PROGRAM_ID, tokenAcct(w.jMint, user, 50_000n));
    const r = await earnRequestExitFlow(deps(mkCtx(w), sent), await view(w), { cls: EarnClass.junior, shares: 50_000n });
    const plan = sent[0] as { signers: Keypair[]; instructions: { data: Buffer }[] };
    expect([sent.length, plan.signers.length, plan.signers[0].publicKey.equals(r.ticket), plan.instructions[1].data[0], plan.instructions[1].data[1]]).toEqual([1, 1, true, 3, 1]);
    const w2 = world({ legs: 2 }), s2: never[] = [];
    await expect(earnRequestExitFlow(deps(mkCtx(w2), s2), await view(w2), { cls: 0, shares: 1n })).rejects.toThrow(/open trades/);
    expect(s2).toHaveLength(0);
  });
  it("start batch: only when a withdrawal waits and the launch window is open; says when it opens", async () => {
    const closed = world({ pendS: 2000n }), s: never[] = [];       // slot 1000 % 16 = 8 >= window 8: closed, opens in 8 slots
    await expect(earnLaunchBatchFlow(deps(mkCtx(closed), s), await view(closed))).rejects.toThrow(/can start in about 4 s/);
    const none = world({ slot: 1008n }); await expect(earnLaunchBatchFlow(deps(mkCtx(none), s), await view(none))).rejects.toThrow(/No withdrawal is waiting/);
    const open = world({ pendS: 2000n, slot: 1008n });
    await earnLaunchBatchFlow(deps(mkCtx(open), s), await view(open));
    expect(s).toHaveLength(1);
    expect((s[0] as { instructions: { data: Buffer }[] }).instructions.map((i) => i.data[0])).toEqual([2, 6]);
  });
  it("the press is decided on a fresh read, not on the screen's: a view from before the window opened still starts the batch once the chain is in the window; one from inside the window is refused once it closed", async () => {
    const w = world({ pendS: 2000n }), ctx = mkCtx(w), stale = await view(w), s: never[] = [];   // read at slot 1000: window closed
    w.chain.slot = 1008n;                                                                  // now slot % 16 = 0: open
    await earnLaunchBatchFlow(deps(ctx, s), stale);
    expect(s).toHaveLength(1);
    const stale2 = await view(w);
    w.chain.slot = 1032n;
    await expect(earnLaunchBatchFlow(deps(ctx, s), stale2)).rejects.toThrow(/can start in about/);
    expect(s).toHaveLength(1);
  });
  it("collect / cancel by ticket state", async () => {
    const w = world({ batchActive: 1n, batchUnlock: 1010n, grpSeqS: 1n, grpS: { sh: 60_000n, pv: 120n, val: 60_000n }, tktPv: 120n }), ctx = mkCtx(w);
    w.chain.patch(w.receipt, (b) => { b.writeBigUInt64LE(120n, 88); b.writeBigUInt64LE(120_000n, 120); }); // the batch's request at the liquidity vault
    const waiting = k(), launched = k();
    w.chain.put(waiting, w.program, ticketAcct({ cls: 0, cfg: w.cfg, owner: user, shares: 1_000n, no: 2n })); // ticketNo 2 > grpSeqS 1: not launched
    w.chain.put(launched, w.program, ticketAcct({ cls: 0, cfg: w.cfg, owner: user, shares: 60_000n, no: 1n }));
    const v = await view(w), rows = (await readUserEarn(w.chain as never, w.program, v, user, w.quote)).tickets;
    const row = (a: PublicKey) => rows.find((r) => r.address.equals(a))!;
    const sent: never[] = [];
    await expect(earnCollectFlow(deps(ctx, sent), v, row(waiting))).rejects.toThrow(/has not been started/);
    await expect(earnCollectFlow(deps(ctx, sent), v, row(launched))).rejects.toThrow(/can be collected in about 4 s/); // 10 slots
    await expect(earnCancelExitFlow(deps(ctx, sent), v, row(launched))).rejects.toThrow(/already in a batch/);
    expect(sent).toHaveLength(0);
    await earnCancelExitFlow(deps(ctx, sent), v, row(waiting));
    expect((sent[0] as { instructions: { data: Buffer }[] }).instructions[1].data[0]).toBe(5); // [share account if it is gone, CancelExit]
    w.chain.slot = 1010n;                                                                   // unlock reached: ready
    const v2 = await view(w), r2 = (await readUserEarn(w.chain as never, w.program, v2, user, w.quote)).tickets.find((r) => r.address.equals(launched))!;
    expect(r2.status.kind).toBe("ready");
    await earnCollectFlow(deps(ctx, sent), v2, r2);
    const ce = (sent[1] as { instructions: { data: Buffer; keys: { pubkey: PublicKey; isSigner: boolean }[] }[] }).instructions;
    expect([ce.at(-2)!.data[0], ce.at(-2)!.keys.find((x) => x.pubkey.equals(user))!.isSigner, ce.at(-1)!.data[0]]).toEqual([4, true, 3]); // [..., CompleteExit, the transfer that holds the minimum]
  });
  it("close batch only when the program would accept it", async () => {
    const w = world({ batchActive: 1n, batchEligible: 3n, batchUnlock: 1000n }), s: never[] = [];
    await expect(earnCloseBatchFlow(deps(mkCtx(w), s), await view(w))).rejects.toThrow(/^The batch can be closed once all of it is collected, or in about/);
    const w2 = world({ batchActive: 1n, batchEligible: 0n, batchUnlock: 1000n });
    await earnCloseBatchFlow(deps(mkCtx(w2), s), await view(w2));
    expect((s[0] as { instructions: { data: Buffer }[] }).instructions[0].data[0]).toBe(7);
  });
  it("a refusal by the earn program is named from the earn table, by the failing program (1006 = impaired); a code no companion claims (PercolatorVault 501) keeps the base wording", async () => {
    const w = world(), ctx = mkCtx(w);
    const fail = (pid: PublicKey, code: number) => ({ ctx, wallet: { publicKey: user }, sleep: async () => {}, sender: async () => { throw Object.assign(new Error("Simulation failed"), { logs: [`Program ${pid.toBase58()} failed: custom program error: 0x${code.toString(16)}`] }); } }) as unknown as AddonFlowDeps;
    await expect(earnDepositFlow(fail(w.program, 1006), await view(w), { cls: 0, amount: 10_000n })).rejects.toMatchObject({ code: 1006, message: expect.stringContaining("tranche.impaired (1006)") });
    await expect(earnDepositFlow(fail(w.pv, 501), await view(w), { cls: 0, amount: 10_000n })).rejects.toMatchObject({ code: 501, message: expect.stringContaining("base-explained") });
  });
});

// ------------------------------------------------------------------------------------------------------------- the panel
const data = async (w: Earn, over: Record<string, unknown> = {}) => {
  const cards: TrancheCard[] = await readTranches(mkCtx(w), user);
  return { cards, error: null, status: null, actionError: null, busy: null, refresh: async () => {}, deposit: vi.fn(async () => {}), requestExit: vi.fn(async () => {}), cancelExit: vi.fn(async () => {}), launchBatch: vi.fn(async () => {}), collect: vi.fn(async () => {}), closeBatch: vi.fn(async () => {}), ...over };
};
describe("Earn panel", () => {
  it("loading, unavailable and empty states", () => {
    const base = { cards: undefined, error: null, status: null, actionError: null, busy: null, refresh: async () => {} } as never;
    const a = render(<EarnTrancheList data={base} connected />); expect(screen.getByTestId("earn-loading")).toBeInTheDocument(); a.unmount();
    const b = render(<EarnTrancheList data={{ ...(base as object), error: "rpc down" } as never} connected />); expect(screen.getByTestId("earn-unavailable")).toHaveTextContent("rpc down"); b.unmount();
    render(<EarnTrancheList data={{ ...(base as object), cards: [] } as never} connected />); expect(screen.getByTestId("earn-empty")).toBeInTheDocument();
  });
  it("a verified vault shows prices, holdings and actions that call the hook with the parsed amounts", async () => {
    const w = world(); w.chain.put(ata(w.jMint, user), TOKEN_PROGRAM_ID, tokenAcct(w.jMint, user, 700_000n)); w.chain.put(ata(w.quote, user), TOKEN_PROGRAM_ID, tokenAcct(w.quote, user, 3_000_000n));
    const d = await data(w), a = w.cfg.toBase58();
    render(<EarnTrancheList data={d as never} connected />);
    expect(screen.getByTestId(`earn-${a}`)).toHaveAttribute("data-state", "verified");
    expect(screen.getByTestId(`earn-price-senior-${a}`)).toHaveTextContent("1 USDC per share");
    expect(screen.getByTestId(`earn-mine-junior-${a}`)).toHaveTextContent("0.7 ($0.7)");
    expect(screen.getByTestId(`earn-nav-${a}`)).toHaveTextContent("$2");
    fireEvent.change(screen.getByTestId(`earn-class-${a}`), { target: { value: String(EarnClass.junior) } });
    const terms = screen.getByTestId(`earn-exit-terms-${a}`); // beside the deposit button, not only in the folded rules
    expect(terms.textContent).toMatch(/blocked while the vault behind has open trades/); expect(terms.parentElement).toBe(screen.getByTestId(`earn-deposit-${a}`).parentElement!.parentElement);
    fireEvent.change(screen.getByTestId(`earn-deposit-amount-${a}`), { target: { value: "2.5" } });
    fireEvent.click(screen.getByTestId(`earn-deposit-${a}`));
    expect(d.deposit).toHaveBeenCalledWith(expect.objectContaining({ address: w.cfg }), EarnClass.junior, 2_500_000n, expect.any(Function));
    fireEvent.change(screen.getByTestId(`earn-exit-shares-${a}`), { target: { value: "0.25" } });
    fireEvent.click(screen.getByTestId(`earn-exit-${a}`));
    expect(d.requestExit).toHaveBeenCalledWith(expect.objectContaining({ address: w.cfg }), EarnClass.junior, 250_000n, expect.any(Function));
    fireEvent.change(screen.getByTestId(`earn-exit-shares-${a}`), { target: { value: "0.700001" } }); // one more than held
    expect(screen.getByTestId(`earn-exit-${a}`)).toBeDisabled(); expect(screen.getByTestId(`earn-exit-refusal-${a}`)).toHaveTextContent("You do not have that many");
    fireEvent.change(screen.getByTestId(`earn-deposit-amount-${a}`), { target: { value: "3.000001" } });
    expect(screen.getByTestId(`earn-deposit-${a}`)).toBeDisabled(); expect(screen.getByTestId(`earn-deposit-refusal-${a}`)).toHaveTextContent("not have enough USDC");
    fireEvent.change(screen.getByTestId(`earn-deposit-amount-${a}`), { target: { value: "0.009999" } });
    expect(screen.getByTestId(`earn-deposit-${a}`)).toBeDisabled(); expect(screen.getByTestId(`earn-deposit-refusal-${a}`)).toHaveTextContent("Deposit at least $0.01");
  });
  it("the intro states the senior split exactly as the program has it: the configured percentage of the senior's PROPORTIONAL share of gains above the previous best, not of the vault's gains", async () => {
    const w = world(), d = await data(w), a = w.cfg.toBase58();
    render(<EarnTrancheList data={d as never} connected />);
    const text = screen.getByTestId(`earn-${a}`).textContent ?? "";
    expect(text).not.toMatch(/earn \d+(\.\d+)?% of the vault.s gains/);
    expect(text).not.toMatch(/paid first/);
    expect(text).toMatch(/Higher-risk shares take losses first\. Lower-risk shares lose value only after the higher-risk shares are used up, and any recovery restores them first/);
    expect(text).toMatch(/When an update records the vault.s value above its previous recorded best \(deposits and withdrawals do not count\), lower-risk shares gain \d+(\.\d+)?% of their proportional share of the amount above it and higher-risk shares keep the rest\./);
    expect(text).not.toMatch(/other gains go to higher-risk/);
    expect(text).not.toMatch(/previous best value/);
  });
  it("a closed vault disables Deposit and says why; no wallet disables everything", async () => {
    const w = world({ receipt: false }), a = w.cfg.toBase58();
    render(<EarnTrancheList data={(await data(w)) as never} connected />);
    fireEvent.change(screen.getByTestId(`earn-deposit-amount-${a}`), { target: { value: "1" } });
    expect(screen.getByTestId(`earn-deposit-${a}`)).toBeDisabled();
    expect(screen.getByTestId(`earn-deposit-reason-${a}`)).toHaveTextContent(/not been opened/);
    cleanup();
    const w2 = world(); render(<EarnTrancheList data={(await data(w2)) as never} connected={false} />);
    fireEvent.change(screen.getByTestId(`earn-deposit-amount-${w2.cfg.toBase58()}`), { target: { value: "1" } });
    expect(screen.getByTestId(`earn-deposit-${w2.cfg.toBase58()}`)).toBeDisabled();
  });
  it("ui-polish-1223: working vaults first; two or more that do not match are one collapsed line; amounts have thousands separators", async () => {
    const w = world();
    const d = (await data(w)) as { cards: TrancheCard[] };
    const bad = (n: number): TrancheCard => ({ entry: { address: k(), problems: [`p${n}`] }, view: null, user: null } as unknown as TrancheCard);
    render(<EarnTrancheList data={{ ...d, cards: [bad(1), d.cards[0], bad(2), bad(3)] } as never} connected />);
    const ids = screen.getAllByTestId(/^earn-[1-9A-HJ-NP-Za-km-z]{32,44}$/).map((e) => e.getAttribute("data-state"));
    expect(ids).toEqual(["verified", "unverified", "unverified", "unverified"]); // verified first
    const group = screen.getByTestId("earn-unverified-group");
    expect(group.tagName).toBe("DETAILS");
    expect(group.querySelector("summary")?.textContent).toContain("3 other vaults");
    expect(group.hasAttribute("open")).toBe(false);
  });
  it("ui-polish-1223: groupThousands", () => {
    expect(groupThousands("10299.99")).toBe("10,299.99");
    expect(groupThousands("999.5")).toBe("999.5");
    expect(groupThousands("1234567")).toBe("1,234,567");
    expect(groupThousands("-1234.5")).toBe("-1,234.5");
  });
  it("a vault that does not match the pins is 'Not verified' with no action and no button", async () => {
    const w = world({ pv: k() }); w.chain.patch(earn.derivePins(w.program)[0], (b) => w.pv.toBuffer().copy(b, 40)); // pins say another PV than the cfg
    render(<EarnTrancheList data={(await data(w)) as never} connected />);
    const a = w.cfg.toBase58();
    expect(screen.getByTestId(`earn-${a}`)).toHaveAttribute("data-state", "unverified");
    expect(screen.getByTestId(`earn-unverified-${a}`)).toHaveTextContent("Not verified");
    expect(screen.queryAllByRole("button")).toHaveLength(0);
  });
  it("tickets: waiting can be cancelled, a ready one collected, a queued one neither; batch buttons follow the window", async () => {
    const w = world({ batchActive: 1n, batchEligible: 1n, batchUnlock: 1010n, grpSeqS: 1n, grpS: { sh: 60_000n, pv: 120n, val: 60_000n }, pendS: 2000n, slot: 1008n });
    const waiting = k(), queued = k();
    w.chain.put(waiting, w.program, ticketAcct({ cls: 0, cfg: w.cfg, owner: user, shares: 1_000n, no: 2n }));
    w.chain.put(queued, w.program, ticketAcct({ cls: 0, cfg: w.cfg, owner: user, shares: 60_000n, no: 1n }));
    const d = await data(w);
    render(<EarnTrancheList data={d as never} connected />);
    const t = (x: PublicKey) => x.toBase58();
    expect(screen.getByTestId(`earn-ticket-${t(waiting)}`)).toHaveAttribute("data-state", "waiting");
    expect(screen.getByTestId(`earn-cancel-${t(waiting)}`)).toBeEnabled();
    expect(screen.getByTestId(`earn-collect-${t(waiting)}`)).toBeDisabled();
    expect(screen.getByTestId(`earn-ticket-${t(queued)}`)).toHaveAttribute("data-state", "queued");
    expect(screen.getByTestId(`earn-cancel-${t(queued)}`)).toBeDisabled();
    expect(screen.getByTestId(`earn-collect-${t(queued)}`)).toBeDisabled();
    expect(screen.getByTestId(`earn-launch-${w.cfg.toBase58()}`)).toBeDisabled();        // slot 1008 % 16 = 0: window open, a withdrawal waits, but another batch is open (1010)
    expect(screen.getByTestId(`earn-close-${w.cfg.toBase58()}`)).toBeDisabled();
    fireEvent.click(screen.getByTestId(`earn-cancel-${t(waiting)}`));
    expect(d.cancelExit).toHaveBeenCalledTimes(1);
  });
  it("Start batch is pressable while a withdrawal waits even outside the window (the flow says when it opens); with nothing waiting it is off", async () => {
    const w = world({ pendS: 2000n }), a = w.cfg.toBase58();                               // slot 1000 % 16 = 8: closed
    render(<EarnTrancheList data={(await data(w)) as never} connected />);
    expect(screen.getByTestId(`earn-launch-${a}`)).toBeEnabled();
    expect(screen.getByTestId(`earn-launch-${a}`)).toHaveTextContent(/may have to wait up to 4 s/);
    cleanup();
    const n = world(), b = n.cfg.toBase58();
    render(<EarnTrancheList data={(await data(n)) as never} connected />);
    expect(screen.getByTestId(`earn-launch-${b}`)).toBeDisabled();
  });
  it("an action error and the status line are shown", async () => {
    const w = world();
    render(<EarnTrancheList data={(await data(w, { actionError: "deposit: tranche.impaired (1006)" })) as never} connected />);
    expect(screen.getByTestId("earn-status")).toHaveAttribute("data-kind", "error");
  });
});

describe("core rules: an open exit batch closes Earn deposits (portfolio-v1)", () => {
  afterEach(() => vi.unstubAllEnvs());
  const queued = (w: Earn) => { w.chain.accts.get(w.receipt.toBase58())!.data.writeBigUInt64LE(5n, 88); return w; };
  it("leg-v1 is unchanged: a queued exit on the shared receipt does not close deposits", async () => {
    const w = queued(world());
    expect((await readTranches(mkCtx(w), user))[0].view!.deposit.open).toBe(true);
  });
  it("portfolio-v1: the card is closed with the reason, and a view from before the batch opened sends nothing", async () => {
    setRules("portfolio-v1");
    const w = world({ delay: 0n }), stale = await view(w), sent: never[] = [];
    queued(w);
    expect((await readTranches(mkCtx(w), user))[0].view!.deposit).toEqual({ open: false, reason: "Deposits reopen when the current exit batch closes" });
    await expect(earnDepositFlow(deps(mkCtx(w), sent), stale, { cls: EarnClass.senior, amount: 100_000n })).rejects.toThrow(/exit batch closes/);
    expect(sent).toHaveLength(0);
  });
});

// ------------------------------------------------------------------------------------------------------------- program v8: vaults with and without a delay
describe("today's Earn on the upgraded Core: exit-only", () => {
  afterEach(() => vi.unstubAllEnvs());
  it.each([6n, 0n])("vault delay %s: no deposits, in plain words, also from an old view; withdrawing stays open and uses the rules of today's program", async (delay) => {
    const w = world({ delay }), open = await view(w), sent: never[] = [];
    expect((await readTranches(mkCtx(w), user))[0].view!.deposit.open).toBe(true); // today's Core
    vi.stubEnv("NEXT_PUBLIC_LEAN_CORE_RULES", "portfolio-v1");
    const v = (await readTranches(mkCtx(w), user))[0].view!;
    expect(v.deposit).toEqual({ open: false, reason: "New deposits are closed. You can still withdraw, but collect as soon as it is ready: a known weakness lets someone else take money that is left waiting." });
    expect([v.exits.open, v.coreRules]).toEqual([open.exits.open, "leg-v1"]);
    await expect(earnDepositFlow(deps(mkCtx(w), sent), open, { cls: EarnClass.senior, amount: 100_000n })).rejects.toThrow(/deposits are closed/);
    expect(sent).toHaveLength(0);
    vi.stubEnv("NEXT_PUBLIC_LEAN_EARN_RULES", "portfolio-v1"); // a new Earn program there
    expect((await readTranches(mkCtx(w), user))[0].view!.deposit.open).toBe(delay === 0n);
  });
});

describe("Earn after the upgrade (program v8)", () => {
  afterEach(() => vi.unstubAllEnvs());
  // vault: 2000 shares, 2,000,000 atoms -> the ticket's 120 vault shares are worth 120,000 atoms
  const OPEN: EarnOpts = { delay: 0n, batchActive: 1n, batchEligible: 1n, batchUnlock: 990n, grpSeqS: 1n, grpS: { sh: 60_000n, pv: 120n, val: 60_000n }, tktPv: 120n };
  const launched = async (o: EarnOpts = {}) => {
    const w = world({ ...OPEN, ...o }), ticket = k();
    w.chain.put(ticket, w.program, ticketAcct({ cls: 0, cfg: w.cfg, owner: user, shares: 60_000n, no: 1n }));
    const v = await view(w), row = (await readUserEarn(w.chain as never, w.program, v, user, w.quote)).tickets[0];
    return { w, v, row, ticket, id: ticket.toBase58(), ctx: mkCtx(w) };
  };
  type Sent = { instructions: { programId: PublicKey; data: Buffer; keys: { pubkey: PublicKey; isSigner: boolean; isWritable: boolean }[] }[] };
  const refusing = (ctx: AddonsContext, program: PublicKey, code: number) => deps(ctx, [], {
    sender: (async () => { throw Object.assign(new Error("Simulation failed"), { logs: [`Program ${program.toBase58()} failed: custom program error: 0x${code.toString(16)}`] }); }) as never,
  });
  const panel = async (w: Earn, over: Record<string, unknown> = {}) => { const d = await data(w, over); render(<EarnTrancheList data={d as never} connected />); return d; };

  it("portfolio-v1, vault with a delay: closed for deposits in plain words, nothing sent, withdrawing still offered (also while a batch is queued)", async () => {
    setRules("portfolio-v1");
    const w = world(), a = w.cfg.toBase58(), sent: never[] = [], reason = "This vault no longer takes deposits. You can still withdraw what you hold.";
    w.chain.accts.get(w.receipt.toBase58())!.data.writeBigUInt64LE(5n, 88); w.chain.put(ata(w.sMint, user), TOKEN_PROGRAM_ID, tokenAcct(w.sMint, user, 250_000n));
    const card = (await readTranches(mkCtx(w), user))[0];
    expect(card.view!.deposit).toEqual({ open: false, reason });
    await expect(earnDepositFlow(deps(mkCtx(w), sent), await view(w), { cls: 0, amount: 100_000n })).rejects.toThrow(reason);
    expect(sent).toHaveLength(0);
    await panel(w);
    expect(screen.getByTestId(`earn-deposit-reason-${a}`)).toHaveTextContent(reason);
    fireEvent.change(screen.getByTestId(`earn-exit-shares-${a}`), { target: { value: "0.25" } });
    expect(screen.getByTestId(`earn-exit-${a}`)).toBeEnabled();
    await earnRequestExitFlow(deps(mkCtx(w), sent), await view(w), { cls: 0, shares: 1_000n });
    expect(sent).toHaveLength(1);
  });
  it("leg-v1 (today) still takes deposits into a vault with a delay", async () => {
    expect((await readTranches(mkCtx(world()), user))[0].view!.deposit.open).toBe(true);
  });

  it.each([0n, 6n])("collect (vault delay %s) sends a minimum 1 %% under the amount on screen", async (delay) => {
    const { w, v, row, ctx } = await launched({ delay }), sent: never[] = [];
    // a queued vault needs its request on the receipt: 120 shares, capped at 120,000
    const r = w.chain.accts.get(w.receipt.toBase58())!.data; if (delay > 0n) { r.writeBigUInt64LE(120n, 88); r.writeBigUInt64LE(120_000n, 120); }
    expect(row.estimate).toBe(120_000n);
    const had = w.chain.accts.get(ata(w.quote, user).toBase58())?.data.readBigUInt64LE(64) ?? 0n;
    await earnCollectFlow(deps(ctx, sent), v, row);
    const [ix, hold] = (sent[0] as Sent).instructions.slice(-2);
    expect([ix!.data.length, ix!.data[0], ix!.data.readBigUInt64LE(1), ix!.data.readBigUInt64LE(9)]).toEqual([17, 4, 0n, 118_800n]);
    // today's programs ignore it: the token program refuses the whole transaction when less came in
    expect([hold!.programId.equals(TOKEN_PROGRAM_ID), hold!.data[0], hold!.data.readBigUInt64LE(1), hold!.keys[0]!.pubkey.equals(ata(w.quote, user)), hold!.keys[1]!.pubkey.equals(ata(w.quote, user))]).toEqual([true, 3, had + 118_800n, true, true]);
  });
  it("the wallet's USDC account was given to another wallet or is frozen: collect pays into a new account of the wallet, or another one it has, and the screen says so; a deposit is refused", async () => {
    for (const how of ["given", "frozen", "another"] as const) {
      const { w, v, row, id, ctx } = await launched(), sent: never[] = [], other = k(), bad = tokenAcct(w.quote, how === "frozen" ? user : k(), 5_000_000n); if (how === "frozen") bad[108] = 2;
      w.chain.put(ata(w.quote, user), TOKEN_PROGRAM_ID, bad); if (how === "another") w.chain.put(other, TOKEN_PROGRAM_ID, tokenAcct(w.quote, user, 1n));
      await panel(w); expect(screen.getByTestId(`earn-collect-${id}`)).toBeEnabled(); expect(screen.getByTestId(`earn-elsewhere-${id}`)).toHaveTextContent(/^Your USDC account belongs to another wallet now, or is frozen\. Collect pays into another account of your wallet/); cleanup();
      await earnCollectFlow(deps(ctx, sent), v, row); const p = sent[0] as Sent & { signers: Keypair[] }, keys = p.instructions.at(-2)!.keys.map((x) => x.pubkey.toBase58()); expect(keys).not.toContain(ata(w.quote, user).toBase58());
      if (how === "another") { expect([p.instructions.length, keys.includes(other.toBase58()), p.instructions.at(-1)!.data.readBigUInt64LE(1)]).toEqual([2, true, 1n + 118_800n]); continue; }
      const made = p.instructions[0]!.keys[1]!.pubkey; expect([p.instructions.length, keys.includes(made.toBase58()), new PublicKey(p.instructions[1]!.data.subarray(1, 33)).equals(user)]).toEqual([4, true, true]);
      expect([p.instructions.at(-1)!.keys[0]!.pubkey.equals(made), p.instructions.at(-1)!.data.readBigUInt64LE(1)]).toEqual([true, 118_800n]);
    }
    const flat = world({ delay: 0n }), sent: never[] = []; flat.chain.put(ata(flat.quote, user), TOKEN_PROGRAM_ID, tokenAcct(flat.quote, k(), 5_000_000n));
    await expect(earnDepositFlow(deps(mkCtx(flat), sent), await view(flat), { cls: 0, amount: 100_000n })).rejects.toThrow(/Your USDC account belongs to another wallet now/); expect(sent).toHaveLength(0);
    await panel(flat); const f = flat.cfg.toBase58(); fireEvent.change(screen.getByTestId(`earn-deposit-amount-${f}`), { target: { value: "0.1" } }); expect(screen.getByTestId(`earn-deposit-${f}`)).toBeDisabled();
  });
  it("the wallet's share account was given away: Cancel pays the shares into a new account of the wallet, and the screen says so; a payout in USDC is not affected", async () => {
    const { w, v, id, ctx } = await launched(), waiting = k(), sent: never[] = []; w.chain.put(waiting, w.program, ticketAcct({ cls: 0, cfg: w.cfg, owner: user, shares: 2_000n, no: 2n }));
    w.chain.put(ata(w.sMint, user), TOKEN_PROGRAM_ID, tokenAcct(w.sMint, k(), 9n)); await panel(w); const n = waiting.toBase58();
    expect(screen.getByTestId(`earn-cancel-${n}`)).toBeEnabled(); expect(screen.getByTestId(`earn-elsewhere-${n}`)).toHaveTextContent(/^Your share account belongs.*Cancel pays the shares back into another account/); expect(screen.getByTestId(`earn-collect-${id}`)).toBeEnabled(); expect(screen.queryByTestId(`earn-elsewhere-${id}`)).toBeNull();
    const row = (await readUserEarn(w.chain as never, w.program, v, user, w.quote)).tickets.find((t) => t.address.equals(waiting))!;
    await earnCancelExitFlow(deps(ctx, sent), v, row); const p = sent[0] as Sent; expect([p.instructions.length, p.instructions[2]!.keys.some((x) => x.pubkey.equals(p.instructions[0]!.keys[1]!.pubkey))]).toEqual([3, true]);
  });
  it("a payout the program refuses as too low, or a value already below the minimum: says the value moved", async () => {
    const { w, v, row, ctx } = await launched();
    await expect(earnCollectFlow(refusing(ctx, w.program, 1009), v, row)).rejects.toThrow(VALUE_MOVED);
    w.chain.patch(w.pfl, (b) => b.writeBigUInt64LE(1_900_000n, 88)); // 5 % less than on screen
    const sent: never[] = [];
    await expect(earnCollectFlow(deps(ctx, sent), v, row)).rejects.toThrow(VALUE_MOVED);
    expect(sent).toHaveLength(0);
  });
  it("close batch past its time while the vault keeps the batch's request (515): the whole batch is paid out at the vault first, on the upgraded programs; on today's there is no such press", async () => {
    setRules("portfolio-v1");
    const { w, v, ctx } = await launched({ batchUnlock: 900n }), a = w.cfg.toBase58(), sent: never[] = [], why = "another withdrawal from the vault behind it has to be paid first.";
    expect(v.closable).toBe(true); // the screen from before
    // the upgraded vault (320 B): its exit armed once (304), 121 shares asked for before that (312), 120 of them this batch's (receipt 88, asked for at epoch 0)
    const big = Buffer.alloc(320); w.chain.accts.get(w.vault.toBase58())!.data.copy(big); big.writeBigUInt64LE(1n, 304); big.writeBigUInt64LE(121n, 312); w.chain.put(w.vault, w.pv, big);
    w.chain.patch(w.receipt, (b) => { b.writeBigUInt64LE(120n, 88); b.writeBigUInt64LE(1_000_000_000n, 120); });
    await panel(w); expect(screen.getByTestId(`earn-close-${a}`)).toBeEnabled(); expect(screen.getByTestId(`earn-close-reason-${a}`)).toHaveTextContent(/The time to collect is over.*has all of them paid out at today's value/);
    await earnCloseBatchFlow(deps(ctx, sent, { sender: (async ({ plan }: { plan: never }) => { sent.push(plan); return "SIG"; }) as never }), v); expect((sent as Sent[]).map((p) => p.instructions.map((i) => [i.programId.equals(w.pv) ? "vault" : "earn", i.data[0]]))).toEqual([[["vault", 9], ["earn", 7]]]);
    setRules("leg-v1"); cleanup(); sent.length = 0; await panel(w); expect(screen.getByTestId(`earn-close-${a}`)).toBeDisabled(); expect(screen.getByTestId(`earn-close-reason-${a}`)).toHaveTextContent(why);
    await expect(earnCloseBatchFlow(deps(ctx, sent), v)).rejects.toThrow(why); expect(sent).toHaveLength(0);
  });
  it("the vault holds open trades: collect, request and start are off with the reason, and nothing is sent; cancel still works", async () => {
    setRules("portfolio-v1");
    const { w, v, row, id, ctx } = await launched({ legs: 1, pendS: 2_000n }), a = w.cfg.toBase58(), sent: never[] = [], waiting = k(), why = "holds open trades. Withdrawals cannot be requested, started or collected here until those trades are closed.";
    w.chain.put(waiting, w.program, ticketAcct({ cls: 0, cfg: w.cfg, owner: user, shares: 2_000n, no: 2n })); w.chain.put(ata(w.sMint, user), TOKEN_PROGRAM_ID, tokenAcct(w.sMint, user, 250_000n));
    await panel(w);
    fireEvent.change(screen.getByTestId(`earn-exit-shares-${a}`), { target: { value: "0.1" } });
    for (const b of [`earn-collect-${id}`, `earn-exit-${a}`, `earn-launch-${a}`, `earn-deposit-${a}`]) expect(screen.getByTestId(b)).toBeDisabled();
    expect(screen.getByTestId(`earn-exits-reason-${a}`)).toHaveTextContent(why); expect(screen.getByTestId(`earn-ticket-${id}`)).toHaveTextContent("ready (about $0.12), but it cannot be collected here now");
    expect(screen.queryByTestId(`earn-ready-${a}`)).toBeNull(); expect(screen.getByTestId(`earn-cancel-${waiting.toBase58()}`)).toBeEnabled();
    await expect(earnCollectFlow(deps(ctx, sent), v, row)).rejects.toThrow(why);
    w.chain.patch(w.cfg, (b) => { b.writeBigUInt64LE(0n, 384); }); await expect(earnLaunchBatchFlow(deps(ctx, sent), v)).rejects.toThrow(why); expect(sent).toHaveLength(0);
  });
  it("a vault worth less than the lower-risk claim: Deposit is off and says so (1006 on the real program); higher-risk shares cannot be withdrawn (1007), lower-risk ones can", async () => {
    setRules("portfolio-v1");
    const w = world({ delay: 0n, capital: 599_999n }), a = w.cfg.toBase58(), sent: never[] = [];
    for (const m of [w.sMint, w.jMint, w.quote]) w.chain.put(ata(m, user), TOKEN_PROGRAM_ID, tokenAcct(m, user, 500_000n));
    await panel(w);
    expect(screen.getByTestId(`earn-deposit-reason-${a}`)).toHaveTextContent("takes no deposits until it has recovered");
    fireEvent.change(screen.getByTestId(`earn-deposit-amount-${a}`), { target: { value: "0.1" } }); expect(screen.getByTestId(`earn-deposit-${a}`)).toBeDisabled();
    fireEvent.change(screen.getByTestId(`earn-exit-shares-${a}`), { target: { value: "0.1" } }); expect(screen.getByTestId(`earn-exit-${a}`)).toBeEnabled();
    fireEvent.change(screen.getByTestId(`earn-class-${a}`), { target: { value: String(EarnClass.junior) } }); expect(screen.getByTestId(`earn-exit-${a}`)).toBeDisabled();
    expect(screen.getByTestId(`earn-exit-refusal-${a}`)).toHaveTextContent("still have to protect the lower-risk shares");
    await expect(earnRequestExitFlow(deps(mkCtx(w), sent), await view(w), { cls: 1, shares: 5n })).rejects.toThrow(/cannot be withdrawn now/); expect(sent).toHaveLength(0);
  });
  it("a withdrawal worth 0: says so, warns, and Close collects it for nothing", async () => {
    const old = await launched({ capital: 10n }); expect(old.row.closableEmpty).toBe(false); // the program that runs today refuses it
    setRules("portfolio-v1");
    const gone = await launched({ capital: 0n }); expect(gone.row.closableEmpty).toBe(false); // no money in the vault at all: refused (1003)
    const { w, v, row, id, ctx } = await launched({ capital: 10n });
    const d = await panel(w);
    expect(screen.getByTestId(`earn-ticket-${id}`)).toHaveTextContent("worth $0.00 now");
    expect(screen.getByTestId(`earn-empty-warning-${id}`)).toHaveTextContent("The value could come back");
    expect(screen.queryByTestId(`earn-collect-${id}`)).toBeNull();
    fireEvent.click(screen.getByTestId(`earn-close-empty-${id}`));
    expect(d.collect).toHaveBeenCalledTimes(1);
    const sent: never[] = [];
    await earnCollectFlow(deps(ctx, sent), v, row);
    expect([...(sent[0] as Sent).instructions.at(-1)!.data]).toEqual([4]);
  });
  it("says until when it must be collected, and after that the next batch", async () => {
    const due = await launched({ batchUnlock: 998n }); // slot 1000, window 6: 4 slots left
    await panel(due.w);
    expect(screen.getByTestId(`earn-ticket-${due.id}`)).toHaveTextContent("Collect within about 2 s, or it moves to the next batch.");
    cleanup();
    const queued = await launched({ batchUnlock: 1010n });
    await panel(queued.w);
    expect(screen.getByTestId(`earn-ticket-${queued.id}`)).toHaveTextContent("Collect it within about 3 s after that, or it moves to the next batch.");
    cleanup();
    const missed = await launched({ batchActive: 0n, batchEligible: 0n });
    await panel(missed.w);
    expect(screen.getByTestId(`earn-ticket-${missed.id}`)).toHaveTextContent("not collected in time, waiting for the next batch");
    expect(screen.getByTestId(`earn-collect-${missed.id}`)).toBeDisabled();
    expect(screen.getByTestId(`earn-launch-${missed.w.cfg.toBase58()}`)).toBeEnabled();
    await expect(earnCollectFlow(deps(missed.ctx, []), missed.v, missed.row)).rejects.toThrow(/not collected in time/);
  });
  it("the card says how much is paid, by kind of vault", async () => {
    for (const [delay, text] of [[0n, "You get the value at the time you collect"], [6n, "You get the lower of the value when you collect"]] as const) {
      const w = world({ delay });
      await panel(w);
      expect(screen.getByTestId(`earn-${w.cfg.toBase58()}`)).toHaveTextContent(text);
      expect(screen.getByTestId(`earn-${w.cfg.toBase58()}`)).toHaveTextContent("While the vault behind it holds open trades, withdrawals cannot be requested, started or collected here.");
      cleanup();
    }
  });

  describe("starting the next batch with withdrawals left over from a closed one", () => {
    const leftover = (n: number) => {
      const w = world({ delay: 0n, grpSeqS: 9n, grpS: { sh: 60_000n, pv: 120n, val: 60_000n }, tktPv: 120n, slot: 1008n });
      w.chain.patch(w.cfg, (b) => { b.writeBigUInt64LE(9n, 536); b.writeBigUInt64LE(BigInt(n), 568); }); // junior group launched, `n` shares not moved
      for (let i = 0; i < n; i++) w.chain.put(k(), w.program, ticketAcct({ cls: 1, cfg: w.cfg, owner: k(), shares: 1n, no: BigInt(i + 1) }));
      return w;
    };
    const fits = (s: Sent) => { const t = new Transaction().add(...(s.instructions as never[])); t.feePayer = user; t.recentBlockhash = "11111111111111111111111111111111"; return t.serializeMessage().length + 65 <= 1232 - 48; /* room for the compute budget instructions */ };
    const ops = (s: Sent, w: Earn) => s.instructions.filter((i) => i.programId.equals(w.program)).map((i) => i.data[0]);
    it("a few are moved in the same transaction, which fits", async () => {
      const w = leftover(2), sent: never[] = [];
      await earnLaunchBatchFlow(deps(mkCtx(w), sent), await view(w));
      expect(ops(sent[0] as Sent, w)).toEqual([11, 11, 2, 6]);
      expect(fits(sent[0] as Sent)).toBe(true);
    });
    it("more are moved first, three at a time, and the user is asked to press again", async () => {
      const w = leftover(5), sent: never[] = [];
      await expect(earnLaunchBatchFlow(deps(mkCtx(w), sent), await view(w))).rejects.toThrow(/Press Start withdrawal batch again/);
      expect(ops(sent[0] as Sent, w)).toEqual([11, 11, 11]);
      expect(fits(sent[0] as Sent)).toBe(true);
    });
    it("an owner who gave their share account to another key cannot stop the batch: they get a new account for the shares that come back", async () => {
      const w = leftover(3), sent: never[] = [], t = [...w.chain.accts.values()].filter((a) => a.owner.equals(w.program) && a.data.length === 128).map((a) => new PublicKey(a.data.subarray(40, 72)));
      for (const o of t) w.chain.put(ata(w.jMint, o), TOKEN_PROGRAM_ID, tokenAcct(w.jMint, k(), 7n)); // all three given away
      for (let i = 0; i < 2; i++) await expect(earnLaunchBatchFlow(deps(mkCtx(w), sent), await view(w))).rejects.toThrow(/Press Start withdrawal batch again/);
      await earnLaunchBatchFlow(deps(mkCtx(w), sent), await view(w));
      expect(sent.map((s) => ops(s, w))).toEqual([[11, 11], [11], [2, 6]]); expect(sent.map((s) => (s as Sent & { signers: Keypair[] }).signers.length)).toEqual([2, 1, 0]);
      for (const s of sent) expect(fits(s)).toBe(true);
      for (const o of t) expect((await w.chain.getTokenAccountsByOwner(o, { mint: w.jMint })).value.map((a) => a.account.data.readBigUInt64LE(64))).toEqual([1n]);
      for (const o of t) expect(w.chain.accts.get(ata(w.jMint, o).toBase58())!.data.readBigUInt64LE(64)).toBe(7n);
    });
    it("a group launched in full owes no shares: the share accounts are not even looked at", async () => {
      const w = leftover(2), sent: never[] = []; w.chain.patch(w.cfg, (b) => b.writeBigUInt64LE(2n, 728));
      for (const a of [...w.chain.accts.values()].filter((a) => a.owner.equals(w.program) && a.data.length === 128)) { const o = new PublicKey(a.data.subarray(40, 72)); w.chain.put(ata(w.jMint, o), TOKEN_PROGRAM_ID, tokenAcct(w.jMint, k(), 7n)); }
      await earnLaunchBatchFlow(deps(mkCtx(w), sent), await view(w)); expect(ops(sent[0] as Sent, w)).toEqual([11, 11, 2, 6]);
    });
  });
});
