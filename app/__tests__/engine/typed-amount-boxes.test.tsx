// @vitest-environment happy-dom
/**
 * Every amount box of the Lean pages follows the ONE rule of hooks/lean/useTypedAmount.ts: a press sends what was typed, and only its outcome changes the box.
 * The order, deposit and withdrawal boxes of the trade page are in lean-typed-amount-kept.test.tsx; here are all the others, and a scan that finds a box nobody listed.
 */
import fs from "node:fs";
import path from "node:path";
import { describe, it, expect, vi, afterEach, beforeEach } from "vitest";
import { act, render, screen, fireEvent, cleanup, renderHook } from "@testing-library/react";
import { Keypair, PublicKey } from "@solana/web3.js";
import { TOKEN_PROGRAM_ID } from "@solana/spl-token";
const w0 = vi.hoisted(() => ({ me: null as unknown, stake: null as unknown }));
vi.mock("@/hooks/useWalletCompat", () => ({ useWalletCompat: () => ({ publicKey: w0.me, signTransaction: async (t: unknown) => t }), useConnectionCompat: () => ({ connection: null }) }));
vi.mock("@/hooks/lean/addons/useStake", () => ({ useStake: () => w0.stake }));
vi.mock("@/lib/engine/addons/views/enable", async (orig) => ({ ...(await orig<typeof import("@/lib/engine/addons/views/enable")>()), LP_DEPOSIT_PAUSED: false }));
vi.mock("@/lib/engine/addons/views/lp-withdraw", async (orig) => ({ ...(await orig<typeof import("@/lib/engine/addons/views/lp-withdraw")>()), readLiquidity: async () => LIQ }));
import { __forgetTypedForTest, outcomeOf, useChoice, useTypedAmount, useTypedOwner, useTypedWallet, REST_MS, UNCLEAR_MS, UNCLEAR_TEXT, type Outcome, type Settle } from "@/hooks/lean/useTypedAmount";
import { NO_ANSWER_TEXT } from "@/components/lean/BoxNote";
import { useEarnRunner } from "@/hooks/lean/addons/useEarnRunner";
import { useLeanActions } from "@/hooks/lean/useLeanEngine";
import { useMarketLimits } from "@/hooks/lean/addons/useMarketLimits";
import { rateLimitRetryFetch } from "@/lib/engine/rpc";
import { readTranches } from "@/lib/engine/addons/earn/tranche";
import { EarnTrancheList } from "@/components/lean/addons/EarnTranchePanel";
import { StakePanel } from "@/components/lean/addons/StakePanel";
import { BufferTrancheList } from "@/components/lean/addons/BufferTranchePanel";
import { PositionNftList } from "@/components/lean/addons/PositionNftPanel";
import { LiquidityWithdrawPanel } from "@/components/lean/addons/LiquidityWithdrawPanel";
import { MarketLimitsList } from "@/components/lean/addons/MarketLimitsPanel";
import { fundingView, PREM_ZERO } from "@/lib/engine/addons/views/funding";
import { tradingStateOf } from "@/lib/engine/addons/views/enable";
import type { MarketItem } from "@/lib/engine/addons/views/read";
import { fixtureLimits } from "./addons/limits-fixture";
import { ata, earnWorld, k, tokenAcct } from "./addons/m5c-chain";

const LIQ = { status: 2, statusName: "Resolved", recordsOpen: 0n, locked: false, stays: null, destExists: true, cfg: { rxHeldL: 0n, rxHeldS: 0n }, books: [0, 1, 2].map((src) => ({ src, capital: 100_000_000n, lockedMm: 0n, pendingPnl: 0n, positions: 0 })) };
const me = Keypair.generate().publicKey, U = 1_000_000n, noop = async () => {};
beforeEach(() => { w0.me = me; });
afterEach(() => { cleanup(); __forgetTypedForTest(); vi.useRealTimers(); });

type Press = { amount: bigint | undefined; settle: Settle; /** the argument before the amount: the share class of an earn vault */ before?: unknown };
type Box = { name: string; input: string; submit: string; typed: string; sends: bigint; /** what the box shows when nothing is typed */ start?: string; /** an empty box does something: withdraw all, mint without funds */ emptyActs?: boolean; /** its action runs in the app's shared provider, which shows it on every page */ shared?: boolean; ui: () => Promise<{ node: React.ReactElement; presses: Press[] }> };
const spy = () => { const presses: Press[] = []; return { presses, act: (at: number) => async (...a: unknown[]) => { presses.push({ amount: a[at] as bigint | undefined, settle: a[at + 1] as Settle, before: a[at - 1] }); } }; };

const E = earnWorld({}), earn = E.cfg.toBase58();
const earnUi = (which: "deposit" | "requestExit") => async () => {
  for (const [m, n] of [[E.quote, 100n * U], [E.sMint, U], [E.jMint, U]] as [PublicKey, bigint][]) E.chain.put(ata(m, me), TOKEN_PROGRAM_ID, tokenAcct(m, me, n));
  const ctx = { conn: E.chain, dep: { earn: { program: E.program } }, lean: { deployment: { programs: { percolator: E.core, percolatorVault: E.pv }, dex: E.dex, quoteMint: E.quote }, isTransientError: () => false, explainError: () => "x", info: async () => ({ quoteDecimals: 6 }), quoteTokenAccount: async (o: PublicKey) => ata(E.quote, o) } };
  const s = spy(), cards = await readTranches(ctx as never, me);
  return { presses: s.presses, node: <EarnTrancheList connected data={{ cards, error: null, status: null, actionError: null, busy: null, refresh: noop, deposit: noop, requestExit: noop, [which]: s.act(2) } as never} /> };
};
const stakeUi = async () => {
  const s = spy();
  w0.stake = { views: [{ market: { symbol: "SOL", delaySlots: 300n }, buffer: 0n, user: null }], error: null, status: null, actionError: null, busy: null, stake: s.act(1) };
  return { presses: s.presses, node: <StakePanel ctx={{} as never} /> };
};
const BT = k(), REC = k(), bt = BT.toBase58();
const bufferUi = (which: "deposit" | "requestExit") => async () => {
  const s = spy(), books = { L: { sv: U, claim: U, jv: U, jclaim: U }, seniorShares: U, decimals: 6 };
  const card = { address: BT, problems: [], view: { cfg: { minDeposit: 1n, exitWindow: 1000n }, decimals: 6, imReceipt: {}, now: 100n }, quote: { disclosure: ["terms"], books, depositsBlocked: false, problems: [] }, receipts: [{ address: REC, receipt: { cfg: BT, owner: me, shares: 500_000n, pending: 0n, unlock: 0n, capVal: 0n } }] };
  return { presses: s.presses, node: <BufferTrancheList connected wallet="me" data={{ cards: [card], error: null, status: null, actionError: null, busy: null, refresh: noop, deposit: noop, requestExit: noop, [which]: s.act(which === "deposit" ? 1 : 2) } as never} /> };
};
const NFT = k(), nft = NFT.toBase58();
const nftUi = (which: "mint" | "deposit" | "withdraw") => async () => {
  const s = spy(), held = [{ pos: { rec: NFT }, capital: 400n * U, lockedMargin: 0n, openTrades: 0, markets: [] }];
  return { presses: s.presses, node: <PositionNftList connected data={{ held, error: null, status: null, actionError: null, busy: null, offer: null, inspected: null, refresh: noop, mint: noop, deposit: noop, withdraw: noop, [which]: s.act(which === "mint" ? 0 : 1) } as never} /> };
};
const CFG = k(), lpw = CFG.toBase58().slice(0, 6);
const lpwUi = async () => {
  const presses: Press[] = [];
  return { presses, node: <LiquidityWithdrawPanel ctx={{} as never} cfgAddress={CFG} wallet={me} busy={false} status={null} pressCount={0} results={[]} onDismiss={() => {}} onWithdraw={async (a, settle) => { presses.push({ amount: a.amount, settle: settle! }); }} /> };
};
const M = new PublicKey("11111111111111111111111111111112"), mk = "111111";
const fm = { markPrice: 100n * U, lastOracleSlot: 1000n, maxMoveBps: 5n, fundingCfg: 0n, oiLong: 0n, oiShort: 0n, rawBasisLong: 0n, rawBasisShort: 0n, maxStaleness: 600n, premiumRaw: PREM_ZERO };
const cardUi = (stage: "ready" | "new") => async () => {
  const s = spy(), presses: Press[] = [];
  const trading = stage === "new" ? tradingStateOf({ cfg: null, lpEquity: 0n, rx: null }) : { stage: "ready", lpEquity: 5_000n * U, rx: { long: U, short: U }, lpAuth: k() };
  const item = { address: M, label: "M", markPrice: 100n * U, funding: fundingView(null as never, fm as never, 1040n), relayCfg: null, limits: null, limitsInput: fixtureLimits, riskCfg: stage === "new" ? null : k(), position: null, nowSlot: 300n, creator: me, trading, margins: { imBps: 1000n, mmBps: 500n, tradeFeeBps: 10n, minMm: 1000n, markPrice: 100n * U } } as unknown as MarketItem;
  const trade = async (_c: PublicKey, _b: boolean, q: bigint, _l?: bigint, settle?: Settle) => { s.presses.push({ amount: q, settle: settle! }); };
  const enableTrading = async (a: { lpAmount: bigint }, settle?: Settle) => { presses.push({ amount: a.lpAmount, settle: settle! }); };
  return { presses: stage === "new" ? presses : s.presses, node: <MarketLimitsList connected wallet={me} data={{ items: [item], error: null, status: null, actionError: null, busy: null, updateFunding: noop, updateLimits: noop, closePosition: noop, trade, enableTrading } as never} /> };
};

const BOXES: Box[] = [
  { name: "earn deposit", input: `earn-deposit-amount-${earn}`, submit: `earn-deposit-${earn}`, typed: "1", sends: U, ui: earnUi("deposit") },
  { name: "earn withdrawal (shares)", input: `earn-exit-shares-${earn}`, submit: `earn-exit-${earn}`, typed: "0.25", sends: 250_000n, ui: earnUi("requestExit") },
  { name: "stake", input: "stake-input-SOL", submit: "stake-submit-SOL", typed: "10", sends: 10n * U, ui: stakeUi },
  { name: "buffer deposit", input: `bt-deposit-amount-${bt}`, submit: `bt-deposit-${bt}`, typed: "10", sends: 10n * U, ui: bufferUi("deposit") },
  { name: "buffer withdrawal (shares)", input: `bt-exit-shares-${bt}`, submit: `bt-exit-${REC.toBase58()}`, typed: "200000", sends: 200_000n, ui: bufferUi("requestExit") },
  { name: "position NFT: add funds", input: `nft-add-amount-${nft}`, submit: `nft-add-${nft}`, typed: "3", sends: 3n * U, ui: nftUi("deposit") },
  { name: "position NFT: withdraw (blank = all)", input: `nft-withdraw-amount-${nft}`, submit: `nft-withdraw-${nft}`, typed: "3", sends: 3n * U, emptyActs: true, ui: nftUi("withdraw") },
  { name: "position NFT: mint (blank = no funds)", input: "nft-mint-amount", submit: "nft-mint", typed: "3", sends: 3n * U, emptyActs: true, ui: nftUi("mint") },
  ...[0, 1, 2].map((src): Box => ({ name: `creator's liquidity out, account ${src}`, input: `lpw-amount-${src}-${lpw}`, submit: `lpw-submit-${src}-${lpw}`, shared: true, typed: "10", sends: 10n * U, ui: lpwUi })),
  { name: "order box of the /lean card (buy)", input: `trade-size-${mk}`, submit: `trade-buy-${mk}`, shared: true, typed: "0.001", sends: 1_000n, start: "default", ui: cardUi("ready") },
  { name: "order box of the /lean card (sell)", input: `trade-size-${mk}`, submit: `trade-sell-${mk}`, shared: true, typed: "0.001", sends: 1_000n, start: "default", ui: cardUi("ready") },
  { name: "liquidity that opens a market", input: `enable-lp-${mk}`, submit: `enable-submit-${mk}`, typed: "2500", sends: 2500n * U, start: "1000", emptyActs: true, ui: cardUi("new") },
];
const inp = (id: string) => screen.getByTestId(id) as HTMLInputElement, btn = (id: string) => screen.getByTestId(id) as HTMLButtonElement;
const flush = (ms = 5) => act(async () => { await new Promise((r) => setTimeout(r, ms)); });
const end = async (p: Press, o: Outcome) => { act(() => p.settle(o)); await flush(); };

describe.each(BOXES)("$name", (b) => {
  const open = async () => { const x = await b.ui(); const r = render(x.node); await flush(); const start = inp(b.input).value; fireEvent.change(inp(b.input), { target: { value: b.typed } }); return { ...x, r, start }; };
  it("declined: the amount stays, also when the page is left and opened again, and the next press sends it", async () => {
    const x = await open();
    fireEvent.click(btn(b.submit)); await end(x.presses[0], "failed");
    expect(inp(b.input).value).toBe(b.typed);
    x.r.unmount(); render(x.node); await flush();
    expect(inp(b.input).value).toBe(b.typed);
    fireEvent.click(btn(b.submit));
    expect(x.presses.map((p) => p.amount)).toEqual([b.sends, b.sends]);
  });
  it("went through: back to the start at once, and a second press at that moment sends nothing", async () => {
    const x = await open();
    fireEvent.click(btn(b.submit)); await end(x.presses[0], "landed");
    expect(inp(b.input).value).toBe(x.start); expect(x.start === "").toBe(!b.start);
    fireEvent.click(btn(b.submit));
    expect(x.presses).toHaveLength(1);
    await flush(REST_MS + 60);
    expect(btn(b.submit).disabled).toBe(!b.start && !b.emptyActs);
  });
  it(b.emptyActs ? "unclear answer: the amount stays, because an empty box does something else here" : "unclear answer: empty, and the button is off", async () => {
    const x = await open();
    fireEvent.click(btn(b.submit)); await end(x.presses[0], "unknown");
    expect(inp(b.input).value).toBe(b.emptyActs ? b.typed : ""); expect(btn(b.submit).disabled).toBe(true);
    fireEvent.click(btn(b.submit)); expect(x.presses).toHaveLength(1);
  });
  if (b.emptyActs) it("and stays locked until the first one can no longer land; the box says so", async () => {
    const x = await open(); fireEvent.click(btn(b.submit)); vi.useFakeTimers(); act(() => x.presses[0].settle("unknown"));
    act(() => { vi.advanceTimersByTime(UNCLEAR_MS - 1); }); expect([inp(b.input).readOnly, btn(b.submit).disabled, screen.queryAllByText(UNCLEAR_TEXT).length]).toEqual([true, true, 1]);
    act(() => { vi.advanceTimersByTime(1); }); expect([inp(b.input).readOnly, btn(b.submit).disabled, screen.queryAllByText(UNCLEAR_TEXT).length]).toEqual([false, false, 0]);
    fireEvent.click(btn(b.submit)); expect(x.presses.map((p) => p.amount)).toEqual([b.sends, b.sends]);
  });
  it("a press is out: field and button are locked, also when the page is left and opened again; its answer opens them", async () => {
    const x = await open(); expect(inp(b.input).readOnly).toBe(false);
    fireEvent.click(btn(b.submit)); expect([inp(b.input).readOnly, btn(b.submit).disabled]).toEqual([true, true]);
    x.r.unmount(); render(x.node); await flush();
    expect([inp(b.input).value, inp(b.input).readOnly, btn(b.submit).disabled]).toEqual([b.typed, true, true]); if (!b.shared) expect(screen.getAllByText(NO_ANSWER_TEXT)).toHaveLength(1);
    fireEvent.click(btn(b.submit)); expect(x.presses).toHaveLength(1);
    await end(x.presses[0], "failed"); expect([inp(b.input).readOnly, btn(b.submit).disabled]).toEqual([false, false]); expect(screen.queryByText(NO_ANSWER_TEXT)).toBeNull();
  });
  it("typed again while the first press is out: the new amount stays", async () => {
    const x = await open(), next = `${b.typed}1`;
    fireEvent.click(btn(b.submit)); fireEvent.change(inp(b.input), { target: { value: next } }); await end(x.presses[0], "landed");
    expect(inp(b.input).value).toBe(next);
  });
});

/** every input element, also one written over several lines; an amount is one with a number keyboard or of the type number */
const INPUT = /<input\b(?:(?!<input\b)[\s\S])*?\/>/g, isAmount = (x: string) => /inputMode=\{?"(?:decimal|numeric)"|type=\{?"number"/.test(x);
const follows = (x: string) => /readOnly=\{\w*[bB]ox\.locked\}\s+onChange=\{\(e\) => \w*[bB]ox\.type\(e\.target\.value\)\}/.test(x);
it("the scan sees an amount box in any spelling", () => {
  const seen = (x: string) => [...x.matchAll(INPUT)].filter((m) => isAmount(m[0])).map((m) => follows(m[0]));
  expect(seen('<input data-testid="a"\n  inputMode="decimal"\n  value={v} onChange={(e) => setV(e.target.value)} />')).toEqual([false]); expect(seen('<input type="number" value={v} onChange={(e) => setV(e.target.value)} />')).toEqual([false]);
  expect(seen('<input type="checkbox" /><input\n inputMode="numeric" value={v} readOnly={aBox.locked}\n onChange={(e) => aBox.type(e.target.value)} />')).toEqual([true]);
});
it("a new amount box must be in this list (or in lean-typed-amount-kept.test.tsx) and follow the rule", () => {
  const root = path.join(process.cwd(), "components/lean"), found: string[] = [], outside: string[] = [];
  const walk = (d: string) => { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const p = path.join(d, e.name); if (e.isDirectory()) walk(p); else if (p.endsWith(".tsx")) scan(p); } };
  const scan = (p: string) => { for (const m of fs.readFileSync(p, "utf8").matchAll(INPUT)) {
    if (!isAmount(m[0])) continue;
    const id = /data-testid=(?:"([^"]+)"|\{`([^`$]+))/.exec(m[0]), name = `${path.basename(p, ".tsx")}:${(id?.[1] ?? id?.[2] ?? "?").replace(/-$/, "")}`;
    (follows(m[0]) ? found : outside).push(name);
  } };
  walk(root);
  expect(found.sort()).toEqual(FOLLOW.sort());
  expect(outside.sort()).toEqual(OTHER.sort());
});
const FOLLOW = ["LeanJourney:lean-deposit-input", "LeanJourney:lean-lp-input", "LeanJourney:lean-size-input", "LeanJourney:lean-withdraw-input", "shared:lean-deposit-input", "shared:lean-withdraw-input", "LeanTrade:lean-size-input", "LeanEarn:lean-lp-input",
  "BufferTranchePanel:bt-deposit-amount", "BufferTranchePanel:bt-exit-shares", "EarnTranchePanel:earn-deposit-amount", "EarnTranchePanel:earn-exit-shares", "StakePanel:stake-input", "LiquidityWithdrawPanel:lpw-amount",
  "MarketLimitsPanel:enable-lp", "MarketLimitsPanel:enable-spread", "MarketLimitsPanel:enable-lev", "MarketLimitsPanel:trade-size", "PositionNftPanel:nft-add-amount", "PositionNftPanel:nft-mint-amount", "PositionNftPanel:nft-withdraw-amount"];
/** no amount that a press sends twice: the price of an offer (nothing leaves the wallet by making it), and the settings of a market that does not exist yet (each launch is a new market) */
const OTHER = ["PositionNftPanel:nft-sell-price", ...["price", "oi", "im", "mm", "liq", "fee", "move", "age"].map((x) => `CreateMarketPanel:launcher-${x}`)];

it.each([["deposit", "earn-deposit-amount", "earn-deposit", "1"], ["requestExit", "earn-exit-shares", "earn-exit", "0.25"]] as const)("earn %s: the share class stays with the amount when the page is left, and cannot change while the press is out", async (which, input, submit, typed) => {
  const x = await earnUi(which)(), r = render(x.node); await flush(); const cls = () => screen.getByTestId(`earn-class-${earn}`) as HTMLSelectElement;
  fireEvent.change(cls(), { target: { value: "1" } }); fireEvent.change(inp(`${input}-${earn}`), { target: { value: typed } }); fireEvent.click(btn(`${submit}-${earn}`)); expect(cls().disabled).toBe(true);
  r.unmount(); render(x.node); await flush(); await end(x.presses[0], "failed"); expect([cls().value, cls().disabled]).toEqual(["1", false]);
  fireEvent.click(btn(`${submit}-${earn}`)); expect(x.presses.map((p) => p.before)).toEqual([1, 1]);
});

describe("the choice that goes with an amount (Long or Short, the share class)", () => {
  const both = (of: string) => ({ box: useTypedAmount("x", of), side: useChoice<"long" | "short">("x", of, "long") });
  it("is kept with the amount, cannot change while its press is out, and goes when the amount goes", () => {
    const h = renderHook(({ of }) => both(of), { initialProps: { of: "A" } });
    act(() => { h.result.current.side[1]("short"); h.result.current.box.type("5"); }); let end!: Settle; act(() => { end = h.result.current.box.sending(); });
    act(() => h.result.current.side[1]("long")); expect(h.result.current.side[0]).toBe("short");
    h.rerender({ of: "B" }); expect(h.result.current.side[0]).toBe("long"); h.rerender({ of: "A" }); expect([h.result.current.side[0], h.result.current.box.text]).toEqual(["short", "5"]);
    act(() => end("failed")); act(() => h.result.current.side[1]("long")); expect(h.result.current.side[0]).toBe("long"); act(() => h.result.current.side[1]("short"));
    h.rerender({ of: "B" }); h.rerender({ of: "A" }); expect([h.result.current.side[0], h.result.current.box.text]).toEqual(["long", null]);
  });
  it("showing the amount in another unit while its press is out leaves it that press's amount; an answer counts once", () => {
    const h = renderHook(() => useTypedAmount("x", "A")), b = () => h.result.current;
    act(() => b().type("5")); let first!: Settle, second!: Settle; act(() => { first = b().sending(); }); act(() => b().convert("500", true)); act(() => first("landed")); expect([b().text, b().usd]).toEqual([null, true]);
    act(() => b().type("7")); act(() => { second = b().sending(); }); act(() => first("landed")); expect([b().text, b().locked]).toEqual(["7", true]);
    act(() => second("failed")); act(() => second("landed")); expect([b().text, b().locked]).toEqual(["7", false]);
  });
  it("changing the side inside the rest does not keep the button off", () => {
    vi.useFakeTimers(); const h = renderHook(() => both("A")), b = () => h.result.current;
    act(() => b().box.type("5")); let end!: Settle; act(() => { end = b().box.sending(); }); act(() => end("landed")); act(() => b().side[1]("short")); expect(b().box.resting).toBe(true);
    act(() => { vi.advanceTimersByTime(REST_MS); }); expect([b().box.resting, b().side[0]]).toEqual([false, "short"]);
  });
  it("another wallet: what is on screen stays (amount, unit, side), a lock or an unclear answer of the first wallet does not reach it, and the first wallet finds its own box again", () => {
    vi.useFakeTimers(); const h = renderHook(({ w }) => { useTypedWallet(w); return { ...both("A"), wd: useTypedAmount("wd", "", true) }; }, { initialProps: { w: null as string | null } }), b = () => h.result.current;
    act(() => { b().box.type("5"); b().side[1]("short"); }); h.rerender({ w: "one" }); expect([b().box.text, b().side[0]]).toEqual(["5", "short"]);
    act(() => b().wd.type("10")); let end!: Settle; act(() => { end = b().wd.sending(); });
    h.rerender({ w: null }); expect([b().wd.text, b().wd.locked]).toEqual(["10", false]); h.rerender({ w: "one" }); expect([b().wd.text, b().wd.locked]).toEqual(["10", true]); h.rerender({ w: null }); h.rerender({ w: "two" }); expect([b().box.text, b().side[0], b().wd.text, b().wd.locked]).toEqual(["5", "short", "10", false]);
    act(() => b().wd.type("3")); act(() => end("unknown")); expect([b().wd.text, b().wd.locked, b().wd.waiting]).toEqual(["3", false, false]);
    h.rerender({ w: "one" }); expect([b().box.text, b().wd.text, b().wd.waiting]).toEqual(["5", "10", true]); act(() => { vi.advanceTimersByTime(UNCLEAR_MS); }); expect(b().wd.locked).toBe(false);
  });
  it("another wallet: a box that an unclear answer emptied starts fresh; one that a person emptied stays empty; an amount the next wallet has there itself is not replaced", () => {
    const h = renderHook(({ w }) => { useTypedWallet(w); return both("A"); }, { initialProps: { w: "one" as string | null } }), b = () => h.result.current;
    act(() => { b().box.type("5"); b().side[1]("short"); }); let end!: Settle; act(() => { end = b().box.sending(); }); act(() => end("unknown")); expect(b().box.text).toBe("");
    h.rerender({ w: "two" }); expect([b().box.text, b().side[0]]).toEqual([null, "short"]); act(() => b().box.type("7")); act(() => b().box.type(""));
    h.rerender({ w: "three" }); expect(b().box.text).toBe(""); act(() => b().box.type("8")); h.rerender({ w: "two" }); act(() => b().box.type("9")); h.rerender({ w: "three" }); expect(b().box.text).toBe("8");
  });
  it("no wallet: what is typed or chosen there goes to the wallet that connects next, never into a box with a press out, and the boxes of the wallet that left stay as they were", () => {
    const h = renderHook(({ w }) => { useTypedWallet(w); return both("A"); }, { initialProps: { w: "one" as string | null } }), b = () => h.result.current, to = (w: string | null) => h.rerender({ w }), now = () => [b().box.text, b().side[0]];
    act(() => { b().box.type("5"); b().side[1]("short"); }); to(null); expect(now()).toEqual(["5", "short"]); to("one"); expect(now()).toEqual(["5", "short"]);
    to("two"); act(() => b().box.type("8")); to(null); to("one"); expect(now()).toEqual(["5", "short"]); // only looked at without a wallet: each wallet keeps its own
    to(null); act(() => b().side[1]("long")); to("one"); expect(now()).toEqual(["5", "long"]); to(null); act(() => b().box.type("6")); to("one"); expect(now()).toEqual(["6", "long"]);
    act(() => { b().box.sending(); }); to(null); act(() => b().box.type("7")); to("one"); expect([...now(), b().box.locked]).toEqual(["6", "long", true]); to("two"); expect(now()).toEqual(["8", "short"]);
  });
  it("the market /trade comes back to is the one pressed last, also when its start size was pressed and nothing typed", () => {
    const h = renderHook(({ of }) => ({ ...both(of), last: useTypedOwner("x") }), { initialProps: { of: "A" } }); act(() => h.result.current.box.type("5")); act(() => { h.result.current.box.sending(); });
    h.rerender({ of: "B" }); expect(h.result.current.last).toBe("A"); act(() => { h.result.current.box.sending("9"); }); expect(h.result.current.last).toBe("B");
  });
  it("one read without the market (no owner) drops nothing; a real change does", () => {
    const h = renderHook(({ of }) => both(of), { initialProps: { of: "A" } }); act(() => { h.result.current.side[1]("short"); h.result.current.box.type("100"); });
    h.rerender({ of: "" }); h.rerender({ of: "A" }); expect([h.result.current.side[0], h.result.current.box.text]).toEqual(["short", "100"]);
    h.rerender({ of: "B" }); h.rerender({ of: "A" }); expect([h.result.current.side[0], h.result.current.box.text]).toEqual(["long", null]);
  });
  it("no page keeps such a choice in a component", () => {
    const root = path.join(process.cwd(), "components/lean"), bad: string[] = [];
    const walk = (d: string) => { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const p = path.join(d, e.name); if (e.isDirectory()) walk(p); else if (p.endsWith(".tsx") && /\[(?:side|buys|cls|klass|isLong), \w+\] = useState/.test(fs.readFileSync(p, "utf8"))) bad.push(path.basename(p)); } };
    walk(root); expect(bad.filter((x) => x !== "CreateMarketPanel.tsx")).toEqual([]);
  });
});

describe("the runner of the add-on pages tells the box how its press ended, before the page is read again", () => {
  it.each([["landed", null], ["failed", "User rejected the request."], ["failed", "429 Too Many Requests"], ["unknown", "Confirmation timeout (90s) — tx may still land. Check explorer: abc"], ["unknown", "The step was sent but the network has not shown it yet. Press Finish opening again in a moment: it continues where it stopped."]] as [Outcome, string | null][])("%s (%s)", async (want, message) => {
    const heard: string[] = [], refresh = vi.fn(async () => { heard.push("refresh"); });
    const { result } = renderHook(() => useEarnRunner({} as never, refresh));
    await act(async () => { await result.current.run("x", async () => { if (message) throw new Error(message); }, (o) => heard.push(o)); });
    expect(heard).toEqual([want, "refresh"]);
  });
  it.each(["a second action while one is running", "no wallet"])("%s: not started, and the box hears 'failed' (else its lock would stay shut)", async (why) => {
    const heard: string[] = [], fn = vi.fn(async () => { await new Promise((r) => setTimeout(r, 20)); });
    if (why === "no wallet") w0.me = null;
    const { result } = renderHook(() => ({ a: useEarnRunner({} as never, noop), b: useLeanActions({} as never, {} as never, noop), c: useMarketLimits(null, me) }));
    await act(async () => { const { a, b, c } = result.current; if (why !== "no wallet") void a.run("x", fn); await a.run("y", fn, (o) => heard.push(o));
      if (why === "no wallet") { await b.deposit(1n, (o) => heard.push(o)); await c.trade(k(), true, 1n, undefined, (o) => heard.push(o)); await c.lpWithdraw({ cfgAddress: k(), amount: 1n } as never, (o) => heard.push(o)); } await flush(30); });
    expect(heard).toEqual(why === "no wallet" ? ["failed", "failed", "failed", "failed"] : ["failed"]); expect(fn).toHaveBeenCalledTimes(why === "no wallet" ? 0 : 1);
  });
});

describe("a send whose first try got no clear answer is never reported as 'busy, nothing was sent'", () => {
  const call = async (method: string, answers: (number | string)[]) => {
    let i = 0;
    const f = rateLimitRetryFetch({ retries: answers.length - 1, sleep: noop, fetchImpl: (async () => { const a = answers[i++]; if (a === "drop") throw new Error("fetch failed"); return typeof a === "string" ? new Response(JSON.stringify({ jsonrpc: "2.0", id: 1, error: { code: -32005, message: a } })) : new Response("x", { status: a }); }) as never });
    return f("http://localhost:1", { method: "POST", body: JSON.stringify({ method }) }).then((r) => r.status as number | string, (e: Error) => e.message);
  };
  it.each([[[502, 429, 429], 502], [["drop", 429, 429], "fetch failed"], [[429, 502, 429], 502], [[429, 429, 429], 429], [[502, 200], 200], [[429, 502], 502], [[502, 403], 502], [["drop", 413], "fetch failed"], [[502, "Node is unhealthy"], 502], [["drop", "Blockhash not found"], "fetch failed"],
    [[502, "This transaction has already been processed"], 200], [[502, "custom program error: 0x1f5"], 502], [["custom program error: 0x1f5"], 200], [[429, "custom program error: 0x1f5"], 200], [[403], 403], [["Node is unhealthy"], 200]] as [(number | string)[], number | string][])("sendTransaction answered %j is reported as %s", async (a, want) => { expect(await call("sendTransaction", a)).toBe(want); });
  it("a read is as before", async () => { expect(await call("getAccountInfo", [502, 429])).toBe(429); });
  it("the words of the market opening are the ones the rule knows", () => { expect(fs.readFileSync(path.join(process.cwd(), "lib/engine/addons/views/enable.ts"), "utf8")).toMatch(/sent,? but the network has not shown it yet/i); });
  it("and the box is told: it may still land", () => { expect(outcomeOf(new Error("Confirmation timeout: tx may still land"))).toBe("unknown"); expect(outcomeOf(new Error("429 Too Many Requests"))).toBe("failed"); });
});
