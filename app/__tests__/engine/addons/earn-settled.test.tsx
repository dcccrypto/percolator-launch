// @vitest-environment happy-dom
/**
 * Withdrawals from a batch that someone else settled at the liquidity vault (its op 9), withdrawals the vault can pay only in part, and what the screen offers.
 * The fake chain refuses what the program refuses (earn-program.ts), so "collected" here means the money is in the user's account.
 */
import { afterEach, beforeEach, describe, it, expect, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { ComputeBudgetProgram, Keypair, PublicKey, Transaction } from "@solana/web3.js";
import { TOKEN_PROGRAM_ID } from "@solana/spl-token";
import { readTrancheView, readUserEarn } from "@percolator/lean";

vi.mock("@/hooks/useWalletCompat", () => ({ useWalletCompat: () => ({ publicKey: null }), useConnectionCompat: () => ({ connection: null }) }));

import type { AddonFlowDeps, AddonsContext } from "@/lib/engine/addons/context";
import { earnPins, readTranches } from "@/lib/engine/addons/earn/tranche";
import { CANCEL_LATER, earnCancelExitFlow, earnCollectFlow, EarnPartOnly, LESS_ARRIVED, NOT_ARRIVED, NOT_SEEN_PAID, PART_NONE, PART_UNCHECKED, SWEPT_FIRST, VALUE_MOVED } from "@/lib/engine/addons/earn/tranche-flows";
import { EarnTrancheList } from "@/components/lean/addons/EarnTranchePanel";
import { ata, type Chain, earnWorld, k, ticketAcct, tokenAcct, u64, type Earn, type EarnOpts } from "./m5c-chain";
import { C, cloneChain, DAY, earnExec, refusal, SEEN, settledWorld } from "./earn-program";

const user = Keypair.generate().publicKey;
type Plan = { instructions: { programId: PublicKey; data: Buffer; keys: { pubkey: PublicKey; isSigner: boolean; isWritable: boolean }[] }[] };
const ctxOf = (w: Earn) => ({
  conn: w.chain, dep: { earn: { program: w.program } },
  lean: { deployment: { programs: { percolator: w.core, percolatorVault: w.pv }, dex: w.dex, quoteMint: w.quote }, isTransientError: () => false, explainError: () => "base-explained" },
}) as unknown as AddonsContext;
const ops = (w: Earn, p: Plan) => p.instructions.filter((i) => i.programId.equals(w.program)).map((i) => i.data[0]);

/** the wallet: executes the transaction on the fake chain. `payable`: vault shares the liquidity vault can pay */
const wallet = (w: Earn, o: { payable?: bigint; only?: (p: Plan) => boolean } = {}) => {
  const sent: Plan[] = [], x = { payable: o.payable, pvProgram: w.pv };
  const d = {
    ctx: ctxOf(w), wallet: { publicKey: user }, sleep: async () => {},
    sender: async ({ plan }: { plan: Plan }) => { if (o.only?.(plan) !== false) earnExec(w.chain, w.program, plan.instructions, x); sent.push(plan); return "SIG"; },
    simulate: async (_c: unknown, _p: unknown, ixs: Plan["instructions"]) => { try { earnExec(cloneChain(w.chain), w.program, ixs, x); return { err: null, rpcFailed: false, logs: [] }; } catch (e) { return { err: { Custom: 1 }, rpcFailed: false, logs: (e as { logs: string[] }).logs }; } },
  } as unknown as AddonFlowDeps;
  return { d, sent };
};
const money = (w: Earn) => w.chain.accts.get(ata(w.quote, user).toBase58())!.data.readBigUInt64LE(64);
const has = (w: Earn, a: PublicKey) => w.chain.accts.has(a.toBase58());
const look = async (w: Earn) => { const v = await readTrancheView(w.chain as never, w.program, w.cfg, earnPins(ctxOf(w))); return { v, row: (await readUserEarn(w.chain as never, w.program, v, user, w.quote)).tickets[0] }; };
const show = async (w: Earn, over: Record<string, unknown> = {}) => {
  const fn = () => vi.fn(async () => {});
  const d = { cards: await readTranches(ctxOf(w), user), error: null, status: null, actionError: null, busy: null, refresh: async () => {}, collect: fn(), takeLess: fn(), collectPart: fn(), cancelExit: fn(), ...over };
  render(<EarnTrancheList data={d as never} connected />); return d;
};

beforeEach(() => vi.stubEnv("NEXT_PUBLIC_LEAN_CORE_RULES", "portfolio-v1"));
afterEach(() => { cleanup(); vi.unstubAllEnvs(); });

describe("a batch that someone else settled", () => {
  it.each([1000n, SEEN + DAY + 1n])("the money went to another account (slot %s): one press brings it in and pays all of it", async (slot) => {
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
    expect(screen.getByTestId(`earn-take-warning-${id}`)).toHaveTextContent("gives up the other $0");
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
  it("still nothing after a day: only the warned Close; a screen from before that cannot close it", async () => {
    const { w, ticket, id } = settledWorld(user), before = await look(w), { d, sent } = wallet(w);
    w.chain.slot = SEEN + DAY + 1n;
    await expect(earnCollectFlow(d, before.v, before.row)).rejects.toThrow(NOT_ARRIVED);
    expect(sent).toHaveLength(0);
    await show(w);
    expect(screen.getByTestId(`earn-empty-warning-${id}`)).toHaveTextContent("Closing pays nothing and cannot be undone. The money could still arrive");
    expect(screen.queryByTestId(`earn-collect-${id}`)).toBeNull();
    const now = await look(w); await earnCollectFlow(d, now.v, now.row);
    expect(has(w, ticket)).toBe(false);
  });
  it("money that arrived after the screen was read is not lost by a press on Close: it is swept and paid", async () => {
    const { w, cash } = settledWorld(user, { slot: SEEN + DAY + 1n }), { v, row } = await look(w), { d } = wallet(w);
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

describe("an open batch", () => {
  /** 120 vault shares worth 120,000 atoms, the vault can pay `payable` shares */
  const openWorld = (o: EarnOpts = {}) => {
    const w = earnWorld({ slot: 1000n, delay: 0n, batchActive: 1n, batchEligible: 1n, batchUnlock: 990n, grpSeqS: 1n, grpS: { sh: 60_000n, pv: 120n, val: 60_000n }, tktPv: 120n, ...o }), ticket = k();
    w.chain.put(ata(w.quote, user), TOKEN_PROGRAM_ID, tokenAcct(w.quote, user, 0n));
    w.chain.put(ticket, w.program, ticketAcct({ cls: 0, cfg: w.cfg, owner: user, shares: 60_000n, no: 1n }));
    return { w, ticket, id: ticket.toBase58() };
  };
  it.each([100n, 60n, 36n, 9n, 1n])("the vault can pay %s of 120 shares: that part (nearly) is found and paid, the rest stays", async (payable) => {
    const { w, ticket } = openWorld(), { v, row } = await look(w), { d } = wallet(w, { payable });
    await expect(earnCollectFlow(d, v, row)).rejects.toBeInstanceOf(EarnPartOnly);
    expect(money(w)).toBe(0n);
    await earnCollectFlow(d, v, row, { part: true });
    const got = Number(money(w)) / 1000; // 1,000 atoms a share
    expect(got).toBeLessThanOrEqual(Number(payable)); expect(got).toBeGreaterThanOrEqual(Math.floor(Number(payable) * 0.85));
    expect(w.chain.accts.get(ticket.toBase58())!.data.readBigUInt64LE(104)).toBe(120n - BigInt(got));
  });
  it("the vault can pay nothing, or that cannot be checked: said so, nothing sent", async () => {
    const { w } = openWorld(), { v, row } = await look(w), { d, sent } = wallet(w, { payable: 0n });
    await expect(earnCollectFlow(d, v, row, { part: true })).rejects.toThrow(PART_NONE);
    await expect(earnCollectFlow({ ...d, simulate: (async () => ({ err: null, rpcFailed: true, logs: [] })) as never }, v, row, { part: true })).rejects.toThrow(PART_UNCHECKED);
    expect(sent).toHaveLength(0);
  });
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
