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
const w0 = vi.hoisted(() => ({ me: null as unknown }));
const h0 = vi.hoisted(() => ({ send: false }));
vi.mock("@/lib/engine/send", async (orig) => { const real = await orig<typeof import("@/lib/engine/send")>(); return { ...real, sendWithRetry: async (x: Parameters<typeof real.sendWithRetry>[0]) => (h0.send ? { signature: "s", attempts: 1, plan: await x.plan() } : real.sendWithRetry(x)) }; });
vi.mock("@/hooks/useWalletCompat", () => ({ useWalletCompat: () => ({ publicKey: w0.me, signTransaction: async (t: unknown) => t }), useConnectionCompat: () => ({ connection: null }) }));
vi.mock("@/lib/engine/addons/views/lp-withdraw", async (orig) => ({ ...(await orig<typeof import("@/lib/engine/addons/views/lp-withdraw")>()), readLiquidity: async () => LIQ }));
/** the press that puts a creator's fees into the liquidity: its end is the test's */
const fees0 = vi.hoisted(() => ({ press: null as null | ((amount: bigint) => Promise<unknown>), chain: null as unknown }));
vi.mock("@/lib/engine/addons/launcher/reinvest", async (o) => ({ ...(await o<object>()), addFeesFlow: (_d: unknown, a: { amount: bigint }) => fees0.press!(a.amount) }));
vi.mock("@/lib/engine/addons/views/enable", async (o) => { const real = await o<typeof import("@/lib/engine/addons/views/enable")>(); return { ...real, readEnableChain: async (...a: Parameters<typeof real.readEnableChain>) => fees0.chain ?? real.readEnableChain(...a) }; });
import { FeesToLiquidity } from "@/components/lean/addons/FeesToLiquidity";
import { rememberFeesTo } from "@/lib/engine/addons/launcher/reinvest";
import { __forgetTypedForTest, outcomeOf, useChoice, useTypedAmount, useTypedOwner, REST_MS, UNCLEAR_MS, UNCLEAR_TEXT, type Outcome, type Settle } from "@/hooks/lean/useTypedAmount";
import { STILL_OUT_TEXT } from "@/components/lean/BoxNote";
import { useLeanActions } from "@/hooks/lean/useLeanEngine";
import { useMarketLimits } from "@/hooks/lean/addons/useMarketLimits";
import { rateLimitRetryFetch } from "@/lib/engine/rpc";
import { LiquidityWithdrawPanel } from "@/components/lean/addons/LiquidityWithdrawPanel";
import { EnableTradingBox } from "@/components/lean/addons/MarketLimitsPanel";
import { fundingView, PREM_ZERO } from "@/lib/engine/addons/views/funding";
import type { MarketItem } from "@/lib/engine/addons/views/read";
import { fixtureLimits } from "./addons/limits-fixture";
const k = () => Keypair.generate().publicKey;

const LIQ = { status: 2, statusName: "Resolved", recordsOpen: 0n, locked: false, destExists: true, book: { capital: 100_000_000n, lockedMm: 0n, pendingPnl: 0n, positions: 0 } };
const me = Keypair.generate().publicKey, U = 1_000_000n, noop = async () => {};
beforeEach(() => { w0.me = me; });
afterEach(() => { cleanup(); __forgetTypedForTest(); vi.useRealTimers(); });

type Press = { amount: bigint | undefined; settle: Settle };
type Box = { name: string; input: string; submit: string; typed: string; sends: bigint; /** what the box shows when nothing is typed */ start?: string; /** an empty box does something: withdraw all, mint without funds */ emptyActs?: boolean; /** its action runs in the app's shared provider, which shows it on every page */ shared?: boolean; ui: () => Promise<{ node: React.ReactElement; presses: Press[] }> };
const spy = () => { const presses: Press[] = []; return { presses, act: (at: number) => async (...a: unknown[]) => { presses.push({ amount: a[at] as bigint | undefined, settle: a[at + 1] as Settle }); } }; };

const CFG = k(), lpw = CFG.toBase58().slice(0, 6);
const lpwUi = async () => {
  const presses: Press[] = [];
  return { presses, node: <LiquidityWithdrawPanel ctx={{} as never} cfgAddress={CFG} wallet={me} busy={false} status={null} pressCount={0} results={[]} onDismiss={() => {}} onWithdraw={async (a, settle) => { presses.push({ amount: a.amount, settle: settle! }); }} /> };
};
const M = new PublicKey("11111111111111111111111111111112"), mk = "111111";
const fm = { markPrice: 100n * U, lastOracleSlot: 1000n, maxMoveBps: 5n, fundingCfg: 0n, oiLong: 0n, oiShort: 0n, rawBasisLong: 0n, rawBasisShort: 0n, maxStaleness: 600n, premiumRaw: PREM_ZERO };
const boxUi = (stage: "new" | "emptied") => async () => {
  const presses: Press[] = [];
  const trading = stage === "new" ? { stage: "no-risk", lpEquity: 0n, lpAuth: null } : { stage: "no-liquidity", lpEquity: 0n, lpAuth: me };
  const item = { address: M, label: "M", markPrice: 100n * U, funding: fundingView(null as never, fm as never, 1040n), relayCfg: null, limits: null, limitsInput: fixtureLimits, riskCfg: stage === "new" ? null : k(), position: null, nowSlot: 300n, creator: me, trading, margins: { imBps: 1000n, mmBps: 500n, tradeFeeBps: 10n, minMm: 1000n, markPrice: 100n * U } } as unknown as MarketItem;
  return { presses, node: <EnableTradingBox item={item} id={mk} busy={false} connected wallet={me} onEnable={(a, settle) => { presses.push({ amount: a.lpAmount, settle: settle! }); }} /> };
};

const FM = k(), feesUi = async () => {
  const presses: Press[] = [], e = { market: FM, record: k(), creator: me, claimable: 3n * U, claimed: 0n, shareBps: 6_800n, bufferBps: 1_200n, buffered: 0n, bufferWaits: 0n };
  rememberFeesTo(FM.toBase58(), "liquidity"); fees0.chain = { stage: "ready", walletBalance: 5_000n * U, cfg: { lpAuth: me } };
  fees0.press = (amount) => new Promise((ok, no) => { presses.push({ amount, settle: (o) => (o === "landed" ? ok({ signature: "s", amount }) : no(new Error(o === "failed" ? "User rejected the request." : "Confirmation timeout: tx may still land"))) }); });
  return { presses, node: <FeesToLiquidity ctx={{} as never} wallet={me} e={e} after={noop} /> };
};
const BOXES: Box[] = [
  { name: "a creator's fees into the liquidity", input: `fees-in-amount-${FM}`, submit: `fees-in-add-${FM}`, typed: "10", sends: 10n * U, start: "3", emptyActs: true, ui: feesUi },
  { name: "creator's liquidity out", input: `lpw-amount-${lpw}`, submit: `lpw-submit-${lpw}`, typed: "10", sends: 10n * U, ui: lpwUi },
  { name: "liquidity that opens a market", input: `enable-lp-${mk}`, submit: `enable-submit-${mk}`, typed: "2500", sends: 2500n * U, start: "1000", emptyActs: true, ui: boxUi("new") },
  { name: "more liquidity for an emptied market", input: `enable-lp-${mk}`, submit: `enable-submit-${mk}`, typed: "2500", sends: 2500n * U, ui: boxUi("emptied") },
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
    const x = await open(); fireEvent.click(btn(b.submit)); vi.useFakeTimers(); await act(async () => x.presses[0].settle("unknown"));
    act(() => { vi.advanceTimersByTime(UNCLEAR_MS - 1); }); expect([inp(b.input).readOnly, btn(b.submit).disabled, screen.queryAllByText(UNCLEAR_TEXT).length]).toEqual([true, true, 1]);
    act(() => { vi.advanceTimersByTime(1); }); expect([inp(b.input).readOnly, btn(b.submit).disabled, screen.queryAllByText(UNCLEAR_TEXT).length]).toEqual([false, false, 0]);
    fireEvent.click(btn(b.submit)); expect(x.presses.map((p) => p.amount)).toEqual([b.sends, b.sends]);
  });
  it("a press is out: field and button are locked, also when the page is left and opened again; its answer opens them", async () => {
    const x = await open(); expect(inp(b.input).readOnly).toBe(false);
    fireEvent.click(btn(b.submit)); expect([inp(b.input).readOnly, btn(b.submit).disabled]).toEqual([true, true]);
    x.r.unmount(); render(x.node); await flush();
    expect([inp(b.input).value, inp(b.input).readOnly, btn(b.submit).disabled]).toEqual([b.typed, true, true]); expect(screen.getAllByText(STILL_OUT_TEXT)).toHaveLength(1);
    fireEvent.click(btn(b.submit)); expect(x.presses).toHaveLength(1);
    await end(x.presses[0], "failed"); expect([inp(b.input).readOnly, btn(b.submit).disabled]).toEqual([false, false]); expect(screen.queryByText(STILL_OUT_TEXT)).toBeNull();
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
/** the kit's box for an amount, and its box for words when it takes a number: each opening tag up to its own end, whatever stands inside the braces */
const kitBoxes = (src: string) => [...src.matchAll(/<(?:Text)?Field\b/g)].map((m) => {
  let deep = 0, i = m.index!;
  for (; i < src.length; i++) { if (src[i] === "{") deep++; else if (src[i] === "}") deep--; else if (src[i] === ">" && deep === 0) break; }
  return src.slice(m.index!, i + 1);
}).filter((x) => /^<Field\b/.test(x) || isAmount(x));
const kitFollows = (x: string) => /\breadOnly=\{\w*[bB]ox\.locked\}/.test(x) && /\bonChange=\{(?:\w*[bB]ox\.type|\((\w+)\) => \w*[bB]ox\.type\(\1\))\}/.test(x);
it("the scan sees the kit's amount box too", () => {
  const seen = (x: string) => kitBoxes(x).map(kitFollows);
  expect(seen('<Field label={<b>Amount</b>} value={v} onChange={setV} />')).toEqual([false]);
  expect(seen('<Field label={<b>Amount</b>} unit={<Icon name="x" />} value={box.text ?? ""} readOnly={box.locked} onChange={box.type} />')).toEqual([true]);
  expect(seen('<Field label="a" readOnly={sizeBox.locked} onChange={(t) => sizeBox.type(t)} />')).toEqual([true]);
  expect(seen('<Field label="a" onChange={box.type} />')).toEqual([false]);
  expect(seen('<TextField label="Name" onChange={setName} />')).toEqual([]);
  expect(seen('<TextField label="Spread" inputMode="decimal" onChange={setSpread} />')).toEqual([false]);
});
it("the scan sees an amount box in any spelling", () => {
  const seen = (x: string) => [...x.matchAll(INPUT)].filter((m) => isAmount(m[0])).map((m) => follows(m[0]));
  expect(seen('<input data-testid="a"\n  inputMode="decimal"\n  value={v} onChange={(e) => setV(e.target.value)} />')).toEqual([false]); expect(seen('<input type="number" value={v} onChange={(e) => setV(e.target.value)} />')).toEqual([false]);
  expect(seen('<input type="checkbox" /><input\n inputMode="numeric" value={v} readOnly={aBox.locked}\n onChange={(e) => aBox.type(e.target.value)} />')).toEqual([true]);
});
it("a new amount box must be in this list (or in lean-typed-amount-kept.test.tsx, addons/seat-ticket.test.tsx, addons/buffer.test.tsx) and follow the rule", () => {
  const root = path.join(process.cwd(), "components/lean"), found: string[] = [], outside: string[] = [];
  const walk = (d: string) => { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const p = path.join(d, e.name); if (e.isDirectory()) walk(p); else if (p.endsWith(".tsx")) scan(p); } };
  const kit = path.join(root, "kit", "field.tsx"), label = (p: string, x: string) => { const id = /\btestid=(?:"([^"]+)"|\{`([^`$]+))/.exec(x); return `${path.basename(p, ".tsx")}:${(id?.[1] ?? id?.[2] ?? "?").replace(/-$/, "")}`; };
  const scan = (p: string) => { const src = fs.readFileSync(p, "utf8");
    // the one input inside the kit hands on what it is given (kit.test.tsx): the rule is kept, and looked for, where it is used
    if (p === kit) { expect([...src.matchAll(INPUT)].filter((m) => isAmount(m[0]))).toHaveLength(1); return; }
    for (const x of kitBoxes(src)) (kitFollows(x) ? found : outside).push(label(p, x));
    for (const m of src.matchAll(INPUT)) {
    if (!isAmount(m[0])) continue;
    const id = /data-testid=(?:"([^"]+)"|\{`([^`$]+))/.exec(m[0]), name = `${path.basename(p, ".tsx")}:${(id?.[1] ?? id?.[2] ?? "?").replace(/-$/, "")}`;
    (follows(m[0]) ? found : outside).push(name);
  } };
  walk(root);
  expect(found.sort()).toEqual(FOLLOW.sort());
  expect(outside.sort()).toEqual(OTHER.sort());
});
const FOLLOW = ["shared:lean-deposit-input", "shared:lean-withdraw-input", "CoreTicket:lean-size-input", "LiquidityWithdrawPanel:lpw-amount", "BufferPanel:buffer-amount",
  "SeatTicket:seat-money", "SeatTicket:seat-size-input", "SeatTicket:seat-amount", "MarketLimitsPanel:enable-lp", "MarketLimitsPanel:enable-spread", "MarketLimitsPanel:enable-lev", "FeesToLiquidity:fees-in-amount",
  "AddLiquidity:add-liquidity-amount", "MoveMoney:move-money-amount"];
/** the settings of a market that does not exist yet: each launch is a new market, its money goes in once, and the boxes keep what was typed when it stops (launch-token-panel.test.tsx) */
const OTHER = ["LaunchSettings:launch-lp", "LaunchSettings:launch-buffer", "LaunchSettings:launch-spread", "LaunchSettings:launch-maxlev"];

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
    walk(root); expect(bad).toEqual([]);
  });
});

describe("an action tells the box how its press ended, before the page is read again", () => {
  /** a deposit that fails with `message`, or goes through; `ms` = how long the first read takes */
  const chain = (message: string | null, ms = 0) => ({ describeError: () => "", findAccount: vi.fn(async () => { await new Promise((r) => setTimeout(r, ms)); if (message) throw new Error(message); return { address: k(), positions: [] }; }),
    getAccount: async () => ({ address: k(), positions: [] }), quoteTokenAccount: async () => k(), planDeposit: async () => ({ label: "d", instructions: [], signers: [] }) });
  it.each([["landed", null], ["failed", "User rejected the request."], ["failed", "429 Too Many Requests"], ["unknown", "Confirmation timeout (90s) — tx may still land. Check explorer: abc"], ["unknown", "The step was sent but the network has not shown it yet. Press Finish opening again in a moment: it continues where it stopped."]] as [Outcome, string | null][])("%s (%s)", async (want, message) => {
    h0.send = true;
    const heard: string[] = [], refresh = vi.fn(async () => { heard.push("refresh"); }), adapter = chain(message);
    const { result } = renderHook(() => useLeanActions(adapter as never, {} as never, refresh));
    await act(async () => { await result.current.deposit(1n, (o) => heard.push(o)); });
    expect(heard).toEqual([want, "refresh"]);
  });
  it.each(["a second action while one is running", "no wallet"])("%s: not started, and the box hears 'failed' (else its lock would stay shut)", async (why) => {
    h0.send = true;
    const heard: string[] = [], adapter = chain(null, 20);
    if (why === "no wallet") w0.me = null;
    const { result } = renderHook(() => ({ b: useLeanActions(adapter as never, {} as never, noop), c: useMarketLimits(null, me) }));
    await act(async () => { const { b, c } = result.current; if (why !== "no wallet") void b.deposit(1n); await b.deposit(1n, (o) => heard.push(o));
      if (why === "no wallet") { await c.trade(k(), true, 1n, undefined, (o) => heard.push(o)); await c.lpWithdraw({ cfgAddress: k(), amount: 1n } as never, (o) => heard.push(o)); } await flush(30); });
    expect(heard).toEqual(why === "no wallet" ? ["failed", "failed", "failed"] : ["failed"]); expect(adapter.findAccount).toHaveBeenCalledTimes(why === "no wallet" ? 0 : 1);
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
