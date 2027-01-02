// @vitest-environment happy-dom
/**
 * What the creator started a market with stays in its insurance fund while the market runs, as this site shows it: on the pages and in the box that asks for money.
 * The amounts are the fund's: a receipt of $300 of which $200 came in at the launch. The chain is two accounts read by address: the market's settings at (market, wallet) and the market.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { SWRConfig } from "swr";
import { Keypair, PublicKey } from "@solana/web3.js";
import { tradingStateOf } from "@/lib/engine/addons/views/enable";
import { fundingView, PREM_ZERO } from "@/lib/engine/addons/views/funding";
import { visibleItems, type MarketItem } from "@/lib/engine/addons/views/read";
import type { RelayCfg } from "@/lib/engine/addons/views/types";
import { fixtureLimits } from "./limits-fixture";
import { companions } from "@percolator/lean";

const h = vi.hoisted(() => ({ stakes: [] as unknown[], asked: [] as unknown[], events: [] as unknown[] | null, items: [] as unknown[], now: null as unknown, core: null as unknown, madeBy: null as unknown, down: false, lost: [] as unknown[], theirs: [] as string[], blank: false, taken: 0, slot: 1040 }));
const U = 1_000_000n, me = Keypair.generate().publicKey, key = () => Keypair.generate().publicKey, market = key(), M = market.toBase58(), W = me.toBase58(), RISK = key(), CORE = key();
/** the chain as the rule reads it. Settings that were made carry the program's mark; an account anybody can leave at the address holds zeros */
const SETTINGS = Buffer.concat([Buffer.from("PLRC"), Buffer.alloc(468)]);
const conn = {
  getSlot: async () => h.slot,
  getMultipleAccountsInfo: async ([settings, at]: PublicKey[]) => {
    if (h.down) throw new Error("429");
    const made = !!h.madeBy && !h.theirs.includes(at!.toBase58()) && settings!.equals(companions.riskController.deriveRiskCfg(RISK, at!, h.madeBy as PublicKey)[0]);
    return [made ? { owner: RISK, data: h.blank ? Buffer.alloc(472) : SETTINGS } : null, h.core ? { owner: CORE, data: Buffer.alloc(1) } : null];
  },
};
const ctx = { conn, dep: { risk: { program: RISK } }, lean: { deployment: { programs: { percolator: CORE, insuranceModule: me }, dex: me }, client: { vaultAccounts: async () => ({ mint: me }) } } } as never;
vi.mock("@percolator/lean", async (orig) => ({ ...(await orig<object>()), parseMarket: () => h.core, readStake: async () => ({ stake: h.now ?? h.stakes[0] }), poolRequestIxs: async (_c: unknown, _k: unknown, a: { shares?: bigint }) => { h.asked.push(a.shares ?? "all"); return []; }, poolWithdrawIxs: async () => { h.taken++; return []; }, insCloseReceipt: () => null }));
vi.mock("@/lib/engine/addons/my-money", () => ({ readBuffers: async (_c: unknown, _w: unknown, unread: () => void = () => {}) => { h.lost.forEach(() => unread()); return h.stakes; } }));
vi.mock("@/lib/engine/indexer-url", () => ({ indexerUrl: () => "https://history.test" }));
vi.mock("next/navigation", () => ({ useParams: () => ({ market: M }), useRouter: () => ({ push: () => {} }), usePathname: () => "/stake" }));
vi.mock("@/hooks/useWalletCompat", () => ({ useWalletCompat: () => ({ publicKey: me, connected: true }), useConnectionCompat: () => ({ connection: null }) }));
vi.mock("@/lib/engine/addons/context", async (orig) => ({ ...(await orig<object>()), runPlan: async (_d: unknown, _l: string, plan: () => Promise<unknown>) => { await plan(); return { signature: "s" }; } }));
vi.mock("@/lib/engine/addons/buffer", async (orig) => ({ ...(await orig<object>()), readBuffer: async () => ({ money: 200_000_000n, closed: false, withdrawDelaySlots: 150n, cooldownSlots: 0n }) }));
vi.mock("@/lib/engine/addons/views/stake", async (orig) => ({ ...(await orig<object>()), readFunds: async () => ({ funds: [{ market: new (await import("@solana/web3.js")).PublicKey(M), money: 200_000_000n, shut: null, shareBps: null, payer: null, withdrawDelaySlots: 150n, cooldownSlots: 0n }], unread: 0 }) }));
vi.mock("@/lib/engine/addons/views/lp-withdraw", async (orig) => ({ ...(await orig<object>()), readLiquidity: async () => null }));
vi.mock("@/components/lean/app/pages/portfolio/names", () => ({ useNamed: () => (k: string) => ({ name: h.theirs.includes(k) ? "N" : "M", mint: null, listed: true, per: 1n }) }));
vi.mock("@/components/wallet/ConnectButton", () => ({ ConnectButton: () => null }));
vi.mock("@/components/lean/app/LeanAppProvider", () => ({
  useLeanApp: () => ({ adapter: {}, info: { quoteDecimals: 6 }, error: null, connection: {}, addons: { loaded: true, caps: {}, ctx, error: null } }),
  useLeanMarkets: () => ({ items: h.items, lpResults: [], pressCount: 0, busy: null, status: null, actionError: null, loaded: true, addonsError: null, error: null }),
  useLeanAccount: () => ({ actions: { busy: null }, wallet: me, quoteDecimals: 6, vault: null, tokenBalance: 0n }),
}));
import { BufferBlock, BufferPanel } from "@/components/lean/addons/BufferPanel";
import { LaunchRisk } from "@/components/lean/addons/LaunchSettings";
import LeanMyMarkets from "@/components/lean/app/pages/LeanMyMarkets";
import LeanStake from "@/components/lean/app/pages/LeanStake";
import LeanCreatorMarket from "@/components/lean/app/pages/LeanCreatorMarket";
import { MarketInfo } from "@/components/lean/app/trade/MarketInfo";
import OwnerNotices from "@/components/lean/app/OwnerNotices";
import { __forgetTypedForTest } from "@/hooks/lean/useTypedAmount";
import { planBufferAsk } from "@/lib/engine/addons/buffer";

const stake = (dollars: bigint, money = dollars, asked?: bigint, most = asked, address = key()) => {
  const shares = dollars * U - 1_000n;
  return { address, receipt: { shares }, pool: { market, withdrawDelaySlots: 150n, cooldownSlots: 0n, slot: 1_000n, cash: money * U, money: money * U, pool: { totalShares: dollars * U } }, worth: (shares * money) / dollars, cooldownUntil: 0n, request: asked === undefined ? null : { shares: asked, most: most!, unlockSlot: 900n } };
};
const paid = (amount: bigint, slot: number) => ({ kind: "buffer_deposit", amount: `${amount}`, slot, ix_index: 0, actor: W, slab_address: M });
const fm = { markPrice: 100n * U, lastOracleSlot: 1000n, maxMoveBps: 5n, fundingCfg: 100n << 16n | 100n << 32n, maxOi: 1_000_000n, oiLong: 5n, oiShort: 5n, rawBasisLong: 5n, rawBasisShort: 5n, activeLegs: 2n, maxStaleness: 600n, premiumRaw: PREM_ZERO };
const relay = { mode: 1, version: 3, fundCarry: 0n, carrySign: 0, halt: 0, multBps: 10_000n, minFundDt: 0n, cumFundE6: 0n, crankCount: 0n, lastPushSlot: 0n } as unknown as RelayCfg;
const running = (o: Partial<MarketItem> = {}): MarketItem => ({
  address: market, label: "M", markPrice: 100n * U, funding: fundingView(relay, fm, 1040n), relayCfg: PublicKey.default, limits: null, limitsInput: fixtureLimits, coreState: fm as never, status: 0,
  riskCfg: key(), position: null, nowSlot: 300n, creator: me, launchedBy: me, record: null, trading: tradingStateOf({ cfg: { lpAuth: me }, lpEquity: 1_000n * U }), margins: { imBps: 1000n, mmBps: 500n, tradeFeeBps: 10n }, ...o,
});
const page = (el: React.ReactElement) => render(<SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0, shouldRetryOnError: false }}>{el}</SWRConfig>);
/** `own` is what the pages of the judged head said of the market; the panel now reads it itself and takes no such thing */
const panel = () => page(<BufferPanel {...({ ctx, wallet: me, market, own: "runs" } as never as React.ComponentProps<typeof BufferPanel>)} />);
const block = () => page(<BufferBlock {...({ ctx, wallet: me, market, balance: 500n * U, own: "runs" } as never as React.ComponentProps<typeof BufferBlock>)} />);
const none = { oiLong: 0n, oiShort: 0n, rawBasisLong: 0n, rawBasisShort: 0n, activeLegs: 0n };
const core = (o: object = {}) => ({ ...fm, status: 0, ...o });
beforeEach(() => {
  h.stakes = []; h.asked = []; h.events = []; h.items = []; h.now = null; h.core = core(); h.madeBy = me; h.down = false; h.lost = []; h.theirs = []; h.blank = false; h.taken = 0; h.slot = 1040; __forgetTypedForTest();
  vi.stubGlobal("fetch", async (u: string) => (String(u).includes("buffer_deposit") ? (h.events ? new Response(JSON.stringify({ events: h.events })) : new Response("", { status: 500 })) : new Response(JSON.stringify({ events: [] }))));
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });
const settled = () => new Promise((r) => setTimeout(r, 40));
const box = (v: string) => fireEvent.change(screen.getByTestId("buffer-out-amount"), { target: { value: v } }), go = () => screen.getByTestId("buffer-out-submit") as HTMLButtonElement;
const row = () => screen.getByTestId("buffer-row").textContent ?? "";
const staysSays = async (part: string) => waitFor(() => expect(screen.getByTestId("buffer-stays").textContent).toContain(part));
const noAsk = async () => { await settled(); expect(screen.queryByTestId("buffer-ask")).toBeNull(); };
/** the box that takes money in */
const inBox = async () => { fireEvent.click(await screen.findByTestId("buffer-deposit")); return screen.getByTestId("buffer-in-box").textContent ?? ""; };
const started = [paid(200n * U, 5)];

describe("what a creator sees of their own stake", () => {
  it("the starting stake: no Withdraw; what the site does and whose rule it is stand under the figure; nothing is called locked", async () => {
    h.stakes = [stake(200n)]; h.events = started; panel();
    await staysSays("$199.99 stays in while the market runs. A rule of this site for now."); await noAsk(); expect(document.body.innerHTML).not.toMatch(/locked/i);
    expect(row()).toContain("A rule of this site for now: the program does not hold it.");
  });
  it("with more on top, the box gives at most what is above the starting stake, and asks for no more shares than that", async () => {
    h.stakes = [stake(300n)]; h.events = [paid(200n * U, 5), paid(100n * U, 9)]; panel();
    await staysSays("$199.99 stays in"); fireEvent.click(await screen.findByTestId("buffer-ask")); expect(screen.getByTestId("buffer-out-box").textContent).toContain("$100.00 of it can be withdrawn");
    box("101"); expect(go().disabled).toBe(true); expect(screen.getByTestId("buffer-out-problem").textContent).toContain("You can withdraw up to $100.00.");
    fireEvent.click(screen.getByTestId("buffer-out-max")); expect((screen.getByTestId("buffer-out-amount") as HTMLInputElement).value).toBe("100"); fireEvent.click(go());
    await waitFor(() => expect(h.asked).toEqual([100n * U]));
    await new Promise((r) => setTimeout(r, 1_600)); // the panel reads once more 1.5 s after a press: let it, while the page is there
  });
  it("a loss paid after the box was drawn: the press in the box leaves the starting money behind too", async () => {
    h.stakes = [stake(300n)]; h.events = started; panel(); await staysSays("$199.99 stays in");
    fireEvent.click(await screen.findByTestId("buffer-ask")); fireEvent.click(screen.getByTestId("buffer-out-max")); h.now = stake(300n, 299n); fireEvent.click(go());
    await waitFor(() => expect(h.asked).toEqual([99_331_107n]));
    await new Promise((r) => setTimeout(r, 1_600)); // as above: the read 1.5 s after a press
  });
  it("a loss paid between the page and the press: the shares asked for leave the starting money behind at the new price", async () => {
    const s = stake(300n); h.stakes = [s]; h.now = stake(300n, 299n); // the same receipt, a dollar lost
    await planBufferAsk(ctx, { receipt: s.address, owner: me, amount: 100n * U, shown: s.worth, had: s.receipt.shares, keep: 200n * U - 1_000n });
    expect(h.asked).toEqual([99_331_107n]);
    expect(((s.receipt.shares - 99_331_107n) * 299n) / 300n).toBeGreaterThanOrEqual(200n * U - 1_000n);
  });
  it("a loss that leaves less above the starting money than was asked for: nothing is sent, and what is said is what can be withdrawn, not what the stake pays", async () => {
    const s = stake(300n); h.stakes = [s]; h.now = stake(300n, 250n);
    await expect(planBufferAsk(ctx, { receipt: s.address, owner: me, amount: 100n * U, shown: s.worth, had: s.receipt.shares, keep: 200n * U - 1_000n })).rejects.toThrow("Only $50.00 of your stake can be withdrawn now, not $100.00. Nothing was sent.");
    expect(h.asked).toEqual([]);
  });
  it("a starting stake that gained: what it is worth above what was put in can be asked back, and no more stays in", async () => {
    h.stakes = [stake(200n, 21_500n)]; h.events = started; panel();
    await staysSays("$199.99 stays in while the market runs."); expect(await screen.findByTestId("buffer-ask")).toBeTruthy();
  });
  it("the starting stake was taken out and less put in again: all of that stays, and the deposit box had said it", async () => {
    h.stakes = [stake(50n)]; h.events = [paid(200n * U, 5), paid(50n * U, 90)]; panel();
    await staysSays("$49.99 stays in while the market runs."); await noAsk();
    expect(await inBox()).toMatch(/You can ask to withdraw what your stake here is worth above \$199\.99, what you started with; it pays .* What stays in is a rule of this site for now\./);
  });
  it("taken out altogether: before money goes in again the box says how much of it stays", async () => {
    h.events = started; block(); await waitFor(() => expect(screen.getByTestId("buffer-add-submit")).toBeTruthy());
    await waitFor(() => expect(document.body.textContent).toContain("what your stake here is worth above $199.99, what you started with"));
    expect(document.body.textContent).not.toContain("what you add on top");
  });
  it("a creator who never put anything in is told that what goes in now is what the market is started with", async () => {
    h.events = []; block(); await waitFor(() => expect(document.body.textContent).toContain("What you put in now is what you start this market with: it stays in while the market runs, a rule of this site for now."));
  });
  it("history unread: nothing is offered, and the deposit box promises nothing", async () => {
    h.stakes = [stake(300n)]; h.events = null; panel(); await staysSays("could not be read, so none of this stake is offered now"); await noAsk();
    const said = await inBox(); expect(said).toContain("What can be asked back is not read yet, and nothing is offered until it is."); expect(said).not.toContain("You can ask to withdraw");
  });
  it("while the history is being read the row says so and nothing is offered", async () => {
    h.stakes = [stake(300n)]; const f = globalThis.fetch; vi.stubGlobal("fetch", async (u: string) => (String(u).includes("buffer_deposit") ? new Promise<Response>(() => {}) : f(u))); panel();
    await staysSays("Reading what you started with. Nothing is offered until then."); await noAsk();
  });
  it("a history that could not be read is asked for again with no press, and then the part above the start is offered", async () => {
    h.stakes = [stake(300n)]; h.events = null;
    render(<SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0, errorRetryInterval: 20 }}><BufferPanel ctx={ctx} wallet={me} market={market} /></SWRConfig>);
    await staysSays("This page asks again on its own."); h.events = started; await waitFor(() => expect(screen.getByTestId("buffer-ask")).toBeTruthy(), { timeout: 4_000 });
  });
  it("a history with no deposit for a wallet that has a stake is behind, not empty: nothing is offered", async () => {
    h.stakes = [stake(300n)]; h.events = []; panel(); await staysSays("could not be read"); await noAsk();
  });
  it("the market not read: nothing is offered and the row says so", async () => {
    h.stakes = [stake(300n)]; h.events = started; h.down = true; panel(); await staysSays("The market is not read yet. Nothing is offered until it is."); await noAsk();
    expect(await inBox()).toContain("What can be asked back is not read yet");
  });
  it("a row that offers only Keep staking does not speak of withdrawing", async () => {
    h.stakes = [stake(200n, 210n, 200n * U - 1_000n, 200n * U)]; h.events = started; panel(); await staysSays("Press Keep staking.");
    expect(screen.getByTestId("buffer-keep")).toBeTruthy(); expect(screen.queryByTestId("buffer-take")).toBeNull(); expect(screen.queryByTestId("buffer-gain")).toBeNull(); expect(row()).not.toContain("withdrawing");
  });
  it("a row whose request can be taken still says what came in after it was asked for", async () => {
    h.stakes = [stake(300n, 330n, 50n * U, 50n * U)]; h.events = started; panel(); expect(await screen.findByTestId("buffer-gain")).toBeTruthy(); expect(await screen.findByTestId("buffer-take")).toBeTruthy();
  });
  it("two receipts: a request on either takes from what is above the start, and then the other offers nothing", async () => {
    const [a, b] = [key(), key()].sort((x, y) => x.toBase58().localeCompare(y.toBase58()));
    for (const order of [0, 1]) {
      const two = [stake(200n, 200n, 50n * U - 1_000n, 50n * U, a), stake(50n, 50n, undefined, undefined, b)];
      h.stakes = order ? two.reverse() : two; h.events = started; panel();
      await waitFor(() => expect(screen.getByTestId("buffer-take")).toBeTruthy()); await noAsk(); cleanup();
    }
  });
});

describe("when the rule holds, read from the market and the wallet's settings on it", () => {
  const show = async () => { h.stakes = [stake(200n)]; h.events = started; h.items = [running()]; page(<LeanStake />); await screen.findByTestId("buffer-row"); };
  const held: [string, () => void, string][] = [
    ["runs with positions open", () => {}, "while the market runs"],
    ["runs with no position and a fresh price", () => { h.core = core(none); }, "while the market runs"],
    ["has had no price for a day and positions are open", () => { h.slot = 5_000_000; }, "while the market runs"],
    ["has ended and positions are open", () => { h.core = core({ status: 1 }); }, "until the positions are closed or the market is settled"],
  ];
  it.each(held)("held: the market %s", async (_n, set, words) => { set(); await show(); await staysSays(`$199.99 stays in ${words}.`); await noAsk(); });
  const free: [string, () => void][] = [
    ["is somebody else's", () => { h.madeBy = key(); }], ["was never opened", () => { h.madeBy = null; }], ["has an empty account at my settings address, which anybody can leave there", () => { h.blank = true; }], ["is gone", () => { h.core = null; }], ["is settled", () => { h.core = core({ status: 2 }); }],
    ["has ended with no position open", () => { h.core = core({ status: 1, ...none }); }], ["has had no price for a day and nobody holds a position", () => { h.core = core(none); h.slot = 5_000_000; }],
  ];
  it.each(free)("free: the market %s", async (_n, set) => { set(); await show(); expect(await screen.findByTestId("buffer-ask")).toBeTruthy(); expect(screen.queryByTestId("buffer-stays")).toBeNull(); });
});

describe("a list that left something out frees nothing", () => {
  const noRisk = tradingStateOf({ cfg: null, lpEquity: 0n });
  it("the launch record was not read: the app names no creator and shows the market as not open", async () => {
    h.stakes = [stake(200n)]; h.events = started; h.items = [running({ creator: null, launchedBy: null, riskCfg: null, trading: noRisk })]; page(<LeanStake />); await staysSays("$199.99 stays in"); await noAsk();
  });
  it("the settings were left out of the list: the record names the creator and the app shows the market as not open", async () => {
    h.stakes = [stake(200n)]; h.events = started; h.items = [running({ creator: null, unlisted: true, riskCfg: null, trading: noRisk })]; page(<LeanStake />); await staysSays("$199.99 stays in"); await noAsk();
  });
  it("a market past its closing date whose vault is empty: on no list, no more can be staked there, and the stake comes out", async () => {
    const at = async (now: bigint) => { h.stakes = [stake(200n)]; h.events = started; h.items = visibleItems([running({ creator: key(), trading: tradingStateOf({ cfg: { lpAuth: key() }, lpEquity: 0n }), lock: { end: 1_000n, now } } as Partial<MarketItem>)], me); expect(h.items).toEqual([]); page(<LeanStake />); await screen.findByTestId("buffer-row"); await new Promise((r) => setTimeout(r, 30)); };
    await at(999n); expect(screen.getByTestId("buffer-deposit")).toBeTruthy(); cleanup(); await at(1_000n); expect(screen.queryByTestId("buffer-deposit")).toBeNull();
  });
  it("the market is on no list at all", async () => {
    h.stakes = [stake(200n)]; h.events = started; h.items = []; page(<LeanStake />); await staysSays("$199.99 stays in"); await noAsk();
  });
});

describe("the rule is judged again at the press, not only when the page was drawn", () => {
  const said = async (part: string) => waitFor(() => expect(document.body.textContent).toContain(part));
  const dead = () => { h.core = core(none); h.slot = 5_000_000; }, back = () => { h.slot = 1040; };
  const askMax = async (row = 0) => { fireEvent.click((await screen.findAllByTestId("buffer-ask"))[row]!); fireEvent.click(screen.getByTestId("buffer-out-max")); };
  const later = () => new Promise((r) => setTimeout(r, 1_600)); // the panel reads once more 1.5 s after a press
  it("asked for on another page since: the second of two receipts is not asked for as well", async () => {
    const [a, b] = [key(), key()], two = () => [stake(100n, 100n, undefined, undefined, a), stake(100n, 100n, undefined, undefined, b)];
    h.stakes = two(); h.events = [paid(100n * U, 5)]; panel(); await waitFor(() => expect(screen.getAllByTestId("buffer-ask")).toHaveLength(2)); await askMax(1);
    h.stakes = [stake(100n, 100n, 100n * U - 1_000n, 100n * U, a), two()[1]]; h.now = two()[1]; fireEvent.click(go());
    await said("Only $0.00 of your stake can be withdrawn now, not $100.00. Nothing was sent."); expect(h.asked).toEqual([]); await later();
  });
  it("the price came back since the box was drawn: nothing is asked for", async () => {
    dead(); h.stakes = [stake(200n)]; h.events = started; panel(); await askMax(); back(); fireEvent.click(go());
    await said("Only $0.00 of your stake can be withdrawn now"); expect(h.asked).toEqual([]);
    await staysSays("$199.99 stays in while the market runs."); await noAsk(); await later(); // the new amount is on the page at once, as the refusal says
  });
  it("the price came back since the row was drawn: a request made while the stake was free is not taken", async () => {
    dead(); h.stakes = [stake(200n, 200n, 200n * U - 1_000n)]; h.events = started; panel(); const take = await screen.findByTestId("buffer-take"); back(); fireEvent.click(take);
    await said("The request is for more than this site offers now, while the market runs."); expect(h.taken).toBe(0); await later();
  });
  it("more was asked for on another page since the row was drawn: not taken", async () => {
    const a = key(); h.stakes = [stake(300n, 300n, 50n * U, 50n * U, a)]; h.events = started; panel(); const take = await screen.findByTestId("buffer-take");
    h.stakes = [stake(300n, 300n, 150n * U, 150n * U, a)]; fireEvent.click(take); await said("The request is for more than this site offers now, while the market runs."); expect(h.taken).toBe(0); await later();
  });
  it("what may be taken is still taken", async () => {
    h.stakes = [stake(300n, 300n, 100n * U)]; h.events = started; panel(); fireEvent.click(await screen.findByTestId("buffer-take")); await waitFor(() => expect(h.taken).toBe(1)); await later();
  });
  it("two receipts and the other one holds the start: the press on this one sends", async () => {
    const [a, b] = [key(), key()], two = [stake(200n, 200n, undefined, undefined, a), stake(50n, 50n, undefined, undefined, b)];
    h.stakes = two; h.events = started; panel(); await waitFor(() => expect(screen.getAllByTestId("buffer-ask")).toHaveLength(2)); await askMax(1); h.now = two[1]; fireEvent.click(go());
    await waitFor(() => expect(h.asked).toEqual([50n * U - 1_000n])); await later();
  });
  it("what stays cannot be read at the press: nothing is sent", async () => {
    h.stakes = [stake(300n)]; h.events = started; panel(); await staysSays("$199.99 stays in"); await askMax(); h.events = null; fireEvent.click(go());
    await said("What stays in could not be read just now, so nothing was sent."); expect(h.asked).toEqual([]); await later();
  });
});

describe("the pages that show a stake", () => {
  const stays = async () => { await staysSays("$199.99 stays in while the market runs."); await noAsk(); };
  const own = () => { h.stakes = [stake(200n)]; h.events = started; };
  it("My markets: the card of the creator's running market", async () => { own(); h.items = [running()]; page(<LeanMyMarkets />); await stays(); });
  it("My markets: the list of stakes under the cards", async () => { own(); h.items = [running({ creator: null, unlisted: true, trading: tradingStateOf({ cfg: { lpAuth: key() }, lpEquity: 1_000n * U }) })]; page(<LeanMyMarkets />); await screen.findByTestId("buffer-stakes"); await stays(); });
  it("Stake: 'Your stakes' and the box that a fund's row opens", async () => {
    own(); h.items = [running()]; page(<LeanStake />); fireEvent.click((await screen.findAllByTestId("fund-open"))[0]!); await waitFor(() => expect(screen.getAllByTestId("buffer-stays")).toHaveLength(2)); await noAsk();
  });
  it("the creator page of the market", async () => { own(); h.items = [running()]; page(<LeanCreatorMarket />); await stays(); });
  it("the trade page's insurance fund, once opened", async () => {
    own(); const it0 = running({ record: key() }); h.items = [it0];
    page(<MarketInfo it={it0} m={{ items: h.items, busy: null, status: null, enableTrading: () => {} } as never} />);
    const d = screen.getByTestId("buffer-add") as HTMLDetailsElement; d.open = true; fireEvent(d, new Event("toggle")); await stays();
  });
});

describe("the header", () => {
  const said = "Your stake in M's insurance fund can be withdrawn";
  const quiet = async () => { page(<OwnerNotices />); await settled(); await settled(); expect(screen.queryByTestId("owner-notices-button")).toBeNull(); };
  const heard = async () => { page(<OwnerNotices />); fireEvent.click(await screen.findByTestId("owner-notices-button")); expect(document.body.textContent).toContain(said); };
  beforeEach(() => { h.items = [running()]; h.events = started; });
  it("says nothing for a request of the whole stake while the market runs, and says it once the market is settled", async () => {
    h.stakes = [stake(200n, 200n, 200n * U - 1_000n)]; await quiet(); cleanup(); h.core = core({ status: 2 }); await heard();
  });
  it("says nothing for a request of a part that reaches into the starting stake", async () => { h.stakes = [stake(250n, 250n, 100n * U)]; await quiet(); });
  it("says it for a request of what is above the starting stake", async () => { h.stakes = [stake(300n, 300n, 100n * U)]; await heard(); });
});

describe("before a launch", () => {
  it("the sentence about the starting stake holds in every state: an ended market with positions keeps it, and no position alone frees nothing", () => {
    render(<LaunchRisk />); const t = screen.getByTestId("launch-know").textContent ?? "";
    expect(t).toContain("What you start with in the insurance fund stays in while the market runs, and after it ends until it is settled or no position is open. After a day without a price, or 7 days after your public notice, it can be asked back too, when no position is open. A rule of this site for now.");
    expect(t).not.toContain("after that you can ask for it back");
  });
});

/** what money put in now can be asked back as: said before it goes in, so it has to stay true when the market opens or is priced again */
describe("before money goes in, while the rule can still come to hold", () => {
  const MAY = "One approval. If you started this market, what you first put in this fund stays in while it runs, a rule of this site for now. Otherwise you can ask to withdraw at any time; it pays ";
  const FREE = "One approval. You can ask to withdraw at any time; it pays ";
  const box = async () => { h.events = []; block(); await screen.findByTestId("buffer-add-submit"); await settled(); return document.body.textContent ?? ""; };
  const dead = () => { h.core = core(none); h.slot = 5_000_000; };
  const can: [string, () => void][] = [
    ["was never opened", () => { h.madeBy = null; }], ["has had no price for a day and nobody holds a position", dead], ["has an empty account at my settings address", () => { h.blank = true; }], ["is somebody else's and runs", () => { h.madeBy = key(); }],
  ];
  it.each(can)("the market %s: the maker is told what stays, everybody else that they can ask at any time", async (_n, set) => { set(); await waitFor(async () => expect(await box()).toContain(MAY)); });
  const never: [string, () => void][] = [["is gone", () => { h.core = null; }], ["is settled", () => { h.core = core({ status: 2 }); }], ["has ended with no position open", () => { h.core = core({ status: 1, ...none }); }]];
  it.each(never)("the market %s: at any time", async (_n, set) => { set(); await waitFor(async () => expect(await box()).toContain(FREE)); expect(document.body.textContent).not.toContain("If you started this market"); });

  it("the market is read again with no press: once it is priced again the stake that was offered is held", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      dead(); h.stakes = [stake(200n)]; h.events = started; panel(); await screen.findByTestId("buffer-ask"); h.slot = 1040; await vi.advanceTimersByTimeAsync(61_000); await staysSays("$199.99 stays in while the market runs."); await noAsk();
    } finally { vi.useRealTimers(); }
  });
});

describe("what cannot be read, at the press and in the header", () => {
  const askMax = async () => { fireEvent.click(await screen.findByTestId("buffer-ask")); fireEvent.click(screen.getByTestId("buffer-out-max")); };
  const later = () => new Promise((r) => setTimeout(r, 1_600));
  it("a receipt that cannot be read at the press: nothing is sent", async () => {
    h.stakes = [stake(300n)]; h.events = started; panel(); await staysSays("$199.99 stays in"); await askMax(); h.lost = [key()]; fireEvent.click(go());
    await waitFor(() => expect(document.body.textContent).toContain("What stays in could not be read just now, so nothing was sent.")); expect(h.asked).toEqual([]); await later();
  });
  it("header: the history of my market is not read, and a request ready in another market is still named", async () => {
    const other = key(), mine = stake(300n, 300n, 50n * U), theirs = stake(100n, 100n, 10n * U); theirs.pool.market = other; h.theirs = [other.toBase58()];
    h.stakes = [mine, theirs]; h.events = null; h.items = [running(), running({ address: other, label: "N", creator: key(), launchedBy: null })]; page(<OwnerNotices />); fireEvent.click(await screen.findByTestId("owner-notices-button"));
    expect(document.body.textContent).toContain("Your stake in N's insurance fund can be withdrawn"); expect(document.body.textContent).not.toContain("Your stake in M's insurance fund can be withdrawn");
  });
  it("header: a request on a market of mine whose history is not read is not named", async () => {
    h.stakes = [stake(300n, 300n, 50n * U)]; h.events = null; h.items = [running()]; page(<OwnerNotices />); await settled(); await settled(); expect(screen.queryByTestId("owner-notices-button")).toBeNull();
  });
});

describe("two receipts in one fund", () => {
  const total = async (n = 2) => waitFor(() => { const said = screen.getAllByTestId("buffer-stays").map((x) => x.textContent); expect(said).toEqual(Array(n).fill("$199.99 of your stake here stays in while the market runs. A rule of this site for now.")); });
  it("each row says what stays of the two together, not its own share of it", async () => { h.stakes = [stake(150n), stake(150n)]; h.events = started; panel(); await total(); });
  it("also where either one could be asked for whole", async () => { h.stakes = [stake(300n), stake(300n)]; h.events = started; panel(); await total(); expect(screen.getAllByTestId("buffer-ask")).toHaveLength(2); });
});
