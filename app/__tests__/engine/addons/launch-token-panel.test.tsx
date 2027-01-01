// @vitest-environment happy-dom
/** Launching a market on any token: the search, what the server offers for a token, and the page before and during the one press. The flow itself runs on real programs in token-launch-*.it.test.ts. */
import { describe, it, expect, vi, beforeEach, afterEach, onTestFinished } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { Keypair } from "@solana/web3.js";
const h = vi.hoisted(() => ({ wallet: {} as object, flow: vi.fn(), unfinished: [] as unknown[], chain: null as object | null, split: null as object | null }));
const up = vi.hoisted(() => ({ live: true, stake: false, again: vi.fn() }));
vi.mock("@/hooks/lean/addons/useProgramRules", () => ({ useProgramRules: () => ({ lock: up.live, newShares: up.live, stakeLock: up.stake, again: up.again }) }));
vi.mock("@/hooks/useWalletCompat", () => ({ useWalletCompat: () => h.wallet }));
vi.mock("@/lib/engine/addons/views/enable", async (o) => ({ ...(await o<object>()), readEnableChain: async () => { if (!h.chain) throw new Error("not read"); return h.chain; } }));
vi.mock("@/components/wallet/ConnectButton", () => ({ ConnectButton: () => <button>Connect</button> }));
vi.mock("@/lib/engine/addons/launcher/earnings", async (o) => ({ ...(await o<object>()), readSplit: async () => { if (!h.split) throw new Error("not read"); return h.split; } }));
vi.mock("@/lib/engine/addons/token-launch", async (o) => ({ ...(await o<object>()), launchTokenFlow: (...a: unknown[]) => h.flow(...a), unfinishedHere: async () => h.unfinished }));
import { SWRConfig } from "swr";
import { LaunchTokenPanel, SUM_AGAIN_MS, type LaunchTokenPanelProps } from "@/components/lean/addons/LaunchTokenPanel";
import { SEARCH_AGAIN_MS, TokenPicker } from "@/components/lean/addons/TokenPicker";
import { OFFER_AGAIN_MS } from "@/hooks/lean/addons/useTokenLaunch";
import { askNoLock, LaunchPaused, LockAsk, numbersOf, offeredLiquidity, OPEN_UNTOLD, U } from "@/lib/engine/addons/token-launch";
import { JUST_OPENED, PRICE_GONE, LOCK_UNSEEN, OPEN_ELSEWHERE, SECOND_BY_FINISH, UNTOLD_BY_FINISH, byFinish } from "@/lib/engine/addons/token-launch/flow";
import { launchSol, solUp } from "@/lib/engine/addons/token-launch/cost";
import { SOL_FLOOR_LAMPORTS } from "@/lib/sol-floor";
import { RENT_PER_BYTE } from "@/lib/rent";
import { EngineRefusal } from "@/lib/engine/addons/context";
import { resetFeedCache } from "@/lib/feeds/client";
import { NOT_CHECKED } from "@/lib/feeds/rules";

const key = () => Keypair.generate().publicKey, me = key(), good = key().toBase58(), other = key().toBase58(), bad = key().toBase58(), feed = key().toBase58(), ctx = { conn: {}, dep: { launcher: {}, pushFeed: {} } } as never;
let flags: string[] = [], funded = true;
const token = (mint: string, symbol: string, status: "ok" | "refused", reasons: string[] = []) =>
  ({ mint, symbol, name: `${symbol} coin`, icon: null, decimals: 5, priceUsd: 0.000023, liquidityUsd: 80_000, holders: 1_234, topHoldersPct: 31.4, pools: ["Raydium SOL"], ageHours: 100, check: { status, tier: "thin", flags, reasons } });
const NO = "This token's pools hold $8,200. A market needs at least $50,000.", REFUSED = `A market can't be created for this token right now.Reason: ${NO}`;
/** what the next searches / offers answer, instead of the usual */
const searches: (() => Promise<Response>)[] = [], offers: (() => Promise<Response>)[] = [];
const json = (x: object, status = 200) => new Response(JSON.stringify(x), { status });
const api = vi.fn(async (url: string, init?: RequestInit) => {
  if (url.startsWith("/api/lean/tokens")) { if (searches.length) return searches.shift()!(); const q = decodeURIComponent(url.split("q=")[1] ?? ""), all = [token(good, "BONK", "ok"), token(other, "BONK2", "ok"), token(bad, "RUG", "refused", [NO, "second"])]; return json({ results: all.filter((t) => q.length < 32 || t.mint === q) }); }
  if (init?.method === "POST") { if (offers.length) return offers.shift()!(); return json({ status: funded ? "exists" : "unfunded", ...(funded ? {} : { lamports: 4_899_840 }), feed, mint: good, symbol: "BONK", displaySymbol: "1MBONK", unitExp: -12, tier: "thin", flags, oiCapUsd: 5_000, spreadBps: 200, priceUsd: 0.000023 }); }
  if (url === "/api/lean/qualifying") return json({ results: [] });
  return json({ program: "p", set: "s", feeds: [] });
});
const tick = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
const search = async (q: string) => { fireEvent.change(screen.getByTestId("token-search"), { target: { value: q } }); await tick(400); };
/** each page has its own SWR cache: what one test was answered is not the next one's */
const open = async (p: Partial<LaunchTokenPanelProps> = {}) => { const r = render(<SWRConfig value={{ provider: () => new Map() }}><LaunchTokenPanel ctx={ctx} usdcBalance={5_000n * U} {...p} /></SWRConfig>); await tick(1); return r; };
const picked = async (p: Partial<LaunchTokenPanelProps> = {}) => { const r = await open(p); await search("bonk"); fireEvent.click(screen.getByTestId(`token-pick-${good}`)); await tick(50); return r; };
const text = (id: string) => screen.queryByTestId(id)?.textContent ?? null, submit = () => screen.getByTestId("launch-submit") as HTMLButtonElement;
beforeEach(() => { vi.useFakeTimers(); resetFeedCache(); flags = []; funded = true; searches.length = 0; offers.length = 0; h.flow.mockReset(); h.unfinished = []; h.chain = null; h.split = null; h.wallet = { publicKey: me, signTransaction: async (t: unknown) => t, signAllTransactions: async (t: unknown) => t }; api.mockClear(); vi.stubGlobal("fetch", api); });
afterEach(() => { cleanup(); vi.useRealTimers(); vi.unstubAllGlobals(); });

describe("the sentence about the look at the pool's owners", () => {
  const PENGU = "2zMMhcVQEXDtdE6vsFS7S7D5oUodfJHE8vd1gnBouauv";
  it("stands in Details for a token whose pools are looked at, and not for one that is let in by name", async () => {
    await open({ mint: good }); await tick(400); expect(text("launch-pool-look")).toMatch(/^We check that no single owner, and no three together/); cleanup();
    searches.push(async () => json({ results: [token(PENGU, "PENGU", "ok")] })); await open({ mint: PENGU }); await tick(400); expect(screen.getByTestId("launch-token").textContent).toContain("PENGU"); expect(screen.getByTestId("launch-know")).toBeTruthy(); expect(text("launch-pool-look")).toBeNull();
  });
});

describe("choosing a token", () => {
  it("each result shows its pool, age and holders; a refused one says why in one sentence and cannot be picked", async () => {
    await open(); await search("bonk"); expect(text(`token-facts-${good}`)).toBe("Pool $80,000Age 4 daysHolders 1,234");
    expect(text(`token-reasons-${bad}`)).toBe(REFUSED); expect((screen.getByTestId(`token-pick-${bad}`) as HTMLButtonElement).disabled).toBe(true); expect(screen.queryByTestId(`token-reasons-${good}`)).toBeNull();
  });
  it("a whole address picks itself; a name, a part of an address or an unsafe token does not", async () => {
    await open(); await search(good); await tick(10); expect(screen.getByTestId("launch-token").textContent).toContain("BONK"); cleanup();
    await open({ mint: good }); await tick(400); expect(screen.getByTestId("launch-token")).toBeTruthy(); cleanup();
    for (const q of ["bonk", good.slice(0, 20), bad]) { await open(); await search(q); await tick(10); expect(screen.queryByTestId("launch-token")).toBeNull(); expect(screen.getByTestId("token-results")).toBeTruthy(); cleanup(); }
  });
  it("a deployment without price feeds says so instead of a search; a list that cannot be read hides nothing", async () => {
    api.mockImplementationOnce(async () => json({ off: true }, 503)); render(<TokenPicker onPick={() => {}} />); await tick(10); expect(screen.getByTestId("token-search-off")).toBeTruthy(); cleanup(); resetFeedCache();
    api.mockImplementationOnce(async () => { throw new TypeError("network"); }); render(<TokenPicker onPick={() => {}} />); await tick(10); expect(screen.getByTestId("token-search")).toBeTruthy();
  });
  it("a search that answers off shows its text and a retry that asks again", async () => {
    searches.push(async () => json({ error: "not available on this deployment", off: true }, 503)); await open(); await search("bonk"); expect(text("token-search-error")).toContain("not available on this deployment");
    fireEvent.click(screen.getByTestId("token-search-error").querySelector("button")!); await tick(400); expect(screen.getByTestId("token-results")).toBeTruthy();
  });
  it("a busy search is asked again by itself and says so; after the last try there is a button; other words end the asking for the old ones", async () => {
    const busy = async () => json({ error: "Token search is not answering right now. Try again shortly." }, 503); searches.push(busy); await open(); await search("bonk");
    expect(text("token-search-busy")).toMatch(/Still searching/); expect(screen.queryByTestId("token-search-error")).toBeNull(); await tick(SEARCH_AGAIN_MS[0]! + 100); expect(screen.getByTestId("token-results")).toBeTruthy();
    for (let i = 0; i <= SEARCH_AGAIN_MS.length; i++) searches.push(busy); await search("WIFFY"); const before = api.mock.calls.length;
    for (const ms of SEARCH_AGAIN_MS) { expect(screen.getByTestId("token-search-busy")).toBeTruthy(); await tick(ms + 100); }
    expect(api.mock.calls.length - before).toBe(SEARCH_AGAIN_MS.length); expect(screen.getByTestId("token-search-error").querySelector("button")).toBeTruthy(); await tick(60_000); expect(api.mock.calls.length - before).toBe(SEARCH_AGAIN_MS.length);
    searches.push(busy); await search("OLD"); await search("NEW"); await tick(30_000); expect(api.mock.calls.filter(([u]) => u.endsWith("q=OLD"))).toHaveLength(1);
  });
});

describe("what the server offers for it", () => {
  it("no room at the price servers: the page says so and the button is off, before anything is paid", async () => {
    offers.push(async () => json({ error: "No room for new tokens now: every place is taken.", full: true }, 409)); await picked();
    expect(text("launch-offer-failed")).toContain("No room for new tokens now: every place is taken."); expect(submit().disabled).toBe(true); expect(submit().textContent).toContain("No room for new tokens now");
    const before = api.mock.calls.length; await tick(60_000); expect(api.mock.calls.length).toBe(before); expect(h.flow).not.toHaveBeenCalled();
  });
  it("terms and what every step costs; a feed that is not there yet costs its rent and one approval more", async () => {
    await picked(); expect(text("launch-cap")).toContain("$136 a side"); // a fifth of the $680 that go in; with much more the depth of the token's own pools counts
    fireEvent.change(screen.getByTestId("launch-lp"), { target: { value: "50000" } }); expect(text("launch-cap")).toContain("$4,500 a side"); fireEvent.change(screen.getByTestId("launch-lp"), { target: { value: "1000" } }); expect(text("launch-ladder")).toContain("Opens at 2×. 3× needs $5,000."); expect(text("launch-step-feed") ?? screen.getByTestId("launch-panel").textContent).toContain("running already"); expect(text("launch-approvals")).toBe("1 wallet approval"); expect(submit().disabled).toBe(false); cleanup();
    funded = false; await picked(); expect(screen.getByTestId("launch-panel").textContent).toContain("0.005 SOL"); expect(text("launch-approvals")).toBe("2 wallet approvals"); cleanup();
    h.wallet = { publicKey: me, signTransaction: async (t: unknown) => t }; await picked(); expect(text("launch-approvals")).toBe("5 wallet approvals");
  });
  it("asked with a quote only: looking at a token starts no feed", async () => { await picked(); const posts = api.mock.calls.filter(([, i]) => i?.method === "POST").map(([, i]) => JSON.parse(i!.body as string)); expect(posts).toEqual([{ mint: good, quote: true }]); });
  it("refused: the reasons, and no form", async () => { offers.push(async () => json({ status: "refused", reasons: [NO] }, 422)); await picked(); expect(text("launch-refused")).toBe(REFUSED); expect(screen.queryByTestId("launch-submit")).toBeNull(); });
  it("busy: asked again by itself; after the last try its words and a retry; another answer: its words at once", async () => {
    const busy = async () => json({ error: "This token cannot be checked right now. Try again shortly." }, 503), asked = () => api.mock.calls.filter(([, i]) => i?.method === "POST").length;
    offers.push(busy); await picked(); expect(screen.queryByTestId("launch-offer-failed")).toBeNull(); expect(submit().disabled).toBe(true); await tick(OFFER_AGAIN_MS[0]! + 100); expect(asked()).toBe(2); expect(submit().disabled).toBe(false); cleanup(); api.mockClear();
    for (let i = 0; i <= OFFER_AGAIN_MS.length; i++) offers.push(busy); await picked(); for (const ms of OFFER_AGAIN_MS) await tick(ms + 100); expect(asked()).toBe(1 + OFFER_AGAIN_MS.length); expect(text("launch-offer-failed")).toContain("cannot be checked right now");
    fireEvent.click(screen.getByTestId("launch-offer-failed").querySelector("button")!); await tick(50); expect(submit().disabled).toBe(false); cleanup();
    offers.push(async () => json({ error: "You can start 5 price feeds an hour. Try again later.", retryAfterSec: 90 }, 429)); await picked(); expect(text("launch-offer-failed")).toContain("Try again in 90 seconds");
  });
});

describe("a pool sum the search could not read", () => {
  /** a search that was too busy for this token's pools, as the server says it: no sum, to be judged later; the quote that follows passes */
  const unread = async () => {
    const t = token(good, "BONK", "ok");
    searches.push(async () => json({ results: [{ ...t, liquidityUsd: null, check: { ...t.check, status: "refused", later: true, reasons: [NOT_CHECKED] } }] }));
    await open({ mint: good }); await tick(400);
  };
  const lp = () => (screen.getByTestId("launch-lp") as HTMLInputElement).value, put = (v: string) => fireEvent.change(screen.getByTestId("launch-lp"), { target: { value: v } });
  it("the smallest vault is offered and the page says why, whatever is typed", async () => {
    await unread(); expect(lp()).toBe("100");
    const words = "What this token's pools hold could not be read, so 100 USDC is offered. With more than they can carry, a stranger can push the price and take from your vault.";
    expect(text("launch-depth-unread")).toBe(words); expect(submit().disabled).toBe(false);
    put("2000"); expect(text("launch-depth-unread")).toBe(words); expect(submit().disabled).toBe(false); // typing more stays the creator's choice
  });
  it("it is read again while the token stays on the page; the vault stays, and the larger one is offered with a button", async () => {
    const t = token(good, "BONK", "ok"), none = async () => json({ results: [{ ...t, liquidityUsd: null }] }), asked = () => api.mock.calls.filter(([u]) => u.startsWith("/api/lean/tokens")).length;
    await unread(); const first = asked(); searches.push(none, async () => json({ error: "busy" }, 503));
    await tick(SUM_AGAIN_MS[0]!); expect(asked()).toBe(first + 1); expect(text("launch-depth-read")).toBeNull();
    await tick(SUM_AGAIN_MS[1]!); expect(asked()).toBe(first + 2); expect(text("launch-depth-read")).toBeNull();
    await tick(SUM_AGAIN_MS[2]!); expect(asked()).toBe(first + 3); expect(lp()).toBe("100"); expect(text("launch-depth-unread")).toBeNull();
    expect(text("launch-depth-read")).toBe("This token's pools have now been read. For them 680 USDC is offered.Use 680 USDC");
    await tick(10 * 60_000); expect(asked()).toBe(first + 3); // read: no more is asked
    fireEvent.click(screen.getByTestId("launch-depth-read").querySelector("button")!); await tick(1); expect(lp()).toBe("680"); expect(text("launch-depth-read")).toBeNull();
  });
  const offered = () => { const box = screen.queryByTestId("launch-depth-read"), button = box?.querySelector("button"); return box && { says: box.textContent, can: !!button && !button.disabled }; };
  it("a dial that was touched, also back to where it stood: the sum is said all the same, and a larger vault is offered", async () => {
    await unread(); put("200"); put("100"); await tick(SUM_AGAIN_MS[0]!);
    expect(offered()).toEqual({ says: "This token's pools have now been read. For them 680 USDC is offered.Use 680 USDC", can: true });
    put("680"); expect(offered()).toMatchObject({ can: false }); put("5000"); expect(offered()).toMatchObject({ can: false }); put("300"); expect(offered()).toMatchObject({ can: true }); expect(lp()).toBe("300");
    fireEvent.click(screen.getByTestId("launch-depth-read").querySelector("button")!); await tick(1); expect(lp()).toBe("680"); expect(offered()).toBeNull(); put("200"); expect(offered()).toBeNull();
  });
  const sent = () => (h.flow.mock.calls.at(-1)![1] as { choices: { lpAmount: bigint } }).choices.lpAmount;
  it("a press after the sum arrived sends the vault that the page showed before it", async () => {
    h.flow.mockReturnValue(new Promise(() => {})); await unread(); const shown = text("launch-pay")!.match(/You pay[\d,]+ USDC/)![0];
    await tick(SUM_AGAIN_MS[0]!); expect(screen.getByTestId("launch-depth-read")).toBeTruthy(); expect(text("launch-pay")).toContain(shown);
    fireEvent.click(submit()); await tick(20); expect(sent()).toBe(100n * U);
  });
  it("a press while the sum is being asked for: the answer moves no amount of that launch", async () => {
    h.flow.mockReturnValue(new Promise(() => {})); await unread(); const t = token(good, "BONK", "ok"); let answer!: (r: Response) => void;
    searches.push(() => new Promise((ok) => { answer = ok; })); await tick(SUM_AGAIN_MS[0]!);
    fireEvent.click(submit()); await tick(20); answer(json({ results: [t] })); await tick(20);
    expect(sent()).toBe(100n * U); expect(text("launch-pay")).toContain("Vault100 USDC"); expect(text("launch-depth-read")).toBeNull();
  });
  it("what was typed stays, and above what the pools allow no button offers less; a token that left the page is not asked about", async () => {
    const asked = () => api.mock.calls.filter(([u]) => u.startsWith("/api/lean/tokens")).length;
    await unread(); put("2000"); await tick(SUM_AGAIN_MS[0]!); expect(lp()).toBe("2000"); expect(offered()).toMatchObject({ can: false }); cleanup();
    const t = token(good, "BONK", "ok"); await unread(); searches.push(async () => json({ results: [{ ...t, liquidityUsd: null }] }));
    fireEvent.click(screen.getByTestId("launch-change")); await tick(50); const left = asked(); await tick(10 * 60_000); expect(asked()).toBe(left);
  });
  it("the search read it: nothing changes", async () => { await picked(); expect(lp()).toBe("680"); expect(text("launch-depth-unread")).toBeNull(); });
});

describe("before the press", () => {
  // F35 (David, 26 Dec: "need to check off that it's unverified, however nothing tells you to do that")
  it("an unverified token needs no tick: the word and the whole address stand in view, and the button is on", async () => {
    flags = ["new", "unverified"]; await picked();
    expect(screen.queryByTestId("launch-mint-tick")).toBeNull(); const said = screen.getByTestId("launch-flags");
    expect(said.textContent).toContain("unverified"); expect(said.textContent).toContain(good); expect(said.closest("details")).toBeNull();
    expect(submit().disabled).toBe(false); expect(submit().textContent).toBe("Launch BONK"); expect(text("launch-problems")).toBeNull();
  });
  it("only a copied name keeps a tick, and the button says so", async () => {
    flags = ["copycat", "unverified"]; await picked();
    expect(screen.getByTestId("launch-mint-tick")).toBeTruthy(); expect(submit().disabled).toBe(true); expect(submit().textContent).toBe("Copied name: tick the check");
    fireEvent.click(screen.getByTestId("launch-mint-tick")); expect(submit().disabled).toBe(false); expect(submit().textContent).toBe("Launch BONK");
  });
  // F36: whatever turns the button off stands in it
  it.each([
    ["the check is not answered yet", async () => { offers.push(() => new Promise<Response>(() => {})); await picked(); }, "Checking the pool's owners"],
    ["the check failed", async () => { offers.push(async () => json({ error: "You can start 5 price feeds an hour.", retryAfterSec: 90 }, 429)); await picked(); }, "The check did not finish"],
    ["no room for new tokens", async () => { offers.push(async () => json({ error: "No room for new tokens now.", full: true }, 409)); await picked(); }, "No room for new tokens now"],
    ["too little USDC", async () => { await picked({ usdcBalance: 100n * U }); }, "Not enough test USDC: you have 100"],
    ["an amount that cannot be", async () => { await picked(); fireEvent.change(screen.getByTestId("launch-buffer"), { target: { value: "0" } }); }, "Change the amounts"],
    ["a copied name", async () => { flags = ["copycat"]; await picked(); }, "Copied name: tick the check"],
  ])("the button is off and names why: %s", async (_, arrange, why) => {
    await arrange(); expect(submit().disabled).toBe(true); expect(submit().textContent).toBe(why);
  });
  it("a flagged token that is not ticked says that this is why the button is off", async () => {
    flags = ["copycat"]; await picked(); expect(submit().disabled).toBe(true); expect(submit().textContent).toBe("Copied name: tick the check"); expect(text("launch-problems")).toBeNull(); // said once, in the button
    fireEvent.click(screen.getByTestId("launch-mint-tick")); expect(submit().textContent).toBe("Launch BONK"); expect(submit().disabled).toBe(false);
  });
  it("a flagged token asks for the exact mint to be ticked, for each token anew", async () => {
    flags = ["copycat"]; await picked(); expect(submit().disabled).toBe(true); expect(screen.getByTestId("launch-mint-tick").parentElement!.textContent).toContain(good); fireEvent.click(screen.getByTestId("launch-mint-tick")); expect(submit().disabled).toBe(false);
    fireEvent.click(screen.getByTestId("launch-change")); await search("bonk"); fireEvent.click(screen.getByTestId(`token-pick-${other}`)); await tick(50); expect((screen.getByTestId("launch-mint-tick") as HTMLInputElement).checked).toBe(false); expect(submit().disabled).toBe(true);
  });
  it("with the update's lock it says 7 days after a notice, once beside the risk, and that the money can be lost", async () => {
    await picked(); expect(text("launch-risk")).toBe("Traders can win all of your vault. You can take your money out 7 days after you press Give notice on your market's page, once nobody holds a position.");
    expect(text("launch-start-stays")).toBeNull(); expect(text("launch-panel")).not.toMatch(/You cannot end a market that has a price/); expect(text("launch-panel")).not.toMatch(/Keeping your starting money in is a rule of this site/);
    const t = text("launch-know")!; expect(t).toMatch(/Put in only what you can lose/); expect(t).toMatch(/take your vault's money out whenever nobody has an open position/); expect(t).not.toMatch(/always/i);
  });
  it("a launch is told what the page said: only the words of a vault without the lock are marked, to be asked again", async () => {
    h.flow.mockReturnValue(new Promise(() => {})); await picked(); fireEvent.click(submit()); await tick(20); expect(h.flow.mock.calls.at(-1)![1]).not.toHaveProperty("saidUnlocked"); cleanup();
    up.live = false; onTestFinished(() => { up.live = true; }); await picked(); fireEvent.click(submit()); await tick(20); expect(h.flow.mock.calls.at(-1)![1]).toMatchObject({ saidUnlocked: true });
  });
  it("before the update it says what the money does, that it can be lost, when it can come back; it never says that closing always works", async () => {
    up.live = false; onTestFinished(() => { up.live = true; }); // a site that ships before the program update
    await picked(); expect(text("launch-risk")).toBe("Traders can win all of your vault. One open position, however small, keeps it locked in."); expect(text("launch-earn")).toMatch(/per \$1,000 traders open, before price moves/); const t = text("launch-know")!; expect(t).toMatch(/loses when traders win/); expect(t).toMatch(/Put in only what you can lose/); expect(t).toMatch(/take your vault's money out whenever nobody has an open position/); expect(t).not.toMatch(/always/i);
  });
  it("the losses in the tests stand beside a token for which the server suggests the wider spread, whatever spread is chosen, and not beside an ordinary one", async () => {
    await picked(); expect(text("launch-wild")).toBe("In 2 of 5 tests the creator lost money."); fireEvent.change(screen.getByTestId("launch-spread"), { target: { value: "1" } }); expect(text("launch-wild")).not.toBeNull(); cleanup();
    offers.push(async () => json({ status: "exists", feed, mint: good, symbol: "BONK", displaySymbol: "1MBONK", unitExp: -12, tier: "thin", flags, oiCapUsd: 5_000, spreadBps: 100, priceUsd: 0.000023 })); await picked(); expect(submit().disabled).toBe(false); expect(text("launch-wild")).toBeNull();
  });
  it("too little USDC, or an empty buffer: named, and the button is off", async () => {
    await picked({ usdcBalance: 100n * U }); expect(text("launch-pay")).toContain("880 USDC"); expect(submit().textContent).toMatch(/Not enough test USDC: you have 100$/); expect(submit().disabled).toBe(true); cleanup();
    await picked(); fireEvent.change(screen.getByTestId("launch-buffer"), { target: { value: "0" } }); expect(text("launch-problems")).toMatch(/insurance fund/); expect(submit().disabled).toBe(true);
  });
  it("no spread under 1 % can be chosen, and the server's own is the first choice", async () => { await picked(); const s = screen.getByTestId("launch-spread") as HTMLInputElement; expect(s.value).toBe("2%"); fireEvent.change(s, { target: { value: "0.2" } }); fireEvent.blur(s); expect(s.value).toBe("1%"); expect((screen.getByTestId("dial-spread-less") as HTMLButtonElement).disabled).toBe(true); });
  it("on a phone nothing asks for more than two narrow columns", async () => { const { container } = await picked(); for (const g of container.querySelectorAll<HTMLElement>(".grid")) expect(g.className).not.toMatch(/(^|\s)grid-cols-([3-9]|\[)/); });
});

describe("before paying, in view without opening anything (create-text-1227)", () => {
  const inView = (id: string) => { const el = screen.getByTestId(id); expect(el.closest("details:not([open])")).toBeNull(); expect(el.closest(".hidden")).toBeNull(); return el.textContent!; };
  it("before the update: what it costs in all, that the setup SOL does not come back, what goes into the vault, what can be lost", async () => {
    up.live = false; onTestFinished(() => { up.live = true; }); // a site that ships before the program update
    funded = false; await picked();
    expect(text("launch-start-stays")).toMatch(/^The money you start with stays in while the market is open\. You cannot end a market that has a price\. .*Keeping your starting money in is a rule of this site, not of the program\. Your starting money comes back when the market has ended, or after a day without a price\. What is above it/); expect(text("launch-start-stays")!.match(/You cannot end a market/g)).toHaveLength(1); expect(screen.getByTestId("launch-start-stays").closest("details")).toBeNull();
    expect(inView("launch-pay")).toMatch(/You pay880 USDC\+ up to [\d.]+ SOL setup, not returned/); expect(inView("launch-pay")).toContain("Incl. insurance200 USDCcan be lost, like the vault; stays in while the market runs, a rule of this site for now"); for (const t of [screen.getByTestId("launch-know").textContent!, text("launch-start-stays")!]) expect(t).toContain("What you start with in the insurance fund stays in while the market runs, and after it ends until it is settled or no position is open.");
    expect(inView("dial-liquidity")).toContain("Vault"); expect((screen.getByTestId("launch-lp") as HTMLInputElement).value).toBe("680");
    expect(inView("launch-risk")).toMatch(/keeps it locked in/); expect(inView("launch-loss-tests")).toContain("$276");
  });
  it("with no wallet and the check not answered yet, the page says it is checking", async () => {
    h.wallet = { publicKey: null }; offers.push(() => new Promise<Response>(() => {})); await picked({ usdcBalance: undefined }); expect(inView("launch-asking")).toBe("Checking the pool's owners…");
  });
  it("while it runs, the vault is still said (its dial is put away)", async () => {
    h.flow.mockReturnValue(new Promise(() => {})); await picked(); fireEvent.click(submit()); await tick(20); expect(inView("launch-pay")).toContain("Vault680 USDC");
  });
  it("one input; the other settings, the steps, the facts and the risks are behind one Details", async () => {
    await picked(); const details = screen.getByTestId("launch-know") as HTMLDetailsElement;
    expect(document.querySelectorAll('[data-testid="launch-panel"] details')).toHaveLength(1); expect(details.open).toBe(false);
    for (const id of ["dial-buffer", "dial-spread", "dial-lev", "launch-what", "launch-steps", "launch-why", `token-facts-${good}`]) expect(details.contains(screen.getByTestId(id))).toBe(true);
    for (const id of ["dial-liquidity", "launch-risk", "launch-pay", "launch-submit"]) expect(details.contains(screen.getByTestId(id))).toBe(false);
    expect(text(`token-facts-${good}`)).toBe("Pool $80,000Age 4 daysHolders 1,234Top 10 hold 31%Price from Raydium SOL");
  });
});

describe("one fee split", () => {
  const waits = { bufDelay: 4_500n, bufCooldown: 150n };
  it.each([
    ["three parts", { protocolBps: 2_000n, bufferBps: 1_200n, liquidityBps: 0n }, "Fees: you 68%, insurance fund 12%, protocol 20%", "68% of it is yours, see My markets"],
    ["four parts", { protocolBps: 2_000n, bufferBps: 1_600n, liquidityBps: 4_800n }, "Fees: your vault 48%, you 16%, insurance fund 16%, protocol 20%", "16% of it is yours and 48% goes into your vault, see My markets"],
  ])("%s: no choice is shown and none is sent; the launch page and the finished page say the creator's part", async (_n, split, page, done) => {
    h.split = { ...split, ...waits }; const market = key().toBase58(); let end!: (x: object) => void; h.flow.mockReturnValue(new Promise((r) => { end = r; }));
    await picked({ ctx: { conn: { getAccountInfo: async () => null }, dep: { launcher: { cfg: key() }, pushFeed: {} } } as never });
    expect(document.querySelector('[data-testid^="fee-choice"], [data-testid="launch-rewards"]')).toBeNull(); expect(document.body.textContent).not.toMatch(/fees go to/i); expect(text("launch-split")).toBe(page);
    fireEvent.click(submit()); await tick(10); expect(Object.keys((h.flow.mock.calls[0]![1] as { choices: object }).choices).sort()).toEqual(["bufAmount", "lpAmount", "spreadBps"]);
    await act(async () => { end({ market, record: key().toBase58(), state: { stage: "ready" }, signatures: [] }); await vi.advanceTimersByTimeAsync(50); });
    expect(text("done-fee")).toContain(done);
  });
});

describe("the press", () => {
  it("the highest leverage and the spread the creator picks are what the launch sends; the earnings example follows the spread", async () => {
    h.flow.mockReturnValue(new Promise(() => {})); await picked({ usdcBalance: 10_000n * U });
    expect(text("launch-stairs")).toContain("3×$5,0005×$20,000");
    fireEvent.change(screen.getByTestId("launch-maxlev"), { target: { value: "3" } }); expect(text("launch-stairs")).toContain("3×$5,000"); expect(text("launch-stairs")).not.toContain("5×");
    fireEvent.change(screen.getByTestId("launch-lp"), { target: { value: "5000" } }); expect(text("launch-ladder")).toBe("Opens at 2×, 3× after 1 trade.");
    fireEvent.change(screen.getByTestId("launch-spread"), { target: { value: "1.5" } });
    fireEvent.click(submit()); await tick(20);
    expect((h.flow.mock.calls[0]![1] as { choices: object }).choices).toEqual({ spreadBps: 150n, lpAmount: 5_000n * U, bufAmount: 200n * U, maxLevX100: 300n });
  });
  it("a side of more than $200 on the finished page: the size, and no word of growing by the hour", async () => {
    h.flow.mockResolvedValueOnce({ market: key().toBase58(), record: key().toBase58(), state: {}, signatures: [] }); await picked({ usdcBalance: 10_000n * U });
    fireEvent.change(screen.getByTestId("launch-lp"), { target: { value: "5000" } }); fireEvent.click(submit()); await tick(50); expect(text("done-size")).toMatch(/\$\d[\d,]* a side$/); expect(Number(/\$([\d,]+)/.exec(text("done-size"))![1]!.replace(",", ""))).toBeGreaterThan(200);
  });
  it("the finished page names the market and what is in it, and gives its link", async () => {
    const market = key().toBase58(); h.flow.mockResolvedValueOnce({ market, record: key().toBase58(), state: {}, signatures: [] });
    await picked(); fireEvent.click(submit()); await tick(50);
    expect(screen.getByTestId("launch-done").textContent).toContain("Your BONK market is open");
    expect(text("done-mint")).toContain(good.slice(0, 4)); expect(text("done-market")).toContain(market.slice(0, 4));
    expect(text("done-liquidity")).toContain("$680"); expect(text("done-buffer")).toContain("$200"); expect(text("done-size")).toContain("$136 a side");
    expect(text("done-leverage")).toContain("2×"); expect(text("done-leverage")).toContain("3× possible from $5,000");
    expect(text("done-spread")).toContain("2%"); expect(text("done-fee")).toContain("0.1%");
    expect((screen.getByTestId("done-link") as HTMLInputElement).value.endsWith(`/trade/${market}`)).toBe(true);
  });
  it("before a token is picked the page says which tokens qualify, offers tokens that qualify, and Back returns to it", async () => {
    window.history.replaceState(null, "", "/create");
    const usual = api.getMockImplementation()!;
    api.mockImplementation(async (url: string, init?: RequestInit) => (url === "/api/lean/qualifying" ? json({ results: [token(other, "BONK2", "ok"), token(good, "BONK", "ok")] }) : usual(url, init)));
    try {
      await open({ marketsOn: (m) => (m === good ? [{ address: feed, name: "BONK" }] : []), latest: [{ market: feed, mint: null, symbol: "WIF", liquidity: 5_000n * U, age: 100n }] }); await tick(50);
      expect(text("start-rules")).toContain("At least $25,000"); expect(text("start-rules")).toContain("24 hours");
      expect(text("start-latest")).toContain("WIF"); expect(screen.queryByTestId(`start-token-${good}`)).toBeNull(); // it has a market already
      fireEvent.click(screen.getByTestId(`start-token-${other}`)); await tick(50);
      expect(window.location.search).toBe(`?mint=${other}`); expect(screen.getByTestId("launch-token").textContent).toContain("BONK2"); expect(screen.queryByTestId("create-start")).toBeNull();
      window.history.replaceState(null, "", "/create"); fireEvent(window, new PopStateEvent("popstate")); await tick(50);
      expect(screen.queryByTestId("launch-token")).toBeNull(); expect(screen.getByTestId("create-start")).toBeTruthy();
    } finally { api.mockImplementation(usual); window.history.replaceState(null, "", "/"); }
  });
  // F34 (David, 26 Dec: "maybe we have trending tokens section here")
  it("trending tokens without a market: logo, price, 24 h change and money in pools; what is not known is not shown, and with nothing to show the block stays and says so", async () => {
    const usual = api.getMockImplementation()!, moved = { ...token(other, "BONK2", "ok"), change24h: -4.2 }, quiet = { ...token(good, "BONK", "ok"), priceUsd: null, liquidityUsd: null };
    let results: object[] = [moved, quiet];
    api.mockImplementation(async (url: string, init?: RequestInit) => (url === "/api/lean/qualifying" ? json({ results }) : usual(url, init)));
    try {
      await open(); await tick(50);
      expect(text("start-qualifying")).toContain("Trending");
      expect(text(`trending-${other}`)).toContain("$0.0₄2300"); expect(text(`trending-${other}`)).toContain("-4.20%"); expect(text(`trending-${other}`)).toContain("$80K");
      expect(text(`trending-${good}`)).not.toMatch(/[$%–]|pool/); cleanup();
      results = []; await open(); await tick(50); expect(text("trending-empty")).toContain("No trending token is open for a new market right now.");
    } finally { api.mockImplementation(usual); }
  });
  it("every wallet prompt is named with its reason before the press, and a running launch shows its clock", async () => {
    funded = false; await picked(); expect(screen.getByTestId("launch-why").querySelectorAll("li")).toHaveLength(2); expect(text("launch-why")).toContain("Pay for BONK's price feed"); expect(text("launch-why")).toContain("four transactions"); cleanup();
    funded = true; h.flow.mockReturnValue(new Promise(() => {})); await picked(); expect(screen.getByTestId("launch-why").querySelectorAll("li")).toHaveLength(1);
    fireEvent.click(submit()); await tick(3_100); expect(text("launch-elapsed")).toContain("Working: 3 s");
  });
  it("sends what the page shows; the boxes keep it when the launch stops, and the next press sends the same", async () => {
    h.flow.mockRejectedValueOnce(new LaunchPaused("Stopped. The price feed is paid for: press Launch to go on.")); await picked(); fireEvent.change(screen.getByTestId("launch-lp"), { target: { value: "2500" } }); fireEvent.click(submit()); await tick(20);
    const sent = h.flow.mock.calls[0]![1] as { mint: string; choices: object }; expect(sent).toMatchObject({ mint: good, choices: { spreadBps: 200n, lpAmount: 2_500n * U, bufAmount: 200n * U } }); expect(text("launch-error")).toMatch(/paid for/);
    expect((screen.getByTestId("launch-lp") as HTMLInputElement).value).toBe("2500"); h.flow.mockResolvedValueOnce({ market: key().toBase58(), record: key().toBase58(), state: {}, signatures: [] }); fireEvent.click(submit()); await tick(20);
    expect((h.flow.mock.calls[1]![1] as typeof sent).choices).toEqual(sent.choices); expect(screen.getByTestId("launch-done")).toBeTruthy(); expect(screen.getByTestId("launch-trade").closest("a")!.getAttribute("href")).toMatch(/^\/trade\//);
  });
  it("two presses at once are one launch; the boxes are locked while it runs", async () => {
    h.flow.mockReturnValue(new Promise(() => {})); await picked(); const b = submit(); fireEvent.click(b); fireEvent.click(b); await tick(20); expect(h.flow).toHaveBeenCalledTimes(1); expect((screen.getByTestId("launch-lp") as HTMLInputElement).disabled).toBe(true); expect(screen.queryByTestId("launch-change")).toBeNull();
  });
  it("a stopped launch is offered once, whether this browser or the chain knows it, and finishing goes to that market", async () => {
    const record = key().toBase58(), market = key().toBase58(); h.unfinished = [{ launch: { record, market, mint: good, symbol: "BONK" }, state: {}, unsure: false }]; h.flow.mockReturnValue(new Promise(() => {}));
    await open({ unopened: [{ record, market, mint: good, symbol: "BONK" }] }); await tick(20); expect(screen.getAllByTestId("launch-finish")).toHaveLength(1); expect(screen.getByTestId("launch-finish-costs").textContent).toContain("You can take your money out 7 days after you press Give notice on your market's page, once nobody holds a position."); expect(screen.getByTestId("launch-finish-costs").textContent).not.toContain("while the market is open"); fireEvent.click(screen.getByTestId("launch-finish")); await tick(20); expect((h.flow.mock.calls[0]![1] as { resume: { toBase58(): string } }).resume.toBase58()).toBe(record);
  });
  it("the split of new markets is said of a new launch only: a finished one may stand under the config of before (aw13, note 4)", async () => {
    h.split = { protocolBps: 2_000n, bufferBps: 1_600n, liquidityBps: 4_800n, bufDelay: 1n, bufCooldown: 1n }; const done = { market: key().toBase58(), record: key().toBase58(), state: {}, signatures: [] };
    h.flow.mockResolvedValue(done); await picked(); await tick(20); fireEvent.click(submit()); await tick(20); expect(text("done-fee")).toMatch(/16% .*48%/); cleanup();
    h.unfinished = [{ launch: { record: done.record, market: done.market, mint: good, symbol: "BONK" }, state: {}, unsure: false }]; await open(); await tick(20); fireEvent.click(screen.getByTestId("launch-finish")); await tick(20);
    expect(text("done-fee")).toMatch(/your share: see My markets/); expect(text("done-fee")).not.toMatch(/16%|48%/);
  });
  it("while one is finished, no sentence sends its creator to Launch; a second market on the token goes out only as one its creator was told of", async () => {
    h.unfinished = [{ launch: { record: key().toBase58(), market: key().toBase58(), mint: good, symbol: "BONK" }, state: { buffered: true }, unsure: false }]; h.flow.mockReturnValue(new Promise(() => {}));
    await picked(); expect(text("launch-second")).toMatch(/makes a second market and pays again/); fireEvent.click(submit()); await tick(20); expect(h.flow.mock.calls[0]![1]).toMatchObject({ another: true }); expect(text("launch-elapsed")).toMatch(/press Launch again/); cleanup();
    await picked(); fireEvent.click(screen.getByTestId("launch-finish")); await tick(20); expect(h.flow.mock.calls[1]![1]).not.toHaveProperty("another"); expect(text("launch-elapsed")).toMatch(/press Finish launch\. Do not start a second one/); cleanup();
    // the amounts of the box are those of a new launch: while another one is finished, its own is said
    h.unfinished = [{ launch: { record: key().toBase58(), market: key().toBase58(), mint: key().toBase58(), symbol: "WIF", chose: { spreadBps: "100", lpAmount: "70000000", bufAmount: "50000000" } }, state: { buffered: true }, unsure: false }];
    await picked(); expect(text("launch-pay")).toContain("880 USDC"); fireEvent.click(screen.getByTestId("launch-finish")); await tick(20); expect(screen.queryByTestId("launch-pay")).toBeNull(); expect(text("launch-finishing")).toBe("Finishing WIF: 70 USDC into its vault."); cleanup();
    h.unfinished = []; await picked(); fireEvent.click(submit()); await tick(20); expect(h.flow.mock.calls.at(-1)![1]).not.toHaveProperty("another");
  });
  it("told by the chain of one that this browser does not know: the next press is the yes", async () => {
    h.flow.mockRejectedValueOnce(new LaunchPaused(OPEN_UNTOLD)).mockReturnValue(new Promise(() => {})); await picked(); fireEvent.click(submit()); await tick(20); expect(h.flow.mock.calls[0]![1]).not.toHaveProperty("another"); expect(text("launch-error")).toBe(OPEN_UNTOLD);
    fireEvent.click(submit()); await tick(20); expect(h.flow.mock.calls[1]![1]).toMatchObject({ another: true });
  });
  it.each([byFinish(OPEN_ELSEWHERE), UNTOLD_BY_FINISH])("a finish that was told of a market in another browser: the next Finish launch is the yes, a launch before it is not (%s)", async (says) => {
    h.unfinished = [{ launch: { record: key().toBase58(), market: key().toBase58(), mint: key().toBase58(), symbol: "WIF", chose: { spreadBps: "100", lpAmount: "70000000", bufAmount: "50000000" } }, state: { buffered: false }, unsure: false }];
    h.flow.mockRejectedValueOnce(new LaunchPaused(says)).mockReturnValue(new Promise(() => {})); await picked(); fireEvent.click(screen.getByTestId("launch-finish")); await tick(20); expect(h.flow.mock.calls[0]![1]).not.toHaveProperty("another"); expect(text("launch-error")).toMatch(/press Finish launch again/);
    fireEvent.click(screen.getByTestId("launch-finish")); await tick(20); expect(h.flow.mock.calls[1]![1]).toMatchObject({ another: true });
  });
  it("the yes is for the launch that was told, not for the next one: Finish of another one asks again", async () => {
    const one = (symbol: string) => ({ launch: { record: key().toBase58(), market: key().toBase58(), mint: key().toBase58(), symbol, chose: { spreadBps: "100", lpAmount: "70000000", bufAmount: "50000000" } }, state: { buffered: false }, unsure: false });
    h.unfinished = [one("AAA"), one("BBB")]; h.flow.mockRejectedValue(new LaunchPaused(SECOND_BY_FINISH)); await picked(); const press = async (i: number) => { fireEvent.click(screen.getAllByTestId("launch-finish")[i]!); await tick(20); return "another" in (h.flow.mock.calls.at(-1)![1] as object); };
    expect([await press(0), await press(1), await press(1), await press(0)]).toEqual([false, false, true, false]);
  });
  it("a token that is refused is picked, and an earlier launch is finished: how far it is and what stops it are said all the same", async () => {
    h.unfinished = [{ launch: { record: key().toBase58(), market: key().toBase58(), mint: key().toBase58(), symbol: "WIF", chose: { spreadBps: "100", lpAmount: "70000000", bufAmount: "50000000" } }, state: { buffered: false }, unsure: false }];
    offers.push(async () => json({ status: "refused", reasons: [NO] }, 422)); let stop = (_: Error) => {}; h.flow.mockReturnValue(new Promise((_, no) => { stop = no; })); await picked(); expect(text("launch-refused")).toBe(REFUSED);
    fireEvent.click(screen.getByTestId("launch-finish")); await tick(20); expect(text("launch-finishing")).toBe("Finishing WIF."); await act(async () => { stop(new LaunchPaused(SECOND_BY_FINISH)); }); await tick(20); expect(text("launch-error")).toBe(SECOND_BY_FINISH);
  });
  it("a token not judged yet is not called impossible: it is asked about again, and can be picked meanwhile (the quote looks at it)", async () => {
    searches.push(async () => json({ results: [{ ...token(good, "BONK", "refused", ["Not checked yet. Pick it, and it is checked at once."]), check: { status: "refused", tier: null, flags: [], reasons: ["Not checked yet. Pick it, and it is checked at once."], later: true } }] }));
    await open(); await search("bonk"); expect((screen.getByTestId(`token-pick-${good}`) as HTMLButtonElement).disabled).toBe(false); expect(screen.getByTestId(`token-result-${good}`).textContent).toMatch(/Not checked yet/);
    await tick(SEARCH_AGAIN_MS[0]! + 100); expect(screen.getByTestId(`token-result-${good}`).textContent).not.toMatch(/Not checked yet/); expect(screen.getByTestId(`token-pick-${good}`).textContent).toBe("Pick");
  });
  // outside attack of 27 Dec: both could be pressed without these words in view
  it.each([["it is not known whether its first step arrived", true], ["its accounts are there", false]])("a launch that is not finished (%s): beside Finish launch stand the vault, the insurance, the setup that does not come back, and what can become of the vault", async (_, unsure) => {
    h.unfinished = [{ launch: { record: key().toBase58(), market: key().toBase58(), mint: good, symbol: "BONK", chose: { spreadBps: "150", lpAmount: "2500000000", bufAmount: "100000000" } }, state: { buffered: false }, unsure }]; await open(); await tick(20); const said = screen.getByTestId("launch-panel").querySelector('[data-testid^="launch-unfinished-"]')!.textContent!;
    for (const x of [/2,500 USDC vault/, /100 USDC insurance/, /up to \d+\.\d+ SOL setup, not returned/, /more if its price feed has stopped/, /Traders can win all of your vault\./, /take your money out 7 days after you press Give notice on your market's page, once nobody holds a position\./]) expect(said).toMatch(x); expect(said).not.toMatch(/keeps it locked in|while the market is open/); expect(/not known yet/.test(said)).toBe(unsure);
  });
  it("the same for one that another browser started", async () => {
    const u = { record: key().toBase58(), market: key().toBase58(), mint: good, symbol: "BONK" }; await open({ unopened: [u] }); await tick(20); const said = screen.getByTestId(`launch-unfinished-${u.record}`).textContent!;
    for (const x of [/USDC vault/, /up to \d+\.\d+ SOL setup, not returned, and more if its price feed has stopped\./, /Traders can win all of your vault\./]) expect(said).toMatch(x);
  });
  it("one whose insurance stake is in says so, that finishing does not take it again, and where it is taken back", async () => {
    const record = key().toBase58(), u = (state: object) => [{ launch: { record, market: key().toBase58(), mint: good, symbol: "BONK", chose: { spreadBps: "150", lpAmount: "1000000000", bufAmount: "200000000" } }, state, unsure: false }];
    for (const [state, said] of [[{ stage: "market", buffered: true, locked: true }, "Your 200 USDC insurance stake is already in this market: finishing does not take it again."], [{ stage: "market", buffered: true }, "Your insurance stake is already in this market: finishing does not take it again."]] as const) {
      h.unfinished = u(state); await open(); await tick(20); const card = screen.getByTestId(`launch-unfinished-${record}`), stake = screen.getByTestId("launch-stake-in"); expect(stake.textContent).toBe(`${said} Not finishing? Your portfolio says how to take it back.`); expect(stake.querySelector("a")!.getAttribute("href")).toBe("/portfolio#markets"); expect(card.textContent).not.toMatch(/USDC insurance,/); cleanup();
    }
    for (const state of [{ stage: "market" }, { stage: "market", buffered: true, taken: true }]) { h.unfinished = u(state); await open(); await tick(20); expect(screen.queryByTestId("launch-stake-in")).toBeNull(); cleanup(); }
    // one that another browser began: its stake was not read here
    h.unfinished = []; await open({ unopened: [{ record, market: key().toBase58(), mint: good, symbol: "BONK" }] }); await tick(20); expect(screen.getByTestId(`launch-unfinished-${record}`)).toBeTruthy(); expect(screen.queryByTestId("launch-stake-in")).toBeNull();
  });
  it("one whose first transaction may still land says that it is not known", async () => { h.unfinished = [{ launch: { record: key().toBase58(), market: key().toBase58(), mint: good, symbol: "BONK" }, state: {}, unsure: true }]; await open(); await tick(20); expect(screen.getByTestId("launch-panel").textContent).toMatch(/not known yet whether the first step arrived\. There is no market yet\./); cleanup();
    await picked(); expect(text("launch-second")).toBe("Your earlier launch may still arrive: see above. Launching here may make a second market and pay again."); });
  it("without a wallet there is a connect button and no launch", async () => { h.wallet = { publicKey: null }; await picked({ usdcBalance: undefined }); expect(screen.queryByTestId("launch-submit")).toBeNull(); expect(screen.getByText("Connect")).toBeTruthy(); });
});

describe("a launch finished without this browser's numbers", () => {
  const unopened = () => [{ record: key().toBase58(), market: key().toBase58(), mint: good, symbol: "BONK" }];
  it("sends the cautious spread and leverage cap, says so, and the finished page claims nothing it has not read", async () => {
    const u = unopened(); h.flow.mockResolvedValueOnce({ market: u[0]!.market, record: u[0]!.record, state: {}, signatures: [] });
    await open({ unopened: u }); await tick(20);
    expect(screen.getByTestId(`launch-unfinished-${u[0]!.record}`).textContent).toContain("leverage up to 2×");
    fireEvent.click(screen.getByTestId("launch-finish")); await tick(50);
    expect((h.flow.mock.calls[0]![1] as { choices: object }).choices).toMatchObject({ spreadBps: 200n, maxLevX100: 200n });
    expect(text("done-spread")).toContain("…"); expect(text("done-leverage")).toContain("…"); expect(text("done-liquidity")).toContain("…");
  });
  it("shows what the chain says the market got", async () => {
    const u = unopened(); h.flow.mockResolvedValueOnce({ market: u[0]!.market, record: u[0]!.record, state: {}, signatures: [] });
    h.chain = { stage: "ready", lpEquity: 6_000n * U, cfg: { spreadBps: 150n, ceilX100: 200n, lLaunch: 200n, thr: [5_000n * U, 20_000n * U, 100_000n * U], lev: [300n, 300n, 300n] } };
    await open({ unopened: u }); await tick(20); fireEvent.click(screen.getByTestId("launch-finish")); await tick(50);
    expect(text("done-spread")).toContain("1.5%"); expect(text("done-leverage")).toContain("2×"); expect(text("done-leverage")).toContain("rises to 3× as people trade"); expect(text("done-liquidity")).toContain("$6,000");
  });
});

describe("the browser's Back button during a launch", () => {
  it("is not pressed a second time by Launch another", async () => {
    window.history.replaceState(null, "", "/create");
    const market = key().toBase58(); let done: (x: object) => void = () => {};
    h.flow.mockReturnValue(new Promise((r) => { done = r; }));
    await picked(); fireEvent.click(submit()); await tick(20);
    window.history.replaceState(null, "", "/create"); fireEvent(window, new PopStateEvent("popstate")); await tick(20);
    await act(async () => { done({ market, record: key().toBase58(), state: {}, signatures: [] }); }); await tick(50);
    const back = vi.spyOn(window.history, "back");
    fireEvent.click(screen.getByTestId("launch-again")); await tick(20);
    expect(back).not.toHaveBeenCalled(); back.mockRestore();
  });
  it("offers 1,000 dollars, less where that is much for the token's pools, never less than a launch needs", () => {
    expect([null, NaN, 5e6, 116_280, 116_000, 50_000, 7_000, 100, 0].map((d) => Number(offeredLiquidity(d)) / 1e6)).toEqual([1000, 1000, 1000, 1000, 990, 430, 100, 100, 100]);
  });
  it("warns when the liquidity is large for the token's pools, where somebody can gain by pushing its price", async () => {
    await picked(); const put = (v: string) => fireEvent.change(screen.getByTestId("launch-lp"), { target: { value: v } });
    expect((screen.getByTestId("launch-lp") as HTMLInputElement).value).toBe("680"); // the pools hold $80,000: up to $688
    put("688"); expect(screen.queryByTestId("launch-thin")).toBeNull();
    put("689"); expect(text("launch-thin")).toBe("Too much for this token: above $688 a stranger can push its price and take from your vault (the coin's creator from $168).");
    expect(text("launch-worst")).toContain("with nobody pushing the token"); expect(text("launch-know")).not.toMatch(/under an hour|earned|income/); // no figure that the reference page does not have
  });
});

describe("first update, 30 Dec", () => {
  const pick = async (q: string, m: string) => { await search(q); fireEvent.click(screen.getByTestId(`token-pick-${m}`)); await tick(50); };
  it("another token starts with its own amounts: what was typed for the last one is gone", async () => {
    await picked(); const pays = text("launch-pay"), box = screen.getAllByRole("textbox")[0] as HTMLInputElement, was = box.value; fireEvent.change(box, { target: { value: "3000" } }); await tick(1); expect(text("launch-pay")).not.toBe(pays);
    fireEvent.click(screen.getByTestId("launch-change")); await tick(50); await pick("bonk", other); expect((screen.getAllByRole("textbox")[0] as HTMLInputElement).value).toBe(was); expect(text("launch-pay")).toBe(pays);
  });
  it("the insurance fund too, whose dial is put away", async () => {
    await picked(); const all = screen.getAllByRole("textbox", { hidden: true }) as HTMLInputElement[], i = all.findIndex((x) => x.value === "200"), was = text("launch-pay"); expect(i).toBeGreaterThanOrEqual(0);
    fireEvent.change(all[i]!, { target: { value: "2000" } }); await tick(1); expect(text("launch-pay")).toContain("2,000 USDC"); fireEvent.click(screen.getByTestId("launch-change")); await tick(50); await pick("bonk", other); expect(text("launch-pay")).toBe(was);
  });
  it("a check that did not finish can be asked again beside the result", async () => {
    const t = { ...token(good, "BONK", "refused", [NOT_CHECKED]) }; searches.push(async () => json({ results: [t] }), async () => json({ results: [token(good, "BONK", "ok")] }));
    await open(); await search("bonk"); expect(text(`token-reasons-${good}`)).toContain("We could not check this token"); fireEvent.click(screen.getByTestId("launch-check-again")); await tick(400); expect((screen.getByTestId(`token-pick-${good}`) as HTMLButtonElement).disabled).toBe(false);
  });
  it("a token that is refused for good has no such button", async () => { await open(); await search("bonk"); expect(text(`token-reasons-${bad}`)).toBe(REFUSED); expect(screen.queryByTestId("launch-check-again")).toBeNull(); });
  it.each([[["mintable"], "Whoever controls this token can mint more of it."], [["mintable", "freezable"], "Whoever controls this token can mint more of it and can freeze it."], [["mintable", "copycat"], "Whoever controls this token can mint more of it."], [[], null], [["new"], null]])("what the search says of a token's maker is still said after the pick: %j", async (f, says) => {
    flags = f; await picked(); expect(text("launch-powers")).toBe(says);
  });
  it("Back to the search and Forward again: the token is there again", async () => {
    window.history.replaceState(null, "", "/create"); await picked(); expect(window.location.search).toBe(`?mint=${good}`);
    const go = async (url: string) => { window.history.replaceState(null, "", url); await act(async () => { window.dispatchEvent(new PopStateEvent("popstate")); }); await tick(50); };
    await go("/create"); expect(screen.getByTestId("token-picker")).toBeTruthy(); await go(`/create?mint=${good}`); expect(screen.queryByTestId("token-picker")).toBeNull(); expect(text("launch-token")).toContain("BONK"); window.history.replaceState(null, "", "/");
  });
});

describe("the lock of the insurance stake", () => {
  afterEach(() => { up.stake = false; });
  it("the approvals say that the lock ends another app's permission on the test USDC; without a lock they say nothing of it", async () => {
    const ENDS = "any permission another app has to spend your test USDC ends with it";
    up.stake = true; await picked(); expect(text("launch-why")).toContain(ENDS); cleanup();
    up.stake = false; await picked(); expect(text("launch-why")).not.toContain(ENDS);
  });
  it("there: the page says who holds the stake and until when, asks for no approval more, and the press carries what was said", async () => {
    up.stake = true; await picked(); const page = document.body.textContent!;
    expect(text("launch-pay")).toContain("can be lost, like the vault; locked in too"); expect(text("launch-buffer-effect")).toContain("The program holds what you start with in the insurance fund until the market has ended and is settled, or until 7 days after a public notice and nobody has a position."); expect(page).not.toMatch(/insurance fund stays in while the market runs|What you put in at launch stays in/);
    expect(text("launch-approvals")).toBe("1 wallet approval"); h.flow.mockResolvedValue({ market: key().toBase58(), record: key().toBase58(), state: {}, signatures: [] }); fireEvent.click(submit()); await tick(10); expect(h.flow.mock.calls[0]![1]).toMatchObject({ stakeLocked: true }); expect(screen.getByTestId("launch-done")).toBeTruthy(); expect(screen.queryByTestId("done-plain-stake")).toBeNull();
  });
  it("said, and the stake went in without it: the page of the open market says so", async () => {
    up.stake = true; await picked(); h.flow.mockResolvedValue({ market: key().toBase58(), record: key().toBase58(), state: {}, signatures: [], plainStake: true }); fireEvent.click(submit()); await tick(10); expect(text("done-plain-stake")).toBe("Your insurance stake went in without the program's lock. It stays in while the market runs, a rule of this site for now.");
  });
  it("the stake cannot go into the lock: one question with two answers, and nothing goes on by itself", async () => {
    up.stake = true; const record = key().toBase58(), answer = { finish: false }, ask = (of: string | null) => Object.assign(new LockAsk(of), { answer });
    for (const [of, later] of [[record, "Stop here, finish later"], [null, "Stop here, launch later"]] as const) {
      h.flow.mockReset(); await picked(); h.flow.mockRejectedValueOnce(ask(of)); fireEvent.click(submit()); await tick(10);
      expect(text("launch-error")).toBe(`BONK: ${askNoLock(of !== null)}`); expect(text("launch-ask-unlocked")).toBe("Stake without the lock"); expect(text("launch-ask-stop")).toBe(later); expect(screen.getByTestId("launch-ask").querySelectorAll("button")).toHaveLength(2);
      await tick(60_000); expect(h.flow).toHaveBeenCalledTimes(1);
      fireEvent.click(screen.getByTestId("launch-ask-stop")); await tick(10); expect(screen.queryByTestId("launch-ask")).toBeNull(); expect(screen.queryByTestId("launch-error")).toBeNull(); expect(h.flow).toHaveBeenCalledTimes(1); cleanup();
      h.flow.mockReset(); await picked(); h.flow.mockRejectedValueOnce(ask(of)); fireEvent.click(submit()); await tick(10); expect(h.flow.mock.calls[0]![1]).not.toHaveProperty("plainOk");
      h.flow.mockResolvedValue({ market: key().toBase58(), record: key().toBase58(), state: {}, signatures: [], plainStake: true }); const yes = screen.getByTestId("launch-ask-unlocked"); fireEvent.click(yes); fireEvent.click(yes); await tick(10);
      expect(h.flow).toHaveBeenCalledTimes(2); const sent = h.flow.mock.calls[1]![1]; expect(sent).toMatchObject({ plainOk: answer, stakeLocked: true, mint: good }); expect(sent.resume?.toBase58()).toBe(of ?? undefined); expect(text("done-plain-stake")).toContain("without the program's lock"); cleanup();
    }
  });
  it("a launch that goes on: the lock is spoken of only where its stake can still go into it", async () => {
    up.stake = true; const chose = { spreadBps: "100", lpAmount: "70000000", bufAmount: "50000000" }, of = (state: object) => ({ launch: { record: key().toBase58(), market: key().toBase58(), mint: key().toBase58(), symbol: "WIF", chose }, state, unsure: false });
    for (const [state, can] of [[{ stage: "made" }, true], [{ stage: "market", lockReady: true }, true], [{ stage: "market" }, false]] as const) {
      h.unfinished = [of(state)]; h.flow.mockClear(); h.flow.mockReturnValue(new Promise(() => {})); await open(); await tick(20); expect(text("launch-finish-costs").includes("The program holds what you start with")).toBe(can); fireEvent.click(screen.getByTestId("launch-finish")); await tick(20); expect("stakeLocked" in (h.flow.mock.calls[0]![1] as object)).toBe(can); cleanup();
    }
  });
  /** a press whose answer is the question, on a page that has the lock */
  const questioned = async (of: string | null = key().toBase58()) => {
    up.stake = true; h.flow.mockRejectedValueOnce(Object.assign(new LockAsk(of), { answer: { finish: false } })); const r = await picked(); fireEvent.click(submit()); await tick(10); expect(screen.getByTestId("launch-ask")).toBeTruthy(); return r;
  };
  const put = (id: string, value: string) => { const box = screen.getByTestId(id); fireEvent.change(box, { target: { value } }); fireEvent.blur(box); };
  const BOXES = ["launch-lp", "launch-buffer", "launch-spread", "launch-maxlev"], DIALS = ["dial-liquidity", "dial-buffer", "dial-spread", "dial-lev"];
  const locked = () => [...BOXES.map((id) => (screen.getByTestId(id) as HTMLInputElement).disabled), ...DIALS.map((d) => screen.getByTestId(`${d}-knob`).getAttribute("aria-disabled") === "true")];
  it("while the question stands the numbers are locked; with its answer to stop they are free again", async () => {
    await questioned(); expect(locked()).toEqual(Array(8).fill(true));
    fireEvent.click(screen.getByTestId("launch-ask-stop")); await tick(10); expect(locked()).toEqual(Array(8).fill(false));
  });
  it("the tick of a copied name is locked with them", async () => {
    flags = ["copycat", "unverified"]; up.stake = true; h.flow.mockRejectedValueOnce(Object.assign(new LockAsk(null), { answer: { finish: false } })); await picked();
    fireEvent.click(screen.getByTestId("launch-mint-tick")); fireEvent.click(submit()); await tick(10); expect(screen.getByTestId("launch-ask")).toBeTruthy(); expect((screen.getByTestId("launch-mint-tick") as HTMLInputElement).disabled).toBe(true);
  });
  it("numbers that were changed under another wallet take the question with them", async () => {
    const r = await questioned(), mine = h.wallet, again = async () => { r.rerender(<SWRConfig value={{ provider: () => new Map() }}><LaunchTokenPanel ctx={ctx} usdcBalance={5_000n * U} /></SWRConfig>); await tick(10); };
    h.wallet = { ...mine, publicKey: key() }; await again(); expect(screen.queryByTestId("launch-ask")).toBeNull();
    h.wallet = mine; await again(); expect(screen.getByTestId("launch-ask")).toBeTruthy(); // nothing changed: it still stands
    h.wallet = { ...mine, publicKey: key() }; await again(); fireEvent.change(screen.getByTestId("launch-lp"), { target: { value: "900" } });
    h.wallet = mine; await again(); expect(screen.queryByTestId("launch-ask")).toBeNull(); expect(text("launch-error")).toMatch(/^The numbers on this page are no longer those of your BONK launch/); expect(h.flow).toHaveBeenCalledTimes(1);
  });
  describe("the question and the page around it", () => {
    const chose = { spreadBps: "100", lpAmount: "1000000000", bufAmount: "50000000" }, record = key().toBase58();
    /** the one launch that waits, of another token than the one on the page */
    const waits = (o: object = {}) => { up.stake = true; h.unfinished = [{ launch: { record, market: key().toBase58(), mint: other, symbol: "WIF", chose }, state: { stage: "market", lockReady: true, ...o }, unsure: false }]; };
    const asks = (of: string | null, unpriced = true) => h.flow.mockRejectedValueOnce(Object.assign(new LockAsk(of, unpriced), { answer: { finish: !!of } }));
    const page = (p: object = {}) => <SWRConfig value={{ provider: () => new Map() }}><LaunchTokenPanel ctx={ctx} usdcBalance={5_000n * U} {...p} /></SWRConfig>;
    const stands = () => { expect(text("launch-error")).toBe(`WIF: ${askNoLock(true, true)}`); expect(screen.getByTestId("launch-ask")).toBeTruthy(); }, lastSent = () => h.flow.mock.calls.at(-1)![1] as { choices: { lpAmount: bigint }; resume?: { toBase58(): string }; plainOk?: object };
    it("a question about a launch that waits stays while a token is picked, its pools are checked, numbers are changed and the token is left", async () => {
      waits(); await open(); await tick(20); asks(record); fireEvent.click(screen.getByTestId("launch-finish")); await tick(20); stands();
      let answer!: () => void; offers.push(() => new Promise((ok) => { answer = () => ok(json({ status: "exists", feed, mint: good, symbol: "BONK", displaySymbol: "1MBONK", unitExp: -12, tier: "thin", flags, oiCapUsd: 5_000, spreadBps: 200, priceUsd: 0.000023 })); }));
      await search("bonk"); fireEvent.click(screen.getByTestId(`token-pick-${good}`)); await tick(50); stands(); answer(); await tick(50); stands();
      expect(locked()).toEqual(Array(8).fill(false)); put("launch-lp", "900"); await tick(10); stands(); // these are not its numbers
      fireEvent.click(screen.getByTestId("launch-change")); await tick(20); stands();
      h.flow.mockReturnValue(new Promise(() => {})); fireEvent.click(screen.getByTestId("launch-ask-unlocked")); await tick(20); expect(lastSent()).toMatchObject({ choices: { lpAmount: 1_000n * U }, plainOk: { finish: true } }); expect(lastSent().resume?.toBase58()).toBe(record);
    });
    it("the question names what the yes sends, and the card of that launch shows the same, whatever the wallet holds by now", async () => {
      waits(); const r = await open({ usdcBalance: 450n * U }); await tick(20); expect(screen.getByTestId(`launch-unfinished-${record}`).textContent).toContain("Finish: 400 USDC vault, 50 USDC insurance");
      asks(record); fireEvent.click(screen.getByTestId("launch-finish")); await tick(20); r.rerender(page({ usdcBalance: 5_000n * U })); await tick(20);
      expect(text("launch-ask-sends")).toBe("Staking without the lock sends 400 USDC into the vault and 50 USDC into the insurance fund; spread 1%, leverage automatic.");
      expect(screen.getByTestId(`launch-unfinished-${record}`).textContent).toContain("Finish: 400 USDC vault, 50 USDC insurance"); expect(screen.getByTestId(`launch-unfinished-${record}`).textContent).toContain("You chose 1,000, your wallet had less.");
      h.flow.mockReturnValue(new Promise(() => {})); fireEvent.click(screen.getByTestId("launch-ask-unlocked")); await tick(20); expect(lastSent().choices.lpAmount).toBe(400n * U); cleanup();
      // answered with "stop": the card counts with the wallet of now again
      h.flow.mockReset(); const s2 = await open({ usdcBalance: 450n * U }); await tick(20); asks(record); fireEvent.click(screen.getByTestId("launch-finish")); await tick(20); s2.rerender(page({ usdcBalance: 5_000n * U })); await tick(20); fireEvent.click(screen.getByTestId("launch-ask-stop")); await tick(10); expect(screen.getByTestId(`launch-unfinished-${record}`).textContent).toContain("Finish: 1,000 USDC vault");
    });
    it("the tick of a copied name stays as it was pressed while the launch runs", async () => {
      flags = ["copycat", "unverified"]; up.stake = true; await picked(); fireEvent.click(screen.getByTestId("launch-mint-tick")); h.flow.mockReturnValue(new Promise(() => {})); fireEvent.click(submit()); await tick(10); expect((screen.getByTestId("launch-mint-tick") as HTMLInputElement).disabled).toBe(true);
    });
    it("a question of the launch on the page stays when its token is left and picked again, also while the token is asked about", async () => {
      up.stake = true; h.flow.mockReset(); h.unfinished = []; asks(record, true); await picked(); fireEvent.click(submit()); await tick(10); const sent = h.flow.mock.calls[0]![1] as { choices: object };
      fireEvent.click(screen.getByTestId("launch-change")); await tick(10); expect(screen.getByTestId("launch-ask")).toBeTruthy();
      await search("bonk"); fireEvent.click(screen.getByTestId(`token-pick-${good}`)); await tick(50); expect(screen.getByTestId("launch-ask")).toBeTruthy(); expect(text("launch-error")).not.toContain("taken back");
      fireEvent.click(screen.getByTestId("launch-ask-unlocked")); await tick(10); expect(h.flow).toHaveBeenCalledTimes(2); expect((h.flow.mock.calls[1]![1] as { choices: object }).choices).toEqual(sent.choices);
    });
    it("a question of the launch on the page whose numbers are no longer shown goes with a word, and with the time that is left", async () => {
      for (const of of [record, null]) {
        up.stake = true; h.flow.mockReset(); h.unfinished = []; asks(of, !!of); const r = await picked(); fireEvent.click(submit()); await tick(10); const mine = h.wallet;
        h.wallet = { ...mine, publicKey: key() }; r.rerender(page()); await tick(10); put("launch-lp", "900"); h.wallet = mine; r.rerender(page()); await tick(10);
        expect(screen.queryByTestId("launch-ask")).toBeNull(); expect(h.flow).toHaveBeenCalledTimes(1);
        expect(text("launch-error")).toBe(of ? "The numbers on this page are no longer those of your BONK launch, so its question was taken back and no USDC was sent. Press Finish launch and it is asked again. A market without a price can be closed by anybody after a time, and then it cannot be finished: finish it soon." : "The numbers on this page are no longer those of your BONK launch, so its question was taken back and no USDC was sent. Press Launch again."); cleanup();
      }
    });
    it("leaving the token keeps the question of a market that is made; where nothing is made yet, nothing is left to ask", async () => {
      for (const of of [record, null]) {
        up.stake = true; h.flow.mockReset(); asks(of, !!of); await picked(); fireEvent.click(submit()); await tick(10); fireEvent.click(screen.getByTestId("launch-change")); await tick(10);
        expect(!!screen.queryByTestId("launch-ask")).toBe(!!of); if (of) expect(text("launch-error")).toBe(`BONK: ${askNoLock(true, true)}`); else expect(screen.queryByTestId("launch-error")).toBeNull(); cleanup();
      }
    });
    const gone = () => new LaunchPaused(PRICE_GONE, { cause: new EngineRefusal(300, "old", "x", new Error("x")) });
    /** Finish, the question, the yes, and the price is gone */
    const agreed = async () => { asks(record); fireEvent.click(screen.getByTestId("launch-finish")); await tick(20); h.flow.mockRejectedValueOnce(gone()); fireEvent.click(screen.getByTestId("launch-ask-unlocked")); await tick(20); expect(text("launch-error")).toBe(PRICE_GONE); h.flow.mockClear(); };
    const SAYS = "The lock is tried again. Where it cannot take your insurance stake, that goes in without it, as you said.", finish = async () => { fireEvent.click(screen.getByTestId("launch-finish")); await tick(20); }, plainOks = () => h.flow.mock.calls.map(([, a]) => (a as { plainOk?: object }).plainOk);
    it("a yes whose launch stopped only for the price stands for that launch: the next Finish tries the lock, and is the answer where the question would come again", async () => {
      waits(); await open(); await tick(20); expect(text("launch-finish-costs")).toContain("The program holds what you start with"); await agreed(); expect(text("launch-finish-costs")).toContain(SAYS); expect(text("launch-finish-costs")).not.toContain("The program holds what you start with");
      asks(record); h.flow.mockRejectedValueOnce(gone()); await finish(); expect(plainOks()).toEqual([undefined, { finish: true }]); expect(lastSent().resume?.toBase58()).toBe(record); expect(screen.queryByTestId("launch-ask")).toBeNull(); expect(text("launch-error")).toBe(PRICE_GONE); // ... and it still stands
      h.flow.mockClear(); h.flow.mockRejectedValueOnce(gone()); await finish(); expect(plainOks()).toEqual([undefined]); expect(text("launch-finish-costs")).toContain(SAYS); // the lock was not in the way this time
      h.flow.mockRejectedValueOnce(new Error("User rejected the request.")); await finish(); expect(text("launch-finish-costs")).not.toContain(SAYS); // any other stop ends it
      h.flow.mockClear(); asks(record); await finish(); expect(h.flow).toHaveBeenCalledTimes(1); expect(screen.getByTestId("launch-ask")).toBeTruthy();
    });
    it("where the lock takes the stake by then, it goes there and nothing else is sent", async () => {
      waits(); await open(); await tick(20); await agreed(); h.flow.mockResolvedValueOnce({ market: key().toBase58(), record, state: {}, signatures: [] }); await finish(); expect(plainOks()).toEqual([undefined]); expect(h.flow.mock.calls[0]![1]).toMatchObject({ stakeLocked: true });
    });
    it("the yes was for the numbers that the question named: with another stake, vault, spread or leverage the next Finish asks again", async () => {
      // a launch whose numbers are not in this browser goes with the page's; its spread is then always the widest (the row below has that one)
      const typed = async (change: () => void, same: boolean) => {
        h.flow.mockReset(); waits(); delete (h.unfinished[0] as { launch: { chose?: object } }).launch.chose; await picked(); await tick(20); put("launch-buffer", "200"); put("launch-lp", "900"); put("launch-maxlev", "5"); await tick(10); await agreed(); change(); await tick(20);
        expect(text("launch-finish-costs")!.includes(SAYS)).toBe(same); asks(record); h.flow.mockReturnValue(new Promise(() => {})); await finish(); expect(plainOks()).toEqual(same ? [undefined, { finish: true }] : [undefined]); expect(!!screen.queryByTestId("launch-ask")).toBe(!same); cleanup();
      };
      await typed(() => {}, true); await typed(() => put("launch-buffer", "300"), false); await typed(() => put("launch-lp", "800"), false); await typed(() => put("launch-maxlev", "4"), false);
    });
    it("... each of them counts", () => {
      const c = { lpAmount: 1_000n * U, bufAmount: 50n * U, spreadBps: 100n }, all = [c, { ...c, lpAmount: 999n * U }, { ...c, bufAmount: 51n * U }, { ...c, spreadBps: 101n }, { ...c, maxLevX100: 500n }, { ...c, maxLevX100: 400n }].map(numbersOf);
      expect(new Set(all).size).toBe(6); expect(numbersOf({ ...c })).toBe(all[0]);
    });
    it("... and for that vault: where the wallet allows a larger one by then, the next Finish asks again", async () => {
      for (const more of [false, true]) {
        h.flow.mockReset(); waits(); const r = await open({ usdcBalance: 450n * U }); await tick(20); await agreed(); if (more) { r.rerender(page({ usdcBalance: 5_000n * U })); await tick(20); } expect(text("launch-finish-costs")!.includes(SAYS)).toBe(!more);
        asks(record); h.flow.mockReturnValue(new Promise(() => {})); await finish(); expect(plainOks(), `${more}`).toEqual(more ? [undefined] : [undefined, { finish: true }]); expect(!!screen.queryByTestId("launch-ask")).toBe(more); expect(lastSent().choices.lpAmount).toBe(more ? 1_000n * U : 400n * U); cleanup();
      }
    });
    it("a yes that stands says nothing of the lock where the press does not try it", async () => {
      waits({ lockReady: false }); await open(); await tick(20); await agreed(); expect(text("launch-finish-costs")).not.toContain("The lock is tried again");
    });
    it("without a yes, a stop for the price leaves the next Finish to ask", async () => {
      waits(); await open(); await tick(20); h.flow.mockRejectedValueOnce(gone()); await finish(); h.flow.mockClear(); asks(record); await finish(); expect(h.flow).toHaveBeenCalledTimes(1); expect(screen.getByTestId("launch-ask")).toBeTruthy();
    });
  });
  it("while the yes runs, the page does not say that the program holds the stake", async () => {
    for (const of of [key().toBase58(), null]) {
      await questioned(of); expect(text("launch-pay")).toContain("locked in too");
      h.flow.mockReturnValue(new Promise(() => {})); fireEvent.click(screen.getByTestId("launch-ask-unlocked")); await tick(10);
      expect(text("launch-pay")).toContain("stays in while the market runs, a rule of this site for now"); expect(text("launch-pay")).not.toMatch(/locked in too|the program holds it/); cleanup();
    }
  });
  it("after the yes, the next Finish launch is the yes to what stopped it", async () => {
    const record = key().toBase58(); up.stake = true; h.flow.mockRejectedValueOnce(Object.assign(new LockAsk(record), { answer: { finish: false } })); await picked();
    h.flow.mockRejectedValueOnce(new LaunchPaused(byFinish(JUST_OPENED))); fireEvent.click(submit()); await tick(10);
    h.unfinished = [{ launch: { record, market: key().toBase58(), mint: good, symbol: "BONK", chose: { spreadBps: "100", lpAmount: "70000000", bufAmount: "50000000" } }, state: { stage: "made" }, unsure: false }];
    fireEvent.click(screen.getByTestId("launch-ask-unlocked")); await tick(20); expect(text("launch-error")).toBe(byFinish(JUST_OPENED));
    h.flow.mockReturnValue(new Promise(() => {})); fireEvent.click(screen.getByTestId("launch-finish")); await tick(20); expect(h.flow.mock.calls[2]![1]).toMatchObject({ another: true });
  });
  it("a Finish that stopped because the page had not read the lock has the rules read again", async () => {
    up.again.mockClear(); h.flow.mockRejectedValueOnce(new LaunchPaused(LOCK_UNSEEN)); await picked(); fireEvent.click(submit()); await tick(10); expect(up.again).toHaveBeenCalledTimes(1);
  });
  it("not there, or not known: the words and the press of before", async () => { await picked(); expect(text("launch-pay")).toContain("stays in while the market runs, a rule of this site for now"); h.flow.mockResolvedValue({ market: key().toBase58(), record: key().toBase58(), state: {}, signatures: [] }); fireEvent.click(submit()); await tick(10); expect(h.flow.mock.calls[0]![1]).not.toHaveProperty("stakeLocked"); });
});

describe("what a creator reads before paying (creator-first-0101)", () => {
  const SPLIT = { protocolBps: 2_000n, bufferBps: 1_600n, liquidityBps: 4_800n, bufDelay: 1n, bufCooldown: 1n };
  const LOCK = "You can take your money out 7 days after you press Give notice on your market's page, once nobody holds a position.";
  /** what stands on the page with nothing opened */
  const inSight = () => { const page = screen.getByTestId("launch-panel").cloneNode(true) as HTMLElement; page.querySelectorAll('details, [popover]').forEach((d) => d.remove()); return page.textContent!; };
  it("'You earn' stands in the box of 'You pay', with the figure that Details hold", async () => {
    h.split = SPLIT; await picked(); const net = text("launch-earn-net")!; expect(net).toMatch(/^\+\$\d+\.\d\d$/);
    expect(text("launch-pay")).toContain(`You earn${net}per $1,000 traders open, mostly into your vault`); expect(text("launch-pay")).toContain("Counted before the price moves."); expect(screen.getByTestId("launch-pay").closest("details")).toBeNull();
    fireEvent.change(screen.getByTestId("launch-spread"), { target: { value: "3" } }); await tick(1); expect(text("launch-earn-net")).not.toBe(net); expect(text("launch-pay")).toContain(text("launch-earn-net")!);
  });
  it("the fee split is not read: no figure is made up", async () => { await picked(); expect(text("launch-pay")).toContain("You earn–"); expect(text("launch-pay")).not.toMatch(/\+\$\d/); });
  it("the lock is said once, in one sentence, beside what can be lost", async () => {
    up.stake = true; onTestFinished(() => { up.stake = false; }); await picked();
    expect(text("launch-risk")).toBe(`Traders can win all of your vault. ${LOCK}`);
    expect(inSight().match(/7 days/g)).toHaveLength(1);
  });
  it("the SOL a wallet must hold: a wallet that signs one step at a time needs 0.01 more, and is told", async () => {
    await picked(); const both = /\+ up to ([\d.]+) SOL setup, not returned/.exec(text("launch-pay")!)![1]!; expect(text("launch-pay")).not.toContain("Your wallet needs"); cleanup();
    h.wallet = { publicKey: me, signTransaction: async (t: unknown) => t }; await picked();
    expect(text("launch-pay")).toContain(`Your wallet needs ${(Number(both) + 0.01).toFixed(3)} SOL, as it signs one step at a time`);
  });
  it("too little SOL: what the wallet has and what it needs", async () => {
    const low = { conn: { getBalance: async () => 4_000_000 }, dep: { launcher: {}, pushFeed: {} } } as never;
    await picked({ ctx: low }); const need = /\+ up to ([\d.]+) SOL setup/.exec(text("launch-pay")!)![1]!;
    expect(text("launch-low-sol")).toBe(`Not enough devnet SOL for setup: you have 0.004, your wallet needs ${need}.`);
  });
  it("too little SOL while the token is still being checked: the check may add to the setup, so the figure is 'at least'", async () => {
    offers.push(() => new Promise<Response>(() => {}));
    await picked({ ctx: { conn: { getBalance: async () => 4_000_000 }, dep: { launcher: {}, pushFeed: {} } } as never });
    await vi.waitFor(() => expect(text("launch-low-sol")).toMatch(/^Not enough devnet SOL for setup: you have 0\.004, your wallet needs at least [\d.]+\.$/));
  });
  it("a wallet that signs one step at a time is not let start with too little: a later step would be refused with the first ones paid", async () => {
    const low = { conn: { getBalance: async () => 4_000_000 }, dep: { launcher: {}, pushFeed: {} } } as never;
    h.wallet = { publicKey: me, signTransaction: async (t: unknown) => t }; await picked({ ctx: low }); await tick(20);
    expect(submit().disabled).toBe(true); expect(submit().textContent).toContain("Not enough devnet SOL");
  });
  it("finishing a launch: what it costs and what the wallet must hold are two figures, as the press counts them at each stage", async () => {
    const record = key().toBase58(), market = key().toBase58(), one = { publicKey: me, signTransaction: async (t: unknown) => t }, both = h.wallet; up.stake = true; onTestFinished(() => { up.stake = false; });
    const card = async (state: object) => { h.unfinished = [{ launch: { record, market, mint: good, symbol: "BONK" }, state, unsure: false }]; await open(); await tick(20); const t = text("launch-finish-costs")!; cleanup(); return t; };
    for (const wallet of [both, one]) for (const stage of ["made", "market", "priced"] as const) {
      h.wallet = wallet; const t = await card({ stage, buffered: stage !== "made", lockReady: false }), { needs } = launchSol(RENT_PER_BYTE, stage, stage === "made"), floor = wallet === one || stage === "priced";
      expect(t, stage).toContain(`+ up to ${solUp(needs)} setup, not returned`);
      if (floor) expect(t, stage).toContain(`Your wallet needs ${solUp(needs + SOL_FLOOR_LAMPORTS)}; what is not used stays in it.`); else expect(t, stage).not.toContain("Your wallet needs");
    }
    // one that only the chain knows has its price already
    h.wallet = both; h.unfinished = []; await open({ unopened: [{ record, market, mint: good, symbol: "BONK" }] }); await tick(20); const { needs } = launchSol(RENT_PER_BYTE, "priced");
    expect(text("launch-finish-costs")).toContain(`+ up to ${solUp(needs)} setup`); expect(text("launch-finish-costs")).toContain(`Your wallet needs ${solUp(needs + SOL_FLOOR_LAMPORTS)};`);
  });
  it("a search with nothing to pick says that this site makes no token", async () => {
    const NONE = "No token yet? This site does not make one: a market needs a token that already trades on Solana Mainnet.";
    await open(); await search("bonk"); expect(text("token-none-yet")).toBeNull();
    await search(bad); expect(text("token-none-yet")).toBe(NONE);
    await search("q".repeat(40)); expect(text("token-none-yet")).toBe(NONE);
  });
});
