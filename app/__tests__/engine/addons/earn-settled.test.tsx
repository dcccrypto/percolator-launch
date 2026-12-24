// @vitest-environment happy-dom
/**
 * Withdrawals from a batch that someone else settled at the liquidity vault (its op 9), withdrawals the vault can pay only in part, and what the screen offers.
 * The fake chain refuses what the program refuses (earn-program.ts), so "collected" here means the money is in the user's account.
 */
import { afterEach, beforeEach, describe, it, expect, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { ComputeBudgetProgram, Keypair, PublicKey, SystemProgram, Transaction } from "@solana/web3.js";
import { TOKEN_PROGRAM_ID } from "@solana/spl-token";
import { readTrancheView, readUserEarn } from "@percolator/lean";

vi.mock("@/hooks/useWalletCompat", () => ({ useWalletCompat: () => ({ publicKey: null }), useConnectionCompat: () => ({ connection: null }) }));

import type { AddonFlowDeps, AddonsContext } from "@/lib/engine/addons/context";
import { earnPins, readTranches } from "@/lib/engine/addons/earn/tranche";
import { CANCEL_LATER, earnCancelExitFlow, earnCloseBatchFlow, earnCollectFlow, earnDepositFlow, earnLaunchBatchFlow, earnRequestExitFlow, OWN_FIRST, PAID_FIRST, PLACED, SWEPT_FOR_OWNERS, LESS_ARRIVED, NOT_ARRIVED, NOT_SEEN_PAID, SWEPT_FIRST, VALUE_MOVED } from "@/lib/engine/addons/earn/tranche-flows";
import { EarnTrancheList } from "@/components/lean/addons/EarnTranchePanel";
import { ata, type Chain, earnWorld, k, ticketAcct, tokenAcct, u64, type Earn, type EarnOpts } from "./m5c-chain";
import { C, cloneChain, earnExec, refusal, SEEN, settledWorld, WEEK } from "./earn-program";

const user = Keypair.generate().publicKey;
type Plan = { instructions: { programId: PublicKey; data: Buffer; keys: { pubkey: PublicKey; isSigner: boolean; isWritable: boolean }[] }[] };
const ctxOf = (w: Earn) => ({
  conn: w.chain, dep: { earn: { program: w.program } },
  lean: { deployment: { programs: { percolator: w.core, percolatorVault: w.pv }, dex: w.dex, quoteMint: w.quote }, isTransientError: () => false, explainError: () => "base-explained" },
}) as unknown as AddonsContext;
const ops = (w: Earn, p: Plan) => p.instructions.filter((i) => i.programId.equals(w.program)).map((i) => i.data[0]);

/** the wallet: executes the transaction on the fake chain */
const wallet = (w: Earn, o: { only?: (p: Plan) => boolean } = {}) => {
  const sent: Plan[] = [];
  const d = {
    ctx: ctxOf(w), wallet: { publicKey: user }, sleep: async () => {},
    sender: async ({ plan }: { plan: Plan }) => { if (o.only?.(plan) !== false) earnExec(w.chain, w.program, plan.instructions); sent.push(plan); return "SIG"; },
  } as unknown as AddonFlowDeps;
  return { d, sent };
};
const money = (w: Earn) => w.chain.accts.get(ata(w.quote, user).toBase58())!.data.readBigUInt64LE(64);
const has = (w: Earn, a: PublicKey) => w.chain.accts.has(a.toBase58());
const look = async (w: Earn) => { const v = await readTrancheView(w.chain as never, w.program, w.cfg, earnPins(ctxOf(w))); return { v, row: (await readUserEarn(w.chain as never, w.program, v, user, w.quote)).tickets[0] }; };
const show = async (w: Earn, over: Record<string, unknown> = {}) => {
  const fn = () => vi.fn(async () => {});
  const d = { cards: await readTranches(ctxOf(w), user), error: null, status: null, actionError: null, busy: null, refresh: async () => {}, collect: fn(), takeLess: fn(), cancelExit: fn(), ...over };
  render(<EarnTrancheList data={d as never} connected />); return d;
};

beforeEach(() => vi.stubEnv("NEXT_PUBLIC_LEAN_CORE_RULES", "portfolio-v1"));
afterEach(() => { cleanup(); vi.unstubAllEnvs(); });

describe("a batch that someone else settled", () => {
  it.each([1000n, SEEN + WEEK + 1n])("the money went to another account (slot %s): one press brings it in and pays all of it", async (slot) => {
    const { w, ticket, id } = settledWorld(user, { strays: [120_000n], slot }), { v, row } = await look(w), { d, sent } = wallet(w);
    await show(w);
    expect(screen.getByTestId(`earn-ticket-${id}`)).toHaveTextContent("ready to collect (about $0.12)");
    expect(screen.getByTestId(`earn-collect-${id}`)).toBeEnabled();
    await earnCollectFlow(d, v, row);
    expect([sent.length, ops(w, sent[0]), money(w), has(w, ticket)]).toEqual([1, [10, 9], 120_000n, false]);
    const claim = sent[0].instructions.at(-1)!;
    expect([claim.data.length, claim.data.readBigUInt64LE(1), claim.keys[2].isSigner]).toEqual([9, 118_800n, true]);
  });
  it("the settle is not recorded yet: shown as settled, recorded and paid in one press", async () => {
    for (const o of [{ strays: [120_000n] }, { cash: 120_000n }]) {
      const { w, ticket } = settledWorld(user, { recorded: false, ...o }), { v, row } = await look(w), { d, sent } = wallet(w);
      expect(row.status.kind).toBe("settled");
      await earnCollectFlow(d, v, row);
      expect([money(w), has(w, ticket), ops(w, sent[0]).at(-1)]).toEqual([120_000n, false, 9]);
    }
  });
  it("an ordinary dip (114,000 of 120,000 there): not offered as a normal collect; taking less is its own button with what it gives up", async () => {
    const { w, ticket, id } = settledWorld(user, { cash: 114_000n }), { v, row } = await look(w), { d, sent } = wallet(w);
    const s = await show(w), line = screen.getByTestId(`earn-ticket-${id}`);
    expect(line).toHaveTextContent("$0.11 of up to $0.12 is here"); expect(line).toHaveTextContent(/You can wait up to about/);
    expect(screen.queryByTestId(`earn-collect-${id}`)).toBeNull();
    expect(screen.getByTestId(`earn-take-warning-${id}`)).toHaveTextContent("gives up the other less than $0.01 for good");
    fireEvent.click(screen.getByTestId(`earn-take-${id}`)); expect(s.takeLess).toHaveBeenCalledTimes(1);
    await expect(earnCollectFlow(d, v, row)).rejects.toThrow(LESS_ARRIVED);
    expect(sent).toHaveLength(0);
    await earnCollectFlow(d, v, row, { takeLess: true });
    expect([money(w), has(w, ticket)]).toEqual([114_000n, false]);
  });
  it("nothing has arrived: no button that must fail; nothing is sent", async () => {
    const { w, id } = settledWorld(user), { v, row } = await look(w), { d, sent } = wallet(w);
    await show(w);
    expect(screen.getByTestId(`earn-ticket-${id}`)).toHaveTextContent("the money has not arrived here yet (up to $0.12)");
    expect(screen.getByTestId(`earn-collect-${id}`)).toBeDisabled(); expect(screen.queryByTestId(`earn-take-${id}`)).toBeNull(); expect(screen.queryByTestId(`earn-close-empty-${id}`)).toBeNull();
    expect(screen.queryByTestId(`earn-ready-${w.cfg.toBase58()}`)).toBeNull();
    for (const a of [{}, { takeLess: true }]) await expect(earnCollectFlow(d, v, row, a)).rejects.toThrow(NOT_ARRIVED);
    expect(sent).toHaveLength(0);
  });
  it("still nothing after a week: only the warned Close; a screen from before that cannot close it", async () => {
    const { w, ticket, id } = settledWorld(user), before = await look(w), { d, sent } = wallet(w);
    w.chain.slot = SEEN + WEEK + 1n;
    await expect(earnCollectFlow(d, before.v, before.row)).rejects.toThrow(NOT_ARRIVED);
    expect(sent).toHaveLength(0);
    await show(w);
    expect(screen.getByTestId(`earn-empty-warning-${id}`)).toHaveTextContent("Closing pays nothing and cannot be undone. The money could still arrive");
    expect(screen.queryByTestId(`earn-collect-${id}`)).toBeNull();
    const now = await look(w); await earnCollectFlow(d, now.v, now.row);
    expect(has(w, ticket)).toBe(false);
  });
  it("money that arrived after the screen was read is not lost by a press on Close: it is swept and paid", async () => {
    const { w, cash } = settledWorld(user, { slot: SEEN + WEEK + 1n }), { v, row } = await look(w), { d } = wallet(w);
    expect(row.closableEmpty).toBe(true);
    w.chain.patch(cash, (b) => u64(b, 64, 120_000n));
    await earnCollectFlow(d, v, row);
    expect(money(w)).toBe(120_000n);
  });
  it("less than on screen: says the value moved, nothing sent; also when the program refuses the minimum", async () => {
    const { w, cash } = settledWorld(user, { cash: 120_000n }), { v, row } = await look(w), { d, sent } = wallet(w);
    w.chain.patch(cash, (b) => u64(b, 64, 118_000n));
    await expect(earnCollectFlow(d, v, row, { takeLess: true })).rejects.toThrow(VALUE_MOVED);
    expect(sent).toHaveLength(0);
    const x = settledWorld(user, { cash: 120_000n }), y = await look(x.w), z = wallet(x.w);
    await expect(earnCollectFlow({ ...z.d, sender: (async () => { throw refusal(x.w.program, 1009); }) as never }, y.v, y.row)).rejects.toThrow(VALUE_MOVED);
  });
  it("today's programs ignore the minimum: the transaction itself fails when less comes in, also into a missing or a new account; with the upgraded ones nothing is added", async () => {
    for (const rules of ["leg-v1", "portfolio-v1"] as const) for (const acct of ["there", "missing", "given away"] as const) {
      vi.stubEnv("NEXT_PUBLIC_LEAN_CORE_RULES", rules);
      const { w, cash } = settledWorld(user, { cash: 120_000n }), mine = ata(w.quote, user), { v, row } = await look(w), { d, sent } = wallet(w), own = acct === "there" ? 777n : 0n;
      if (acct === "there") w.chain.patch(mine, (b) => u64(b, 64, own)); else if (acct === "missing") w.chain.accts.delete(mine.toBase58()); else w.chain.put(mine, TOKEN_PROGRAM_ID, tokenAcct(w.quote, k(), 0n));
      const send = (d as unknown as { sender: (a: { plan: Plan }) => Promise<string> }).sender, last = (p: Plan) => { const i = p.instructions[p.instructions.length - 1]!; return i.programId.equals(TOKEN_PROGRAM_ID) && i.data[0] === 3 ? i : null; };
      // the money shrinks between the app's last look and the landing; the program of today would pay what is there
      let plan: Plan | null = null; (d as unknown as { sender: unknown }).sender = async (a: { plan: Plan }) => { plan = a.plan; w.chain.patch(cash, (b) => u64(b, 64, 100_000n)); return send(a); };
      if (rules === "leg-v1") {
        await expect(earnCollectFlow(d, v, row, { takeLess: true })).rejects.toThrow(VALUE_MOVED);
        const i = last(plan!)!; expect([i.keys[0]!.pubkey.equals(i.keys[1]!.pubkey), i.data.readBigUInt64LE(1)]).toEqual([true, own + (row.estimate * 99n) / 100n]);
        const paidTo = plan!.instructions[plan!.instructions.length - 2]!.keys.some((x) => x.pubkey.equals(i.keys[0]!.pubkey)); expect(paidTo).toBe(true);
      } else { await earnCollectFlow(d, v, row, { takeLess: true }).catch(() => {}); expect(last(plan!)).toBeNull(); }
      expect(sent.length <= 1).toBe(true);
    }
  });
  it("the money sits in more accounts than fit: it is brought together first, then collected", async () => {
    const { w } = settledWorld(user, { strays: [30_000n, 30_000n, 30_000n, 30_000n] }), { v, row } = await look(w), { d, sent } = wallet(w);
    await expect(earnCollectFlow(d, v, row)).rejects.toThrow(SWEPT_FIRST);
    expect(ops(w, sent[0])).toEqual([10, 10, 10, 10]);
    const again = await look(w); await earnCollectFlow(d, again.v, again.row);
    expect(money(w)).toBe(120_000n);
  });
  it("every one of these transactions fits (1,232 bytes), also with three accounts, a part-launched higher-risk withdrawal and the fee instructions; so do eight sweeps", async () => {
    const bytes = (p: Plan) => { const t = new Transaction().add(ComputeBudgetProgram.requestHeapFrame({ bytes: 131072 }), ComputeBudgetProgram.setComputeUnitLimit({ units: 1 }), ComputeBudgetProgram.setComputeUnitPrice({ microLamports: 1 }), ...(p.instructions as never[]));
      t.feePayer = user; t.recentBlockhash = "11111111111111111111111111111111"; return t.serialize({ requireAllSignatures: false, verifySignatures: false }).length; };
    const a = settledWorld(user, { strays: [40_000n, 40_000n, 40_000n], earn: { grpSeqS: 0n } });
    a.w.chain.patch(a.w.cfg, (b) => { u64(b, C.grpSeqJ, 1n); u64(b, C.grpJ, 60_000n); u64(b, C.grpJ + 8, 120n); u64(b, C.grpJFill, 50_000n); });
    a.w.chain.put(a.ticket, a.w.program, ticketAcct({ cls: 1, cfg: a.w.cfg, owner: user, shares: 60_000n, no: 1n }));
    const x = await look(a.w), wa = wallet(a.w); expect(x.row.returning).toBe(10_000n);
    await earnCollectFlow(wa.d, x.v, x.row);
    expect(ops(a.w, wa.sent[0])).toEqual([10, 10, 10, 11, 9]); expect([money(a.w), a.w.chain.accts.get(ata(a.w.jMint, user).toBase58())!.data.readBigUInt64LE(64)]).toEqual([120_000n, 10_000n]);
    expect(bytes(wa.sent[0])).toBeLessThanOrEqual(1232);
    const b = settledWorld(user, { strays: Array.from({ length: 9 }, () => 13_000n) }), y = await look(b.w), wb = wallet(b.w);
    await expect(earnCollectFlow(wb.d, y.v, y.row, { takeLess: true })).rejects.toThrow(SWEPT_FIRST);
    expect(ops(b.w, wb.sent[0])).toHaveLength(8); expect(bytes(wb.sent[0])).toBeLessThanOrEqual(1232);
  });
  it("no USDC account any more: it is made in the same transaction", async () => {
    const { w } = settledWorld(user, { cash: 120_000n }); w.chain.accts.delete(ata(w.quote, user).toBase58());
    const { v, row } = await look(w); await earnCollectFlow(wallet(w).d, v, row);
    expect(money(w)).toBe(120_000n);
  });
});

describe("the same on the program that runs today (leg-v1): nobody can collect before all of it is in or its short wait is over", () => {
  beforeEach(() => vi.stubEnv("NEXT_PUBLIC_LEAN_CORE_RULES", "leg-v1"));
  it("a short batch: no button that must fail (1112), the right time, nothing sent; after the wait it can be taken as it is", async () => {
    const { w, id } = settledWorld(user, { cash: 114_000n }), { v, row } = await look(w), { d, sent } = wallet(w); await show(w); // slot 1000, seen 990, delay 6, window 6
    expect(screen.queryByTestId(`earn-take-${id}`)).toBeNull(); expect(screen.getByTestId(`earn-collect-${id}`)).toBeDisabled();
    expect(screen.getByTestId(`earn-ticket-${id}`)).toHaveTextContent("$0.11 of up to $0.12 is here. The rest may be a loss the vault took, or money that is still on its way. It can be collected once all of it is here, or as it is in about 1 s.");
    await expect(earnCollectFlow(d, v, row, { takeLess: true })).rejects.toThrow(/It can be collected as it is in about 1 s/); expect(sent).toHaveLength(0);
    cleanup(); w.chain.slot = 1003n; await show(w); expect(screen.getByTestId(`earn-take-${id}`)).toBeEnabled();
  });
});

describe("an open batch", () => {
  /** 120 vault shares worth 120,000 atoms */
  const openWorld = (o: EarnOpts = {}) => {
    // a vault with a delay: on the upgraded programs the only ones that still pay in batches
    const w = earnWorld({ slot: 1000n, delay: 6n, batchActive: 1n, batchEligible: 1n, batchUnlock: 990n, grpSeqS: 1n, grpS: { sh: 60_000n, pv: 120n, val: 60_000n }, tktPv: 120n, ...o }), ticket = k();
    w.chain.patch(w.receipt, (b) => { u64(b, 88, 120n); u64(b, 120, 120_000n); });
    w.chain.put(ata(w.quote, user), TOKEN_PROGRAM_ID, tokenAcct(w.quote, user, 0n));
    w.chain.put(ticket, w.program, ticketAcct({ cls: 0, cfg: w.cfg, owner: user, shares: 60_000n, no: 1n }));
    return { w, ticket, id: ticket.toBase58() };
  };
  it("a transaction that went through but paid nothing is not reported as collected (the program only took note of a settle)", async () => {
    const { w } = openWorld(), { v, row } = await look(w), { d, sent } = wallet(w, { only: () => false });
    await expect(earnCollectFlow(d, v, row)).rejects.toThrow(NOT_SEEN_PAID);
    expect(sent).toHaveLength(1);
  });
  it("no USDC account any more: it is made in the same transaction", async () => {
    const { w } = openWorld(); w.chain.accts.delete(ata(w.quote, user).toBase58());
    const { v, row } = await look(w); await earnCollectFlow(wallet(w).d, v, row);
    expect(money(w)).toBe(120_000n);
  });
  it("anybody can send SOL to the address of a missing USDC account: the account is made all the same and the collect pays", async () => {
    for (const { w } of [openWorld(), settledWorld(user, { cash: 120_000n })]) {
      w.chain.put(ata(w.quote, user), SystemProgram.programId, Buffer.alloc(0)); const { v, row } = await look(w); await earnCollectFlow(wallet(w).d, v, row); expect(money(w)).toBe(120_000n);
    }
  });
  it("a payout under one cent: never shown as $0, says that it closes the withdrawal, and the program may not pay nothing instead", async () => {
    const { w, id } = settledWorld(user, { cash: 120_000n }), cards = await readTranches(ctxOf(w), user), t = cards[0].user!.tickets[0]; t.estimate = 9_999n; await show(w, { cards });
    expect(screen.getByTestId(`earn-ticket-${id}`)).toHaveTextContent("ready to collect (less than $0.01)"); expect(screen.getByTestId(`earn-collect-${id}`)).toHaveTextContent("Collect less than $0.01");
    expect(screen.getByTestId(`earn-tiny-warning-${id}`)).toHaveTextContent("closes the withdrawal and cannot be undone"); cleanup();
    t.estimate = 10_000n; await show(w, { cards }); expect(screen.queryByTestId(`earn-tiny-warning-${id}`)).toBeNull(); expect(screen.getByTestId(`earn-collect-${id}`)).toHaveTextContent(/^Collect$/);
    const o = openWorld(), { v, row } = await look(o.w), { d, sent } = wallet(o.w); await earnCollectFlow(d, v, { ...row, estimate: 1n });
    const exit = sent[0].instructions.at(-1)!; expect([exit.data[0], exit.data.readBigUInt64LE(exit.data.length - 8)]).toEqual([4, 1n]);
  });
  it("a higher-risk withdrawal that fitted only in part says how many shares come back", async () => {
    const { w, id, ticket } = openWorld({ grpSeqS: 0n });
    w.chain.patch(w.cfg, (b) => { u64(b, C.grpSeqJ, 1n); u64(b, C.grpJ, 1_000_000n); u64(b, C.grpJ + 8, 5n); u64(b, C.grpJFill, 5_000n); });
    w.chain.put(ticket, w.program, ticketAcct({ cls: 1, cfg: w.cfg, owner: user, shares: 1_000_000n, no: 1n }));
    await show(w);
    expect(screen.getByTestId(`earn-ticket-${id}`)).toHaveTextContent("0.995 of these shares did not fit into the batch: they come back to you when you collect.");
  });
  it("cancel: a higher-risk withdrawal only after a batch has started without it (1108 before)", async () => {
    const { w } = openWorld(), t = k(), at = t.toBase58();
    w.chain.accts.delete([...w.chain.accts].find(([, a]) => a.data.length === 128)![0]);
    w.chain.put(t, w.program, ticketAcct({ cls: 1, cfg: w.cfg, owner: user, shares: 5_000n, no: 3n }));
    const { v, row } = await look(w), { d, sent } = wallet(w);
    await show(w);
    expect(screen.getByTestId(`earn-cancel-${at}`)).toBeDisabled(); expect(screen.getByTestId(`earn-cancel-later-${at}`)).toHaveTextContent(CANCEL_LATER);
    await expect(earnCancelExitFlow(d, v, row)).rejects.toThrow(CANCEL_LATER); expect(sent).toHaveLength(0);
    cleanup(); w.chain.patch(w.cfg, (b) => u64(b, C.jSkipSeq, 3n)); await show(w);
    expect(screen.getByTestId(`earn-cancel-${at}`)).toBeEnabled(); expect(screen.queryByTestId(`earn-cancel-later-${at}`)).toBeNull();
    await earnCancelExitFlow(d, v, row); expect([sent.length, has(w, t)]).toEqual([1, false]);
  });
});

describe("other owners who never come back", () => {
  const absent = k();
  /** the settled batch belongs to `owner`; the user waits with a withdrawal for the next one */
  const world = (owner: PublicKey, o: Parameters<typeof settledWorld>[1] = {}) => {
    const s = settledWorld(owner, { slot: 1008n, ...o, earn: { pendS: 50_000n, ...o.earn } }), mine = k(); s.w.chain.put(mine, s.w.program, ticketAcct({ cls: 0, cfg: s.w.cfg, owner: user, shares: 50_000n, no: 2n })); s.w.chain.put(ata(s.w.quote, user), TOKEN_PROGRAM_ID, tokenAcct(s.w.quote, user, 0n)); return { ...s, a: s.w.cfg.toBase58() };
  };
  const cash = (w: Earn, o: PublicKey) => [...w.chain.accts.values()].filter((x) => x.data.length === 165 && w.quote.equals(new PublicKey(x.data.subarray(0, 32))) && o.equals(new PublicKey(x.data.subarray(32, 64)))).reduce((n, x) => n + x.data.readBigUInt64LE(64), 0n);
  it("Start pays them what they are owed, says so, and the next press starts the batch", async () => {
    const { w, ticket, a } = world(absent, { cash: 120_000n }), { d, sent } = wallet(w); w.chain.accts.delete(ata(w.quote, absent).toBase58()); await show(w);
    expect(screen.getByTestId(`earn-launch-${a}`)).toBeEnabled(); expect(screen.getByTestId(`earn-pay-first-${a}`)).toHaveTextContent(/Starting the next one pays them first/);
    await expect(earnLaunchBatchFlow(d, (await look(w)).v)).rejects.toThrow(PAID_FIRST); expect([cash(w, absent), has(w, ticket), ops(w, sent[0])]).toEqual([120_000n, false, [9]]);
    await earnLaunchBatchFlow(d, (await look(w)).v); expect(ops(w, sent[1])).toEqual([2, 6]);
  });
  it("an owner who gave the USDC account away is paid into a new account of theirs; money in stray accounts is brought in first", async () => {
    const { w, ticket } = world(absent, { strays: [120_000n] }), { d } = wallet(w); w.chain.put(ata(w.quote, absent), TOKEN_PROGRAM_ID, tokenAcct(w.quote, k(), 0n));
    await expect(earnLaunchBatchFlow(d, (await look(w)).v)).rejects.toThrow(SWEPT_FOR_OWNERS); await expect(earnLaunchBatchFlow(d, (await look(w)).v)).rejects.toThrow(PAID_FIRST); expect([cash(w, absent), has(w, ticket)]).toEqual([120_000n, false]);
  });
  it("one of them is the user: Start is off until they have collected or closed their own, and nothing is paid over their head", async () => {
    const { w, a, ticket } = world(user, { cash: 120_000n }), { d, sent } = wallet(w); await show(w);
    expect(screen.getByTestId(`earn-launch-${a}`)).toBeDisabled(); expect(screen.getByTestId(`earn-pay-first-${a}`)).toHaveTextContent(OWN_FIRST); expect(screen.getByTestId(`earn-collect-${ticket.toBase58()}`)).toBeEnabled();
    await expect(earnLaunchBatchFlow(d, (await look(w)).v)).rejects.toThrow(OWN_FIRST); expect(sent).toHaveLength(0);
  });
  it("part of the money is missing: Start is off with the time; nothing is paid before", async () => {
    const { w, a } = world(absent, { cash: 60_000n }), { d, sent } = wallet(w); await show(w); expect(screen.getByTestId(`earn-launch-${a}`)).toBeDisabled(); expect(screen.getByTestId(`earn-launch-reason-${a}`)).toHaveTextContent(/part of its money is missing.*in about/);
    await expect(earnLaunchBatchFlow(d, (await look(w)).v)).rejects.toThrow(/part of its money is missing/); expect(sent).toHaveLength(0);
  });
  it("paid out at the vault but not on record, with money missing: Close batch puts it on record, so that the day starts to count", async () => {
    const { w, a } = world(absent, { recorded: false, cash: 60_000n }), { d, sent } = wallet(w); await show(w); expect(screen.getByTestId(`earn-close-${a}`)).toBeEnabled(); expect(screen.getByTestId(`earn-close-reason-${a}`)).toHaveTextContent(/puts that on record/);
    await earnCloseBatchFlow(d, (await look(w)).v); expect([ops(w, sent[0]), (await look(w)).v.settled!.recorded]).toEqual([[7], true]); cleanup(); await show(w); expect(screen.getByTestId(`earn-close-${a}`)).toBeDisabled();
  });
  it("the vault pays the price fixed at the start and the value has risen: Close batch pays the big withdrawal and closes; the tiny one, which nobody else could be paid for after it, goes with the next batch", async () => {
    vi.stubEnv("NEXT_PUBLIC_LEAN_CORE_RULES", "leg-v1");
    const w = earnWorld({ slot: 1000n, delay: 6n, capital: 2_000_850n, grpSeqS: 2n, grpS: { sh: 60_000n, pv: 120n, val: 60_000n }, batchActive: 1n, batchUnlock: 900n, batchEligible: 1n, tktPv: 120n }), a = w.cfg.toBase58(), big = k(), tiny = k(), other = k();
    w.chain.patch(w.receipt, (b) => { u64(b, 72, 2_000n); u64(b, 88, 120n); u64(b, 120, 120_050n); });
    w.chain.patch(w.cfg, (b) => { u64(b, 448, 2n); u64(b, C.recExp, 2_000n); u64(b, C.launchedOpen, 2n); u64(b, C.pvQueued, 120n); u64(b, C.exitCapExp, 120_050n); });
    w.chain.put(tiny, w.program, ticketAcct({ cls: 0, cfg: w.cfg, owner: other, shares: 500n, no: 2n })); w.chain.put(big, w.program, ticketAcct({ cls: 0, cfg: w.cfg, owner: absent, shares: 59_500n, no: 1n }));
    const { d, sent } = wallet(w); expect((await look(w)).v.overdue).toBe("pay"); await show(w); expect(screen.getByTestId(`earn-close-${a}`)).toBeEnabled();
    await earnCloseBatchFlow(d, (await look(w)).v);
    expect([ops(w, sent[0]), sent.length, has(w, big), has(w, tiny), cash(w, absent), cash(w, other), w.chain.accts.get(a)!.data.readBigUInt64LE(C.batchActive)]).toEqual([[4, 7], 1, false, true, 119_049n, 0n, 0n]);
  });
  it("a group of three: the last one gets the rest of the group, one share more than it looks like; Close batch pays all three and closes. When the program says no, the withdrawals are placed first and the next press closes", async () => {
    vi.stubEnv("NEXT_PUBLIC_LEAN_CORE_RULES", "leg-v1");
    const make = () => {
      const w = earnWorld({ slot: 1000n, delay: 6n, capital: 2_000_000n, grpSeqS: 3n, grpS: { sh: 100n, pv: 7n, val: 100n }, batchActive: 1n, batchUnlock: 900n, batchEligible: 1n, tktPv: 7n }), at = [60n, 20n, 20n].map((shares, n) => { const t = k(); w.chain.put(t, w.program, ticketAcct({ cls: 0, cfg: w.cfg, owner: k(), shares, no: BigInt(n + 1) })); return t; });
      w.chain.patch(w.receipt, (b) => { u64(b, 72, 2_000n); u64(b, 88, 7n); u64(b, 120, 6_993n); });
      w.chain.patch(w.cfg, (b) => { u64(b, 448, 3n); u64(b, C.recExp, 2_000n); u64(b, C.launchedOpen, 3n); u64(b, C.pvQueued, 7n); u64(b, C.exitCapExp, 6_993n); }); return { w, at };
    };
    const { w, at } = make(), { d, sent } = wallet(w); expect((await look(w)).v.overdue).toBe("pay"); await earnCloseBatchFlow(d, (await look(w)).v);
    expect([sent.map((p) => ops(w, p)), at.map((t) => has(w, t))]).toEqual([[[4, 4, 4, 7]], [false, false, false]]);
    // refused although it looked right (somebody else was faster, or another version of the program)
    const o = make(), x = wallet(o.w), send = (x.d as unknown as { sender: (a: { plan: Plan }) => Promise<string> }).sender; let no = 0;
    (x.d as unknown as { sender: unknown }).sender = async (a: { plan: Plan }) => { if (ops(o.w, a.plan).includes(7) && no++ === 0) throw refusal(o.w.program, 1115); return send(a); };
    await expect(earnCloseBatchFlow(x.d, (await look(o.w)).v)).rejects.toThrow(PLACED); expect(ops(o.w, x.sent[0])).toEqual([11, 11, 11]);
    await earnCloseBatchFlow(x.d, (await look(o.w)).v); expect(ops(o.w, x.sent[1])).toEqual([4, 4, 4, 7]);
    // a refusal that placing cannot cure is shown as it is
    const g = make(), h = wallet(g.w); (h.d as unknown as { sender: unknown }).sender = async () => { throw refusal(g.w.program, 1012); };
    await expect(earnCloseBatchFlow(h.d, (await look(g.w)).v)).rejects.toThrow(/1012|open trades|refused|earn/i); expect(h.sent).toHaveLength(0);
    // the wallet's own no is not a reason to ask for another signature
    const q = make(), y = wallet(q.w); (y.d as unknown as { sender: unknown }).sender = async () => { throw new Error("User rejected the request."); };
    await expect(earnCloseBatchFlow(y.d, (await look(q.w)).v)).rejects.toThrow(/rejected/); expect(y.sent).toHaveLength(0);
  });
});

describe("tokens in another account of the wallet", () => {
  it("are shown, and a withdrawal and a deposit can use them", async () => {
    const w = earnWorld({ delay: 0n, slot: 1008n /* inside the deposit window */ }), a = w.cfg.toBase58(), { d, sent } = wallet(w), v = async () => (await look(w)).v; w.chain.put(k(), TOKEN_PROGRAM_ID, tokenAcct(w.sMint, user, 90_000n)); w.chain.put(ata(w.sMint, user), TOKEN_PROGRAM_ID, tokenAcct(w.sMint, user, 10_000n)); w.chain.put(k(), TOKEN_PROGRAM_ID, tokenAcct(w.quote, user, 5_000_000n));
    await show(w); expect(screen.getByTestId(`earn-mine-senior-${a}`)).toHaveTextContent("0.1 ($0.1)"); expect(screen.getByTestId(`earn-mine-usdc-${a}`)).toHaveTextContent("$5 ($5 of it in another account of this wallet; you can use it here)");
    await earnRequestExitFlow(d, await v(), { cls: 0, shares: 95_000n }); expect(sent[0]!.instructions.map((i) => i.programId.equals(TOKEN_PROGRAM_ID) && i.data[0] === 3)).toEqual([true, false, false]);
    await earnDepositFlow(d, await v(), { cls: 0, amount: 1_000_000n }); expect(sent).toHaveLength(2);
  });
});
