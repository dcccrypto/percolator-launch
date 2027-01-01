// @vitest-environment node
/** A wallet that gives back a transaction longer than one may be: the length is counted on what came back, and it is said which step it was. Real signing of the batch (launcher/open.ts); the chain and the plans are stand-ins */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { Keypair, PublicKey, Transaction, TransactionInstruction } from "@solana/web3.js";
const h = vi.hoisted(() => ({ chain: { stage: "none" } as Record<string, unknown>, sent: [] as string[], me: null as unknown, plan: null as unknown as (label: string) => unknown }));
const lands = (label: string) => {
  if (label.startsWith("accounts")) h.chain = { stage: "made", lockReady: label === "accounts lock" };
  if (label.startsWith("market")) h.chain = { ...h.chain, stage: "market", market: Keypair.generate().publicKey, relay: Keypair.generate().publicKey, maxOi: 1n, buffered: label !== "market apart", ...(label === "market lock" ? { locked: true } : {}) };
  if (label === "stake lock") h.chain = { ...h.chain, buffered: true, locked: true }; if (label.startsWith("price")) h.chain = { ...h.chain, stage: "priced", buffered: true };
};
vi.mock("@/lib/engine/addons/views/programs-now", async (o) => ({ ...(await o<object>()), stakeLockThere: async () => true }));
vi.mock("@/lib/engine/addons/token-launch/plans", async (o) => ({ ...(await o<object>()), rentsAhead: () => {}, tokenLaunchEnv: async (_c: unknown, _of: unknown, locked = false) => ({ ...(h as unknown as { env: object }).env, ...(locked ? { lock: {} } : {}) }),
  planRehearsal: async () => h.plan("rehearsal"), planAccounts: async (_c: unknown, env: { lock?: object }) => h.plan(env.lock ? "accounts lock" : "accounts"), planLockAgain: async () => null, readBuffer: async () => null,
  planMarket: async (_c: unknown, env: { lock?: object }, a: { apart?: boolean }) => h.plan(a.apart ? "market apart" : env.lock ? "market lock" : "market"), planStake: () => h.plan("stake lock"), planPrice: async (_c: unknown, _e: unknown, a: { stake?: object }) => h.plan(a.stake === undefined ? "price" : "price with stake") }));
vi.mock("@/lib/engine/addons/token-launch/state", async (o) => ({ ...(await o<object>()), readTokenLaunch: async () => ({ ...h.chain }), stoppedOnChain: async () => [] }));
vi.mock("@/lib/engine/addons/views/enable", async (o) => ({ ...(await o<object>()), readWalletQuote: async () => 10_000_000_000n, planOpen: async () => h.plan("open"), readEnableChain: async () => ({ stage: "no-risk" }), waitOpen: async () => ({ stage: "ready" }), endedNow: async () => false, openTradingFlow: async () => { h.sent.push("open"); return { signatures: ["o"], state: { stage: "ready" } }; } }));
vi.mock("@/lib/feeds/client", async (o) => ({ ...(await o<object>()), readFeedAccount: () => ({ capUsd: 1_000_000_000n, limPrice: 1_000_000n }), feedIsLive: () => true, startsTooLow: () => false }));
vi.mock("@/lib/tx", async (o) => ({ ...(await o<object>()), prewarmTxLanding: () => {}, getFreshBlockhash: async () => Keypair.generate().publicKey.toBase58(), getPriorityFee: async () => 1, presimulateOrThrow: async () => {},
  // what the real one does first: it writes the bytes out, and web3.js throws where there are too many
  broadcastSignedTx: async (_c: unknown, t: Transaction) => { t.serialize({ requireAllSignatures: false, verifySignatures: false }); const label = labelOf(t); h.sent.push(label); lands(label); return "s"; } }));
import { launchTokenFlow } from "@/lib/engine/addons/token-launch/flow";
import { wireSize } from "@/lib/engine/addons/launcher/open";
import { LIGHTHOUSE_PROGRAM_ID, buildBatchTx } from "@/lib/tx";
import { DEFAULT_BUFFER, DEFAULT_LIQUIDITY } from "@/lib/engine/addons/token-launch/terms";

const PROGRAM = Keypair.generate().publicKey;
/** the step a transaction is: the one instruction of ours in it says */
const labelOf = (t: Transaction) => t.instructions.find((i) => i.programId.equals(PROGRAM))!.data.toString();
/** what a wallet adds: `bytes` of data in an instruction of its own */
const guard = (bytes: number) => new TransactionInstruction({ programId: new PublicKey(LIGHTHOUSE_PROGRAM_ID), keys: [], data: Buffer.alloc(bytes) });

/** a wallet that adds `bytes` to the steps named, every time it is asked; `say`: it gives nothing back and throws this */
function browser(o: { add?: Record<string, number>; say?: { on: string; text: string }; oneByOne?: boolean } = {}) {
  const me = Keypair.generate(), pushFeed = Keypair.generate().publicKey, feed = Keypair.generate().publicKey, m = new Map<string, string>(), asked: string[][] = [], signer = Keypair.generate();
  const k = () => Keypair.generate().publicKey;
  (h as unknown as { env: object }).env = { cfgKey: k(), pushFeed, launcher: k(), cfg: {}, feedRelay: k(), percolator: k(), relayRoot: k() };
  h.plan = (label) => ({ label, signers: [signer], instructions: [new TransactionInstruction({ programId: PROGRAM, keys: [{ pubkey: signer.publicKey, isSigner: true, isWritable: false }], data: Buffer.from(label) })] });
  const conn = { getBlockHeight: async () => 1, getSlot: async () => 1, getBalance: async () => 5e9, getLatestBlockhash: async () => ({ blockhash: "x", lastValidBlockHeight: 10 }), getAccountInfo: async (a: PublicKey) => (a.equals(feed) ? { owner: pushFeed, data: Buffer.alloc(8), lamports: 1 } : null), getMultipleAccountsInfo: async (a: PublicKey[]) => a.map(() => null), getMinimumBalanceForRentExemption: async (n: number) => n * 7000, getProgramAccounts: async () => [] };
  const ctx = { conn, lean: { isTransientError: () => false, explainError: String }, dep: { launcher: { cfg: Keypair.generate().publicKey, program: Keypair.generate().publicKey }, feedRelay: Keypair.generate().publicKey, risk: { program: Keypair.generate().publicKey } } };
  const sign = (ts: Transaction[]) => {
    const labels = ts.map(labelOf); asked.push(labels);
    if (o.say && labels.includes(o.say.on)) throw new Error(o.say.text);
    ts.forEach((t, i) => { const n = o.add?.[labels[i]!]; if (n) t.add(guard(n)); });
    return ts;
  };
  /** as lib/tx.ts sendTx: the wallet signs, the other keys sign, the bytes are written out and sent */
  const sender = async ({ wallet, plan }: { wallet: { signTransaction: (t: Transaction) => Promise<Transaction> }; plan: { label: string; instructions: TransactionInstruction[]; signers: Keypair[] } }) => {
    const signed = await wallet.signTransaction(buildBatchTx({ instructions: plan.instructions, computeUnits: 1, priorityFeeMicroLamports: 1, blockhash: PROGRAM.toBase58(), feePayer: me.publicKey }));
    signed.partialSign(...plan.signers); signed.serialize({ requireAllSignatures: false, verifySignatures: false }); h.sent.push(plan.label); lands(plan.label); return "s";
  };
  const press = () => launchTokenFlow({ ctx, store: { get: (x: string) => m.get(x) ?? null, set: (x: string, v: string) => void m.set(x, v), remove: (x: string) => void m.delete(x) }, sleep: async () => {}, now: () => 0,
    wallet: { publicKey: me.publicKey, signTransaction: async (t: Transaction) => sign([t])[0]!, ...(o.oneByOne ? {} : { signAllTransactions: async (t: Transaction[]) => sign(t) }) }, ...(o.oneByOne ? { sender } : {}),
    feed: async () => ({ status: "ready", feed: feed.toBase58(), oiCapUsd: 5000, lamports: 0, spreadBps: 100, flags: [] }) } as never,
    { mint: Keypair.generate().publicKey.toBase58(), symbol: "X", choices: { spreadBps: 150n, lpAmount: DEFAULT_LIQUIDITY, bufAmount: DEFAULT_BUFFER }, stakeLocked: true }).then((r) => r.state.stage as string, (e: Error) => e.message);
  return { press, asked };
}
beforeEach(() => { Object.assign(h, { chain: { stage: "none" }, sent: [] }); });
const SAID = "Your wallet makes this transaction too large to send, so it was not sent.";
import { friendlyRpcError } from "@/lib/engine/friendly-error";
import { askNoLock } from "@/lib/engine/addons/token-launch/flow";

describe("the length of what the wallet gave back", () => {
  it("the page's reading of errors leaves both new sentences as they are", () => {
    for (const x of [SAID, askNoLock(true), askNoLock(false)]) expect(friendlyRpcError(new Error(x))).toBe(x);
  });
  it("is what web3.js writes", () => {
    const a = Keypair.generate(), b = Keypair.generate();
    for (const [n, keys] of [[0, []], [127, [a]], [128, [a, b]], [900, [b]]] as const) {
      const t = buildBatchTx({ instructions: [new TransactionInstruction({ programId: PROGRAM, keys: keys.map((k) => ({ pubkey: k.publicKey, isSigner: true, isWritable: true })), data: Buffer.alloc(n) })], computeUnits: 1, priorityFeeMicroLamports: 1, blockhash: PROGRAM.toBase58(), feePayer: a.publicKey });
      expect(wireSize(t)).toBe(t.serialize({ requireAllSignatures: false, verifySignatures: false }).length);
    }
  });
  // 1100 bytes more: web3.js can still build it and refuses to write it out; 1300: it cannot build it
  it.each([["price", 1100], ["price", 1300], ["open", 1100], ["open", 1300]] as const)("the %s step is too long (+%i): one approval, nothing is sent, and the page says it in words", async (step, n) => {
    const b = browser({ add: { [step]: n } });
    expect(await b.press()).toBe(SAID); expect(b.asked).toHaveLength(1); expect(h.sent).toEqual([]);
  });
  it.each([1100, 1300])("the market step is too long (+%i) only with the stake in it: one more approval with the stake after it, into the lock, and nothing was sent before", async (n) => {
    const b = browser({ add: { "market lock": n } });
    expect(await b.press()).toBe("ready");
    expect(b.asked).toEqual([["accounts lock", "market lock", "price", "open"], ["accounts lock", "market apart", "stake lock", "price", "open"]]); expect(h.sent).toEqual(b.asked[1]);
  });
  it("the accounts step is too long with the lock: no second approval before the question", async () => {
    const b = browser({ add: { "accounts lock": 1100 } });
    expect(await b.press()).toMatch(/^Your insurance stake cannot go into the program's lock/); expect(b.asked).toHaveLength(1); expect(h.sent).toEqual([]);
  });
  it("one by one: a step that comes back too long is not sent, its words are ours, and the market is made with the stake after it", async () => {
    for (const n of [1100, 1300]) {
      Object.assign(h, { chain: { stage: "none" }, sent: [] }); const b = browser({ oneByOne: true, add: { "market lock": n } });
      expect(await b.press()).toBe("ready"); expect(h.sent).toEqual(["accounts lock", "market apart", "stake lock", "price", "open"]);
    }
    Object.assign(h, { chain: { stage: "none" }, sent: [] }); const b = browser({ oneByOne: true, add: { price: 1300 } });
    expect(await b.press()).toBe(SAID); expect(h.sent).toEqual(["accounts lock", "market lock"]);
  });
  it("a wallet that gives nothing back and says in web3.js' words that it could not build it gets the second try, and the page says it in ours", async () => {
    const b = browser({ say: { on: "market lock", text: 'The value of "offset" is out of range. It must be >= 0 and <= 1231.' } });
    expect(await b.press()).toBe("ready"); expect(b.asked).toHaveLength(2); expect(h.sent).toEqual(b.asked[1]);
    Object.assign(h, { chain: { stage: "none" }, sent: [] }); const all = browser({ say: { on: "price", text: "RangeError: offset is out of range" } });
    const said = await all.press(); expect(said).not.toMatch(/offset|RangeError/); expect(h.sent).toEqual([]);
  });
  it("any other refusal is said as it came and starts nothing again", async () => {
    const b = browser({ say: { on: "market lock", text: "User rejected the request." } });
    expect(await b.press()).toMatch(/rejected/); expect(b.asked).toHaveLength(1); expect(h.sent).toEqual([]);
  });
});
