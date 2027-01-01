// @vitest-environment node
/** A launch and the lock of the opening stake: the lock is used only where the page said so and the chain confirms it at the press, and where it cannot be, the creator is asked. On the real programs: stake-lock.it.test.ts */
import { readFileSync } from "node:fs";
import { beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { __slotSecondsForTest, learnSlotSeconds } from "@/lib/engine/slot-time";
import { Keypair, PublicKey, type Transaction } from "@solana/web3.js";
const h = vi.hoisted(() => ({ usdc: 10_000_000_000n, gate: true, asked: 0, chain: { stage: "none" } as Record<string, unknown>, env: null as unknown, sent: [] as string[], price: [] as unknown[], signed: [] as string[][], again: null as unknown, batchFails: null as null | ((label: string) => void),
  /** what the market reads as before the opening, and after it */ enable: { stage: "no-risk" } as Record<string, unknown>, opened: { stage: "ready" } as Record<string, unknown>,
  /** the market has ended once this step has been sent (null: it has not) */ endedAfter: null as string | null, /** what the opening by itself is refused with */ openSays: null as string | null, /** the node does not answer the look at the market */ silent: false, /** the launch reads as over once this step has been sent (null: it does not) */ overAfter: null as string | null, /** what the chain shows of this wallet's other launches */ stopped: [] as unknown[], /** called at every look at the launch: it can fail it, or change what is there */ look: null as null | (() => void), /** what the last press ended with */ last: null as unknown }));
const lands = (label: string) => {
  if (label.startsWith("accounts")) h.chain = { stage: "made", lockReady: label === "accounts lock" }; if (label.startsWith("market")) h.chain = { ...h.chain, stage: "market", market: Keypair.generate().publicKey, relay: Keypair.generate().publicKey, maxOi: 1n, buffered: label !== "market apart", ...(label === "market lock" ? { locked: true, lockReady: false } : {}) };
  if (label === "stake lock") h.chain = { ...h.chain, buffered: true, locked: true, lockReady: false }; if (label.startsWith("price")) h.chain = { ...h.chain, stage: "priced", buffered: true };
};
const plan = (label: string) => ({ label, signers: [], instructions: [] });
vi.mock("@/lib/engine/addons/views/programs-now", async (o) => ({ ...(await o<object>()), stakeLockThere: async () => { h.asked++; return h.gate; } }));
vi.mock("@/lib/engine/addons/token-launch/plans", async (o) => ({ ...(await o<object>()), rentsAhead: () => {}, tokenLaunchEnv: async (_c: unknown, _of: unknown, locked = false) => ({ ...(h.env as object), ...(locked ? { lock: {} } : {}) }),
  planRehearsal: async () => plan("rehearsal"), planAccounts: async (_c: unknown, env: { lock?: object }) => plan(env.lock ? "accounts lock" : "accounts"), planLockAgain: async () => { const r = h.again; h.again = null; return r; }, readBuffer: async () => null,
  planMarket: async (_c: unknown, env: { lock?: object }, a: { apart?: boolean }) => plan(a.apart ? "market apart" : env.lock ? "market lock" : "market"), planStake: () => plan("stake lock"), planPrice: async (_c: unknown, _e: unknown, a: { stake?: object }) => { return plan(a.stake === undefined ? "price" : "price with stake"); } }));
vi.mock("@/lib/engine/addons/token-launch/state", async (o) => ({ ...(await o<object>()), readTokenLaunch: async () => { h.look?.(); return (h.overAfter !== null && h.sent.includes(h.overAfter) ? { ...h.chain, stage: "closed" } : { ...h.chain }); }, stoppedOnChain: async () => h.stopped }));
vi.mock("@/lib/engine/addons/views/enable", async (o) => ({ ...(await o<object>()), readWalletQuote: async () => h.usdc, planOpen: async () => plan("open"), readEnableChain: async () => (h.silent ? new Promise<never>(() => {}) : { ...h.enable }), waitOpen: async () => ({ ...h.opened }), endedNow: async () => h.endedAfter !== null && h.sent.includes(h.endedAfter), openTradingFlow: async () => { if (h.openSays) throw new Error(h.openSays); h.sent.push("open"); return { signatures: ["o"], state: { ...h.opened } }; } }));
vi.mock("@/lib/engine/addons/launcher/open", async (o) => { const real = await o<typeof import("@/lib/engine/addons/launcher/open")>(); return { ...real,
  // one approval for all, sent one after the other: the first by the sender, the others by sendStep
  signAndSendFirst: (_d: unknown, rest: { label: string }[], keep: (b: unknown) => void) => async ({ plan: first }: { plan: { label: string } }) => { const plans = [first, ...rest]; h.signed.push(plans.map((p) => p.label)); h.batchFails?.(first.label); lands(first.label); h.sent.push(first.label); keep({ plans }); return "s"; },
  sendStep: async (_d: unknown, b: { plans: { label: string }[] }, i: number) => { const { label } = b.plans[i]!; h.batchFails?.(label); lands(label); h.sent.push(label); return "s"; } }; });
vi.mock("@/lib/feeds/client", async (o) => ({ ...(await o<object>()), readFeedAccount: () => ({ capUsd: 1_000_000_000n, limPrice: 1_000_000n }), feedIsLive: () => true, startsTooLow: () => false }));
vi.mock("@/lib/tx", async (o) => ({ ...(await o<object>()), prewarmTxLanding: () => {} }));
import { ENDED_BUFFERED, LOCK_UNSEEN, LaunchPaused, PRICE_GONE, STAKE_UNREAD, endedLine, priceWent, SECOND_BY_FINISH, UNTOLD_BY_FINISH, stakeShort, UNKNOWN_MARKET, WALLET_TOO_LONG, askNoLock, inLock, launchTokenFlow, type LockAsk, type PlainOk } from "@/lib/engine/addons/token-launch/flow";
import { ENDED_FILLED, MARKET_CLOSED, MARKET_ENDED_SIGNED } from "@/lib/engine/addons/views/enable";
import { EngineRefusal } from "@/lib/engine/addons/context";
import { TOO_LONG } from "@/lib/engine/addons/launcher/open";
import { DEFAULT_BUFFER, DEFAULT_LIQUIDITY } from "@/lib/engine/addons/token-launch/terms";

const k = () => Keypair.generate().publicKey, refused = (code: number) => new EngineRefusal(code, `refused ${code}`, "x", new Error("x")), once = (label: string, e: unknown) => { let n = 0; return (l: string) => { if (l === label && !n++) throw e; }; };
function browser(feedRent = 0) {
  const pushFeed = k(), feed = k(), m = new Map<string, string>(), me = k(), mint = k().toBase58(); h.env = { cfgKey: k(), pushFeed, launcher: k(), cfg: {}, feedRelay: k(), percolator: k(), relayRoot: k() };
  const conn = { getBlockHeight: async () => 1, getSlot: async () => 1, getBalance: async () => 5e9, getAccountInfo: async (a: PublicKey) => (a.equals(feed) ? { owner: pushFeed, data: Buffer.alloc(8), lamports: 1 } : null), getMultipleAccountsInfo: async (a: PublicKey[]) => a.map(() => null), getMinimumBalanceForRentExemption: async (n: number) => n * 7000, getProgramAccounts: async () => [] };
  const ctx = { conn, lean: { isTransientError: () => false, explainError: String }, dep: { launcher: { cfg: k(), program: k() }, feedRelay: k(), risk: { program: k() } } };
  const press = (o: { resume?: boolean; said?: boolean; together?: boolean; fails?: (label: string) => void; plainOk?: PlainOk; feed?: () => Promise<unknown> } = {}): Promise<{ said: string; plain: boolean; ask?: LockAsk }> => { h.batchFails = o.fails ?? null; const [note] = o.resume ? (JSON.parse([...m].find(([x]) => x.startsWith("percolator:token-launch"))![1]) as { record: string; relay: number[] }[]) : [];
    if (note) h.chain = { ...h.chain, relay: Keypair.fromSeed(Uint8Array.from(note.relay)).publicKey }; return launchTokenFlow({ ctx, store: { get: (x: string) => m.get(x) ?? null, set: (x: string, v: string) => void m.set(x, v), remove: (x: string) => void m.delete(x) }, sleep: async () => {}, now: () => 0,
    wallet: { publicKey: me, signTransaction: async (t: Transaction) => t, ...(o.together ? { signAllTransactions: async (t: Transaction[]) => t } : {}) }, feed: async () => ({ status: feedRent ? "unfunded" : "ready", feed: feed.toBase58(), oiCapUsd: 5000, lamports: feedRent, spreadBps: 100, flags: [] }),
    ...(o.feed ? { feed: o.feed } : {}), ...(o.together ? {} : { sender: async ({ plan: p }: { plan: { label: string } }) => { o.fails?.(p.label); lands(p.label); h.sent.push(p.label); return "s"; } }) } as never,
    { mint, symbol: "X", choices: { spreadBps: 150n, lpAmount: DEFAULT_LIQUIDITY, bufAmount: DEFAULT_BUFFER }, ...(o.said === false ? {} : { stakeLocked: true }), ...(o.plainOk ? { plainOk: o.plainOk } : {}), ...(note ? { resume: new PublicKey(note.record) } : {}) }).then((r) => ({ said: r.state.stage as string, plain: !!r.plainStake }), (e: Error) => (h.last = e, { said: e.message, plain: false, ...(e.name === "LockAsk" ? { ask: e as LockAsk } : {}) })); };
  /** "Stake without the lock": the question stood, and the press goes again as the page sends it (useTokenLaunch) */
  const yes = (asked: { said: string; ask?: LockAsk }, o: Parameters<typeof press>[0] = {}) => { const q = asked.ask; expect(q, asked.said).toBeTruthy(); expect(asked.said).toBe(askNoLock(q!.record !== null, q!.record !== null && h.chain.stage === "market")); return press({ ...o, resume: q!.record !== null, plainOk: q!.answer }); };
  return { press, yes, feed, store: m, conn: conn as Record<string, unknown> };
}
beforeEach(() => { Object.assign(h, { usdc: 10_000_000_000n, gate: true, asked: 0, chain: { stage: "none" }, sent: [], signed: [], again: null, batchFails: null, enable: { stage: "no-risk" }, opened: { stage: "ready" }, endedAfter: null, openSays: null, silent: false, overAfter: null, stopped: [], look: null, last: null }); });
/** what is said of the insurance stake after the money went into a market that is over: a locked one cannot be withdrawn yet */
const LOCKED_LATER = "Your insurance stake can be withdrawn once this market has ended and is settled.", PLAIN_NOW = "Withdraw your insurance stake in your portfolio too.";
/** the launch notes this browser keeps */
const notesOf = (m: Map<string, string>) => [...m].filter(([x]) => x.startsWith("percolator:token-launch")).flatMap(([, v]) => JSON.parse(v) as unknown[]);

describe("a launch and the lock", () => {
  it("the page said it and the chain confirms it: the stake goes into the lock, in the same four transactions and approvals as without one", async () => {
    expect(await browser().press()).toEqual({ said: "ready", plain: false }); expect(h.sent).toEqual(["accounts lock", "market lock", "price", "open"]);
    Object.assign(h, { chain: { stage: "none" }, sent: [] }); expect(await browser().press({ together: true })).toEqual({ said: "ready", plain: false }); expect(h.signed).toEqual([["accounts lock", "market lock", "price", "open"]]); expect(h.sent).toEqual(h.signed[0]);
  });
  it("the page did not say it: a plain deposit, whatever the chain has, and nobody is asked", async () => { expect(await browser().press({ said: false })).toEqual({ said: "ready", plain: false }); expect(h.sent).toEqual(["accounts", "market", "price", "open"]); expect(h.asked).toBe(0); });
  it("the page said it and the chain does not confirm it: asked before anything is paid, and a plain deposit only after the yes", async () => {
    h.gate = false; const b = browser(), first = await b.press(); expect(first.said).toBe(askNoLock(false)); expect(h.sent).toEqual([]); expect(notesOf(b.store)).toEqual([]);
    expect(await b.yes(first)).toEqual({ said: "ready", plain: true }); expect(h.sent).toEqual(["accounts", "market", "price", "open"]);
  });
  it("the lock says no: asked, and after the yes the market is made without it, from the same accounts", async () => {
    for (const code of [1400, 1405, 1410, 1411]) for (const together of [false, true]) {
      Object.assign(h, { chain: { stage: "none" }, sent: [], signed: [] }); const b = browser(), first = await b.press({ together, fails: once("market lock", refused(code)) });
      expect(first.ask?.record).toBeTruthy(); expect(h.sent).toEqual(["accounts lock"]);
      expect(await b.yes(first, { together })).toEqual({ said: "ready", plain: true }); expect(h.sent).toEqual(["accounts lock", "market", "price", "open"]); if (together) expect(h.signed).toEqual([["accounts lock", "market lock", "price", "open"], ["market", "price", "open"]]);
    }
  });
  it("the wallet's permission went to somebody else in the middle: the lock is made ready once more, and only once", async () => {
    const ready = { label: "ready", signers: [], instructions: [] }; expect(await browser().press({ fails: (() => { let n = 0; return (l: string) => { if (l === "market lock" && !n++) { h.again = ready; throw refused(4); } }; })() })).toEqual({ said: "ready", plain: false }); expect(h.sent).toEqual(["accounts lock", "market lock", "price", "open"]);
    Object.assign(h, { chain: { stage: "none" }, sent: [] }); const r = await browser().press({ fails: (l) => { if (l === "market lock") { h.again = ready; throw refused(4); } if (l === "ready") h.again = null; } }); expect(r.said).toMatch(/refused 4/); expect(h.sent.filter((x) => x.startsWith("market"))).toEqual([]);
  });
  it("a wallet that signs all at once and refuses the batch as too long: nothing has left, and the launch starts again with the stake after the market; without the lock only after the yes", async () => {
    const long = new Error("Transaction too large: 1250 > 1232"), refuses = (...labels: string[]) => (l: string) => { if (l.startsWith("accounts") && h.signed.at(-1)!.some((x) => labels.includes(x))) throw long; };
    expect(await browser().press({ together: true, fails: refuses("market lock") })).toEqual({ said: "ready", plain: false });
    expect(h.signed).toEqual([["accounts lock", "market lock", "price", "open"], ["accounts lock", "market apart", "stake lock", "price", "open"]]); expect(h.sent).toEqual(["accounts lock", "market apart", "stake lock", "price", "open"]);
    Object.assign(h, { chain: { stage: "none" }, sent: [], signed: [] }); const b = browser(), fails = refuses("market lock", "market apart"), asked = await b.press({ together: true, fails });
    expect(asked.said).toBe(askNoLock(false)); expect(h.sent).toEqual([]); expect(h.signed).toHaveLength(2); expect(notesOf(b.store)).toEqual([]);
    expect(await b.yes(asked, { together: true, fails })).toEqual({ said: "ready", plain: true }); expect(h.sent).toEqual(["accounts", "market", "price", "open"]); expect(h.signed).toHaveLength(3);
    // a wallet that refuses even that: asked after two tries, and after the yes the launch says that the wallet makes it too long
    Object.assign(h, { chain: { stage: "none" }, sent: [], signed: [] }); const c = browser(), all = refuses("market lock", "market apart", "market");
    expect((await c.yes(await c.press({ together: true, fails: all }), { together: true, fails: all })).said).toBe(WALLET_TOO_LONG); expect(h.signed).toHaveLength(3); expect(h.sent).toEqual([]);
    // no other refusal starts it again
    Object.assign(h, { chain: { stage: "none" }, sent: [], signed: [] }); expect((await browser().press({ together: true, fails: (l) => { if (l === "accounts lock") throw new Error("User rejected the request."); } })).said).toMatch(/rejected/); expect(h.signed).toHaveLength(1);
  });
  it("a wallet or a node that says in its own words that the transaction is too long is understood; one that was slow is not taken for it", () => {
    for (const x of ["Transaction too large: 1250 > 1232", "VersionedTransaction too large: 1250 bytes (max: encoded/raw 1644/1232)", "encoding overruns Uint8Array", "failed to send transaction: base64 encoded solana_sdk::transaction too large: 1680 bytes"]) expect(TOO_LONG.test(x)).toBe(true);
    for (const x of ["Transaction took too long to confirm", "User rejected the request.", "Too many requests"]) expect(TOO_LONG.test(x)).toBe(false);
  });
  it("a no of another program is no reason to go on without the lock", async () => { const r = await browser().press({ fails: once("market lock", refused(911)) }); expect(r.said).toMatch(/911/); expect(h.sent).toEqual(["accounts lock"]); });
  it("a wallet that makes the transaction too long: the stake follows the market by itself, into the lock, for one approval more", async () => {
    const long = new Error("Transaction too large: 1250 > 1232");
    expect(await browser().press({ together: true, fails: once("market lock", long) })).toEqual({ said: "ready", plain: false }); expect(h.signed).toEqual([["accounts lock", "market lock", "price", "open"], ["market apart", "stake lock", "price", "open"]]); expect(h.sent).toEqual(["accounts lock", "market apart", "stake lock", "price", "open"]);
    Object.assign(h, { chain: { stage: "none" }, sent: [], signed: [] }); expect(await browser().press({ fails: once("market lock", long) })).toEqual({ said: "ready", plain: false }); expect(h.sent).toEqual(["accounts lock", "market apart", "stake lock", "price", "open"]);
  });
  it("... and that stake is refused: what was signed for after it is not sent, the creator is asked, and after the yes it goes in with the price", async () => {
    for (const together of [false, true]) {
      Object.assign(h, { chain: { stage: "none" }, sent: [], signed: [] }); const one = once("market lock", new Error("Transaction too large: 1250 > 1232")), two = once("stake lock", refused(1403));
      const b = browser(), asked = await b.press({ together, fails: (l) => { one(l); two(l); } }); expect(h.sent).toEqual(["accounts lock", "market apart"]);
      expect(await b.yes(asked, { together })).toEqual({ said: "ready", plain: true }); expect(h.sent).toEqual(["accounts lock", "market apart", "price with stake", "open"]);
    }
  });
  it("... or the wallet says no to it, or nobody knows whether it landed: nothing more is sent, and no market opens without its stake", async () => {
    for (const [e, says] of [[new Error("User rejected the request."), /rejected/], [new Error("confirmation timeout: it may still land"), new RegExp(UNKNOWN_MARKET.slice(0, 20))]] as const) for (const together of [false, true]) {
      Object.assign(h, { chain: { stage: "none" }, sent: [], signed: [] }); const one = once("market lock", new Error("Transaction too large: 1250 > 1232")), two = once("stake lock", e);
      expect((await browser().press({ together, fails: (l) => { one(l); two(l); } })).said).toMatch(says); expect(h.sent).toEqual(["accounts lock", "market apart"]);
    }
  });
  it("a launch that goes on from a market without its stake: that goes into its lock first; refused, or without the word for it, the creator is asked before it goes in with the price", async () => {
    const STAKED = "stake lock";
    for (const [o, sent, plain] of [[{}, [STAKED, "price", "open"], false], [{ fails: once(STAKED, refused(1405)) }, ["price with stake", "open"], true], [{ gate: false }, ["price with stake", "open"], true], [{ lockReady: false }, ["price with stake", "open"], true], [{ said: false, gate: false }, ["price with stake", "open"], /* the first press was made under those words */ true]] as const) {
      Object.assign(h, { gate: true, chain: { stage: "none" }, sent: [], signed: [] }); const b = browser(), one = once("market lock", new Error("Transaction too large: 1250 > 1232")), two = once("stake lock", new Error("User rejected the request."));
      expect((await b.press({ fails: (l) => { one(l); two(l); } })).said).toMatch(/rejected/); h.sent = []; if ("gate" in o) h.gate = false; if ("lockReady" in o) h.chain = { ...h.chain, lockReady: false };
      const r = await b.press({ resume: true, ...("fails" in o ? { fails: o.fails } : {}), ...("said" in o ? { said: false } : {}) });
      if (plain) { expect(h.sent).toEqual([]); expect(r.ask?.answer.finish).toBe(true); }
      expect(plain ? await b.yes(r, "said" in o ? { said: false } : {}) : r).toEqual({ said: "ready", plain }); expect(h.sent).toEqual(sent);
    }
  });
  it("... also when no lock was made for it, and when only an earlier press was made under those words", async () => {
    for (const later of [{}, { said: false }]) {
      // the yes of the first press is not kept: a press that still has a stake to sign for asks again
      Object.assign(h, { gate: false, chain: { stage: "none" }, sent: [] }); const b = browser(), first = await b.press(); expect((await b.yes(first, { fails: once("price", new Error("User rejected the request.")) })).said).toMatch(/rejected/); expect(h.chain.lockReady).toBe(false); expect(await b.press({ resume: true, ...later })).toEqual({ said: "ready", plain: true });
    }
    Object.assign(h, { gate: false, chain: { stage: "none" }, sent: [] }); const b = browser(); await b.press({ said: false, fails: once("price", new Error("User rejected the request.")) }); expect(await b.press({ resume: true, said: false })).toEqual({ said: "ready", plain: false });
  });
  it("a launch whose stake went in without its lock says so also when a later press opens it", async () => {
    const b = browser(), no = once("market lock", refused(1400)), stop = once("price", new Error("User rejected the request.")); const first = await b.press({ fails: no }); expect((await b.yes(first, { fails: stop })).said).toMatch(/rejected/); expect(await b.press({ resume: true })).toEqual({ said: "ready", plain: true });
  });
  // every other way to a stake outside the lock
  it("the lock cannot be got ready for a launch that goes on: asked, and no market is made before the yes", async () => {
    for (const together of [false, true]) {
      Object.assign(h, { chain: { stage: "none" }, sent: [], signed: [] }); const b = browser(); await b.press({ together, fails: once("accounts lock", new Error("confirmation timeout: it may still land")) });
      Object.assign(h, { chain: { stage: "made", lockReady: false }, sent: [], again: { label: "ready", signers: [], instructions: [] } });
      const r = await b.press({ resume: true, together, fails: once("ready", refused(1)) }); expect(r.said).toBe(askNoLock(true)); expect(h.sent).toEqual([]);
      expect(await b.yes(r, { together })).toEqual({ said: "ready", plain: true }); expect(h.sent).toEqual(["market", "price", "open"]);
    }
  });
  it("the stake's own step comes back too long, in a press that made the market and in one that goes on: the creator is asked", async () => {
    const long = new Error("Transaction too large: 1250 > 1232");
    for (const together of [false, true]) {
      Object.assign(h, { chain: { stage: "none" }, sent: [], signed: [] }); const b = browser(), one = once("market lock", long), two = once("stake lock", long), r = await b.press({ together, fails: (l) => { one(l); two(l); } });
      expect(r.said).toBe(askNoLock(true, true)); expect(h.sent).toEqual(["accounts lock", "market apart"]);
      // "stop here, finish later": the next Finish launch meets the same wallet, and is asked too
      // (a press that goes on signs the stake by itself, whatever the wallet can do: lib/tx.ts, here the stand-in sender)
      const again = await b.press({ resume: true, fails: once("stake lock", long) }); expect(again.said).toBe(askNoLock(true, true)); expect(h.sent).toEqual(["accounts lock", "market apart"]);
    }
  });
  it("asked before the price feed's rent: on a new launch, and on one that goes on with its market made", async () => {
    // (the stand-in sender has no name for the rent's step: paying it would throw before any question)
    h.gate = false; const b = browser(1); expect((await b.press()).said).toBe(askNoLock(false)); expect(h.sent).toEqual([]);
    Object.assign(h, { gate: true, chain: { stage: "none" }, sent: [] }); const c = browser(); await c.press({ fails: once("price", new Error("User rejected the request.")) }); h.chain = { ...h.chain, buffered: false, locked: false, lockReady: false }; h.sent = [];
    let asked = 0; expect((await c.press({ resume: true, feed: async () => { asked++; throw new Error("no server"); } })).said).toBe(askNoLock(true, true)); expect(asked).toBe(0); expect(h.sent).toEqual([]);
  });
  it("one by one, the accounts with the lock are too long: asked before anything is sent", async () => {
    const b = browser(), r = await b.press({ fails: once("accounts lock", new Error("Transaction too large: 1250 > 1232")) });
    expect(r.said).toBe(askNoLock(false)); expect(h.sent).toEqual([]); expect(notesOf(b.store)).toEqual([]);
  });
  it("the yes goes on as the press that asked: a market this wallet had on the token already is not asked about again, and one that is new since then stops it", async () => {
    const b = browser(), open = () => ({ stage: "priced", buffered: true, feed: b.feed, market: k(), record: k() });
    h.stopped = [open()]; h.enable = { stage: "ready" }; const r = await b.press({ fails: once("market lock", refused(1400)) }); expect(r.ask?.answer.finish).toBe(false);
    // (without the yes this Finish is a new wish for a second market, and is asked about it)
    expect((await b.press({ resume: true })).said).toBe(SECOND_BY_FINISH);
    expect(await b.yes(r)).toEqual({ said: "ready", plain: true });
    const c = browser(); Object.assign(h, { chain: { stage: "none" }, stopped: [] }); const q = await c.press({ fails: once("market lock", refused(1400)) }); h.stopped = [{ stage: "priced", buffered: true, feed: c.feed, market: k(), record: k() }];
    expect((await c.yes(q)).said).toMatch(/just opened elsewhere.*press Finish launch again\./);
  });
  it("the question over a market without its price says that the market ends; one with no market yet does not", async () => {
    onTestFinished(() => __slotSecondsForTest()); __slotSecondsForTest(0.24);
    const ENDS = "A market without a price can be closed about 36 min after it is made", long = new Error("Transaction too large: 1250 > 1232"), one = once("market lock", long), two = once("stake lock", long);
    expect((await browser().press({ fails: (l) => { one(l); two(l); } })).said).toContain(ENDS);
    Object.assign(h, { chain: { stage: "none" }, sent: [] }); expect((await browser().press({ fails: once("market lock", refused(1400)) })).said).not.toContain(ENDS);
    Object.assign(h, { chain: { stage: "none" }, sent: [], gate: false }); expect((await browser().press()).said).not.toContain(ENDS);
  });
  it("the end of a market without a price is said in the time the chain has now", async () => {
    onTestFinished(() => __slotSecondsForTest()); __slotSecondsForTest(0.2); expect(askNoLock(true, true)).toContain("can be closed about 30 min after it is made"); expect(stakeShort()).toContain("can be closed about 30 min after it is made");
  });
  it("the question carries what the chain or the wallet said, for the log of the press", async () => {
    const no = refused(1400), asked = await browser().press({ fails: once("market lock", no) }); expect(asked.ask?.cause).toBe(no);
  });
  it("a Finish whose page did not say the lock, where an earlier one did: nothing is said of the lock before the chain is looked at; with the lock there it stops", async () => {
    for (const stage of ["made", "market"]) for (const gate of [true, false]) {
      Object.assign(h, { gate: true, chain: { stage: "none" }, sent: [], asked: 0 }); const b = browser(), one = once("market lock", stage === "made" ? new Error("User rejected the request.") : new Error("Transaction too large: 1250 > 1232")), two = once("stake lock", new Error("User rejected the request."));
      expect((await b.press({ fails: (l) => { one(l); two(l); } })).said).toMatch(/rejected/); expect(h.chain.stage).toBe(stage); Object.assign(h, { gate, sent: [], asked: 0, chain: { ...h.chain, lockReady: true } });
      const r = await b.press({ resume: true, said: false }); expect(h.asked).toBe(1); expect(h.sent).toEqual([]);
      if (gate) { expect(r.said).toBe(LOCK_UNSEEN); expect(r.ask).toBeUndefined(); } else expect(r.said).toBe(askNoLock(true, stage === "market"));
    }
  });
  it("a wallet that no longer holds the stake is told that, not asked about the lock: the lock has no part in it", async () => {
    const long = new Error("Transaction too large: 1250 > 1232");
    for (const together of [false, true]) {
      // the stake after the market, in the press that makes it; then the stake that a Finish puts in before the price (signed by itself: here the stand-in sender)
      Object.assign(h, { usdc: 10_000_000_000n, chain: { stage: "none" }, sent: [], signed: [] }); const b = browser(), one = once("market lock", long), gone = (l: string) => { one(l); if (l === "stake lock") { h.usdc = 0n; throw refused(1); } };
      const r = await b.press({ together, fails: gone }); expect(r.said).toBe(stakeShort()); expect(r.ask).toBeUndefined(); expect(h.sent).toEqual(["accounts lock", "market apart"]);
      h.usdc = 10_000_000_000n; const again = await b.press({ resume: true, fails: (l) => { if (l === "stake lock") { h.usdc = 0n; throw refused(1); } } }); expect(again.said).toBe(stakeShort()); expect(again.ask).toBeUndefined(); expect(h.sent).toEqual(["accounts lock", "market apart"]);
    }
  });
  it("the yes of a new launch, stopped by another of this wallet's markets, is sent to the button that finishes it", async () => {
    const b = browser(), q = await b.press({ fails: once("market lock", refused(1400)) }); h.stopped = [{ stage: "market", buffered: true, market: k(), record: k() }];
    expect((await b.yes(q)).said).toBe(UNTOLD_BY_FINISH);
  });
  // #4255: a market that ends after the price step, or that is closed once its money is in
  it("(e) signed together, the market ends after the price step: the opening is not sent, and the press says it ended, with the stake's words", async () => {
    h.endedAfter = "price";
    const r = await browser().press({ together: true });
    expect(h.signed).toEqual([["accounts lock", "market lock", "price", "open"]]);
    expect(h.sent).toEqual(["accounts lock", "market lock", "price"]);
    expect(r.said).toBe(inLock(ENDED_BUFFERED));
  });
  it("(f) the market reads closed after the opening, signed together and one by one: the press says it ended with the money in and names the stake; the launch's note is gone", async () => {
    for (const together of [true, false]) {
      Object.assign(h, { chain: { stage: "none" }, sent: [], signed: [], opened: { stage: "ready", closed: true } });
      const b = browser();
      const r = await b.press({ together });
      expect(r.said).toBe(`${ENDED_FILLED} ${LOCKED_LATER}`);
      expect(notesOf(b.store)).toEqual([]);
    }
  });
  it("(g) one by one, the market ends before the opening goes out: the stake is in since an earlier step, so the press names it, locked or not, and the note is gone", async () => {
    for (const says of [MARKET_ENDED_SIGNED, MARKET_CLOSED]) for (const said of [true, false]) {
      Object.assign(h, { chain: { stage: "none" }, sent: [], signed: [], openSays: says });
      const b = browser(), r = await b.press({ said });
      expect(r.said).toBe(said ? inLock(ENDED_BUFFERED) : ENDED_BUFFERED);
      expect(notesOf(b.store)).toEqual([]);
    }
  });
  it("(g) ... and another tab filled it meanwhile and it is over: the press names the USDC in the vault, and the stake", async () => {
    for (const says of [MARKET_ENDED_SIGNED]) {
      Object.assign(h, { chain: { stage: "none" }, sent: [], signed: [], openSays: says, enable: { stage: "ready", closed: true } });
      const b = browser(), r = await b.press({ said: false });
      expect(r.said).toBe(`${ENDED_FILLED} ${PLAIN_NOW}`);
      expect(notesOf(b.store)).toEqual([]);
    }
  });
  it("(g) ... and a node that does not answer that look: the press says all the same that it ended", async () => {
    Object.assign(h, { openSays: MARKET_CLOSED, silent: true });
    expect((await browser().press({ said: false })).said).toBe(ENDED_BUFFERED);
  });
  it("the money that went into a locked vault is not said to be there to take: the way to it is named, with its 7 days", () => {
    expect(ENDED_FILLED).toContain("Press Manage on it under My markets"); expect(ENDED_FILLED).toContain("a locked vault pays 7 days after you give notice there"); expect(ENDED_FILLED).not.toMatch(/take it out in your portfolio/);
  });
  it("the limits page does not say that money can be added to an insurance fund after the date, which the page refuses", () => {
    const risks = readFileSync(new URL("../../../../docs/lean-beta/risks.md", import.meta.url), "utf8");
    expect(risks).not.toMatch(/add money to your account in that market, or to its insurance fund/); expect(risks).toContain("No new stake can be added to its insurance fund then");
  });
  it("(h) the stake went in with the price: the press that filled an ended market names it too", async () => {
    for (const together of [true, false]) {
      Object.assign(h, { chain: { stage: "none" }, sent: [], signed: [], opened: { stage: "ready", closed: true } });
      const b = browser(); h.batchFails = null;
      const stop = once("price", new Error("User rejected the request.")); await b.press({ said: false, fails: stop }); h.chain = { ...h.chain, buffered: false };
      expect((await b.press({ resume: true, said: false, together })).said).toBe(`${ENDED_FILLED} ${PLAIN_NOW}`);
      expect(h.sent.filter((x) => x.startsWith("price"))).toEqual(["price with stake"]);
    }
  });
});

// a market that is over and has money in its vault: every press that says it ended names that money and the way to it
const FOUND_OVER = "This market has ended. Your USDC is in its vault. Press Manage on it under My markets: a locked vault pays 7 days after you give notice there and once nobody has a position.";
const IN_VAULT = { stage: "ready", closed: true, lpEquity: 1_000_000_000n };

describe("what is said of the stake and of the time that is left", () => {
  const long = new Error("Transaction too large: 1250 > 1232");
  /** a market whose stake has a step of its own, which is refused while the wallet holds less than it: in the press that makes the market (both kinds of wallet), and in a Finish */
  const ways: [string, (o: { at: () => void }) => Promise<{ said: string }>][] = [false, true].map((together) => [`made here, together ${together}`, ({ at }) => { const one = once("market lock", long); return browser().press({ together, fails: (l) => { one(l); if (l === "stake lock") { at(); throw refused(1); } } }); }]);
  ways.push(["a Finish", async ({ at }) => { const b = browser(), one = once("market lock", long), two = once("stake lock", new Error("User rejected the request.")); await b.press({ fails: (l) => { one(l); two(l); } }); return b.press({ resume: true, fails: (l) => { if (l === "stake lock") { at(); throw refused(1); } } }); }]);
  const isIn = () => { h.chain = { ...h.chain, buffered: true, locked: true, lockReady: false }; };
  it.each(ways)("%s: a stake that the chain shows at the second look is in, and the launch goes on with it", async (_n, go) => {
    for (const first of ["no answer", "a node behind"]) {
      Object.assign(h, { usdc: 10_000_000_000n, chain: { stage: "none" }, sent: [], signed: [], look: null });
      const r = await go({ at: () => { h.usdc = 0n; let n = 0; if (first === "no answer") isIn(); h.look = () => { n++; if (first === "no answer" && n === 1) throw new Error("no answer"); if (first === "a node behind" && n === 2) isIn(); }; } });
      expect(r.said, first).toBe("ready"); expect(h.sent.at(-1)).toBe("open"); expect(h.sent).not.toContain("price with stake");
    }
  });
  it.each(ways)("%s: the chain does not answer: that is said, and nothing of whether the stake is in", async (_n, go) => {
    const r = await go({ at: () => { h.usdc = 0n; h.look = () => { throw new Error("no answer"); }; } }); expect(r.said).toBe(STAKE_UNREAD()); expect(r.said).not.toMatch(/did not go in/); expect(h.sent).not.toContain("open");
  });
  it.each(ways)("%s: the chain shows twice that it is not in: that is said", async (_n, go) => {
    let looks = 0; const r = await go({ at: () => { h.usdc = 0n; h.look = () => { looks++; }; } }); expect(r.said).toBe(stakeShort()); expect(looks).toBe(2);
  });
  it("a number of minutes stands only where the chain has told how long a slot takes", async () => {
    onTestFinished(() => __slotSecondsForTest()); const all = () => [askNoLock(true, true), stakeShort(), STAKE_UNREAD(), endedLine()];
    __slotSecondsForTest(); for (const x of all()) expect(x).not.toMatch(/\d+ (s|min|h)\b/); expect(askNoLock(true, true)).toContain("finish it soon");
    const conn = (numSlots: number) => ({ getRecentPerformanceSamples: async () => [{ numSlots, samplePeriodSecs: 60 }] }) as never;
    await learnSlotSeconds(conn(1)); for (const x of all()) expect(x).not.toMatch(/\d+ (s|min|h)\b/); // an answer that measures nothing
    await learnSlotSeconds(conn(150)); for (const x of all()) expect(x).toContain("60 min"); // 0.4 s, measured
    await learnSlotSeconds(conn(250)); for (const x of all()) expect(x).toContain("36 min");
  });
  it("a press asks the chain how long a slot takes where that is not known", async () => {
    onTestFinished(() => __slotSecondsForTest()); __slotSecondsForTest(); const b = browser(); let asked = 0; b.conn.getRecentPerformanceSamples = async () => { asked++; return [{ numSlots: 250, samplePeriodSecs: 60 }]; };
    const one = once("market lock", long), two = once("stake lock", long); expect((await b.press({ fails: (l) => { one(l); two(l); } })).said).toContain("36 min"); expect(asked).toBe(1); await b.press({ resume: true }); expect(asked).toBe(1);
  });
  it("which stop was only the price: a yes to the question outlives that one and no other", async () => {
    const stop = async (fails: (l: string) => void, feed?: () => Promise<unknown>) => { Object.assign(h, { gate: false, chain: { stage: "none" }, sent: [] }); const b = browser(), q = await b.press(); const r = await b.yes(q, { fails, ...(feed ? { feed } : {}) }); return { r, e: h.last, b }; };
    for (const code of [300, 301, 965, 973]) expect(priceWent((await stop(once("price", refused(code)))).e), `${code}`).toBe(true);
    for (const e of [refused(1), refused(983), new Error("User rejected the request.")]) expect(priceWent((await stop(once("price", e))).e)).toBe(false);
    expect(priceWent((await stop(() => {}, async () => { throw new Error("no server"); })).e)).toBe(false);
    for (const x of [null, undefined, "x", new Error(PRICE_GONE), new LaunchPaused(LOCK_UNSEEN)]) expect(priceWent(x)).toBe(false);
  });
  it("a Finish that carries such a yes puts the stake in with the price and is not asked again; without it the question comes", async () => {
    for (const kept of [true, false]) {
      Object.assign(h, { gate: true, chain: { stage: "none" }, sent: [], signed: [] }); const b = browser(), one = once("market lock", long), two = once("stake lock", refused(1403)), q = await b.press({ fails: (l) => { one(l); two(l); } });
      expect((await b.yes(q, { fails: once("price with stake", refused(300)) })).said).toBe(PRICE_GONE); expect(priceWent(h.last)).toBe(true); h.sent = []; h.gate = false;
      const r = await b.press({ resume: true, ...(kept ? { plainOk: { finish: true } } : {}) }); if (kept) { expect(r).toEqual({ said: "ready", plain: true }); expect(h.sent).toEqual(["price with stake", "open"]); } else { expect(r.ask).toBeTruthy(); expect(h.sent).toEqual([]); }
    }
  });
});

describe("what a press says of a market that is over, with money in its vault", () => {
  /** a launch that a first press left at its price step, so that a second one can finish it */
  const left = async (said = true) => { const b = browser(); await b.press({ said, fails: once("price", new Error("User rejected the request.")) }); h.sent = []; return b; };
  it("signed together, another tab filled it and it ended before the opening goes out", async () => {
    Object.assign(h, { endedAfter: "price", enable: IN_VAULT });
    const b = browser();
    expect((await b.press({ together: true })).said).toBe(`${FOUND_OVER} ${LOCKED_LATER}`);
    expect(h.sent).not.toContain("open"); expect(notesOf(b.store)).toEqual([]);
  });
  it("Finish launch on a market that reads over from the start", async () => {
    for (const [said, after] of [[true, LOCKED_LATER], [false, PLAIN_NOW]] as const) {
      Object.assign(h, { chain: { stage: "none" }, enable: { stage: "no-risk" } }); const b = await left(said);
      h.chain = { ...h.chain, stage: "closed", buffered: true }; h.enable = IN_VAULT;
      expect((await b.press({ resume: true, said })).said).toBe(`${FOUND_OVER} ${after}`);
      expect(h.sent).toEqual([]); expect(notesOf(b.store)).toEqual([]);
    }
  });
  it("the market reads over right after it was made", async () => {
    Object.assign(h, { overAfter: "market lock", enable: IN_VAULT });
    expect((await browser().press()).said).toBe(`${FOUND_OVER} ${LOCKED_LATER}`);
    expect(h.sent).toEqual(["accounts lock", "market lock"]);
  });
  it("opened in another tab and over since: it is not said to have ended while this press opened it", async () => {
    const b = await left(false); h.chain = { ...h.chain, stage: "priced", buffered: true }; h.enable = IN_VAULT;
    expect((await b.press({ resume: true, said: false })).said).toBe(`${FOUND_OVER} ${PLAIN_NOW}`);
    expect(h.sent).toEqual([]);
  });
  it("the opening finds it closed with the vault filled, and a node does not answer the second look: the vault and the stake are both named", async () => {
    Object.assign(h, { openSays: "This market has closed, so nothing was sent. The USDC in your vault on it is under My markets.", silent: true });
    const b = browser();
    expect((await b.press({ said: false })).said).toBe(`This market has ended. Your USDC is in its vault. Press Manage on it under My markets to see what you can take out. ${PLAIN_NOW}`);
    expect(notesOf(b.store)).toEqual([]);
  });
  it("a press that found it closed before it sent anything is not told it ended while it was opening it", async () => {
    for (const says of [MARKET_CLOSED, "This market has closed, so nothing was sent. The USDC in your vault on it is under My markets."]) {
      Object.assign(h, { chain: { stage: "none" }, sent: [], signed: [], openSays: says, enable: IN_VAULT });
      const b = browser();
      expect((await b.press({ said: false })).said).toBe(`${FOUND_OVER} ${PLAIN_NOW}`);
      expect(notesOf(b.store)).toEqual([]);
    }
  });
  it("with nothing in the vault the press says what it said before", async () => {
    const b = await left(); h.chain = { ...h.chain, stage: "closed", buffered: true }; h.enable = { stage: "no-risk", closed: true, lpEquity: 0n };
    expect((await b.press({ resume: true })).said).toBe(inLock(ENDED_BUFFERED));
  });
  it("... and where the vault can not be read, nothing is said of what is in it", async () => {
    const b = await left(); h.chain = { ...h.chain, stage: "closed", buffered: false }; h.silent = true;
    const { said } = await b.press({ resume: true });
    expect(said).toMatch(/^This market ended before it opened/); expect(said).not.toMatch(/None of your USDC/);
  });
});
