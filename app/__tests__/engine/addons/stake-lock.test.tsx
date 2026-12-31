// @vitest-environment happy-dom
/** The lock of an opening stake: what the panel offers, what the manifest may say, and the sentences of a launch. The same on the real programs: stake-lock.it.test.ts */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { SWRConfig } from "swr";
import { Keypair } from "@solana/web3.js";

const h = vi.hoisted(() => ({ stakes: [] as unknown[], pressed: [] as string[], asked: 0 }));
vi.mock("@/lib/engine/addons/my-money", () => ({ readBuffers: async () => h.stakes }));
vi.mock("@/lib/engine/addons/buffer", async (o) => ({ ...(await o<object>()), ...Object.fromEntries(["planBufferAsk", "planBufferTake", "planLockedAsk", "planLockedTake"].map((k) => [k, async () => { h.pressed.push(k); return {}; }])) }));
vi.mock("@/lib/engine/indexer-url", () => ({ indexerUrl: () => "https://history.test" }));
vi.mock("@/hooks/useWalletCompat", () => ({ useWalletCompat: () => ({}) }));
vi.mock("@/lib/engine/addons/context", async (o) => ({ ...(await o<object>()), runPlan: async (_d: unknown, _l: string, plan: () => Promise<unknown>) => { await plan(); return { signature: "s" }; } }));
vi.mock("@/lib/engine/addons/seat/plans", () => ({ planStakeEnd: async () => { h.pressed.push("planStakeEnd"); return {}; } }));
import { BufferPanel } from "@/components/lean/addons/BufferPanel";
import { addonDeploymentFromManifest } from "@/lib/engine/addons/deployment";
import { addonErrorName } from "@/lib/engine/addons/errors";
import { launchSol } from "@/lib/engine/addons/token-launch/cost";
import * as flow from "@/lib/engine/addons/token-launch/flow";
import { openBlockLine } from "@/lib/engine/addons/views/user-price";
import { addonRoles } from "@/lib/engine/pin";

const key = () => Keypair.generate().publicKey, wallet = key(), market = key(), U = 1_000_000n;
const ctx = { conn: {}, dep: {}, lean: { deployment: { programs: { percolator: key(), insuranceModule: key() }, dex: key() } } } as never;
const stake = (dollars: bigint, lock?: { open: boolean; end?: "end" | "settle" }, asked?: bigint) => { const shares = dollars * U; return { address: key(), receipt: { shares }, pool: { market, withdrawDelaySlots: 150n, cooldownSlots: 0n, slot: 1_000n, cash: dollars * U, money: dollars * U, pool: { totalShares: shares } }, worth: shares, cooldownUntil: 0n, request: asked ? { shares: asked, most: asked, unlockSlot: 1n } : null, ...(lock ? { lock } : {}) }; };
const show = (own?: boolean) => render(<SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}><BufferPanel ctx={ctx} wallet={wallet} market={market} own={own} /></SWRConfig>);
beforeEach(() => { h.stakes = []; h.pressed = []; h.asked = 0; vi.stubGlobal("fetch", async () => { h.asked++; return new Response("", { status: 500 }); }); });
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });
const settled = () => new Promise((r) => setTimeout(r, 40));

describe("a stake in a lock, in the panel", () => {
  it("says what is locked, offers nothing, and asks no history: also where the page does not know whose market it is", async () => {
    for (const own of [true, false, undefined]) { h.stakes = [stake(200n, { open: false })]; show(own); expect((await screen.findByTestId("buffer-locked")).textContent).toBe("$200.00 locked"); await settled(); expect(screen.queryByTestId("buffer-ask")).toBeNull(); expect(screen.queryByTestId("buffer-take")).toBeNull(); expect(h.asked).toBe(0); cleanup(); }
  });
  it("what was added later is a line of its own and can leave, all of it", async () => {
    h.stakes = [stake(200n, { open: false }), stake(100n)]; show(true); const b = await screen.findByTestId("buffer-ask"); expect(b.textContent).toBe("Withdraw"); expect(screen.getAllByTestId("buffer-row")).toHaveLength(2); expect(screen.getAllByTestId("buffer-locked")).toHaveLength(1);
    fireEvent.click(b); await waitFor(() => expect(h.pressed).toEqual(["planBufferAsk"]));
  });
  it("once the market is resolved it is asked for and taken through the lock, which knows no way back", async () => {
    h.stakes = [stake(200n, { open: true })]; show(false); fireEvent.click(await screen.findByTestId("buffer-ask")); await waitFor(() => expect(h.pressed).toEqual(["planLockedAsk"])); expect(screen.queryByTestId("buffer-locked")).toBeNull(); cleanup();
    h.stakes = [stake(200n, { open: true }, 200n * U)]; show(false); fireEvent.click(await screen.findByTestId("buffer-take")); await waitFor(() => expect(h.pressed).toEqual(["planLockedAsk", "planLockedTake"])); expect(screen.queryByTestId("buffer-keep")).toBeNull();
  });
  it("where the market got no price for a day its creator can end it, and settle one that winds down empty: the stake stays locked until then", async () => {
    for (const [end, text] of [["end", "End the market"], ["settle", "Settle the market"]] as const) { h.pressed = []; h.stakes = [stake(200n, { open: false, end })]; show(true); const b = await screen.findByTestId("buffer-end"); expect(b.textContent).toBe(text); expect(screen.getByTestId("buffer-locked").textContent).toBe("$200.00 locked"); expect(screen.queryByTestId("buffer-ask")).toBeNull(); fireEvent.click(b); await waitFor(() => expect(h.pressed).toEqual(["planStakeEnd"])); cleanup(); }
  });
  it("used up by losses: no button, and no promise of rent that the lock does not give back", async () => {
    h.stakes = [{ ...stake(200n, { open: false }), worth: 0n }]; show(true); expect((await screen.findByTestId("buffer-row")).textContent).not.toMatch(/SOL/); expect(screen.queryByTestId("buffer-close")).toBeNull(); cleanup();
    h.stakes = [{ ...stake(200n), worth: 0n }]; show(false); expect(await screen.findByTestId("buffer-close")).toBeTruthy();
  });
});

describe("the lock in the manifest", () => {
  const program = key(), id = program.toBase58(), stack = (o: object) => addonDeploymentFromManifest({ schema: "percolator-lean-stack/1", ...o }).openingStake;
  it("is read from both kinds of manifest; the slot is optional, and one that is no slot is refused", () => {
    expect(stack({ programs: {} })).toBeUndefined(); expect(stack({ programs: {}, openingStakeFromSlot: 5 })).toBeUndefined(); expect(stack({ programs: { opening_stake: { id } } })).toEqual({ program }); expect(stack({ programs: { opening_stake: { id } }, openingStakeFromSlot: 5 })).toEqual({ program, fromSlot: 5n });
    expect(addonDeploymentFromManifest({ openingStake: { program: id, fromSlot: "7" } }).openingStake).toEqual({ program, fromSlot: 7n }); expect(addonDeploymentFromManifest({}).openingStake).toBeUndefined();
    for (const bad of [-1, 1.5, "x", "", {}, true]) expect(() => stack({ programs: { opening_stake: { id } }, openingStakeFromSlot: bad })).toThrow(/slot number/);
  });
  it("is one of the programs that a build pins, and its refusals have names", () => {
    expect(addonRoles({ openingStake: { program } })).toEqual({ "openingStake.program": id });
    const dep = { openingStake: { program } }; expect(addonErrorName(1400, id, dep)).toBe("openingStake.locked (1400)"); expect(addonErrorName(9, id, dep)).toBeNull();
  });
  it("costs its account, and one more transaction where a launch goes on", () => {
    const more = (from: "none" | "made" | "market") => launchSol(6960, from, true).needs - launchSol(6960, from).needs; expect(more("none")).toBe((224 + 128) * 6960); expect(more("made")).toBeGreaterThan(more("none")); expect(more("market")).toBe(0);
  });
});

describe("the sentences for a stake in a lock", () => {
  it("none of them sends its creator to the portfolio for it now", () => {
    const all = Object.entries(flow).filter((x): x is [string, string] => typeof x[1] === "string" && /withdraw .*in your portfolio/i.test(x[1])); expect(all.map(([k]) => k).sort()).toEqual(["ELSEWHERE_BUFFERED", "ENDED_BUFFERED", "OLD_TERMS_BUFFERED", "OPEN_ELSEWHERE", "OPEN_UNTOLD", "OTHER_FIRST", "REFUSED_BUFFERED", "ROSE_BUFFERED"]);
    for (const [, text] of all) expect(flow.inLock(text)).toMatch(/is locked in it|once that market has ended and is settled/);
    expect(flow.inLock(flow.OPEN_ELSEWHERE)).toBe("You have an unopened market on this token, with your money in it, from another browser. Finish it there: your stake is locked in it. For a second one, press Launch again.");
    expect(flow.inLock(flow.ENDED_BUFFERED)).toBe("This market ended before it opened. Withdraw your insurance stake in your portfolio once that market has ended and is settled. You can launch a new one.");
    expect(flow.FINISH_AGAIN()).toContain(flow.byFinish(flow.inLock(flow.OPEN_ELSEWHERE)));
  });
  it("a market without one says why nothing can be opened in it", () => { expect(openBlockLine({ unlisted: true, unlocked: true })).toMatch(/opening stake is not locked/); expect(openBlockLine({ unlisted: true })).not.toMatch(/opening stake/); });
});
