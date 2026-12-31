// @vitest-environment happy-dom
/** What a creator put into the insurance fund at the launch stays in while the market runs; what was added later can leave. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { SWRConfig } from "swr";
import { Keypair } from "@solana/web3.js";

const h = vi.hoisted(() => ({ stakes: [] as unknown[], asked: [] as unknown[], events: [] as unknown[] | null }));
vi.mock("@percolator/lean", async (orig) => ({ ...(await orig<object>()), readStake: async () => ({ stake: h.stakes[0] }), poolRequestIxs: async (_c: unknown, _k: unknown, a: { shares?: bigint }) => { h.asked.push(a.shares ?? "all"); return []; } }));
vi.mock("@/lib/engine/addons/my-money", () => ({ readBuffers: async () => h.stakes }));
vi.mock("@/lib/engine/indexer-url", () => ({ indexerUrl: () => "https://history.test" }));
vi.mock("@/hooks/useWalletCompat", () => ({ useWalletCompat: () => ({}) }));
vi.mock("@/lib/engine/addons/context", async (orig) => ({ ...(await orig<object>()), runPlan: async (_d: unknown, _l: string, plan: () => Promise<unknown>) => { await plan(); return { signature: "s" }; } }));
import { BufferPanel } from "@/components/lean/addons/BufferPanel";
import { holdsOpening, openingHeld } from "@/components/lean/app/shared";
import { openingItem } from "@/lib/engine/addons/launcher/just-launched";
import { visibleItems } from "@/lib/engine/addons/views/read";
import { __forgetTypedForTest } from "@/hooks/lean/useTypedAmount";
import { askProblem } from "@/lib/engine/addons/buffer";
import type { Own } from "@/lib/engine/addons/views/opening-stake";
import { openingShares, sharesKept } from "@/lib/engine/addons/views/opening-stake";

const key = () => Keypair.generate().publicKey, wallet = key(), market = key(), U = 1_000_000n, M = market.toBase58(), W = wallet.toBase58();
const ctx = { conn: {}, dep: {}, lean: { deployment: { programs: { percolator: key(), insuranceModule: key() }, dex: key() } } } as never;
const stake = (dollars: bigint, asked?: bigint) => { const shares = dollars * U - 1_000n; return { address: key(), receipt: { shares }, pool: { market, withdrawDelaySlots: 150n, cooldownSlots: 0n, slot: 1_000n, cash: dollars * U, money: dollars * U, pool: { totalShares: dollars * U } }, worth: shares, cooldownUntil: 0n, request: asked === undefined ? null : { shares: asked, most: asked, unlockSlot: 900n } }; };
const paid = (amount: bigint, slot: number, o: object = {}) => ({ amount: `${amount}`, slot, actor: W, slab_address: M, ...o });
const show = (own: Own) => render(<SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}><BufferPanel ctx={ctx} wallet={wallet} market={market} own={own} /></SWRConfig>);
beforeEach(() => { h.stakes = []; h.asked = []; h.events = []; __forgetTypedForTest(); vi.stubGlobal("fetch", async () => (h.events ? new Response(JSON.stringify({ events: h.events })) : new Response("", { status: 500 }))); });
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });
const settled = () => new Promise((r) => setTimeout(r, 40));

describe("the opening stake in the panel", () => {
  it("is not offered back, and the words say what the site does and whose rule it is", async () => {
    h.stakes = [stake(200n)]; h.events = [paid(200n * U, 5)]; show("runs");
    await waitFor(() => expect(screen.getByTestId("buffer-stays").textContent).toBe("$199.99 stays in while the market runs. A rule of this site for now.")); await settled();
    expect(screen.queryByTestId("buffer-ask")).toBeNull(); expect(screen.getByTestId("buffer-worth").textContent).toContain("$199.99");
    expect(screen.getByTestId("buffer-row").textContent).toContain("This is a rule of this site for now: the program does not hold it."); expect(document.body.innerHTML).not.toMatch(/locked/i); cleanup();
    show("ending"); await waitFor(() => expect(screen.getByTestId("buffer-stays").textContent).toBe("$199.99 stays in until every position is settled. A rule of this site for now."));
  });
  it("what the opening stake earned stays with it", async () => {
    const s = stake(200n); h.stakes = [{ ...s, pool: { ...s.pool, cash: 210n * U, money: 210n * U }, worth: (s.receipt.shares * 210n) / 200n }]; h.events = [paid(200n * U, 5)]; show("runs");
    await waitFor(() => expect(screen.getByTestId("buffer-stays").textContent).toContain("$209.99 stays in")); expect(screen.queryByTestId("buffer-ask")).toBeNull();
  });
  it("what was added later can leave: the box opens, and no more than that can be asked for", async () => {
    h.stakes = [stake(300n)]; h.events = [paid(100n * U, 9), paid(200n * U, 5)]; show("runs");
    await waitFor(() => expect(screen.getByTestId("buffer-stays").textContent).toContain("$199.99 stays in"));
    expect(screen.getByTestId("buffer-row").textContent).toContain("What is above it can be withdrawn, 60 s after you ask.");
    fireEvent.click(screen.getByTestId("buffer-ask")); fireEvent.click(screen.getByTestId("buffer-out-max")); fireEvent.click(screen.getByTestId("buffer-out-submit")); await waitFor(() => expect(h.asked).toEqual([100n * U]));
  });
  it("without the history, or before the markets are read, nothing is offered, and the page says which", async () => {
    h.stakes = [stake(300n)]; h.events = null; show("runs"); await waitFor(() => expect(screen.getByTestId("buffer-stays").textContent).toContain("could not be read, so none of this stake is offered now")); expect(screen.queryByTestId("buffer-ask")).toBeNull(); cleanup();
    h.events = []; show("runs"); await waitFor(() => expect(screen.getByTestId("buffer-stays").textContent).toContain("could not be read")); expect(screen.queryByTestId("buffer-ask")).toBeNull(); cleanup();
    show("unread"); await screen.findByTestId("buffer-row"); expect(screen.getByTestId("buffer-stays").textContent).toBe("Reading the market. Nothing is offered until then."); expect(screen.queryByTestId("buffer-ask")).toBeNull();
  });
  it("a request made earlier for the opening stake cannot be taken, only put back, and the row says why; one for the added part can be taken", async () => {
    h.events = [paid(200n * U, 5)]; h.stakes = [stake(200n, 200n * U - 1_000n)]; show("runs"); await waitFor(() => expect(screen.getByTestId("buffer-stays").textContent).toBe("You asked for more than this site offers while the market runs. Press Keep staking. A rule of this site for now.")); await settled();
    expect(screen.queryByTestId("buffer-take")).toBeNull(); expect(screen.getByTestId("buffer-keep")).toBeTruthy(); cleanup();
    h.stakes = [stake(300n, 100n * U)]; show("runs"); expect(await screen.findByTestId("buffer-take")).toBeTruthy(); cleanup();
    // the same request, once the market is settled or gone
    h.stakes = [stake(200n, 200n * U - 1_000n)]; show(false); expect(await screen.findByTestId("buffer-take")).toBeTruthy();
  });
  it("in a market of somebody else, or one that has ended, all of it can leave", async () => {
    h.stakes = [stake(500n)]; show(false); fireEvent.click(await screen.findByTestId("buffer-ask")); expect(screen.getByTestId("buffer-out-box").textContent).toContain("You have $499.99 in this fund. The money comes");
    fireEvent.click(screen.getByTestId("buffer-out-max")); fireEvent.click(screen.getByTestId("buffer-out-submit")); await waitFor(() => expect(h.asked).toEqual([stake(500n).receipt.shares]));
  });
  it("no amount above what is above the starting stake passes", () => {
    const s = stake(300n) as never, keeps = 200n * U - 1_000n;
    expect(askProblem(s, 100n * U, keeps)).toBeNull(); expect(askProblem(s, 100n * U + 1n, keeps)).toBe("You can withdraw up to $100.00. The rest stays in."); expect(askProblem(s, 100n * U + 1n)).toBeNull();
  });
});

describe("whose opening stake is held", () => {
  const none = { oiLong: 0n, oiShort: 0n, rawBasisLong: 0n, rawBasisShort: 0n, activeLegs: 0n }, some = { ...none, oiLong: 3n, oiShort: 3n, activeLegs: 2n };
  const it0 = (o: object) => ({ address: market, creator: wallet, status: 0, trading: { stage: "ready" }, coreState: some, oracle: { dtSlots: 1n, maxStalenessSlots: 600n }, ...o }) as never;
  const dead = { dtSlots: 10_000_000n, maxStalenessSlots: 600n };
  it("the creator's, while the market runs: with or without positions, with an empty vault, and when its state could not be read", () => {
    for (const o of [{}, { coreState: none }, { trading: { stage: "no-liquidity" } }, { coreState: undefined }, { oracle: dead }, { coreState: undefined, oracle: dead }]) expect(holdsOpening(it0(o), wallet)).toBe("runs");
  });
  it("free once the market has had no price for a day and nobody holds a position", () => { expect(holdsOpening(it0({ oracle: dead, coreState: none }), wallet)).toBe(false); });
  it("an ended market holds it while positions are open, since the fund still pays for their losses, and not after", () => {
    expect(holdsOpening(it0({ status: 1 }), wallet)).toBe("ending"); expect(holdsOpening(it0({ status: 1, coreState: undefined }), wallet)).toBe("ending");
    expect(holdsOpening(it0({ status: 1, coreState: none }), wallet)).toBe(false);
  });
  it("not somebody else's, not of a launch that never opened, not once the market is settled or gone", () => {
    expect(holdsOpening(it0({}), key())).toBe(false); expect(holdsOpening(it0({ trading: { stage: "no-risk" } }), wallet)).toBe(false);
    expect(holdsOpening(it0({ status: 2 }), wallet)).toBe(false); expect(holdsOpening(it0({ status: 3 }), wallet)).toBe(false); expect(holdsOpening(undefined, wallet)).toBe(false); expect(openingHeld([], wallet)(M)).toBe(false);
  });
  it("nothing is offered while it cannot be told: before the markets are read, and for a market made a moment ago on this page", () => {
    expect(openingHeld(undefined, wallet)(M)).toBe("unread");
    const fresh = openingItem(market, { label: "M", creator: wallet }); expect(holdsOpening(fresh, wallet)).toBe("unread"); expect(holdsOpening(fresh, key())).toBe(false);
  });
  it("a read that came back short does not turn a missing market or a missing record into somebody else's", () => {
    const list = [it0({ address: key(), creator: null })]; expect(openingHeld(list, wallet)(M)).toBe(false); expect(holdsOpening(list[0], wallet)).toBe(false); expect(holdsOpening(list[0], wallet, true)).toBe("unread");
  });
  it("the creator's also when the app took the market off its lists and names no creator", () => {
    const off = it0({ creator: null, launchedBy: wallet, unlisted: true }); expect(holdsOpening(off, wallet)).toBe("runs"); expect(holdsOpening(off, key())).toBe(false);
    const shown = visibleItems([off], wallet); expect(shown).toEqual([]); expect(openingHeld(shown, wallet)(M)).toBe("runs");
  });
});

it("the opening stake is the creator's first deposit in this market", () => {
  expect(openingShares([paid(100n * U, 9), paid(200n * U, 5), paid(7n * U, 1, { actor: "x" }), paid(8n * U, 2, { slab_address: "y" })], M, W)).toBe(200n * U - 1_000n);
  expect(openingShares([paid(100n * U, 5, { ix_index: 7 }), paid(200n * U, 5, { ix_index: 2 })], M, W)).toBe(200n * U - 1_000n);
  expect(openingShares([], M, W)).toBeNull();
  // as many rows as the indexer gives may not reach back to the first one
  expect(openingShares(Array.from({ length: 1_000 }, (_, i) => paid(1n * U, i + 2)), M, W)).toBeNull();
  expect(sharesKept([50n, 70n], 100n)).toEqual([50n, 50n]); expect(sharesKept([50n], null)).toEqual([50n]);
});
