// @vitest-environment happy-dom
/** The portfolio's sum while a stake is withdrawn: wallet and stakes are read apart, and each dollar is counted once whichever read is the older one, by one read of both at one moment. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { SWRConfig } from "swr";
import { keepTimers } from "../helpers/late-timers";
import { AccountLayout } from "@solana/spl-token";
import { Keypair, PublicKey } from "@solana/web3.js";
import { MAGIC, MODULE_INS_RECEIPT_SIZE } from "@percolator/lean";

const h = vi.hoisted(() => ({ stakes: [] as unknown[], pressed: 0, quiet: false, ctx: null as unknown, me: null as unknown, wallet: 0n as bigint | null, readAt: 0, /** what is so on the chain at this moment; null = it does not answer */ chain: null as { wallet: bigint; shares: bigint } | null, asked: 0, answer: (async () => ({ signature: "s" })) as () => Promise<unknown> }));
vi.mock("@/lib/engine/addons/my-money", () => ({ readBuffers: async () => h.stakes }));
vi.mock("@/lib/engine/addons/views/opening-stake", async (o) => ({ ...(await o<object>()), readHold: async () => false, readStand: async () => ({ hold: false, later: false }) }));
vi.mock("@/lib/engine/addons/buffer", async (o) => ({ ...(await o<object>()), planLockedTake: async () => ({}), planBufferTake: async () => ({}) }));
vi.mock("@/lib/engine/addons/context", async (o) => ({ ...(await o<object>()), runPlan: async (d: { onStatus?: (m: string) => void }, _l: string, plan: () => Promise<unknown>) => { await plan(); if (!h.quiet) d.onStatus?.("Approved. Sending…"); h.pressed++; return h.answer(); } }));
vi.mock("@/hooks/useWalletCompat", () => ({ useWalletCompat: () => ({}) }));
vi.mock("@/components/lean/app/LeanAppProvider", () => ({ useLeanApp: () => ({ addons: { ctx: h.ctx } }), useLeanAccount: () => ({ wallet: h.me, tokenBalance: h.wallet, balanceReadAt: () => h.readAt }) }));
vi.mock("@/components/lean/app/shared", async (o) => ({ ...(await o<object>()), usePositions: () => ({ markets: { items: [] }, rows: [] }), walletUnread: () => false }));
vi.mock("@/components/lean/addons/ClosedSeats", () => ({ useLeft: () => ({ data: { left: [], unread: 0 } }) }));
vi.mock("@/components/lean/addons/CreatorEarnings", () => ({ useEarnings: () => ({ data: new Map() }) }));
import { BufferPanel } from "@/components/lean/addons/BufferPanel";
import { Summary } from "@/components/lean/app/pages/portfolio/Summary";
import { QUIET_MS, leavingNow, purseAndStakes, readTogether, type Leaving, type Together } from "@/lib/engine/addons/taken";
import { usePortfolio } from "@/hooks/lean/addons/usePortfolio";

const key = () => Keypair.generate().publicKey, market = key(), U = 1_000_000n, all = 200n * U;
let cache = new Map(), tick = 0, v: ReturnType<typeof render>;
/** a stake of $200 of which `out` was asked for and can be taken now; the opening stake in its lock, or a plain one */
const stake = (out = all, lock = true) => ({ address: key(), receipt: { shares: all }, pool: { market, withdrawDelaySlots: 150n, cooldownSlots: 0n, slot: 1_000n, cash: all, money: all, pool: { totalShares: all } }, worth: all, cooldownUntil: 0n, request: { shares: out, most: out, unlockSlot: 1n }, ...(lock ? { lock: { at: "free", end: null, amount: all } } : {}) });
const Top = () => <Summary p={usePortfolio()} faucet={false} />;
const page = () => <SWRConfig value={{ provider: () => cache, dedupingInterval: 0 }}><Top key={tick} /><BufferPanel ctx={h.ctx as never} wallet={h.me as never} market={market} balance={h.wallet} /></SWRConfig>;
const text = (id: string) => screen.queryByTestId(id)?.textContent ?? null, total = () => text("portfolio-total"), part = () => text("portfolio-total-part");
/** the page as it is when its reads say this: what the wallet holds, and which stakes are there; each was asked for now, unless it says when */
const reads = async (wallet: bigint, stakes: unknown[], /** when the wallet was asked */ at = Date.now()) => { h.wallet = wallet; h.readAt = at; h.stakes = stakes; tick++; v.rerender(page()); await act(async () => { await new Promise((r) => setTimeout(r, 30)); }); };
const later = (ms: number) => { vi.setSystemTime(Date.now() + ms); };
/** opens the page with $50 in the wallet and that stake, and takes what can be taken */
const take = async (s: unknown) => { h.stakes = [s]; v = render(page()); const b = await screen.findByTestId("buffer-take"); await waitFor(() => expect(total()).toContain("$250.00")); fireEvent.click(b); await waitFor(() => expect(h.pressed).toBe(1)); await act(async () => { await new Promise((r) => setTimeout(r, 40)); }); };
const WORDS = "At least. A withdrawal of $200.00 is under way: that money is not in this sum.";
const module = key(), purse = (amount: bigint) => { const b = Buffer.alloc(AccountLayout.span); AccountLayout.encode({ mint: key(), owner: key(), amount, delegateOption: 0, delegate: PublicKey.default, state: 1, isNativeOption: 0, isNative: 0n, delegatedAmount: 0n, closeAuthorityOption: 0, closeAuthority: PublicKey.default }, b); return { owner: key(), data: b }; };
const receipt = (shares: bigint) => { const b = Buffer.alloc(MODULE_INS_RECEIPT_SIZE); b.writeUInt32LE(MAGIC.INS_RECEIPT, 0); b.writeBigUInt64LE(shares, 8); return { owner: module, data: b }; };
/** one answer for the wallet's account and one receipt */
const conn = { getMultipleAccountsInfo: async (keys: PublicKey[]) => { h.asked++; if (!h.chain) throw new Error("429"); const c = h.chain; return [purse(c.wallet), ...keys.slice(1).map(() => (c.shares ? receipt(c.shares) : null))]; } };
/** the chain as it is from now on, then what the page's two reads say */
const now = async (chain: [bigint, bigint] | null, wallet: bigint, stakes: unknown[], at?: number) => { h.chain = chain && { wallet: chain[0] * U, shares: chain[1] * U }; await reads(wallet * U, stakes, at); };
/** what is under way for this row's wallet */ const mine = () => leavingNow().filter((t) => t.owner === (h.me as PublicKey).toBase58());
const MAYBE = async () => { throw new Error("The network has not shown it yet. It may still land."); };
let putAway = () => {};
beforeEach(() => { putAway = keepTimers(); vi.useFakeTimers({ toFake: ["Date"] }); cache = new Map(); tick = 0; const U0 = key(); Object.assign(h, { pressed: 0, quiet: false, wallet: 50n * U, readAt: Date.now(), me: U0, answer: async () => ({ signature: "s" }), chain: { wallet: 50n * U, shares: all }, asked: 0, ctx: { conn, dep: { risk: { program: key() } }, lean: { deployment: { programs: { percolator: key(), insuranceModule: module }, dex: key(), quoteMint: key() } } } }); });
afterEach(() => { putAway(); cleanup(); vi.useRealTimers(); });

describe("a stake of $200 withdrawn into a wallet with $50", () => {
  it.each([["both reads are the old ones", 50n, true], ["the stakes are read first", 50n, false], ["the wallet is read first", 250n, true], ["both are new", 250n, false]] as const)("it has landed, and %s: 250 dollars, without a word", async (_n, wallet, old) => {
    const s = stake(); await take(s); await now([250n, 0n], wallet, old ? [s] : []); expect(total()).toContain("$250.00"); expect(part()).toBeNull(); later(5_000); await now([250n, 0n], 250n, []); expect(total()).toContain("$250.00");
  });
  it("it never lands: the stake is counted all the time, also after both are read anew", async () => {
    const s = stake(); await take(s); for (const ms of [2_000, 9_000, 30_000, 170_000]) { later(ms); await now([50n, 200n], 50n, [s]); expect(total()).toContain("$250.00"); expect(part()).toBeNull(); }
  });
  it("the wallet's read fails for minutes and its old figure stays: $250 all the time", async () => {
    await take(stake()); const was = h.readAt; for (const ms of [5_000, 60_000, 300_000]) { later(ms); await now([250n, 0n], 50n, [], was); expect(total()).toContain("$250.00"); expect(part()).toBeNull(); }
  });
  it("a press whose answer never came and that landed after all: counted once, in each order of the reads", async () => {
    h.answer = MAYBE; const s = stake(); await take(s); expect(total()).toContain("$250.00"); for (const [wallet, rows] of [[50n, []], [250n, [s]]] as const) { await now([250n, 0n], wallet, rows as unknown as unknown[]); expect(total()).toContain("$250.00"); expect(part()).toBeNull(); }
  });
  it("a press without a clear answer, pressed again: $250 for as long as neither lands, and when one does", async () => {
    h.answer = MAYBE; const s = stake(); await take(s); later(20_000); await now([50n, 200n], 50n, [s]); fireEvent.click(screen.getByTestId("buffer-take")); await waitFor(() => expect(h.pressed).toBe(2));
    for (const ms of [20_000, 40_000, 50_000]) { later(ms); await now([50n, 200n], 50n, [s]); expect(total()).toContain("$250.00"); expect(part()).toBeNull(); }
    await now([250n, 0n], 50n, [s]); expect(total()).toContain("$250.00"); await now([250n, 0n], 250n, []); expect(total()).toContain("$250.00"); expect(part()).toBeNull();
  });
  it("a press without a clear answer that never lands, and other money comes in or goes out: what is there is counted", async () => {
    h.answer = MAYBE; const s = stake(); await take(s); later(30_000); await now([350n, 200n], 350n, [s]); expect(total()).toContain("$550.00"); await now([40n, 200n], 40n, [s]); expect(total()).toContain("$240.00"); expect(part()).toBeNull();
  });
  it("it has landed and most of it was spent at once: $20, without a word", async () => { await take(stake()); await now([20n, 0n], 20n, []); expect(total()).toContain("$20.00"); expect(part()).toBeNull(); });
  it("a part of it, $80, in each order of the reads", async () => {
    const s = stake(80n * U, false), left = (n: bigint) => ({ ...s, receipt: { shares: n * U }, worth: n * U, request: null, pool: { ...s.pool, money: n * U, cash: n * U, pool: { totalShares: n * U } } }); await take(s);
    for (const [wallet, rows] of [[50n, [s]], [130n, [s]], [50n, [left(120n)]], [130n, [left(120n)]]] as const) { await now([130n, 120n], wallet, rows as unknown as unknown[]); expect(total()).toContain("$250.00"); }
  });
  it("a part of it, $80, and $100 put back into the same stake before the page has seen either, in each order of the reads", async () => {
    const s = stake(80n * U, false), left = (n: bigint) => ({ ...s, receipt: { shares: n * U }, worth: n * U, request: null, pool: { ...s.pool, money: n * U, cash: n * U, pool: { totalShares: n * U } } }); await take(s);
    for (const [wallet, rows] of [[50n, [s]], [130n, [s]], [130n, [left(120n)]], [30n, [left(120n)]], [130n, [left(220n)]], [30n, [left(220n)]]] as const) { await now([30n, 220n], wallet, rows as unknown as unknown[]); expect(total()).toContain("$250.00"); expect(part()).toBeNull(); }
  });
  it("the one read does not answer: at least the rest, and the words say what is left out; with its answer the sum is whole", async () => {
    h.chain = null; const s = stake(); await take(s); expect(total()).toContain("$50.00"); expect(part()).toBe(WORDS); expect(text("portfolio-markets-worth")).toBe("–");
    for (const [wallet, rows] of [[50n, []], [250n, [s]]] as const) { await now(null, wallet, rows as unknown as unknown[]); expect(total()).toContain(`$${wallet}.00`); expect(part()).toBe(WORDS); } // never more than there is
    await now([250n, 0n], 250n, [s]); expect(total()).toContain("$250.00"); expect(part()).toBeNull();
  });
  it("a read that is refused is asked again at the same pace, and the answer before it stays", async () => {
    const s = stake(); await take(s); await now([250n, 0n], 50n, [s]); h.chain = null; const was = h.asked; await act(async () => { await new Promise((r) => setTimeout(r, 4_300)); }); expect(h.asked).toBe(was + 2); expect(total()).toContain("$250.00"); expect(part()).toBeNull();
  }, 10_000);
  it("once the two reads say what the one read said, it is asked no more", async () => {
    await take(stake()); later(QUIET_MS - 1_000); await now([250n, 0n], 250n, []); expect(mine()).toHaveLength(1); later(1_000); await now([250n, 0n], 50n, []); expect(mine()).toHaveLength(1); await now([250n, 0n], 250n, []); expect(mine()).toEqual([]); const was = h.asked; later(5_000); await now([250n, 0n], 250n, []); expect(h.asked).toBe(was); expect(total()).toContain("$250.00");
  });
  it("a wallet that does not say when it was approved: counted once too", async () => { h.quiet = true; const s = stake(); await take(s); await now([250n, 0n], 250n, [s]); expect(total()).toContain("$250.00"); await now([250n, 0n], 50n, []); expect(total()).toContain("$250.00"); });
  it("a press that was declined leaves nothing behind", async () => {
    h.answer = async () => { throw new Error("User rejected the request."); }; const s = stake(); await take(s); expect(mine()).toEqual([]); await now(null, 260n, [s]); expect(total()).toContain("$460.00"); expect(part()).toBeNull();
  });
  it("another wallet's withdrawal in the same page is not asked about, and its own sum is not touched", async () => { const s = stake(); h.chain = null; await take(s); h.me = key(); await now(null, 70n, []); expect(total()).toContain("$70.00"); expect(part()).toBeNull(); });
});

describe("the one read", () => {
  const ctx = (rows: unknown[]) => ({ conn: { getMultipleAccountsInfo: async () => rows }, lean: { deployment: { quoteMint: key(), programs: { insuranceModule: module } } } }) as never, a = key().toBase58(), b = key().toBase58();
  it("has the wallet's money and the shares; an account that is closed, or is not the program's, holds nothing", async () => {
    const got = await readTogether(ctx([purse(7n), receipt(5n), null]), key(), [a, b]); expect([got.wallet, [...got.shares]]).toEqual([7n, [[a, 5n], [b, 0n]]]);
    expect([...(await readTogether(ctx([null, { ...receipt(5n), owner: key() }]), key(), [a])).shares]).toEqual([[a, 0n]]); expect((await readTogether(ctx([null]), key(), [])).wallet).toBe(0n);
  });
  it("whatever is pressed, lands, comes in or is put back, and however old each read is: the sum is the money of one moment, or says that it is less", () => {
    let seed = 7; const rnd = (n: number) => { seed = (seed * 1_103_515_245 + 12_345) % 2_147_483_648; return Math.floor((seed / 2_147_483_648) * n); }; let whole = 0, short = 0;
    for (let run = 0; run < 400; run++) {
      // the chain, step by step: two stakes, and a wallet
      const ids = [key(), key()], view = (i: number, n: bigint) => ({ address: ids[i]!, receipt: { shares: n }, worth: n, request: null, pool: { money: 1_000n, pool: { totalShares: 1_000n } } }) as never, states = [{ wallet: 50n, held: [200n, 100n] }], open: Leaving[] = [];
      for (let t = 1; t < 12; t++) {
        const s = structuredClone(states[t - 1]!), i = rnd(2), n = BigInt(1 + rnd(200));
        if (rnd(3) === 0 && s.held[i]! > 0n) open.push({ owner: "w", receipt: ids[i]!.toBase58(), stake: view(i, s.held[i]!), pays: s.held[i]!, sentAt: t });
        if (rnd(3) === 0 && open.some((o) => o.receipt === ids[i]!.toBase58())) { s.wallet += s.held[i]!; s.held[i] = 0n; } // lands, or another one does
        else if (rnd(4) === 0) s.wallet += n; else if (rnd(4) === 0 && s.held[i]! > 0n && s.wallet >= n) { s.wallet -= n; s.held[i]! += n; }
        states.push(s);
        if (!open.length) continue;
        const old = () => Math.max(0, t - rnd(5)), r = old(), w = old(), j = old(), rows = states[r]!.held.flatMap((x, k) => (x > 0n ? [view(k, x)] : [])), ask = [...new Set([...open.map((o) => o.receipt), ...rows.map((x: { address: PublicKey }) => x.address.toBase58())])];
        const together: Together | undefined = rnd(4) ? { at: j, of: ask.join(), wallet: states[j]!.wallet, shares: new Map(ask.map((x) => [x, states[j]!.held[ids.findIndex((y) => y.toBase58() === x)]!])) } : undefined;
        const got = purseAndStakes(open, { value: rows, at: r }, { value: states[w]!.wallet, at: w }, together), sum = got.wallet! + got.stakes, first = open[0]!.sentAt;
        if (r < first && w < first) continue; // both reads are older than the first press: as without one
        if (together && j >= first) { const all_ = states[j]!, missing = all_.held.reduce((m, x, k) => m + (ask.includes(ids[k]!.toBase58()) ? 0n : x), 0n); expect(sum).toBe(all_.wallet + all_.held[0]! + all_.held[1]! - missing); expect(got.unsure).toBe(0n); whole++; }
        else { expect(got.unsure).toBeGreaterThan(0n); short++; }
      }
    }
    expect(whole).toBeGreaterThan(500); expect(short).toBeGreaterThan(100);
  });
});
