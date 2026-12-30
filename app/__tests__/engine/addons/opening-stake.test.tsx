// @vitest-environment happy-dom
/** What a creator put into the insurance fund at the launch stays in while the market runs; what was added later can leave. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { SWRConfig } from "swr";
import { Keypair } from "@solana/web3.js";

const h = vi.hoisted(() => ({ stakes: [] as unknown[], asked: [] as unknown[], events: [] as unknown[] | null }));
vi.mock("@percolator/lean", async (orig) => ({ ...(await orig<object>()), poolRequestIxs: async (_c: unknown, _k: unknown, a: { shares?: bigint }) => { h.asked.push(a.shares ?? "all"); return []; } }));
vi.mock("@/lib/engine/addons/my-money", () => ({ readBuffers: async () => h.stakes }));
vi.mock("@/lib/engine/indexer-url", () => ({ indexerUrl: () => "https://history.test" }));
vi.mock("@/hooks/useWalletCompat", () => ({ useWalletCompat: () => ({}) }));
vi.mock("@/lib/engine/addons/context", async (orig) => ({ ...(await orig<object>()), runPlan: async (_d: unknown, _l: string, plan: () => Promise<unknown>) => { await plan(); return { signature: "s" }; } }));
import { BufferPanel } from "@/components/lean/addons/BufferPanel";
import { holdsOpening, openingHeld } from "@/components/lean/app/shared";
import { visibleItems } from "@/lib/engine/addons/views/read";
import { openingShares, sharesKept } from "@/lib/engine/addons/views/opening-stake";

const key = () => Keypair.generate().publicKey, wallet = key(), market = key(), U = 1_000_000n, M = market.toBase58(), W = wallet.toBase58();
const ctx = { conn: {}, dep: {}, lean: { deployment: { programs: { percolator: key(), insuranceModule: key() }, dex: key() } } } as never;
const stake = (dollars: bigint, asked?: bigint) => { const shares = dollars * U - 1_000n; return { address: key(), receipt: { shares }, pool: { market, withdrawDelaySlots: 150n, cooldownSlots: 0n, slot: 1_000n, cash: dollars * U, money: dollars * U, pool: { totalShares: dollars * U } }, worth: shares, cooldownUntil: 0n, request: asked === undefined ? null : { shares: asked, most: asked, unlockSlot: 900n } }; };
const paid = (amount: bigint, slot: number, o: object = {}) => ({ amount: `${amount}`, slot, actor: W, slab_address: M, ...o });
const show = (own?: boolean | "unknown") => render(<SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}><BufferPanel ctx={ctx} wallet={wallet} market={market} own={own} /></SWRConfig>);
beforeEach(() => { h.stakes = []; h.asked = []; h.events = []; vi.stubGlobal("fetch", async () => (h.events ? new Response(JSON.stringify({ events: h.events })) : new Response("", { status: 500 }))); });
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });
const settled = () => new Promise((r) => setTimeout(r, 40));

describe("the opening stake in the panel", () => {
  it("is not offered back while the market runs", async () => {
    h.stakes = [stake(200n)]; h.events = [paid(200n * U, 5)]; show(true);
    const l = await screen.findByTestId("buffer-locked"); expect(l.textContent).toBe("$199.99 locked"); expect(l.title).toBe("This was your stake at market creation and cannot be withdrawn until the market has ended and everyone is settled."); await settled();
    expect(screen.queryByTestId("buffer-ask")).toBeNull(); expect(screen.getByTestId("buffer-worth").textContent).toContain("$199.99");
  });
  it("what was added later can leave, and only that is asked for", async () => {
    h.stakes = [stake(300n)]; h.events = [paid(100n * U, 9), paid(200n * U, 5)]; show(true);
    const b = await screen.findByTestId("buffer-ask"); expect(b.textContent).toBe("Withdraw $100.00"); expect(screen.getByTestId("buffer-locked").textContent).toBe("$199.99 locked"); expect(screen.getByTestId("buffer-row").textContent).toContain("What you added later can be withdrawn, 60 s after you ask.");
    fireEvent.click(b); await waitFor(() => expect(h.asked).toEqual([100n * U]));
  });
  it("without the history, or before the markets are read, nothing is offered", async () => {
    h.stakes = [stake(300n)]; h.events = null; show(true); await screen.findByTestId("buffer-locked"); await settled(); expect(screen.queryByTestId("buffer-ask")).toBeNull(); cleanup();
    show("unknown"); await screen.findByTestId("buffer-row"); expect(screen.queryByTestId("buffer-ask")).toBeNull(); expect(screen.queryByTestId("buffer-locked")).toBeNull();
  });
  it("a withdrawal of the opening stake asked for earlier cannot be taken, only put back; one of the added part can", async () => {
    h.events = [paid(200n * U, 5)]; h.stakes = [stake(200n, 200n * U - 1_000n)]; show(true); await screen.findByTestId("buffer-locked"); await settled();
    expect(screen.queryByTestId("buffer-take")).toBeNull(); expect(screen.getByTestId("buffer-keep")).toBeTruthy(); cleanup();
    h.stakes = [stake(300n, 100n * U)]; show(true); expect(await screen.findByTestId("buffer-take")).toBeTruthy();
  });
  it("in a market of somebody else, or one that has ended, all of it can leave", async () => {
    h.stakes = [stake(500n)]; show(false); fireEvent.click(await screen.findByTestId("buffer-ask")); await waitFor(() => expect(h.asked).toEqual(["all"]));
  });
});

describe("whose opening stake is held", () => {
  const it0 = (o: object) => ({ address: market, creator: wallet, status: 0, trading: { stage: "ready" }, ...o }) as never;
  it("the creator's, while the market runs, also with an empty vault", () => {
    expect(holdsOpening(it0({}), wallet)).toBe(true); expect(holdsOpening(it0({ trading: { stage: "no-liquidity" } }), wallet)).toBe(true);
  });
  it("the creator's, while the market winds down: the fund still pays for losses then", () => { expect(holdsOpening(it0({ status: 1 }), wallet)).toBe(true); });
  it("the creator's also when the app took the market off its lists and names no creator", () => {
    const off = it0({ creator: null, launchedBy: wallet, unlisted: true }); expect(holdsOpening(off, wallet)).toBe(true); expect(holdsOpening(off, key())).toBe(false);
    const shown = visibleItems([off], wallet); expect(shown).toEqual([]); expect(openingHeld(shown, wallet)(M)).toBe(true);
  });
  it("not somebody else's, not of a launch that never opened, not once the market is resolved or gone", () => {
    expect(holdsOpening(it0({}), key())).toBe(false); expect(holdsOpening(it0({ trading: { stage: "no-risk" } }), wallet)).toBe(false);
    expect(holdsOpening(it0({ status: 2 }), wallet)).toBe(false); expect(holdsOpening(undefined, wallet)).toBe(false); expect(openingHeld(undefined, wallet)(M)).toBe("unknown"); expect(openingHeld([], wallet)(M)).toBe(false);
  });
});

it("the opening stake is the creator's first deposit in this market", () => {
  expect(openingShares([paid(100n * U, 9), paid(200n * U, 5), paid(7n * U, 1, { actor: "x" }), paid(8n * U, 2, { slab_address: "y" })], M, W)).toBe(200n * U - 1_000n);
  expect(openingShares([], M, W)).toBeNull();
  expect(sharesKept([50n, 70n], 100n)).toEqual([50n, 50n]); expect(sharesKept([50n], null)).toEqual([50n]);
});
