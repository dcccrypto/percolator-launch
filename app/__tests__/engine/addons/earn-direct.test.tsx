// @vitest-environment happy-dom
/**
 * Earn on the upgraded programs, a vault without a withdraw delay (EarnTranche v10): every withdrawal is paid by itself. No batches, a wait and then Collect,
 * possibly a part of a higher-risk withdrawal, deposits only at the start of a round. The fake chain applies the program's rules (earn-program.ts `directExit`).
 */
import { afterEach, beforeEach, describe, it, expect, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { Keypair, PublicKey } from "@solana/web3.js";
import { TOKEN_PROGRAM_ID } from "@solana/spl-token";
import { readTrancheView, readUserEarn } from "@percolator/lean";

vi.mock("@/hooks/useWalletCompat", () => ({ useWalletCompat: () => ({ publicKey: null }), useConnectionCompat: () => ({ connection: null }) }));

import type { AddonFlowDeps, AddonsContext } from "@/lib/engine/addons/context";
import { EARN_REFUSALS } from "@/lib/engine/addons/errors";
import { earnPins, readTranches } from "@/lib/engine/addons/earn/tranche";
import { earnCancelExitFlow, earnCloseBatchFlow, earnCollectFlow, earnDepositFlow, earnLaunchBatchFlow, earnRequestExitFlow, VALUE_MOVED } from "@/lib/engine/addons/earn/tranche-flows";
import { EarnTrancheList } from "@/components/lean/addons/EarnTranchePanel";
import { ata, earnWorld, k, mintAcct, ticketAcct, tokenAcct, u64, type Earn, type EarnOpts } from "./m5c-chain";
import { C, earnExec, refusal } from "./earn-program";

const user = Keypair.generate().publicKey;
type Plan = { instructions: { programId: PublicKey; data: Buffer; keys: { pubkey: PublicKey; isSigner: boolean }[] }[] };
const ctxOf = (w: Earn) => ({
  conn: w.chain, dep: { earn: { program: w.program } },
  lean: { deployment: { programs: { percolator: w.core, percolatorVault: w.pv }, dex: w.dex, quoteMint: w.quote }, isTransientError: () => false, explainError: () => "base-explained" },
}) as unknown as AddonsContext;
const wallet = (w: Earn, over: Partial<AddonFlowDeps> = {}) => {
  const sent: Plan[] = [];
  const d = { ctx: ctxOf(w), wallet: { publicKey: user }, sleep: async () => {}, sender: async ({ plan }: { plan: Plan }) => { earnExec(w.chain, w.program, plan.instructions); sent.push(plan); return "SIG"; }, ...over } as unknown as AddonFlowDeps;
  return { d, sent };
};
const refusing = (w: Earn, program: PublicKey, code: number) => wallet(w, { sender: (async () => { throw refusal(program, code); }) as never }).d;
const money = (w: Earn) => w.chain.accts.get(ata(w.quote, user).toBase58())!.data.readBigUInt64LE(64);
const look = async (w: Earn) => { const v = await readTrancheView(w.chain as never, w.program, w.cfg, earnPins(ctxOf(w))); return { v, row: (await readUserEarn(w.chain as never, w.program, v, user, w.quote)).tickets[0] }; };
const show = async (w: Earn) => {
  const fn = () => vi.fn(async () => {});
  const d = { cards: await readTranches(ctxOf(w), user), error: null, status: null, actionError: null, busy: null, refresh: async () => {}, collect: fn(), cancelExit: fn(), deposit: fn(), requestExit: fn() };
  render(<EarnTrancheList data={d as never} connected />); return d;
};
/** one withdrawal of the user's, set aside at slot `req`; 600,000 lower-risk shares worth 600,000, 1,400,000 higher-risk worth 1,400,000, 60,000 has to stay higher-risk, the wait is 6 slots */
const world = (o: EarnOpts & { cls?: number; shares?: bigint; req?: bigint } = {}) => {
  const cls = o.cls ?? 0, shares = o.shares ?? 60_000n, w = earnWorld({ delay: 0n, ...(cls === 0 ? { pendS: shares } : { pendJ: shares }), ...o }), ticket = k();
  w.chain.put(cls === 0 ? w.sMint : w.jMint, TOKEN_PROGRAM_ID, mintAcct((cls === 0 ? 599_000n : 1_399_000n) - shares));
  const t = ticketAcct({ cls, cfg: w.cfg, owner: user, shares, no: 1n }); u64(t, 96, o.req ?? 900n); if (cls === 1) w.chain.patch(w.cfg, (b) => u64(b, C.jSkipSeq, 1n));
  w.chain.put(ticket, w.program, t);
  w.chain.put(ata(w.quote, user), TOKEN_PROGRAM_ID, tokenAcct(w.quote, user, 0n));
  return { w, ticket, id: ticket.toBase58(), a: w.cfg.toBase58() };
};
const left = (w: Earn, t: PublicKey) => w.chain.accts.get(t.toBase58())?.data.readBigUInt64LE(72) ?? 0n;

beforeEach(() => vi.stubEnv("NEXT_PUBLIC_LEAN_CORE_RULES", "portfolio-v1"));
afterEach(() => { cleanup(); vi.unstubAllEnvs(); });

describe("a vault without a delay on the upgraded programs", () => {
  it("says how withdrawing works and offers no batch, whatever the vault's record still says", async () => {
    const { w, a } = world({ batchActive: 1n, batchUnlock: 900n, batchEligible: 0n });
    await show(w);
    const card = screen.getByTestId(`earn-${a}`);
    expect(card).toHaveTextContent("Ask to withdraw, wait about 3 s, then collect. You get the value at the time you collect, which can be lower than shown.");
    expect(card.textContent).not.toMatch(/batch/i);
    expect([screen.queryByTestId(`earn-launch-${a}`), screen.queryByTestId(`earn-close-${a}`)]).toEqual([null, null]);
    const sent = wallet(w);
    await expect(earnLaunchBatchFlow(sent.d, (await look(w)).v)).rejects.toThrow(/No withdrawal is waiting/);
    await expect(earnCloseBatchFlow(sent.d, (await look(w)).v)).rejects.toThrow(/no open batch/);
    expect(sent.sent).toHaveLength(0);
  });
  it("a vault with a delay, and today's programs, keep the batch buttons", async () => {
    for (const rules of ["portfolio-v1", "leg-v1"] as const) {
      vi.stubEnv("NEXT_PUBLIC_LEAN_CORE_RULES", rules);
      const { w, a } = world({ delay: rules === "leg-v1" ? 0n : 6n });
      await show(w);
      expect([!!screen.queryByTestId(`earn-launch-${a}`), !!screen.queryByTestId(`earn-close-${a}`), screen.getByTestId(`earn-${a}`).textContent!.includes("paid in batches")]).toEqual([true, true, true]);
      cleanup();
    }
  });
  it("set aside: says when and what it is worth, Cancel on, Collect off and nothing sent; no word about batches for a higher-risk one just asked for", async () => {
    const { w, id } = world({ req: 999n }), { d, sent } = wallet(w), { v, row } = await look(w);
    await show(w);
    expect(screen.getByTestId(`earn-ticket-${id}`)).toHaveTextContent("0.06 lower-risk shares: set aside, ready in about 2 s (worth about $0.06)");
    expect([screen.getByTestId(`earn-cancel-${id}`).hasAttribute("disabled"), screen.getByTestId(`earn-collect-${id}`).hasAttribute("disabled")]).toEqual([false, true]);
    await expect(earnCollectFlow(d, v, row)).rejects.toThrow("This withdrawal can be collected in about 2 s.");
    expect(sent).toHaveLength(0);
    cleanup();
    const j = world({ cls: 1, shares: 5_000n, req: 1000n }); await show(j.w);
    expect(screen.queryByTestId(`earn-cancel-later-${j.id}`)).toBeNull();
    await expect(earnCancelExitFlow(wallet(j.w).d, (await look(j.w)).v, (await look(j.w)).row)).rejects.toThrow(/only just requested/);
  });
  it("after a deposit the wait is the vault's lockup", async () => {
    const { w, id } = world({ req: 900n });
    w.chain.patch(w.vault, (b) => u64(b, 136, 20n)); w.chain.patch(w.receipt, (b) => u64(b, 80, 995n));
    await show(w);
    expect(screen.getByTestId(`earn-ticket-${id}`)).toHaveTextContent("set aside, ready in about 6 s"); // 995 + 20 - 1000 = 15 slots
  });
  it("ready: one press, signed by the owner with a minimum, no batch step; the money arrives and the withdrawal is gone", async () => {
    const { w, ticket, id } = world(), { d, sent } = wallet(w), { v, row } = await look(w);
    await show(w);
    expect(screen.getByTestId(`earn-ticket-${id}`)).toHaveTextContent("ready to collect (about $0.06)");
    expect(screen.getByTestId(`earn-collect-${id}`)).toHaveTextContent(/^Collect$/);
    await earnCollectFlow(d, v, row);
    const own = sent[0]!.instructions.filter((i) => i.programId.equals(w.program));
    expect([sent.length, own.length, own[0]!.data.length, own[0]!.data[0], own[0]!.data.readBigUInt64LE(1), own[0]!.data.readBigUInt64LE(9), own[0]!.keys[2]!.isSigner]).toEqual([1, 1, 17, 4, 0n, 59_400n, true]);
    expect([money(w), w.chain.accts.has(ticket.toBase58())]).toEqual([60_000n, false]);
  });
  it("a higher-risk withdrawal too big for the cover: says how much can be collected now, takes that part, and keeps the rest set aside", async () => {
    const { w, ticket, id } = world({ cls: 1, shares: 1_390_000n }), { d, sent } = wallet(w), { v, row } = await look(w);
    await show(w);
    expect(screen.getByTestId(`earn-ticket-${id}`)).toHaveTextContent("1.39 higher-risk shares: 1.339999 of these shares can be collected now (about $1.33). The rest stays set aside because higher-risk shares have to protect the lower-risk ones.");
    expect(screen.getByTestId(`earn-collect-${id}`)).toHaveTextContent("Collect 1.339999 now");
    await earnCollectFlow(d, v, row);
    expect(sent[0]!.instructions.find((i) => i.programId.equals(w.program))!.data.readBigUInt64LE(1)).toBe(1_339_999n);
    expect([money(w), left(w, ticket)]).toEqual([1_339_000n, 50_001n]);
    // what is left does not fit: said, Collect off, Cancel on, nothing sent
    cleanup(); await show(w);
    expect(screen.getByTestId(`earn-ticket-${id}`)).toHaveTextContent("These higher-risk shares cannot be collected now: they have to stay to protect the lower-risk shares. They stay set aside, and you can cancel.");
    expect([screen.getByTestId(`earn-collect-${id}`).hasAttribute("disabled"), screen.getByTestId(`earn-cancel-${id}`).hasAttribute("disabled"), screen.queryByTestId(`earn-close-empty-${id}`)]).toEqual([true, false, null]);
    const after = await look(w);
    await expect(earnCollectFlow(d, after.v, after.row)).rejects.toThrow(/cannot be collected now/);
    expect(sent).toHaveLength(1);
    await earnCancelExitFlow(d, after.v, after.row); expect([sent.length, w.chain.accts.has(ticket.toBase58())]).toEqual([2, false]);
  });
  it("more may leave than the screen said: only what was on screen is taken", async () => {
    const { w, ticket } = world({ cls: 1, shares: 1_390_000n }), { d } = wallet(w), { v, row } = await look(w);
    w.chain.patch(w.pfl, (b) => u64(b, 88, 2_200_000n));
    await earnCollectFlow(d, v, row);
    expect(left(w, ticket)).toBe(1_390_000n - 1_339_999n);
  });
  /** a wallet that only notes what it is asked to sign: the app must stop before this, not the chain after it */
  const unsigned = (w: Earn) => { const sent: Plan[] = []; return { ...wallet(w, { sender: (async ({ plan }: { plan: Plan }) => { sent.push(plan); return "SIG"; }) as never }), sent }; };
  it("the value moved: a lower value than on screen asks for no signature", async () => {
    for (const [o, capital] of [[{ cls: 1, shares: 100_000n }, 1_900_000n], [{ capital: 2_000_000n }, 500_000n]] as const) {
      const { w } = world(o), { d, sent } = unsigned(w), { v, row } = await look(w);
      w.chain.patch(w.pfl, (b) => u64(b, 88, capital));
      await expect(earnCollectFlow(d, v, row)).rejects.toThrow(VALUE_MOVED);
      expect(sent).toHaveLength(0);
    }
  });
  it("less may leave than on screen at the same price (a big lower-risk deposit raised what has to stay): asks for no signature", async () => {
    const { w } = world({ cls: 1, shares: 1_390_000n }), { d, sent } = unsigned(w), { v, row } = await look(w);
    w.chain.patch(w.pfl, (b) => u64(b, 88, 3_000_000n)); w.chain.patch(w.receipt, (b) => u64(b, 72, 3_000n)); w.chain.patch(w.vault, (b) => u64(b, 152, 3_000n));
    w.chain.patch(w.cfg, (b) => { u64(b, 352, 1_600_000n); u64(b, 360, 3_000_000n); u64(b, 320, 1_600_000n); }); w.chain.put(w.sMint, TOKEN_PROGRAM_ID, mintAcct(1_599_000n));
    const now = await look(w); expect([now.v.junior.priceE6, now.row.direct!.collectShares]).toEqual([v.junior.priceE6, 1_239_999n]);
    await expect(earnCollectFlow(d, v, row)).rejects.toThrow(VALUE_MOVED);
    expect(sent).toHaveLength(0);
  });
  it("refusals a press can still run into are said in plain words: cover (1007), not ready (1012), the vault's lockup (501), a late deposit (1100)", async () => {
    const { w } = world(), { v, row } = await look(w);
    for (const [program, code, text] of [[w.program, 1007, EARN_REFUSALS.collect.earn[1007]], [w.program, 1012, EARN_REFUSALS.collect.earn[1012]], [w.pv, 501, EARN_REFUSALS.collect.vault[501]]] as const)
      await expect(earnCollectFlow(refusing(w, program, code), v, row)).rejects.toThrow(text);
    const open = world({ slot: 1008n }), o = await look(open.w);
    await expect(earnDepositFlow({ ...refusing(open.w, open.w.program, 1100), ctx: ctxOf(open.w) } as AddonFlowDeps, o.v, { cls: 0, amount: 100_000n })).rejects.toThrow(/USDC|Nothing was deposited/);
    open.w.chain.put(ata(open.w.quote, user), TOKEN_PROGRAM_ID, tokenAcct(open.w.quote, user, 1_000_000n));
    await expect(earnDepositFlow(refusing(open.w, open.w.program, 1100), o.v, { cls: 0, amount: 100_000n })).rejects.toThrow(EARN_REFUSALS.deposit.earn[1100]);
    // today's programs: as before
    vi.stubEnv("NEXT_PUBLIC_LEAN_CORE_RULES", "leg-v1");
    await expect(earnDepositFlow(refusing(open.w, open.w.program, 1100), o.v, { cls: 0, amount: 100_000n })).rejects.toThrow(/1100/);
  });
  it("outside the start of a round Deposit is off and says when it opens again", async () => {
    const { w, a } = world(); w.chain.put(ata(w.quote, user), TOKEN_PROGRAM_ID, tokenAcct(w.quote, user, 1_000_000n));
    await show(w);
    fireEvent.change(screen.getByTestId(`earn-deposit-amount-${a}`), { target: { value: "0.1" } });
    expect(screen.getByTestId(`earn-deposit-${a}`)).toBeDisabled();
    expect(screen.getByTestId(`earn-deposit-reason-${a}`)).toHaveTextContent("Deposits are taken for a short time at the start of each round. They open again in about 4 s.");
  });
  it("a higher-risk withdrawal above the cover can be asked for", async () => {
    const { w } = world(), { d, sent } = wallet(w, { sender: (async ({ plan }: { plan: Plan }) => { sent.push(plan); return "SIG"; }) as never });
    w.chain.put(ata(w.jMint, user), TOKEN_PROGRAM_ID, tokenAcct(w.jMint, user, 1_390_000n)); w.chain.put(w.jMint, TOKEN_PROGRAM_ID, mintAcct(1_399_000n));
    await earnRequestExitFlow(d, (await look(w)).v, { cls: 1, shares: 1_390_000n });
    expect(sent).toHaveLength(1);
  });
  it("a withdrawal that a batch had already taken before the update: says so, no Collect, no Cancel, nothing sent", async () => {
    const { w, id } = world({ grpSeqS: 1n, grpS: { sh: 60_000n, pv: 120n, val: 60_000n }, tktPv: 120n, pendS: 0n }), { d, sent } = wallet(w), { v, row } = await look(w);
    await show(w);
    expect(screen.getByTestId(`earn-blocked-${id}`)).toHaveTextContent("started before the program was updated");
    expect([screen.getByTestId(`earn-collect-${id}`).hasAttribute("disabled"), screen.getByTestId(`earn-cancel-${id}`).hasAttribute("disabled")]).toEqual([true, true]);
    await expect(earnCollectFlow(d, v, row)).rejects.toThrow(/before the program was updated/);
    expect(sent).toHaveLength(0);
  });
  it("the wallet's USDC account was given away: says before the press that Collect pays into another one", async () => {
    const { w, id } = world(); w.chain.put(ata(w.quote, user), TOKEN_PROGRAM_ID, tokenAcct(w.quote, k(), 0n));
    await show(w);
    expect(screen.getByTestId(`earn-elsewhere-${id}`)).toHaveTextContent("Your USDC account belongs to another wallet now, or is frozen. Collect pays into another account of your wallet.");
  });
});
