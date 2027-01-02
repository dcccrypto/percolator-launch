// @vitest-environment happy-dom
/** The lock of an opening stake: what the panel offers, what the manifest may say, and the sentences of a launch. The same on the real programs: stake-lock.it.test.ts */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { SWRConfig } from "swr";
import { keepTimers } from "../helpers/late-timers";
import { Keypair } from "@solana/web3.js";

const h = vi.hoisted(() => ({ stakes: [] as unknown[], pressed: [] as string[], asked: 0, held: null as unknown, hold: "runs" as unknown, priced: false as boolean | "unread", slow: false, reads: 0, hang: false }));
vi.mock("@/lib/engine/addons/my-money", () => ({ readBuffers: async () => { h.reads++; if (h.hang) return new Promise(() => {}); return h.stakes; } }));
vi.mock("@/lib/engine/addons/launcher/lock", async (o) => ({ ...(await o<object>()), publicHeld: async () => h.held }));
vi.mock("@/lib/engine/addons/views/opening-stake", async (o) => ({ ...(await o<object>()), readHold: async () => h.hold, readStand: async () => ({ hold: h.hold, later: false }) }));
vi.mock("@/lib/engine/addons/buffer", async (o) => ({ ...(await o<object>()), readBuffer: async () => ({ money: 200_000_000n, closed: false, withdrawDelaySlots: 150n, cooldownSlots: 0n }), ...Object.fromEntries(["planBufferAsk", "planBufferTake", "planLockedAsk", "planLockedTake"].map((k) => [k, async () => { h.pressed.push(k); return {}; }])) }));
vi.mock("@/lib/engine/indexer-url", () => ({ indexerUrl: () => "https://history.test" }));
vi.mock("@/hooks/useWalletCompat", () => ({ useWalletCompat: () => ({}) }));
vi.mock("@/lib/engine/addons/context", async (o) => ({ ...(await o<object>()), runPlan: async (_d: unknown, _l: string, plan: () => Promise<unknown>) => { await plan(); return { signature: "s" }; } }));
vi.mock("@/lib/engine/addons/seat/plans", () => ({ stakeEndStillPriced: async () => (h.slow ? new Promise<boolean | "unread">(() => {}) : h.priced), planStakeEnd: async () => { h.pressed.push("planStakeEnd"); return {}; } }));
import { BufferBlock, BufferPanel } from "@/components/lean/addons/BufferPanel";
import { useStakeOffered } from "@/components/lean/addons/useStakeRule";
import type { HeldStake } from "@/lib/engine/addons/buffer";
import { __slotSecondsForTest, slotsToText } from "@/lib/engine/slot-time";
import { bufferWait, type StakeView } from "@/lib/engine/addons/buffer";
import { addonDeploymentFromManifest } from "@/lib/engine/addons/deployment";
import { addonErrorName } from "@/lib/engine/addons/errors";
import { launchSol } from "@/lib/engine/addons/token-launch/cost";
import * as flow from "@/lib/engine/addons/token-launch/flow";
import { keepPending } from "@/lib/engine/addons/token-launch/state";
import { browserLaunchStore, launchStoreHere } from "@/lib/engine/addons/launcher/store";
import { openBlockLine } from "@/lib/engine/addons/views/user-price";
import { addonRoles } from "@/lib/engine/pin";

const was = window.localStorage;
const key = () => Keypair.generate().publicKey, wallet = key(), market = key(), U = 1_000_000n;
const ctx = { conn: {}, dep: {}, lean: { deployment: { programs: { percolator: key(), insuranceModule: key() }, dex: key() } } } as never;
const LOCKED = { at: "locked", end: null, amount: 200n * U } as const, FREE = { at: "free", end: null, amount: 200n * U } as const;
const stake = (dollars: bigint, lock?: HeldStake["lock"], asked?: bigint) => { const shares = dollars * U; return { address: key(), receipt: { shares }, pool: { market, withdrawDelaySlots: 150n, cooldownSlots: 0n, slot: 1_000n, cash: dollars * U, money: dollars * U, pool: { totalShares: shares } }, worth: shares, cooldownUntil: 0n, request: asked ? { shares: asked, most: asked, unlockSlot: 1n } : null, ...(lock ? { lock } : {}) }; };
/** a deployment with markets of anybody's: there the site's own rule applies */
const ours = { ...(ctx as object), dep: { risk: { program: key() } } } as never;
const show = (c: never = ctx, block = false) => render(<SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>{block ? <BufferBlock ctx={c} wallet={wallet} market={market} balance={500n * U} /> : <BufferPanel ctx={c} wallet={wallet} market={market} />}</SWRConfig>);
/** the browser that began the launch of `market`: it has the note; `ctx` has no launcher, so none is looked for there */
const here = { ...(ctx as object), dep: { launcher: { cfg: key(), older: [key()] } } } as never;
const books = () => (here as unknown as { dep: { launcher: { cfg: ReturnType<typeof key>; older: ReturnType<typeof key>[] } } }).dep.launcher;
const began = (cfg = books().cfg) => keepPending(browserLaunchStore(), cfg, wallet, { record: key().toBase58(), market: market.toBase58(), mint: key().toBase58(), symbol: "TROLL", relay: Array<number>(32).fill(7), at: 1, until: null });
let putAway = () => {};
beforeEach(() => { putAway = keepTimers(); window.localStorage.clear(); h.stakes = []; h.pressed = []; h.asked = 0; h.held = null; h.hold = "runs"; h.priced = false; h.slow = false; h.reads = 0; h.hang = false; __slotSecondsForTest(); vi.stubGlobal("fetch", async () => { h.asked++; return new Response("", { status: 500 }); }); });
afterEach(() => { putAway(); cleanup(); vi.unstubAllGlobals(); });
const settled = () => new Promise((r) => setTimeout(r, 40)), said = async () => (await screen.findByTestId("buffer-locked")).textContent;

describe("a stake in a lock, in the panel", () => {
  it("says who holds it and until when, offers no withdrawal, and asks no history", async () => {
    for (const c of [ctx, ours]) { h.stakes = [stake(200n, LOCKED)]; show(c); expect(await said()).toBe("Held by the program until the market has ended and is settled, or until 7 days after a public notice and nobody has a position."); expect(screen.getByTestId("buffer-worth").textContent).toContain("$200.00"); await settled(); for (const b of ["ask", "take", "keep", "deposit"]) expect(screen.queryByTestId(`buffer-${b}`)).toBeNull(); expect(h.asked).toBe(0); expect(document.body.textContent).not.toMatch(/rule of this site/i); cleanup(); }
  });
  it("in a market that never opened no notice is spoken of: there is no pool to give it for", async () => { h.stakes = [stake(200n, { ...LOCKED, noPool: true })]; show(); expect(await said()).toBe("Held by the program until the market has ended and is settled."); });
  it("... and the way out that does not wait for the market's end is named: finish the launch", async () => {
    began(); h.stakes = [stake(200n, { ...LOCKED, noPool: true })]; show(here); const way = await screen.findByTestId("buffer-finish");
    expect(way.textContent).toContain("Finish the launch in the browser that began it: once the market is open you can give a notice that frees this stake 7 days later, when nobody has a position."); expect(way.querySelector("a")!.getAttribute("href")).toBe("/create"); cleanup();
    for (const lock of [LOCKED, { ...LOCKED, noPool: true, ends: "end" }, { ...FREE }] as const) { h.stakes = [stake(200n, lock)]; show(); await screen.findByTestId("buffer-row"); expect(screen.queryByTestId("buffer-finish")).toBeNull(); cleanup(); }
  });
  it("what an ask leaves behind is said before the press, and what came in since while it waits", async () => {
    h.stakes = [stake(200n, FREE)]; show(); expect((await screen.findByTestId("buffer-lock-ask")).textContent).toBe("Withdraw asks for all of it at once, and that cannot be taken back. What comes in after you ask stays behind, unless the market is settled by then."); expect(screen.queryByTestId("buffer-gain")).toBeNull(); cleanup();
    const asked = stake(200n, FREE, 200n * U); h.stakes = [{ ...asked, worth: 205n * U, pool: { ...asked.pool, money: 205n * U, cash: 205n * U } }]; show();
    expect((await screen.findByTestId("buffer-gain")).textContent).toBe("$5.00 came in after you asked and is not paid with it."); expect(screen.queryByTestId("buffer-lock-ask")).toBeNull(); expect(screen.queryByTestId("buffer-keep")).toBeNull();
  });
  it("with a notice it says its date, and after the date that somebody still has a position", async () => {
    h.stakes = [stake(200n, { ...LOCKED, end: 1_800_000_000n })]; show(); expect(await said()).toMatch(/^Held by the program until 15 January 2027.* and nobody has a position\.$/); cleanup();
    h.stakes = [stake(200n, { ...LOCKED, at: "positions", end: 1_700_000_000n })]; show(); expect(await said()).toBe("Held by the program until nobody has a position in this market."); expect(screen.queryByTestId("buffer-ask")).toBeNull();
  });
  it("what was added later is a line of its own, and all of it can be asked for: the program holds what the market was started with", async () => {
    h.stakes = [stake(200n, LOCKED), stake(100n)]; show(ours); expect((await screen.findByTestId("buffer-ask")).textContent).toBe("Withdraw"); expect(screen.getAllByTestId("buffer-row")).toHaveLength(2); expect(screen.getAllByTestId("buffer-locked")).toHaveLength(1); expect(screen.queryByTestId("buffer-stays")).toBeNull(); expect(h.asked).toBe(0);
    fireEvent.click(screen.getByTestId("buffer-ask")); fireEvent.click(await screen.findByTestId("buffer-out-max")); fireEvent.click(screen.getByTestId("buffer-out-submit")); await waitFor(() => expect(h.pressed).toEqual(["planBufferAsk"]));
  });
  it("a lock with less in it than a launch here takes frees nothing beside it: the site's own rule stays", async () => {
    h.stakes = [stake(1n, { ...LOCKED, amount: 50n * U - 1n }), stake(100n)]; show(ours); await screen.findByTestId("buffer-locked"); await settled(); expect(screen.queryByTestId("buffer-ask")).toBeNull(); expect(h.asked).toBeGreaterThan(0);
  });
  it("once it is free it is asked for and taken through the lock, which knows no way back", async () => {
    h.stakes = [stake(200n, FREE)]; show(ours); fireEvent.click(await screen.findByTestId("buffer-ask")); await waitFor(() => expect(h.pressed).toEqual(["planLockedAsk"])); expect(screen.queryByTestId("buffer-locked")).toBeNull(); cleanup();
    h.stakes = [stake(200n, FREE, 200n * U)]; show(ours); fireEvent.click(await screen.findByTestId("buffer-take")); await waitFor(() => expect(h.pressed).toEqual(["planLockedAsk", "planLockedTake"])); expect(screen.queryByTestId("buffer-keep")).toBeNull();
  });
  it("the question about the end belongs to the wallet that asked it, and two presses on Yes are one", async () => {
    h.stakes = [stake(200n, { ...LOCKED, ends: "end" })]; const of = (w: typeof wallet) => <SWRConfig value={{ provider: () => cache, dedupingInterval: 0 }}><BufferPanel ctx={ctx} wallet={w} market={market} /></SWRConfig>, cache = new Map(), v = render(of(wallet));
    fireEvent.click(await screen.findByTestId("buffer-end")); expect(screen.getByTestId("buffer-end-ask")).toBeTruthy();
    v.rerender(of(key())); await screen.findByTestId("buffer-end"); expect(screen.queryByTestId("buffer-end-ask")).toBeNull();
    fireEvent.click(screen.getByTestId("buffer-end")); const yes = screen.getByTestId("buffer-end-yes"); fireEvent.click(yes); fireEvent.click(yes); await settled(); expect(h.pressed).toEqual(["planStakeEnd"]);
  });
  it("a market that can no longer get a price is offered for ending within a minute", async () => {
    h.stakes = [stake(200n, { ...LOCKED, ends: "end" })]; h.priced = true; vi.useFakeTimers();
    try {
      show(); await vi.advanceTimersByTimeAsync(100); expect(screen.queryByTestId("buffer-end")).toBeNull();
      h.priced = false; await vi.advanceTimersByTimeAsync(60_000); expect(screen.getByTestId("buffer-end").textContent).toBe("End the market");
    } finally { vi.useRealTimers(); }
  });
  it("the stake is read again 1.5 s after a press also where asking about the price takes long", async () => {
    h.stakes = [stake(200n, { ...LOCKED, ends: "end" })]; vi.useFakeTimers();
    try {
      show(); await vi.advanceTimersByTimeAsync(100); const before = h.reads; h.slow = true;
      fireEvent.click(screen.getByTestId("buffer-end")); fireEvent.click(screen.getByTestId("buffer-end-yes")); await vi.advanceTimersByTimeAsync(1_600);
      expect(h.pressed).toEqual(["planStakeEnd"]); expect(h.reads).toBe(before + 2); // at once, and 1.5 s later
    } finally { vi.useRealTimers(); }
  });
  it("where the market got no price for a day its creator can end it, and settle one that winds down empty: the stake stays in until then", async () => {
    for (const [ends, text] of [["end", "End the market"], ["settle", "Settle the market"]] as const) { h.pressed = []; h.stakes = [stake(200n, { ...LOCKED, ends })]; show(); const b = await screen.findByTestId("buffer-end"); expect(b.textContent).toBe(text); expect(screen.getByTestId("buffer-locked")).toBeTruthy(); expect(screen.queryByTestId("buffer-ask")).toBeNull(); if (ends === "end") {
        // the first press asks no wallet: it opens the box; Cancel closes it; Yes is the one that asks
        fireEvent.click(b); expect(h.pressed).toEqual([]); expect(screen.getByTestId("buffer-end-ask").textContent).toContain("This ends the market for everybody and cannot be taken back."); expect(screen.getByTestId("buffer-end-yes").textContent).toBe("Yes, end the market");
        fireEvent.click(screen.getByTestId("buffer-end-no")); expect(screen.queryByTestId("buffer-end-ask")).toBeNull(); await settled(); expect(h.pressed).toEqual([]);
        fireEvent.click(b); fireEvent.click(screen.getByTestId("buffer-end-yes")); await waitFor(() => expect(h.pressed).toEqual(["planStakeEnd"])); await settled(); expect(h.pressed).toEqual(["planStakeEnd"]); expect(screen.queryByTestId("buffer-end-ask")).toBeNull();
      } else { fireEvent.click(b); await waitFor(() => expect(h.pressed).toEqual(["planStakeEnd"])); }
      cleanup(); }
  });
  it("used up by losses: no button, and no promise of rent that the lock does not give back", async () => {
    h.stakes = [{ ...stake(200n, LOCKED), worth: 0n }]; show(); expect((await screen.findByTestId("buffer-row")).textContent).not.toMatch(/SOL/); expect(screen.queryByTestId("buffer-close")).toBeNull(); cleanup();
    h.stakes = [{ ...stake(200n), worth: 0n }]; show(); expect(await screen.findByTestId("buffer-close")).toBeTruthy();
  });
  it("a locked stake that could not be read in full is not said to be used up, and gets no SOL back", async () => {
    h.stakes = [{ ...stake(200n, LOCKED), worth: 0n, unsure: true }]; show(); const row = await screen.findByTestId("buffer-row");
    expect(row.getAttribute("data-state")).toBe("empty"); expect(row.textContent).toContain("—"); expect(row.textContent).toContain("What this stake is worth could not be read. Trying again."); expect(row.textContent).not.toContain("used up"); expect(row.textContent).not.toContain("$0.00"); expect(row.textContent).not.toContain("Get the SOL back"); expect(screen.queryByTestId("buffer-unsure")).toBeNull(); cleanup();
  });
  it("a free locked stake worth something that could not be read in full says so, and its withdrawal stays", async () => {
    h.stakes = [{ ...stake(200n, FREE), unsure: true }]; show(ours); expect((await screen.findByTestId("buffer-unsure")).textContent).toBe("This could not be read in full just now. Trying again."); expect(screen.getByTestId("buffer-worth").textContent).toContain("$200.00"); expect(screen.getByTestId("buffer-ask").textContent).toBe("Withdraw"); cleanup();
    h.stakes = [stake(200n, FREE)]; show(ours); await screen.findByTestId("buffer-ask"); expect(screen.queryByTestId("buffer-unsure")).toBeNull(); cleanup();
  });
  it("Cancel of the question about the end gives the focus back to End the market", async () => {
    h.stakes = [stake(200n, { ...LOCKED, ends: "end" })]; show(); const b = await screen.findByTestId("buffer-end"); b.focus(); fireEvent.click(b);
    const no = screen.getByTestId("buffer-end-no"); no.focus(); fireEvent.click(no); expect(screen.queryByTestId("buffer-end-ask")).toBeNull(); expect(document.activeElement).toBe(b); expect(h.pressed).toEqual([]); cleanup();
  });
  it("where a price can still come, the end is not offered: the press would be refused", async () => {
    h.priced = true; h.stakes = [stake(200n, { ...LOCKED, ends: "end" })]; show();
    await waitFor(() => expect(screen.getByTestId("buffer-ends").textContent).toBe("This market got no price for a day, but one can still come, so it cannot be ended now."));
    expect(screen.queryByTestId("buffer-end")).toBeNull();
  });
  it("the header names a ready withdrawal of a free stake, not one beside it whose request still waits", async () => {
    const free = stake(200n, FREE, 200n * U), waits = { ...stake(200n, FREE, 200n * U), request: { shares: 200n * U, most: 200n * U, unlockSlot: 9_000n } }; let got: ReadonlySet<string> = new Set(); const Probe = () => { got = useStakeOffered(ours, wallet, [waits, free] as never); return null; };
    render(<SWRConfig value={{ provider: () => new Map() }}><Probe /></SWRConfig>); await waitFor(() => expect([...got]).toEqual([free.address.toBase58()]));
  });
  it("the header names a ready withdrawal of a free stake, and none of one that is held", async () => {
    const free = stake(200n, FREE, 200n * U), held = stake(200n, LOCKED, 200n * U); let got: ReadonlySet<string> = new Set(); const Probe = () => { got = useStakeOffered(ours, wallet, [free, held] as never); return null; };
    render(<SWRConfig value={{ provider: () => new Map() }}><Probe /></SWRConfig>); await waitFor(() => expect([...got]).toEqual([free.address.toBase58()]));
  });
  it("... nor one that reads nothing: used up, or its market could not be read", async () => {
    const free = stake(200n, FREE, 200n * U), empty = [{ ...stake(200n, FREE, 200n * U), worth: 0n }, { ...stake(200n, FREE, 200n * U), worth: 0n, unsure: true }];
    for (const ctx of [ours, {}]) { let got: ReadonlySet<string> = new Set(); const Probe = () => { got = useStakeOffered(ctx as never, wallet, [...empty, free] as never); return null; };
      render(<SWRConfig value={{ provider: () => new Map() }}><Probe /></SWRConfig>); await waitFor(() => expect([...got]).toEqual([free.address.toBase58()])); cleanup(); }
  });
});

describe("a stake in a market that was never opened", () => {
  const never = (lock: object = {}, unopened: object = {}) => ({ ...stake(200n, { ...LOCKED, noPool: true, ...lock }), unopened });
  it("before its creator may end the market: says in how long that is, and that finishing is the other way", async () => {
    began(); h.stakes = [never({}, { endsIn: 4_500n })]; show(here); const way = await screen.findByTestId("buffer-finish");
    expect(way.textContent).toContain(`Or do not finish it: if it gets no price, you can end it here in about ${slotsToText(4_500n)}, and then withdraw your stake.`); expect(way.querySelector("a")!.getAttribute("href")).toBe("/create"); expect(screen.queryByTestId("buffer-end")).toBeNull();
  });
  it("with somebody in it no time is named", async () => { h.stakes = [never()]; show(); expect((await screen.findByTestId("buffer-finish")).textContent).not.toMatch(/you can end it here/); });
  it("once it is due: the end is offered, with what it does, beside Finish launch, and no day is spoken of", async () => {
    began(); h.stakes = [never({ ends: "end" })]; show(here); const b = await screen.findByTestId("buffer-end"), said = screen.getByTestId("buffer-ends");
    expect(said.textContent).toBe(`This market was never opened and has had no price for a while. You can end it here. Your stake, $200.00, then comes back in two presses: Withdraw, and about ${bufferWait(stake(200n) as unknown as StakeView)} later Withdraw once more. An ended market cannot be finished.`); expect(screen.getByTestId("buffer-finish").querySelector("a")!.getAttribute("href")).toBe("/create"); expect(document.body.textContent).not.toMatch(/for a day/);
    fireEvent.click(b); fireEvent.click(screen.getByTestId("buffer-end-yes")); await settled(); expect(h.pressed).toEqual(["planStakeEnd"]);
  });
  it("where the press would be refused, the end is not offered and no day is spoken of", async () => {
    h.priced = true; h.stakes = [never({ ends: "end" })]; show(); await waitFor(() => expect(screen.getByTestId("buffer-ends").textContent).toBe("This market cannot be ended now: a price can still come.")); expect(screen.queryByTestId("buffer-end")).toBeNull();
  });
  it("an account somebody else left where the settings would be changes nothing that is said: no notice is spoken of, and the time is named", async () => {
    h.stakes = [{ ...stake(200n, LOCKED), unopened: { endsIn: 4_500n } }]; show(); expect((await screen.findByTestId("buffer-finish")).textContent).toContain("you can end it here in about"); expect(document.body.textContent).not.toMatch(/You give that notice/);
  });
  it("in a browser that did not begin a launch whose market has no price, no button leads to a page with nothing to finish: it says where", async () => {
    for (const lock of [{}, { ends: "end" }]) {
      h.stakes = [never(lock)]; show(here); const way = await screen.findByTestId("buffer-finish"); expect(way.querySelector("a")).toBeNull(); expect(way.textContent).toMatch(/the browser that began/); cleanup();
    }
  });
  it("a note from before a new launcher config counts like any other", async () => {
    began(books().older[0]); h.stakes = [never({ ends: "end" })]; show(here); expect((await screen.findByTestId("buffer-finish")).querySelector("a")!.getAttribute("href")).toBe("/create");
  });
  it("with a price the create page has its card in every browser, and the button is there", async () => {
    for (const lock of [{}, { ends: "end" }]) { h.stakes = [never(lock, { priced: true })]; show(here); expect((await screen.findByTestId("buffer-finish")).querySelector("a")!.getAttribute("href")).toBe("/create"); cleanup(); }
  });
  it("with a price, and no note here, the sentence does not send them to another browser", async () => {
    h.stakes = [never({}, { priced: true })]; show(here); const way = await screen.findByTestId("buffer-finish"); expect(way.textContent).toMatch(/Finish the launch: once the market is open/); expect(way.textContent).not.toMatch(/the browser that began/); cleanup();
    h.stakes = [never()]; show(here); expect((await screen.findByTestId("buffer-finish")).textContent).toContain("Finish the launch in the browser that began it: once the market is open");
  });
  it("the question about the end says that it is for good, without speaking of others", async () => {
    h.stakes = [never({ ends: "end" })]; show(); fireEvent.click(await screen.findByTestId("buffer-end")); expect(screen.getByTestId("buffer-end-ask").textContent).toContain("This ends the market and cannot be taken back."); expect(screen.getByTestId("buffer-end-ask").textContent).not.toMatch(/everybody/);
  });
  it("ended: the ask and the wait speak of no losses and of nothing that stays behind, and the wait has a clock time and the second press", async () => {
    h.stakes = [{ ...stake(200n, FREE), unopened: {} }]; show(); expect((await screen.findByTestId("buffer-lock-ask")).textContent).toBe("Withdraw asks for all of it at once, and that cannot be taken back."); cleanup();
    vi.useFakeTimers({ toFake: ["Date"] }); vi.setSystemTime(new Date("2027-01-02T19:38:00Z")); __slotSecondsForTest(0.4);
    try {
      const asked = stake(200n, FREE, 200n * U); h.stakes = [{ ...asked, request: { ...asked.request!, unlockSlot: 3_700n }, unopened: {} }]; show();
      const at = new Date(Date.now() + 2_700 * 400).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
      const row = (await screen.findByTestId("buffer-row")).textContent; expect(row).toContain(`You can withdraw in about ${slotsToText(2_700n)}, at about ${at}. Then press Withdraw once more.`); expect(row).not.toMatch(/pays losses/);
    } finally { vi.useRealTimers(); }
  });
  it("after the press that ended it, the end is not offered again while the old row is still read", async () => {
    h.stakes = [never({ ends: "end" })]; show(); fireEvent.click(await screen.findByTestId("buffer-end")); fireEvent.click(screen.getByTestId("buffer-end-yes")); await waitFor(() => expect(h.pressed).toEqual(["planStakeEnd"])); await settled();
    for (const id of ["buffer-end", "buffer-ends", "buffer-end-ask", "buffer-finish", "buffer-locked"]) expect(screen.queryByTestId(id)).toBeNull(); expect(screen.getByTestId("buffer-row").textContent).toContain("Reading your stake again");
  });
  it("where the network still shows the market as before, 10 s after a press that was reported done, it says so and offers the end again", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      began(); h.stakes = [never({ ends: "end" })]; show(here); fireEvent.click(await screen.findByTestId("buffer-end")); fireEvent.click(screen.getByTestId("buffer-end-yes")); await waitFor(() => expect(h.pressed).toEqual(["planStakeEnd"])); await act(async () => { await vi.advanceTimersByTimeAsync(5_000); });
      expect(screen.queryByTestId("buffer-end")).toBeNull(); expect(screen.getByTestId("buffer-said").textContent).toBe("The market has ended."); await act(async () => { await vi.advanceTimersByTimeAsync(6_000); });
      expect(screen.queryByTestId("buffer-said")).toBeNull(); // the answer of the press is not read out beside a market that still stands
      expect(screen.getByTestId("buffer-end-undone").textContent).toBe("Your last press was sent, but the network still shows the market as it was. You can press again."); expect(screen.getByTestId("buffer-finish")).toBeTruthy();
      fireEvent.click(screen.getByTestId("buffer-end")); fireEvent.click(screen.getByTestId("buffer-end-yes")); await waitFor(() => expect(h.pressed).toHaveLength(2)); await act(async () => { await vi.advanceTimersByTimeAsync(100); }); expect(screen.queryByTestId("buffer-end-undone")).toBeNull();
    } finally { vi.useRealTimers(); }
  });
  it("in a browser that refuses storage, the page that began the launch still has its Finish launch", async () => {
    const no = () => { throw new Error("denied"); }; vi.stubGlobal("localStorage", { getItem: no, setItem: no, removeItem: no, clear: () => {} }); Object.defineProperty(window, "localStorage", { configurable: true, value: globalThis.localStorage });
    const cfg = key(), there = { ...(ctx as object), dep: { launcher: { cfg } } } as never; keepPending(launchStoreHere(), cfg, wallet, { record: key().toBase58(), market: market.toBase58(), mint: key().toBase58(), symbol: "TROLL", relay: Array<number>(32).fill(7), at: 1, until: null });
    try { h.stakes = [never()]; show(there); expect((await screen.findByTestId("buffer-finish")).querySelector("a")?.getAttribute("href")).toBe("/create"); } finally { Object.defineProperty(window, "localStorage", { configurable: true, value: was }); }
  });
  it("a wait that ends on another day names the day", async () => {
    vi.useFakeTimers({ toFake: ["Date"] }); vi.setSystemTime(new Date(2027, 0, 2, 22, 28)); __slotSecondsForTest(0.4);
    try {
      const asked = stake(200n, FREE, 200n * U); for (const [slots, day] of [[648_000n, new Date(2027, 0, 5)], [18_000n, new Date(2027, 0, 3)]] as const) {
        h.stakes = [{ ...asked, request: { ...asked.request!, unlockSlot: 1_000n + slots }, unopened: {} }]; show(); const time = new Date(Date.now() + Number(slots) * 400).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
        expect((await screen.findByTestId("buffer-row")).textContent).toContain(`You can withdraw in about ${slotsToText(slots)}, on ${day.toLocaleDateString([], { weekday: "long", day: "numeric", month: "long" })} at about ${time}. Then press Withdraw once more.`); cleanup();
      }
    } finally { vi.useRealTimers(); }
  });
  it("where it could not be checked whether the market was opened, that is the reason given, not a price", async () => {
    h.priced = "unread"; h.stakes = [never({ ends: "end" })]; show(); await waitFor(() => expect(screen.getByTestId("buffer-ends").textContent).toBe("This market cannot be ended just now: whether it was ever opened could not be checked. This page asks again.")); expect(screen.queryByTestId("buffer-end")).toBeNull(); cleanup();
    h.stakes = [never({}, { unchecked: true })]; show(); expect((await screen.findByTestId("buffer-finish")).textContent).toContain("Whether this market was ever opened could not be checked just now. If it was not, finish the launch in the browser that began it"); expect(document.body.textContent).not.toMatch(/was never opened/);
  });
  it("who holds the stake, and what ends that: the creator's own press, where it is there", async () => {
    for (const [lock, line] of [[{ ends: "end" }, "until you end the market, below."], [{}, "until the market has ended."], [{ ends: "settle" }, "until the market has ended and is settled."]] as const) { h.stakes = [never(lock)]; show(); await waitFor(async () => expect(await said()).toBe(`Held by the program ${line}`)); cleanup(); }
  });
});

describe("the insurance fund of a market, for everybody", () => {
  const there = { ...(ours as object), dep: { ...(ours as { dep: object }).dep, openingStake: { program: key() } } } as never;
  it("says what of it the program holds, and until when", async () => {
    h.held = { at: "locked", end: null, amount: 199n * U }; show(there, true); expect((await screen.findByTestId("buffer-held")).textContent).toBe("$199.00 of it is the creator's opening stake. The program holds it until the market has ended and is settled, or until 7 days after a public notice and nobody has a position."); cleanup();
    h.held = null; show(there, true); await screen.findByTestId("buffer-total"); await settled(); expect(screen.queryByTestId("buffer-held")).toBeNull();
  });
  it("without the program nothing is asked and nothing is said", async () => { h.held = { at: "locked", end: null, amount: 199n * U }; show(ours, true); await screen.findByTestId("buffer-total"); await settled(); expect(screen.queryByTestId("buffer-held")).toBeNull(); });
  it("the creator reads it once, in the line of the stake, and can add a stake of its own beside it", async () => {
    h.held = { at: "locked", end: null, amount: 199n * U }; h.stakes = [stake(200n, LOCKED)]; show(there, true); await screen.findByTestId("buffer-locked"); expect(screen.queryByTestId("buffer-held")).toBeNull(); expect((await screen.findByTestId("buffer-add-submit")).textContent).toBe("Stake"); expect(document.body.textContent).toContain("You can ask to withdraw at any time"); expect(document.body.textContent).not.toMatch(/rule of this site/i);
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
    const dep = { openingStake: { program } }; expect(addonErrorName(1400, id, dep)).toBe("openingStake.locked (1400)"); expect(addonErrorName(1411, id, dep)).toBe("openingStake.tooLate (1411)"); expect(addonErrorName(9, id, dep)).toBeNull();
  });
  it("costs its account, and one more transaction where a launch goes on", () => {
    const more = (from: "none" | "made" | "market") => launchSol(6960, from, true).needs - launchSol(6960, from).needs; expect(more("none")).toBe((288 + 128) * 6960); expect(more("made")).toBeGreaterThan(more("none")); expect(more("market")).toBe(0);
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
