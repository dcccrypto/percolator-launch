// @vitest-environment happy-dom
/** The portfolio's sum after a stake was withdrawn: wallet and stakes are read apart, and the money is counted once whichever read is the older one. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { SWRConfig } from "swr";
import { keepTimers } from "../helpers/late-timers";
import { Keypair } from "@solana/web3.js";

const h = vi.hoisted(() => ({ stakes: [] as unknown[], pressed: 0, ctx: null as unknown, me: null as unknown, wallet: 0n as bigint | null, readAt: 0, answer: (async () => ({ signature: "s" })) as () => Promise<unknown> }));
vi.mock("@/lib/engine/addons/my-money", () => ({ readBuffers: async () => h.stakes }));
vi.mock("@/lib/engine/addons/views/opening-stake", async (o) => ({ ...(await o<object>()), readHold: async () => false, readStand: async () => ({ hold: false, later: false }) }));
vi.mock("@/lib/engine/addons/buffer", async (o) => ({ ...(await o<object>()), planLockedTake: async () => ({}), planBufferTake: async () => ({}) }));
vi.mock("@/lib/engine/addons/context", async (o) => ({ ...(await o<object>()), runPlan: async (d: { onStatus?: (m: string) => void }, _l: string, plan: () => Promise<unknown>) => { await plan(); d.onStatus?.("Approved. Sending…"); h.pressed++; return h.answer(); } }));
vi.mock("@/hooks/useWalletCompat", () => ({ useWalletCompat: () => ({}) }));
vi.mock("@/components/lean/app/LeanAppProvider", () => ({ useLeanApp: () => ({ addons: { ctx: h.ctx } }), useLeanAccount: () => ({ wallet: h.me, tokenBalance: h.wallet, balanceReadAt: () => h.readAt }) }));
vi.mock("@/components/lean/app/shared", async (o) => ({ ...(await o<object>()), usePositions: () => ({ markets: { items: [] }, rows: [] }), walletUnread: () => false }));
vi.mock("@/components/lean/addons/ClosedSeats", () => ({ useLeft: () => ({ data: { left: [], unread: 0 } }) }));
vi.mock("@/components/lean/addons/CreatorEarnings", () => ({ useEarnings: () => ({ data: new Map() }) }));
import { BufferPanel } from "@/components/lean/addons/BufferPanel";
import { Summary } from "@/components/lean/app/pages/portfolio/Summary";
import { SEEN_MS, stakeLeaves, stakesBeside } from "@/lib/engine/addons/taken";
import { usePortfolio } from "@/hooks/lean/addons/usePortfolio";

const key = () => Keypair.generate().publicKey, market = key(), U = 1_000_000n, all = 200n * U;
let cache = new Map(), tick = 0, v: ReturnType<typeof render>;
/** a stake of $200 of which `out` was asked for and can be taken now; the opening stake in its lock, or a plain one */
const stake = (out = all, lock = true) => ({ address: key(), receipt: { shares: all }, pool: { market, withdrawDelaySlots: 150n, cooldownSlots: 0n, slot: 1_000n, cash: all, money: all, pool: { totalShares: all } }, worth: all, cooldownUntil: 0n, request: { shares: out, most: out, unlockSlot: 1n }, ...(lock ? { lock: { at: "free", end: null, amount: all } } : {}) });
const Top = () => <Summary p={usePortfolio()} faucet={false} />;
const page = () => <SWRConfig value={{ provider: () => cache, dedupingInterval: 0 }}><Top key={tick} /><BufferPanel ctx={h.ctx as never} wallet={h.me as never} market={market} balance={h.wallet} /></SWRConfig>;
const text = (id: string) => screen.queryByTestId(id)?.textContent ?? null, total = () => text("portfolio-total"), part = () => text("portfolio-total-part"), coming = () => text("portfolio-coming");
/** the page as it is when its reads say this: what the wallet holds, and which stakes are there; each was asked for now, unless it says when */
const reads = async (wallet: bigint, stakes: unknown[], /** when the wallet was asked */ at = Date.now()) => { h.wallet = wallet; h.readAt = at; h.stakes = stakes; tick++; v.rerender(page()); await act(async () => { await new Promise((r) => setTimeout(r, 30)); }); };
const later = (ms: number) => { vi.setSystemTime(Date.now() + ms); };
/** opens the page with $50 in the wallet and that stake, and takes what can be taken */
const take = async (s: unknown) => { h.stakes = [s]; v = render(page()); const b = await screen.findByTestId("buffer-take"); await waitFor(() => expect(total()).toContain("$250.00")); fireEvent.click(b); await waitFor(() => expect(h.pressed).toBe(1)); await act(async () => { await new Promise((r) => setTimeout(r, 40)); }); };
let putAway = () => {};
beforeEach(() => { putAway = keepTimers(); vi.useFakeTimers({ toFake: ["Date"] }); cache = new Map(); tick = 0; const U0 = key(); Object.assign(h, { pressed: 0, wallet: 50n * U, readAt: Date.now(), me: U0, answer: async () => ({ signature: "s" }), ctx: { conn: {}, dep: { risk: { program: key() } }, lean: { deployment: { programs: { percolator: key(), insuranceModule: key() }, dex: key() } } } }); });
afterEach(() => { putAway(); cleanup(); vi.useRealTimers(); });

describe("a stake of $200 withdrawn into a wallet with $50", () => {
  it("both reads are still the old ones: $250, and the stake is said to be on its way", async () => {
    const s = stake(); await take(s); await reads(50n * U, [s]); expect(total()).toContain("$250.00"); expect(part()).toBeNull(); expect(coming()).toBe("$200.00 on its way to your wallet");
  });
  it("the stakes are read first: $250, until the wallet shows it", async () => {
    await take(stake()); await reads(50n * U, []); expect(total()).toContain("$250.00"); expect(coming()).toBe("$200.00 on its way to your wallet");
    await reads(250n * U, []); expect(total()).toContain("$250.00"); expect(coming()).toBeNull();
  });
  it("the wallet is read first: $250, not twice", async () => {
    const s = stake(); await take(s); await reads(250n * U, [s]); expect(total()).toContain("$250.00"); expect(coming()).toBeNull(); later(5_000); await reads(250n * U, []); expect(total()).toContain("$250.00");
  });
  it("it never lands: the stake is counted all the time, also after both are read anew", async () => {
    const s = stake(); await take(s); for (const ms of [2_000, 9_000, 30_000, 120_000]) { later(ms); await reads(50n * U, [s]); expect(total()).toContain("$250.00"); } expect(coming()).toBeNull();
  });
  it("the wallet's read fails for minutes and its old figure stays: $250 all the time", async () => {
    await take(stake()); const was = h.readAt; for (const ms of [5_000, 60_000, 300_000]) { later(ms); await reads(50n * U, [], was); expect(total()).toContain("$250.00"); }
  });
  it("a part of it, $80, is counted once too", async () => {
    const s = stake(80n * U, false); await take(s); expect(total()).toContain("$250.00"); const rest = { ...s, receipt: { shares: 120n * U }, worth: 120n * U, request: null, pool: { ...s.pool, money: 120n * U, cash: 120n * U, pool: { totalShares: 120n * U } } }; await reads(50n * U, [rest]); expect(total()).toContain("$250.00"); await reads(130n * U, [rest]); expect(total()).toContain("$250.00");
  });
  it("... also where the wallet is read first", async () => { const s = stake(80n * U, false); await take(s); await reads(130n * U, [s]); expect(total()).toContain("$250.00"); });
  it("where the wallet's figure moved by something else meanwhile, it is not known which: at least the rest, and the words say what is left out", async () => {
    await take(stake()); await reads(20n * U, []); expect(total()).toContain("$20.00"); expect(part()).toBe("At least. $200.00 that you withdrew is on its way and not in this sum."); expect(text("portfolio-markets-worth")).toBe("–");
    later(11_000); await reads(20n * U, []); expect(total()).toContain("$20.00"); expect(part()).toBeNull(); // a read that began after it had landed is right by itself: the rest was spent
  });
  it("a press whose answer never came: counted where it was read, and once when it landed after all", async () => {
    h.answer = async () => { throw new Error("The network has not shown it yet. It may still land."); }; const s = stake(); await take(s); expect(total()).toContain("$250.00"); expect(coming()).toBeNull();
    await reads(50n * U, []); expect(total()).toContain("$250.00"); await reads(250n * U, [s]); expect(total()).toContain("$250.00");
  });
  it("the wallet's read is the newer one, by when it was asked: the old row counts no more, whatever the figure is", () => {
    const s = stake() as never, me = "w", t0 = Date.now(), takes = stakeLeaves(s, me, all, 50n * U); takes.done(); const at = (wallet: bigint, ms: number) => stakesBeside(me, { value: [s], at: t0 }, { value: wallet, at: t0 + ms });
    expect(at(20n * U, 2_000)).toEqual({ sum: 0n, unsure: all, coming: 0n }); expect(at(20n * U, SEEN_MS)).toEqual({ sum: 0n, unsure: 0n, coming: 0n });
  });
  it("a press that was declined leaves nothing behind", async () => {
    h.answer = async () => { throw new Error("User rejected the request."); }; const s = stake(); await take(s); await reads(260n * U, [s]); expect(total()).toContain("$460.00"); expect(part()).toBeNull();
  });
});
