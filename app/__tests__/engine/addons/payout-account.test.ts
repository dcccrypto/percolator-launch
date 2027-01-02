// @vitest-environment node
/**
 * A creator who handed their usual token account to another key: the program refuses it (908), the fees wait, and whoever stakes leaves without a share of them. The claim (and the payout in
 * front of a stake, which is the same plan) takes another account of the creator's. Here the plan's instructions run on a small model of the rules of the three programs that judge them;
 * payout-account.it.test.ts runs it on the compiled ones.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Connection, Keypair, PublicKey, SystemInstruction, SystemProgram, type TransactionInstruction } from "@solana/web3.js";
import { ASSOCIATED_TOKEN_PROGRAM_ID, TOKEN_PROGRAM_ID, getAssociatedTokenAddressSync } from "@solana/spl-token";
import { MAGIC, MARKET_SIZE, MktOff, STATUS, companions, parseMarket } from "@percolator/lean";
import { asTheyPayNow } from "@/lib/engine/addons/stake-now";
import type { AddonsContext } from "@/lib/engine/addons/context";
import { invalidateReads } from "@/lib/engine/poll";
import { forgetScans } from "@/lib/engine/scan";
import { PROGRAM_LOADER } from "@/lib/engine/addons/views/programs-now";
import { NO_ACCOUNT_FOR_CREATOR, planClaim, planPayoutFirst, readEarnings } from "@/lib/engine/addons/launcher/earnings";
import { OTHER_FEE_ACCOUNTS, creatorFeeAccount } from "@/lib/engine/addons/launcher/fee-account";
import { rentFloor, resetRentCache } from "@/lib/engine/rent";
import { createBatchRpc } from "@/lib/batchRpc";

const { launcher: L } = companions;
function buildLauncherCfg(a: {
  percolator: PublicKey; dex: PublicKey; quoteMint: PublicKey; protocolOwner: PublicKey;
  insuranceModule: PublicKey; oracleAdapter: PublicKey; feedRelay: PublicKey; riskController: PublicKey;
  feedRegistry: PublicKey; pythPushProg: PublicKey;
  protocolBps?: bigint; bufferBps?: bigint; bufCooldown?: bigint; bufDelay?: bigint; liquidityBps?: bigint;
}): Buffer {
  const b = Buffer.alloc(L.LAUNCHER_CFG_SIZE);
  b.writeUInt32LE(0x46434c50, 0); // "PLCF"
  b[4] = L.LAUNCHER_VERSION;
  a.percolator.toBuffer().copy(b, 8);
  a.dex.toBuffer().copy(b, 40);
  a.quoteMint.toBuffer().copy(b, 72);
  a.protocolOwner.toBuffer().copy(b, 104);
  a.insuranceModule.toBuffer().copy(b, 136);
  a.oracleAdapter.toBuffer().copy(b, 168);
  b.writeBigUInt64LE(a.protocolBps ?? 1000n, 200);
  b.writeBigUInt64LE(a.bufferBps ?? 2000n, 208);
  b.writeBigUInt64LE(10n, 216); // minTradeFeeBps
  b.writeBigUInt64LE(a.bufCooldown ?? 150n, 224);
  b.writeBigUInt64LE(a.bufDelay ?? 1500n, 232);
  a.feedRelay.toBuffer().copy(b, 376);
  a.riskController.toBuffer().copy(b, 408);
  b.writeBigUInt64LE(a.liquidityBps ?? 1000n, 440);
  a.feedRegistry.toBuffer().copy(b, 472);
  a.pythPushProg.toBuffer().copy(b, 504);
  return b;
}

function buildMarketRecord(a: {
  cfg: PublicKey; market: PublicKey; creator: PublicKey; marketId: bigint; adapterCfg: PublicKey;
  protocolBps?: bigint; bufferBps?: bigint; liquidityBps?: bigint;
}): Buffer {
  const b = Buffer.alloc(L.MARKET_RECORD_SIZE);
  b.writeUInt32LE(0x524d4c50, 0); // "PLMR"
  b[4] = 255; // splitBump
  b[5] = 0;   // verified
  b[6] = 1;   // oracleClass = feedRelay
  b[7] = 255; // oracleBump
  a.cfg.toBuffer().copy(b, 8);
  a.market.toBuffer().copy(b, 40);
  a.creator.toBuffer().copy(b, 72);
  b.writeBigUInt64LE(a.marketId, 104);
  b.writeBigUInt64LE(a.protocolBps ?? 1000n, 112);
  b.writeBigUInt64LE(a.bufferBps ?? 2000n, 160);
  a.adapterCfg.toBuffer().copy(b, 176);
  b.writeBigUInt64LE(a.liquidityBps ?? 1000n, 208);
  return b;
}

function buildMarketBytes(a: {
  dex: PublicKey; oracleAuth: PublicKey; marketId: bigint; rewardAccrued?: bigint;
}): Buffer {
  const b = Buffer.alloc(MARKET_SIZE);
  b.writeUInt32LE(MAGIC.MARKET, MktOff.magic);
  b.writeBigUInt64LE(a.marketId, MktOff.marketId);
  a.dex.toBuffer().copy(b, MktOff.dex);
  a.oracleAuth.toBuffer().copy(b, MktOff.oracleAuth);
  if (a.rewardAccrued) b.writeBigUInt64LE(a.rewardAccrued, MktOff.rewardAccrued);
  return b;
}

const key = (n: number) => new PublicKey(Uint8Array.from({ length: 32 }, () => n));
/** what the fake node asks for a token account: the app's own upper figure */
const RENT = rentFloor(165);
type A = { owner: PublicKey; data: Buffer; lamports: number };
/** `payer` 1, `creator` 2, quote mint 3 and the first further account of the two: the package @percolator/lean holds the same address */
const payer = key(1), creator = key(2), mint = key(3), FIRST = "AZTB3TkcS757WN7yefE5oA9dBp2TonmP6FJnK2P2VZMk";

function world() {
  const perc = key(10), program = key(11), cfgKey = key(12), dex = key(13), protocol = key(14), ins = key(15), market = key(16), record = key(17);
  const at = new Map<string, A>(), of = (k: PublicKey) => at.get(k.toBase58()), set = (k: PublicKey, a: A) => at.set(k.toBase58(), a);
  set(cfgKey, { owner: program, lamports: 1, data: buildLauncherCfg({ percolator: perc, dex, quoteMint: mint, protocolOwner: protocol, insuranceModule: ins, oracleAdapter: key(20), feedRelay: key(21), riskController: key(22), feedRegistry: key(23), pythPushProg: key(24), liquidityBps: 0n }) });
  set(record, { owner: program, lamports: 1, data: buildMarketRecord({ cfg: cfgKey, market, creator, marketId: 1n, adapterCfg: key(25), liquidityBps: 0n }) });
  set(market, { owner: perc, lamports: 1, data: buildMarketBytes({ dex, oracleAuth: key(26), marketId: 1n, rewardAccrued: 10_000_000n }) });
  const read = (k: PublicKey) => of(k) ?? null;
  const ctx = {
    conn: {
      getAccountInfo: async (k: PublicKey) => read(k), getMultipleAccountsInfo: async (ks: PublicKey[]) => ks.map(read), getMinimumBalanceForRentExemption: async () => RENT,
      getProgramAccounts: async () => [{ pubkey: record, account: of(record) }],
      // the token accounts that the node lists for an owner
      getTokenAccountsByOwner: async (o: PublicKey) => ({ value: [...at].filter(([, a]) => a.owner.equals(TOKEN_PROGRAM_ID) && a.data.subarray(32, 64).equals(o.toBuffer())).map(([k, account]) => ({ pubkey: new PublicKey(k), account })) }),
    },
    lean: { deployment: { programs: { percolator: perc, insuranceModule: ins }, dex, quoteMint: mint }, client: { vaultAccounts: async () => ({ dex, mint, vault: key(27) }) } },
    dep: { launcher: { program, cfg: cfgKey } },
  } as unknown as AddonsContext;
  const splitPda = L.deriveSplitPda(program, record)[0], ata = (o: PublicKey) => getAssociatedTokenAddressSync(mint, o, true);
  const token = (o: PublicKey, state = 1): A => { const data = Buffer.alloc(165); mint.toBuffer().copy(data, 0); o.toBuffer().copy(data, 32); data[108] = state; return { owner: TOKEN_PROGRAM_ID, data, lamports: RENT }; };
  const takes = (k: PublicKey, o: PublicKey) => { const a = of(k); return !!a && a.owner.equals(TOKEN_PROGRAM_ID) && a.data.length >= 165 && a.data.subarray(0, 32).equals(mint.toBuffer()) && a.data.subarray(32, 64).equals(o.toBuffer()) && a.data[108] === 1; };
  const empty = (k: PublicKey) => { const a = of(k); return !a || (a.owner.equals(SystemProgram.programId) && a.data.length === 0); };
  /** what the programs say to one instruction; null = done. `paid`: the accounts that a payout paid the creator into */
  const paid: PublicKey[] = [];
  const run = (ix: TransactionInstruction): string | null => {
    const k = ix.keys.map((m) => m.pubkey);
    if (ix.programId.equals(ASSOCIATED_TOKEN_PROGRAM_ID)) { if (empty(k[1]!)) set(k[1]!, token(k[2]!)); else if (!of(k[1]!)!.data.subarray(32, 64).equals(k[2]!.toBuffer())) return "InvalidOwner"; return null; }
    if (ix.programId.equals(SystemProgram.programId)) {
      const type = SystemInstruction.decodeInstructionType(ix);
      if (type === "Transfer") { const t = SystemInstruction.decodeTransfer(ix), had = of(t.toPubkey); set(t.toPubkey, { owner: had?.owner ?? SystemProgram.programId, data: had?.data ?? Buffer.alloc(0), lamports: (had?.lamports ?? 0) + Number(t.lamports) }); return null; }
      const a = SystemInstruction.decodeAllocateWithSeed(ix); if (!empty(a.accountPubkey)) return "account already in use"; set(a.accountPubkey, { owner: a.programId, data: Buffer.alloc(a.space), lamports: of(a.accountPubkey)?.lamports ?? 0 }); return null;
    }
    if (ix.programId.equals(TOKEN_PROGRAM_ID)) { const a = of(k[0]!); if (!a || !a.owner.equals(TOKEN_PROGRAM_ID) || a.data[108] !== 0 || a.lamports < RENT) return "InitializeAccount3"; set(k[0]!, { ...token(new PublicKey(ix.data.subarray(1))), lamports: a.lamports }); return null; }
    if (!takes(k[8]!, protocol) || !takes(k[9]!, creator) || !takes(k[11]!, splitPda)) return "908";
    paid.push(k[9]!); return null;
  };
  /** one transaction: all of it, or nothing */
  const send = (ixs: readonly TransactionInstruction[]): string | null => { const was = new Map(at), n = paid.length; for (const ix of ixs) { const no = run(ix); if (no) { at.clear(); for (const [k, v] of was) at.set(k, v); paid.length = n; return no; } } return null; };
  const claim = async (who = payer) => { const plan = await planClaim(ctx, { record, payer: who }); return { plan, no: send(plan.instructions), into: paid.at(-1) }; };
  return { set, of, ata, token, takes, claim, send, ctx, market, record, splitPda, protocol };
}
const further = (i: number, who = payer) => PublicKey.createWithSeed(who, `fees${i}:${creator.toBase58()}`.slice(0, 32), TOKEN_PROGRAM_ID);
const sol = (lamports: number): A => ({ owner: SystemProgram.programId, data: Buffer.alloc(0), lamports });

describe("the creator's part of a payout", () => {
  beforeEach(() => resetRentCache());
  it("says how many token accounts it opens: three at most, and none once they are there", async () => {
    const w = world(); expect((await w.claim()).plan.opens).toBe(3); expect((await w.claim()).plan.opens).toBeUndefined();
    w.set(w.ata(creator), w.token(key(40))); const a = await w.claim(); expect(a.plan.opens).toBe(1); // another account of the creator's, made anew
    expect((await w.claim()).plan.opens).toBeUndefined();
    expect((await world().claim(creator)).plan.opens).toBe(2); // the creator's own is theirs to close: its rent is not counted
  });
  it("goes to the usual account, which is made when it is not there", async () => {
    const w = world(), a = await w.claim();
    expect(a.no).toBeNull(); expect(a.into).toEqual(w.ata(creator)); expect(a.plan.once).toBeUndefined(); expect(a.plan.instructions).toHaveLength(4);
    expect(a.plan.aside).toBeUndefined(); // the page says nothing about another account
    const b = await w.claim(); expect(b.no).toBeNull(); expect(b.plan.instructions).toHaveLength(2); // the usual account is made in front also when it is there
  });
  it.each([["belongs to somebody else", key(40), 1], ["is frozen", creator, 2]] as const)("the usual account %s: another account of the creator's takes it, and the next one goes there too", async (_, owner, state) => {
    const w = world(); w.set(w.ata(creator), w.token(owner, state));
    const a = await w.claim();
    expect(a.no).toBeNull(); expect(a.into!.toBase58()).toBe(FIRST); expect(w.takes(a.into!, creator)).toBe(true); expect(a.plan.once).toEqual(a.into);
    expect(a.plan.aside).toBe(true); // the page says that it went into another account (CreatorEarnings)
    const b = await w.claim(); expect(b.no).toBeNull(); expect(b.into!.toBase58()).toBe(FIRST); expect(b.plan.instructions).toHaveLength(1); expect(b.plan.once).toBeUndefined();
  });
  it("an account that somebody else made for the creator takes the next payer's payout too: no second one is paid for", async () => {
    const w = world(); w.set(w.ata(creator), w.token(key(40)));
    const a = await w.claim(); expect(a.no).toBeNull(); expect(a.into!.toBase58()).toBe(FIRST);
    const b = await w.claim(key(50)); expect(b.no).toBeNull(); expect(b.into!.toBase58()).toBe(FIRST); expect(b.plan.instructions).toHaveLength(1);
  });
  it("of several accounts of the creator's that can take them, the fullest is taken", async () => {
    const w = world(); w.set(w.ata(creator), w.token(key(40)));
    for (const [n, holds, state] of [[60, 5n, 1], [61, 9n, 1], [62, 100n, 2]] as const) { const t = w.token(creator, state); t.data.writeBigUInt64LE(holds, 64); w.set(key(n), t); }
    const a = await w.claim(); expect(a.no).toBeNull(); expect(a.into).toEqual(key(61)); expect(a.plan.once).toBeUndefined();
  });
  it("an account of the creator's that a stranger may close is not taken", async () => {
    const w = world(); w.set(w.ata(creator), w.token(key(40)));
    const t = w.token(creator); t.data.writeUInt32LE(1, 129); key(40).toBuffer().copy(t.data, 133); w.set(key(60), t);
    const x = await w.claim(); expect(x.no).toBeNull(); expect(x.into!.toBase58()).toBe(FIRST);
  });
  it.each([["names far more than the known rent", async () => 5_000_000_000], ["says 0", async () => 0], ["does not answer", () => new Promise<number>(() => {})]] as const)("a node that %s: the stake's payout is built at the app's figure and lands", async (_, rent) => {
    const w = world(); w.set(w.ata(creator), w.token(key(40)));
    (w.ctx.conn as unknown as Record<string, unknown>).getMinimumBalanceForRentExemption = rent;
    vi.useFakeTimers();
    try {
      const asked = planPayoutFirst(w.ctx, { market: w.market, payer });
      asked.catch(() => {});
      await vi.advanceTimersByTimeAsync(25_000);
      const plan = (await asked)!;
      expect(SystemInstruction.decodeTransfer(plan.instructions.find((ix) => ix.programId.equals(SystemProgram.programId))!).lamports).toBe(BigInt(RENT));
      expect(w.send(plan.instructions)).toBeNull();
    } finally { vi.useRealTimers(); }
  });
  it("a node that names a balance below nothing moves nothing: the claim and the stake's payout are refused", async () => {
    const w = world(); w.set(w.ata(creator), w.token(key(40))); w.set(await further(0), sol(-5_000_000_000));
    await expect(planClaim(w.ctx, { record: w.record, payer })).rejects.toThrow(/ask another node/);
    await expect(planPayoutFirst(w.ctx, { market: w.market, payer })).rejects.toThrow(/ask another node/);
  });
  it("through a real Connection: a balance below nothing is refused, not added to the transfer", async () => {
    const w = world(), first = await further(0), at = new Map([[w.ata(creator).toBase58(), w.token(key(40))], [first.toBase58(), sol(-5_000_000_000)]]);
    const value = (a?: A) => (a ? { lamports: a.lamports, owner: a.owner.toBase58(), data: [a.data.toString("base64"), "base64"], executable: false, rentEpoch: 0 } : null);
    const fetch = async (_: unknown, init?: { body?: unknown }) => {
      const { id, method, params } = JSON.parse(String(init!.body)) as { id: string; method: string; params: [string[]] };
      const result = method === "getMinimumBalanceForRentExemption" ? RENT : { context: { slot: 1 }, value: method === "getMultipleAccounts" ? params[0].map((k) => value(at.get(k))) : [] };
      return new Response(JSON.stringify({ jsonrpc: "2.0", id, result }), { status: 200, headers: { "content-type": "application/json" } });
    };
    const conn = new Connection("http://node.invalid", { fetch: fetch as never });
    await expect(creatorFeeAccount(conn, { payer, creator, mint })).rejects.toThrow(/ask another node/);
  });
  it("a list of accounts that never comes holds up nothing", async () => {
    const w = world(); w.set(w.ata(creator), w.token(key(40)));
    (w.ctx.conn as unknown as Record<string, unknown>).getTokenAccountsByOwner = () => new Promise(() => {});
    vi.useFakeTimers();
    try { const r = w.claim(); await vi.advanceTimersByTimeAsync(8_000); const a = await r; expect(a.no).toBeNull(); expect(a.into!.toBase58()).toBe(FIRST); } finally { vi.useRealTimers(); }
  });
  it("a stake does not depend on the creator's accounts: when none of them can take the payout, none goes in front", async () => {
    const w = world(); w.set(w.ata(creator), w.token(key(40)));
    const stays = vi.fn(), front = () => planPayoutFirst(w.ctx, { market: w.market, payer }, stays);
    expect(await front()).not.toBeNull(); expect(stays).not.toHaveBeenCalled();
    for (let i = 0; i < OTHER_FEE_ACCOUNTS; i++) w.set(await further(i), w.token(key(40)));
    expect(await front()).toBeNull(); expect(stays).toHaveBeenCalledTimes(1); // the leaver is told that the fees stay
  });
  it("a node that answers nothing for the market: none goes in front, and the leaver is told", async () => {
    const w = world(), stays = vi.fn();
    expect(await planPayoutFirst(w.ctx, { market: key(99), payer }, stays)).toBeNull(); expect(stays).toHaveBeenCalledTimes(1);
  });
  it("a node that does not list the creator's accounts holds up nothing: a further one is made as before", async () => {
    const w = world(); w.set(w.ata(creator), w.token(key(40)));
    (w.ctx.conn as unknown as Record<string, unknown>).getTokenAccountsByOwner = async () => { throw new Error("method not found"); };
    const a = await w.claim(); expect(a.no).toBeNull(); expect(a.into!.toBase58()).toBe(FIRST);
  });
  it("SOL that somebody sent to the address of an account that is not there holds up nothing", async () => {
    for (const which of [(w: ReturnType<typeof world>) => w.ata(creator), (w: ReturnType<typeof world>) => w.ata(w.protocol), (w: ReturnType<typeof world>) => w.ata(w.splitPda)]) {
      const w = world(); w.set(which(w), sol(1_000_000)); expect((await w.claim()).no).toBeNull();
    }
    const w = world(); w.set(w.ata(creator), w.token(key(40))); w.set(await further(0), sol(1_000_000));
    const a = await w.claim(); expect(a.no).toBeNull(); expect(a.into!.toBase58()).toBe(FIRST); expect(w.of(a.into!)!.lamports).toBe(RENT);
  });
  it("after the last further account of one payer it says that the fees wait; another payer still pays them out", async () => {
    const w = world(); w.set(w.ata(creator), w.token(key(40)));
    for (let i = 0; i < OTHER_FEE_ACCOUNTS; i++) w.set(await further(i), w.token(key(40)));
    await expect(w.claim()).rejects.toThrow(NO_ACCOUNT_FOR_CREATOR);
    const b = await w.claim(key(50)); expect(b.no).toBeNull(); expect(b.into).toEqual(await further(0, key(50)));
  });
});

/** 10 USDC wait; the protocol's part is 10 %, the buffer's 20 %; a record with a part for a vault that is not there, so the creator has the rest */
describe("the creator's shown part of the fees that wait", () => {
  it.each([["a market that runs", STATUS.ACTIVE], ["a settled market", STATUS.RESOLVED]] as const)("in %s with a funded buffer: the buffer's part is not shown as the creator's", async (_, status) => {
    const w = world(), buffer = key(50), ins = key(15), perc = key(10), dex = key(13), market = w.market;
    w.of(w.record)!.data.writeBigUInt64LE(1_000n, 208); // the part for a vault
    const m = w.of(market)!.data; m[MktOff.status] = status; buffer.toBuffer().copy(m, MktOff.bufferAuth);
    const pool = Buffer.alloc(168); pool.writeUInt32LE(0x50534e49, 0); pool[5] = 1;
    perc.toBuffer().copy(pool, 24); dex.toBuffer().copy(pool, 56); market.toBuffer().copy(pool, 88); mint.toBuffer().copy(pool, 120); pool.writeBigUInt64LE(1n, 160); pool.writeBigUInt64LE(1_000_000_000n, 16);
    w.set(buffer, { owner: ins, lamports: 1, data: pool });
    const e = (await readEarnings(w.ctx, [w.record])).get(market.toBase58())!;
    expect(e.claimable).toBe(7_000_000n);
  });
});

describe("a node whose list of launch records comes back empty", () => {
  it("no payout is built, and the one who asked for a way out is told that the fees may stay", async () => {
    const w = world(); (w.ctx.conn as unknown as { getProgramAccounts: () => Promise<unknown[]> }).getProgramAccounts = async () => [];
    invalidateReads(); forgetScans(); // neither the list of a minute nor a record seen before: a page that has just been opened
    const stays = vi.fn();
    expect(await planPayoutFirst(w.ctx, { market: w.market, payer }, stays)).toBeNull(); expect(stays).toHaveBeenCalledTimes(1);
    invalidateReads(); // the empty list is not kept for the rows after this one
  });
});

/** 5,000 shares are enough for the Launcher of now and too few for the one of before */
describe("the creator's shown part where it hangs on which Launcher is there", () => {
  const world5000 = (space: number | null, vaultPart = 1_000n) => {
    const w = world(), buffer = key(50), m = w.of(w.market)!.data; buffer.toBuffer().copy(m, MktOff.bufferAuth); w.of(w.record)!.data.writeBigUInt64LE(vaultPart, 208);
    const pool = Buffer.alloc(168); pool.writeUInt32LE(0x50534e49, 0); pool[5] = 1; key(10).toBuffer().copy(pool, 24); key(13).toBuffer().copy(pool, 56); w.market.toBuffer().copy(pool, 88); mint.toBuffer().copy(pool, 120); pool.writeBigUInt64LE(1n, 160); pool.writeBigUInt64LE(5_000n, 16);
    w.set(buffer, { owner: key(15), lamports: 1, data: pool });
    (w.ctx.conn as unknown as { _rpcRequest: unknown })._rpcRequest = async () => { if (space === null) throw new Error("502"); return { result: { value: { owner: PROGRAM_LOADER.toBase58(), space, data: ["", "base64"] } } }; };
    return w;
  };
  it("read: shown by that Launcher's line; not read: the market is left out, as any that is not known", async () => {
    const now = world5000(100_000), before = world5000(72_373), unread = world5000(null);
    expect((await readEarnings(now.ctx, [now.record])).get(now.market.toBase58())!.claimable).toBe(7_000_000n);
    expect((await readEarnings(before.ctx, [before.record])).get(before.market.toBase58())!.claimable).toBe(9_000_000n);
    expect((await readEarnings(unread.ctx, [unread.record])).has(unread.market.toBase58())).toBe(false);
    // without a part for a vault the buffer's part is the protocol's when it cannot be paid: the creator's sum is the same either way, so it is shown
    const same = world5000(null, 0n); expect((await readEarnings(same.ctx, [same.record])).get(same.market.toBase58())!.claimable).toBe(7_000_000n);
  });
  it("a used-up stake beside waiting fees: not said to be read in full where the fund's line hangs on the version, and read in full where it does not", async () => {
    const look = async (shares: bigint) => {
      const w = world5000(null), marketId = parseMarket(Buffer.from(w.of(w.market)!.data)).marketId;
      w.of(key(50))!.data.writeBigUInt64LE(shares, 16);
      const used = { worth: 0n, request: null, receipt: { shares: 1_000n }, pool: { market: w.market, marketId, money: 0n, cash: 0n, pool: { totalShares: shares } } } as never;
      return (await asTheyPayNow(w.ctx, [used], () => {}))[0]!;
    };
    expect(await look(5_000n)).toMatchObject({ unsure: true });
    expect(await look(50_000n)).not.toHaveProperty("unsure");
  });
});

describe("a node that does not answer for the creator's fee account", () => {
  beforeEach(() => resetRentCache());
  it.each([["their usual account", "usual"], ["the further accounts", "further"]] as const)("silent about %s: neither the payout nor a claim is built, and each says to press again", async (_, which) => {
    const w = world(); w.set(w.ata(creator), w.token(key(40)));
    const at = which === "usual" ? w.ata(creator) : await further(0), conn = w.ctx.conn as unknown as { getMultipleAccountsInfo: (ks: PublicKey[]) => Promise<unknown> };
    const was = conn.getMultipleAccountsInfo;
    conn.getMultipleAccountsInfo = (ks) => (ks.some((k) => k.equals(at)) ? new Promise(() => {}) : was(ks));
    vi.useFakeTimers();
    try {
      let stake: unknown = "still waiting", claim = "still waiting";
      void planPayoutFirst(w.ctx, { market: w.market, payer }).then((p) => { stake = p; }, (e: Error) => { stake = e.message; });
      void planClaim(w.ctx, { record: w.record, payer }).then(() => { claim = "built"; }, (e: Error) => { claim = e.message; });
      await vi.advanceTimersByTimeAsync(7_999);
      expect([stake, claim]).toEqual(["still waiting", "still waiting"]);
      await vi.advanceTimersByTimeAsync(1);
      // what goes on without it is the press's word: a deposit does, a way out does not (buffer-exits.test)
      expect(stake).toMatch(/did not answer/);
      expect(claim).toMatch(/did not answer/);
    } finally { vi.useRealTimers(); }
  });
});

/** the app's own RPC route answers a rate refusal with "ask again in 5 s", and the queue waits that long and up to 1.5 s more: the read's limit leaves room for that */
describe("one refused request in front of the creator's fee account", () => {
  afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });
  it("is asked again and its answer still counts", async () => {
    vi.useFakeTimers(); vi.spyOn(Math, "random").mockReturnValue(1); // the longest wait of the queue
    let asked = 0;
    vi.stubGlobal("fetch", vi.fn(async (_: string, o: { body: string }) => {
      if (asked++ === 0) return new Response("", { status: 429, headers: { "Retry-After": "5" } });
      return new Response(JSON.stringify((JSON.parse(o.body) as { id: number }[]).map((x) => ({ jsonrpc: "2.0", id: x.id, result: null }))), { status: 200 });
    }));
    const q = createBatchRpc({ endpoint: "http://localhost/api/rpc" });
    const conn = { getMultipleAccountsInfo: async () => [(JSON.parse(await q.enqueue("getMultipleAccounts", [["usual"]])) as { result: null }).result] } as unknown as Connection;
    let said = "still waiting";
    void creatorFeeAccount(conn, { payer, creator, mint }).then((a) => { said = a!.account.toBase58(); }, (e: Error) => { said = e.message; });
    await vi.advanceTimersByTimeAsync(7_500);
    expect(asked).toBe(2);
    expect(said).toBe(getAssociatedTokenAddressSync(mint, creator, true).toBase58());
  });
});
