// @vitest-environment happy-dom
/** My markets: a launch with the creator's stake in it and no open market is listed as theirs, with the stake, and the page does not say there is none. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { SWRConfig } from "swr";
import { Keypair } from "@solana/web3.js";

const h = vi.hoisted(() => ({ stakes: [] as unknown[], unread: 0, notes: [] as unknown[], notesFail: false, items: [] as unknown[] | undefined, error: null as string | null, me: null as unknown, real: false, read: null as unknown }));
vi.mock("@/lib/engine/addons/my-money", () => ({ readBuffers: async (_c: unknown, _w: unknown, miss: () => void) => { for (let i = 0; i < h.unread; i++) miss(); return h.stakes; } }));
vi.mock("@/lib/engine/addons/token-launch", async (o) => ({ ...(await o<object>()), unfinishedHere: async (...a: unknown[]) => { if (h.real) return (await o<{ unfinishedHere: (...x: unknown[]) => Promise<unknown> }>()).unfinishedHere(...a); if (h.notesFail) throw new Error("503"); return h.notes; } }));
vi.mock("@/lib/engine/addons/token-launch/state", async (o) => ({ ...(await o<object>()), readTokenLaunch: async () => h.read }));
vi.mock("@/lib/engine/addons/views/opening-stake", async (o) => ({ ...(await o<object>()), readStand: async () => ({ hold: false, later: false }) }));
vi.mock("@/lib/engine/addons/seat/plans", () => ({ stakeEndStillPriced: async () => false, planStakeEnd: async () => ({}) }));
vi.mock("@/hooks/useWalletCompat", () => ({ useWalletCompat: () => ({ publicKey: h.me }) }));
vi.mock("next/navigation", () => ({ useParams: () => ({}), useRouter: () => ({ push: () => {} }), usePathname: () => "/portfolio" }));
vi.mock("@/components/lean/app/LeanAppProvider", () => ({
  useLeanApp: () => ({ adapter: {}, error: null, addons: { loaded: true, caps: {}, ctx: h.ctx, error: null } }),
  useLeanMarkets: () => ({ items: h.items, lpResults: [], pressCount: 0, busy: null, status: null, actionError: null, addonsError: null, error: h.error }),
  useLeanAccount: () => ({ wallet: h.me, tokenBalance: 0n }),
}));
import LeanMyMarkets from "@/components/lean/app/pages/LeanMyMarkets";
import { keepPending, pendingLaunches } from "@/lib/engine/addons/token-launch/state";
import { browserLaunchStore } from "@/lib/engine/addons/launcher/store";

const key = () => Keypair.generate().publicKey, me = key(), market = key(), U = 1_000_000n;
const cfg = key();
Object.assign(h, { ctx: { conn: { getBlockHeight: async () => 1_000 }, dep: { launcher: { cfg } }, lean: { deployment: { programs: { percolator: key(), insuranceModule: key() }, dex: key() } } } });
const shares = 200n * U, stake = (lock?: object, unopened?: object) => ({ address: key(), receipt: { shares }, pool: { market, withdrawDelaySlots: 150n, cooldownSlots: 0n, slot: 1_000n, cash: shares, money: shares, pool: { totalShares: shares } }, worth: shares, cooldownUntil: 0n, request: null, ...(lock ? { lock } : {}), ...(unopened ? { unopened } : {}) });
const LOCKED = { at: "locked", end: null, amount: 200n * U, noPool: true } as const;
const note = (state: object) => ({ launch: { record: key().toBase58(), market: market.toBase58(), mint: key().toBase58(), symbol: "TROLL" }, state: { market, ...state }, unsure: false });
const show = async () => { render(<SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}><LeanMyMarkets /></SWRConfig>); await new Promise((r) => setTimeout(r, 60)); };
const card = () => screen.queryByTestId(`lean-my-unfinished-${market.toBase58()}`), none = () => screen.queryByTestId("lean-my-markets-empty");
beforeEach(() => { h.me = me; h.stakes = []; h.unread = 0; h.notes = []; h.notesFail = false; h.items = []; h.error = null; h.real = false; h.read = null; window.localStorage.clear(); });
/** this browser's own note of a launch of TROLL, whose last block is long past */
const began = (until: number | null = 10) => keepPending(browserLaunchStore(), cfg, me, { record: key().toBase58(), market: market.toBase58(), mint: key().toBase58(), symbol: "TROLL", relay: Array<number>(32).fill(7), at: 1, until });
const kept = () => pendingLaunches(browserLaunchStore(), cfg, me).map((p) => p.symbol);
afterEach(cleanup);

describe("a launch that is not open, on My markets", () => {
  it("the one this browser began: named, with its locked stake and Finish launch, once", async () => {
    began(); h.stakes = [stake(LOCKED, { endsIn: 4_500n })]; h.notes = [note({ stage: "market", buffered: true, locked: true })]; await show();
    expect(card()!.textContent).toContain("TROLL, not open yet"); expect(card()!.textContent).toContain("$200.00"); expect(card()!.querySelector('a[href="/create"]')).not.toBeNull(); expect(card()!.querySelectorAll('a[href="/create"]')).toHaveLength(1);
    expect(none()).toBeNull(); expect(screen.queryByTestId("buffer-stakes")).toBeNull(); expect(document.body.textContent).not.toMatch(/Older market/);
  });
  it("one that another browser began is listed without a token name", async () => {
    h.stakes = [stake(LOCKED, {})]; await show(); expect(card()!.textContent).toContain("Your market, not open yet"); expect(none()).toBeNull(); expect(screen.queryByTestId("buffer-stakes")).toBeNull();
  });
  it("ended before it opened, with the stake still in: it says that", async () => {
    h.stakes = [stake({ at: "free", end: null, amount: 200n * U }, {})]; await show(); expect(card()!.textContent).toContain("Your market, ended before it opened"); expect(card()!.querySelector('[data-testid="buffer-ask"]')).not.toBeNull(); expect(card()!.querySelector('a[href="/create"]')).toBeNull();
  });
  it("a stake that is not in a lock: listed from this browser's note, with Finish launch", async () => {
    h.stakes = [stake()]; h.notes = [note({ stage: "market", buffered: true })]; await show();
    expect(card()!.textContent).toContain("TROLL, not open yet"); expect(card()!.querySelectorAll('a[href="/create"]')).toHaveLength(1); expect(screen.queryByTestId("buffer-stakes")).toBeNull();
  });
  it("one with none of the creator's money in it is not listed", async () => {
    h.notes = [note({ stage: "made" }), note({ stage: "market" }), note({ stage: "market", buffered: true, taken: true })]; await show(); expect(card()).toBeNull(); expect(none()).not.toBeNull();
  });
  it("where the stakes could not be read in full, the page does not say there is no market", async () => {
    h.unread = 1; await show(); expect(none()).toBeNull(); expect(screen.getByTestId("lean-my-markets-incomplete").textContent).toMatch(/Could not load your markets/);
  });
  it("the same where this browser's notes could not be checked, and a stake that is read is listed all the same", async () => {
    h.notesFail = true; await show(); expect(none()).toBeNull(); expect(screen.getByTestId("lean-my-markets-incomplete")).toBeTruthy(); cleanup();
    h.stakes = [stake(LOCKED, {})]; await show(); expect(card()!.textContent).toContain("Your market, not open yet");
  });
  it("a read of My markets keeps this browser's note, also where one answer shows the record and not yet its market, or not the record", async () => {
    h.real = true; for (const read of [{ stage: "closed", market, buffered: true }, /* nor the stake yet */ { stage: "closed", market, buffered: false }, { stage: "none" }]) { window.localStorage.clear(); began(); h.read = read; await show(); expect(kept()).toEqual(["TROLL"]); expect(card()).toBeNull(); cleanup(); }
    // nothing is written either: a note whose last block is not known yet stays as it is
    window.localStorage.clear(); began(null); h.read = { stage: "none" }; await show(); expect(pendingLaunches(browserLaunchStore(), cfg, me).map((p) => p.until)).toEqual([null]);
  });
  it("one that was ended before it opened keeps the token's name, from this browser's note", async () => {
    h.real = true; began(); h.read = { stage: "closed", market, buffered: true }; h.stakes = [stake({ at: "free", end: null, amount: 200n * U }, {})]; await show(); expect(card()!.textContent).toContain("TROLL, ended before it opened"); expect(kept()).toEqual(["TROLL"]);
  });
  it("with no market listed and a read that fails, the way to launch one is still there", async () => {
    h.unread = 1; await show(); expect(screen.getByTestId("lean-my-markets-incomplete").querySelector('a[href="/create"]')!.textContent).toBe("Launch a market");
  });
  it("with the list of markets itself not read, the way to launch one is there too", async () => {
    h.items = undefined; h.error = "503"; await show(); expect(none()).toBeNull(); expect(screen.getByTestId("lean-my-markets-error").querySelector('a[href="/create"]')!.textContent).toBe("Launch a market");
  });
  it("where something is listed and a read failed, the list says it may be incomplete", async () => {
    h.notesFail = true; h.stakes = [stake(LOCKED, {})]; await show(); expect(screen.getByTestId("lean-my-markets-list")).toBeTruthy(); expect(screen.getByTestId("lean-my-markets-incomplete").textContent).toMatch(/may be incomplete/);
  });
  it("a card whose stake was not read says so on the card itself", async () => {
    h.notes = [note({ stage: "market", buffered: true, locked: true })]; h.unread = 1; await show(); expect(card()!.textContent).toContain("Your stake could not be read. Trying again.");
  });
  it("a stake in a market that no list names is called by this browser's note", async () => {
    began(); h.stakes = [stake({ at: "free", end: null, amount: 200n * U })]; await show(); expect(screen.getByTestId("buffer-stakes").textContent).toContain("TROLL"); expect(screen.getByTestId("buffer-stakes").textContent).not.toMatch(/Older market/);
  });
});
