// @vitest-environment node
/**
 * ui-relaunch-1224: one press creates a market AND opens it. Runs the real flow and the real lib/tx send path against a fake chain that keeps every
 * transaction it was handed: how often the wallet is asked, what is sent in which order, and that nothing (above all no money) is sent after a failure.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { Keypair, PublicKey, SendTransactionError, SystemProgram, Transaction, TransactionInstruction } from "@solana/web3.js";
import { companions } from "@percolator/lean";
import { DEFAULT_LAUNCH, type LaunchEnv, type LaunchInputs } from "@/lib/engine/addons/launcher/plans";
import { memoryLaunchStore, loadLaunches } from "@/lib/engine/addons/launcher/store";

const { launcher: L, feedRelay: F } = companions;
const k = () => Keypair.generate().publicKey;
const U = 1_000_000n;
const me = Keypair.generate(), creator = me.publicKey, feedKey = k();
const P = { percolator: k(), dex: k(), mint: k(), vault: k(), rc: k(), relay: k(), token: new PublicKey("TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA") };
const two = (size: number, magic: number, at: number, gap: number) => { const b = Buffer.alloc(size); b.writeUInt32LE(magic, 0); b.writeBigUInt64LE(2n, 8); k().toBuffer().copy(b, at); feedKey.toBuffer().copy(b, at + gap); return b; };
const env = {
  launcher: k(), cfgKey: k(), cfg: { protocolBps: 2000n, bufferBps: 1200n, lpBps: 3200n, minTradeFeeBps: 5n, bufCooldown: 0n, bufDelay: 300n, protocolOwner: k() }, percolator: P.percolator, dex: P.dex, quoteMint: P.mint,
  oracleAdapter: k(), insuranceModule: k(), feedRelay: P.relay, registry: k(), registryData: two(L.FEED_REGISTRY_SIZE, 0x52464c50, 64, 176), relayRoot: k(), relayRootData: two(F.ROOT_SIZE, 0x54525246, 192, 176), gate: null,
  rent: { record: 1, market: 2, adapter: 3, relay: 4 },
} as unknown as LaunchEnv;
vi.mock("@/lib/engine/addons/launcher/plans", async (orig) => ({ ...(await orig<typeof import("@/lib/engine/addons/launcher/plans")>()), launchEnv: async () => env }));
import { launchAndOpenFlow, openTradingFlow, OPEN_NOT_SHOWN, type OpenDeps } from "@/lib/engine/addons/launcher/open";

const inputs: LaunchInputs = { feed: { label: "BTC price feed", symbol: "BTC", feed: feedKey, feedType: 1, feedId: Buffer.alloc(32, 7), shard: 0 }, initPrice: 100n * U, ...DEFAULT_LAUNCH, oracleClass: 1 };
const depositIx = (portfolio: PublicKey, amount: bigint) => { const b = Buffer.alloc(9); b[0] = 6; b.writeBigUInt64LE(amount, 1); return new TransactionInstruction({ programId: P.percolator, data: b, keys: [portfolio, creator, P.vault, P.mint, P.dex, P.token].map((pubkey, i) => ({ pubkey, isSigner: i === 1, isWritable: i < 3 })) }); };
/** what a transaction is, from its instructions alone */
const kindOf = (t: Transaction): string => {
  const has = (p: PublicKey) => t.instructions.some((i) => i.programId.equals(p));
  return t.instructions.some((i) => i.programId.equals(P.percolator) && i.data[0] === 6) ? "money" : has(P.rc) ? "risk" : has(P.relay) ? "price" : has(env.launcher) ? "create" : "?";
};
const deposits = (t: Transaction) => t.instructions.filter((i) => i.programId.equals(P.percolator) && i.data[0] === 6).map((i) => Buffer.from(i.data).readBigUInt64LE(1));

interface World { usdc: bigint; sol: number; ready: boolean; refuse: (kind: string, n: number) => string | null; failOnChain: string | null; simFail: number | null }
function world(o: Partial<World> & { batch?: boolean; tamper?: boolean; decline?: number } = {}) {
  const w: World = { usdc: 5_000n * U, sol: 60_000_000, ready: true, refuse: () => null, failOnChain: null, simFail: null, ...o };
  const wire: { kind: string; bytes: string; sig: string }[] = [], landed: string[] = [], prompts: string[][] = [], tries: Record<string, number> = {};
  let last: Transaction | null = null, bh = 0, riskCfg: PublicKey | null = null;
  const sign = (txs: Transaction[]) => {
    prompts.push(txs.map(kindOf));
    if (o.decline === prompts.length) throw new Error("User rejected the request.");
    if (o.tamper && txs.length > 1) txs[2].add(SystemProgram.transfer({ fromPubkey: creator, toPubkey: k(), lamports: 1 }));
    txs.forEach((t) => t.partialSign(me)); return txs;
  };
  const conn = {
    rpcEndpoint: "http://fake", commitment: "confirmed",
    getMinimumBalanceForRentExemption: async (n: number) => 1_000 + n, getBalance: async () => w.sol, getBalanceAndContext: async () => ({ context: { slot: 1 }, value: w.sol }),
    getTokenAccountBalance: async () => ({ value: { amount: String(w.usdc) } }), getRecentPrioritizationFees: async () => [], getSlot: async () => 1, getBlockTime: async () => Math.floor(Date.now() / 1000),
    getGenesisHash: async () => "EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG", getMultipleAccountsInfo: async (a: unknown[]) => a.map(() => null), getAccountInfo: async () => null,
    getLatestBlockhash: async () => ({ blockhash: new PublicKey(Buffer.alloc(32, ++bh)).toBase58(), lastValidBlockHeight: 100 }),
    simulateTransaction: async (t: { message: { compiledInstructions: unknown[]; staticAccountKeys: PublicKey[] } }) => ({ value: { err: w.simFail !== null && t.message.staticAccountKeys.some((x) => x.equals(P.relay)) ? { InstructionError: [4, { Custom: w.simFail }] } : null, logs: w.simFail !== null ? [`Program ${P.relay} failed: custom program error: 0x${w.simFail.toString(16)}`] : [], unitsConsumed: 1000 } }),
    sendRawTransaction: async (raw: Uint8Array) => {
      const t = Transaction.from(raw), kind = kindOf(t); last = t; tries[kind] = (tries[kind] ?? 0) + 1;
      const bs = Buffer.from(raw).toString("base64");
      const no = w.refuse(kind, tries[kind]); if (no) throw new SendTransactionError({ action: "send", signature: "", transactionMessage: no, logs: [] });
      const sig = `${kind}-sig`; wire.push({ kind, bytes: bs, sig }); if (w.failOnChain !== kind) { landed.push(kind); if (kind === "risk") riskCfg = t.instructions.find((i) => i.programId.equals(P.rc))!.keys[0].pubkey; } return sig;
    },
    getSignatureStatuses: async ([sig]: string[]) => ({ value: [{ err: w.failOnChain && sig === `${w.failOnChain}-sig` ? { InstructionError: [3, { Custom: 1023 }] } : null, confirmationStatus: "confirmed" }] }),
  };
  const wallet = { publicKey: creator, signTransaction: async (t: Transaction) => sign([t])[0], ...(o.batch === false ? {} : { signAllTransactions: async (t: Transaction[]) => sign(t) }) };
  const d = {
    ctx: { conn, dep: { risk: { program: P.rc } }, lean: { isTransientError: () => false, explainError: (e: unknown) => String((e as Error).message ?? e), deployment: { programs: { percolator: P.percolator }, dex: P.dex, quoteMint: P.mint }, client: { deposit: async (a: { portfolio: PublicKey; amount: bigint }) => [depositIx(a.portfolio, a.amount)] } } },
    wallet, sleep: async () => {},
  } as unknown as OpenDeps;
  const base = { market: { imBps: DEFAULT_LAUNCH.imBps, mmBps: DEFAULT_LAUNCH.mmBps, tradeFeeBps: DEFAULT_LAUNCH.tradeFeeBps }, lpEquity: 0n, rx: { long: 0n, short: 0n } };
  const rc = { lpPortfolio: k(), rxLong: k(), rxShort: k() }, cfgAddress = k();
  const read = async () => {
    const stage = landed.includes("money") && w.ready ? "ready" : landed.includes("risk") ? "no-receivers" : "no-risk";
    return { ...base, stage, cfg: stage === "no-risk" ? null : { lpAuth: creator }, cfgAddress: riskCfg ?? cfgAddress, rc, walletBalance: w.usdc } as never;
  };
  return { d, read, prompts, wire, landed, tries, lastTx: () => last };
}
const open = { lpAmount: 1_000n * U };
const go = (h: ReturnType<typeof world>, o: Parameters<typeof launchAndOpenFlow>[3] = {}) => launchAndOpenFlow(h.d, inputs, open, { read: h.read, ...o });
beforeEach(() => vi.spyOn(console, "info").mockImplementation(() => {}));

describe("launchAndOpenFlow", () => {
  it("2 approvals: create; then price feed, risk rules and liquidity signed together and sent in that order; the money is in the last one", async () => {
    const h = world(), stages: string[] = [];
    const r = await go(h, { onStage: (s) => stages.push(s) });
    expect(h.prompts).toEqual([["create"], ["price", "risk", "money"]]);
    expect(h.wire.map((x) => x.kind)).toEqual(["create", "price", "risk", "money"]);
    expect(deposits(h.lastTx()!)).toEqual([1_000n * U, 5n * U, 5n * U]);
    expect(r.opened.state.stage).toBe("ready");
    expect(r.signatures).toEqual(["create-sig", "price-sig", "risk-sig", "money-sig"]);
    expect(stages).toEqual(["create", "price", "risk", "liquidity", "ready"]);
  });
  it("every transaction fits a packet, with room for a wallet's guard", async () => {
    const h = world(); await go(h);
    for (const x of h.wire) expect(Buffer.from(x.bytes, "base64").length, x.kind).toBeLessThanOrEqual(1232 - 90); // room for a wallet's own guard instruction
  });
  it("the risk rules are refused on chain: the signed liquidity transaction is never sent, nobody is asked again, and the error says which market to finish", async () => {
    const h = world({ failOnChain: "risk" });
    const e = await go(h).then(() => null, (x) => x);
    expect(e?.unopened?.market).toBeInstanceOf(PublicKey);
    expect(h.wire.map((x) => x.kind)).toEqual(["create", "price", "risk"]);
    expect(h.prompts).toHaveLength(2);
  });
  it("the price step is refused in the test run: no second approval, nothing of the opening is sent, and the launch can be resumed", async () => {
    const h = world({ simFail: 300 }), store = memoryLaunchStore();
    const e = await go(h, { store }).then(() => null, (x) => x);
    expect(e?.code).toBe(300);
    expect(h.prompts).toEqual([["create"]]);
    expect(h.landed).toEqual(["create"]);
    expect(loadLaunches(store, env.cfgKey, creator)[0].done).toEqual([true, false]);
  });
  it("the second approval is declined: the market exists, no money moved, the launch can be resumed with one approval", async () => {
    const h = world({ decline: 2 });
    const e = await go(h).then(() => null, (x) => x);
    expect(h.landed).toEqual(["create"]);
    expect(e?.session?.done).toEqual([true, false]);
  });
  it("too little USDC or SOL is said before the first approval", async () => {
    const a = world({ usdc: 1_009n * U }); await expect(go(a)).rejects.toThrow(/this wallet holds/i); expect(a.prompts).toHaveLength(0);
    const b = world({ sol: 10_000_000 }); await expect(go(b)).rejects.toThrow(/about 0.04 SOL/); expect(b.prompts).toHaveLength(0);
  });
  it("a wallet that returns something other than what was shown: nothing of the batch is sent", async () => {
    const h = world({ tamper: true });
    await expect(go(h)).rejects.toThrow(/different transactions/);
    expect(h.wire.map((x) => x.kind)).toEqual(["create"]);
  });
  it("a node that has not seen the previous step yet: the SAME signed bytes are sent again, without asking the wallet", async () => {
    const seen: string[] = [];
    const h = world({ refuse: (kind, n) => (kind === "money" && n < 3 ? "Transaction simulation failed: Error processing Instruction 3: invalid account data for instruction" : null) });
    const raw = (h.d.ctx.conn as unknown as { sendRawTransaction: (b: Uint8Array) => Promise<string> }), orig = raw.sendRawTransaction;
    raw.sendRawTransaction = async (b) => { if (kindOf(Transaction.from(b)) === "money") seen.push(Buffer.from(b).toString("base64")); return orig(b); };
    await go(h);
    expect(seen).toHaveLength(3); expect(new Set(seen).size).toBe(1);
    expect(h.prompts).toHaveLength(2);
    expect(h.wire.filter((x) => x.kind === "money")).toHaveLength(1);
  });
  it("an approval that outlived its blockhash is asked for once more, not sent twice", async () => {
    const h = world({ refuse: (kind, n) => (kind === "price" && n === 1 ? "Transaction simulation failed: Blockhash not found" : null) });
    await go(h);
    expect(h.prompts).toEqual([["create"], ["price", "risk", "money"], ["price", "risk", "money"]]);
    expect(h.landed).toEqual(["create", "price", "risk", "money"]);
  });
  it("the batch was broadcast and only its confirmation says the blockhash expired: it may have landed, so the wallet is never asked for a second one", async () => {
    const h = world(), raw = h.d.ctx.conn as unknown as { getSignatureStatuses: (s: string[]) => Promise<unknown> }, orig = raw.getSignatureStatuses;
    raw.getSignatureStatuses = async ([s]) => (s === "price-sig" ? { value: [{ err: "BlockhashNotFound", confirmationStatus: "confirmed" }] } : orig([s]));
    await expect(go(h)).rejects.toThrow(/blockhash/i);
    expect(h.prompts).toEqual([["create"], ["price", "risk", "money"]]); expect(h.tries.price).toBe(1); expect(h.tries.money).toBeUndefined();
  });
  it("sent but not shown yet: says so, sends nothing more", async () => {
    const h = world({ ready: false });
    await expect(go(h)).rejects.toThrow(OPEN_NOT_SHOWN);
    expect(h.wire.filter((x) => x.kind === "money")).toHaveLength(1); expect(h.prompts).toHaveLength(2);
  });
  it("a wallet that cannot sign several at once gets one approval per step, in the same order", async () => {
    const h = world({ batch: false });
    await go(h);
    expect(h.prompts).toEqual([["create"], ["price"], ["risk"], ["money"]]);
    expect(h.landed).toEqual(["create", "price", "risk", "money"]);
  });
  it("one approval per step: the page is told about the price step too, so it never shows step 1 while the wallet asks for step 2", async () => {
    const h = world({ batch: false }), log: string[] = [];
    const sign = h.d.wallet.signTransaction!;
    (h.d.wallet as { signTransaction: typeof sign }).signTransaction = async (t: Transaction) => { log.push(`wallet:${kindOf(t)}`); return sign(t as never) as never; };
    await go(h, { onStage: (x) => log.push(x) });
    expect(log.slice(0, 4)).toEqual(["create", "wallet:create", "price", "wallet:price"]);
  });
});

describe("openTradingFlow (Finish opening)", () => {
  const args = { market: k(), creator, record: k(), lpAmount: 1_000n * U };
  it("nothing of the opening on chain: one approval for both transactions", async () => {
    const h = world(); const r = await openTradingFlow(h.d, args, { read: h.read });
    expect(h.prompts).toEqual([["risk", "money"]]); expect(r.state.stage).toBe("ready");
  });
  it("the risk rules are there already: only the liquidity transaction, one approval", async () => {
    const h = world(); h.landed.push("risk");
    await openTradingFlow(h.d, args, { read: h.read });
    expect(h.prompts).toEqual([["money"]]);
  });
  it("already open: no approval", async () => {
    const h = world(); h.landed.push("risk", "money");
    expect((await openTradingFlow(h.d, args, { read: h.read })).signatures).toEqual([]); expect(h.prompts).toHaveLength(0);
  });
  it("another wallet's market, or paused: refused before any approval", async () => {
    const h = world();
    await expect(openTradingFlow(h.d, { ...args, creator: k() }, { read: h.read })).rejects.toThrow(/only the market's creator/i);
    await expect(openTradingFlow(h.d, args, { read: h.read, paused: true })).rejects.toThrow(/paused/i);
    expect(h.prompts).toHaveLength(0);
  });
});
