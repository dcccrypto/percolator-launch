// @vitest-environment node
/**
 * Buffer deposit flows (no validator): what the wallet is asked to sign. One prompt per action; the deposit plan is exactly
 * [create the 104 B receipt account, the SDK's DepositSenior]; account metas, signer / writable flags and amounts are the SDK builder's;
 * a quote that refuses, a small balance or a missing destination sends nothing.
 */
import { describe, it, expect } from "vitest";
import { Keypair, PublicKey, SystemProgram, type TransactionInstruction } from "@solana/web3.js";
import { ASSOCIATED_TOKEN_PROGRAM_ID, TOKEN_PROGRAM_ID, AccountLayout, getAssociatedTokenAddressSync } from "@solana/spl-token";
import { CLOSED_TEXT, bt, readCard, type BtReads, type BtView, type BtQuote } from "@/lib/engine/addons/btranche/tranche";
import { MAGIC, MktOff, MARKET_SIZE, INS_POOL_SIZE, MODULE_INS_RECEIPT_SIZE } from "@percolator/lean";
import { btDepositFlow, btRequestExitFlow, btCancelExitFlow, btCompleteExitFlow } from "@/lib/engine/addons/btranche/flows";
import type { AddonFlowDeps } from "@/lib/engine/addons/context";

const K = () => Keypair.generate().publicKey;
const prog = K(), launcher = K(), perc = K(), im = K(), dex = K(), mint = K(), dexVault = K(), cfgAddr = K(), user = K();
const cfg = { dex, mint, pool: K(), market: K(), staging: K(), imReceipt: K(), minDeposit: 10_000n, exitWindow: 1_000n };
const view = (now = 100n) => ({ cfg: { ...cfg }, decimals: 6, imReceipt: {}, now }) as unknown as BtView;
const books = (ss = 1_000_000n, sv = 1_000_000n, claim = sv): bt.MintBooks => ({ L: { sv, claim, jv: 100_000n, jclaim: 100_000n }, seniorShares: ss, decimals: 6 });
const quote = (b: bt.MintBooks, blocked = false, minJunior = 100_000n): BtQuote => ({ cfgKey: cfgAddr, version: 8, slot: 100n, problems: [], disclosure: ["terms"], jv: 100_000n, jPending: 0n, sv: b.L.sv, minJunior, gate: 0, depositsBlocked: blocked, books: b });
const ata = getAssociatedTokenAddressSync(mint, user);

function tokenAcct(amount: bigint) {
  const b = Buffer.alloc(AccountLayout.span);
  AccountLayout.encode({ mint, owner: user, amount, delegateOption: 0, delegate: PublicKey.default, state: 1, isNativeOption: 0, isNative: 0n, delegatedAmount: 0n, closeAuthorityOption: 0, closeAuthority: PublicKey.default } as never, b);
  return b;
}
function rcData(o: { shares?: bigint; pending?: bigint; unlock?: bigint; cap?: bigint }) {
  const b = Buffer.alloc(bt.BT_REC_SIZE); b.writeUInt32LE(0x52525442, 0); cfgAddr.toBuffer().copy(b, 8); user.toBuffer().copy(b, 40);
  b.writeBigUInt64LE(o.shares ?? 500_000n, 72); b.writeBigUInt64LE(o.pending ?? 0n, 80); b.writeBigUInt64LE(o.unlock ?? 0n, 88); b.writeBigUInt64LE(o.cap ?? 1_000_000n, 96); return b;
}
const rcRow = (o: Parameters<typeof rcData>[0] = {}) => ({ pubkey: K(), account: { data: rcData(o) } });

/** "create the wallet's USDC account unless it exists" (associated token program, instruction 1) */
const isMakeUsdc = (ix: { programId: PublicKey; data: Uint8Array; keys: { pubkey: PublicKey }[] }) => ix.programId.equals(ASSOCIATED_TOKEN_PROGRAM_ID) && ix.data[0] === 1 && ix.keys[1].pubkey.equals(ata) && ix.keys[2].pubkey.equals(user);
function setup(o: { balance?: bigint; b?: bt.MintBooks; rows?: ReturnType<typeof rcRow>[]; blocked?: boolean; problems?: string[]; noDest?: boolean; now?: bigint; dexMismatch?: boolean; freshMinJunior?: bigint; buffer?: bigint; own?: PublicKey[] } = {}) {
  const sent: { label: string; instructions: TransactionInstruction[]; signers: Keypair[]; created?: PublicKey }[] = [];
  // the chain state CompleteExit works its payout from: ledger 1,000,000 senior + 100,000 junior against `buffer` of the pool's one receipt
  const u = (d: Buffer, at: number, v: bigint) => d.writeBigUInt64LE(v, at);
  const tc = Buffer.alloc(bt.BT_CFG_SIZE); tc.writeUInt32LE(0x46435442, 0); tc[5] = 8; cfg.pool.toBuffer().copy(tc, 72); cfg.market.toBuffer().copy(tc, 104); cfg.imReceipt.toBuffer().copy(tc, 328);
  u(tc, 400, 1_000_000n); u(tc, 408, 1_000_000n); u(tc, 416, 100_000n); u(tc, 424, 1_000_000n); u(tc, 464, 100_000n);
  const pool = Buffer.alloc(INS_POOL_SIZE); pool.writeUInt32LE(MAGIC.INS_POOL, 0); u(pool, 16, 1_100_000n); perc.toBuffer().copy(pool, 24); u(pool, 160, 1n);
  const mkt = Buffer.alloc(MARKET_SIZE); mkt.writeUInt32LE(MAGIC.MARKET, 0); u(mkt, MktOff.marketId, 1n); u(mkt, MktOff.buffer, o.buffer ?? 1_100_000n);
  const imr = Buffer.alloc(MODULE_INS_RECEIPT_SIZE); imr.writeUInt32LE(MAGIC.INS_RECEIPT, 0); u(imr, 8, 1_100_000n);
  const chain = (a: PublicKey) => a.equals(cfgAddr) ? { owner: prog, data: tc } : a.equals(cfg.pool) ? { owner: im, data: pool } : a.equals(cfg.market) ? { owner: perc, data: mkt }
    : a.equals(cfg.imReceipt) ? { owner: im, data: imr } : o.rows?.find((r) => r.pubkey.equals(a))?.account ?? null;
  const conn = {
    getAccountInfo: async (a: PublicKey) => (a.equals(mint) ? { owner: TOKEN_PROGRAM_ID, data: Buffer.alloc(82), lamports: 1 } : a.equals(ata) && !o.noDest ? { owner: TOKEN_PROGRAM_ID, data: tokenAcct(o.balance ?? 1_000_000_000n), lamports: 1 } : null),
    getMultipleAccountsInfo: async (ks: PublicKey[]) => ks.map(chain),
    getMinimumBalanceForRentExemption: async () => 1_650_000,
    getProgramAccounts: async () => o.rows ?? [],
  };
  const reads: BtReads = { verify: async () => o.problems ?? [], read: async () => view(o.now), quote: () => quote(o.b ?? books(), o.blocked, o.freshMinJunior) };
  const ctx = {
    conn, dep: { bufferTranche: { program: prog, deposits: o.own }, launcher: { program: launcher } },
    lean: { deployment: { dex, quoteMint: mint, programs: { percolator: perc, insuranceModule: im } }, client: { vaultAccounts: async () => ({ dex: o.dexMismatch ? K() : dex, mint, vault: dexVault }) }, isTransientError: () => false, explainError: () => "" },
  };
  const d = { ctx, wallet: { publicKey: user }, reads, sleep: async () => {}, sender: async ({ plan }: { plan: never }) => { sent.push(plan); return "SIG"; } } as unknown as AddonFlowDeps;
  return { d: d as never, sent };
}
const meta = (ix: TransactionInstruction, k: PublicKey) => ix.keys.find((m) => m.pubkey.equals(k))!;

/** [pubkey, "ws"] per account, as IFACE writes them */
const metas = (ix: TransactionInstruction) => ix.keys.map((m) => [m.pubkey.toBase58(), `${m.isWritable ? "w" : ""}${m.isSigner ? "s" : ""}`]);
const want = (...rows: [PublicKey, string][]) => rows.map(([p, f]) => [p.toBase58(), f]);
const pda = bt.deriveTranchePda(prog, cfgAddr)[0];
/** the accounts every IM-touching op shares, after its own (IFACE op 1) */
const trailer = (dexFlag: string) => [[cfg.staging, "w"], [pda, ""], [cfg.imReceipt, "w"], [cfg.pool, "w"], [dex, dexFlag], [cfg.market, "w"], [mint, ""], [dexVault, "w"], [TOKEN_PROGRAM_ID, ""], [im, ""], [perc, ""]] as [PublicKey, string][];

describe("btDepositFlow", () => {
  it("one prompt: create the 104 B receipt (program-owned, rent paid by the wallet) then DepositSenior with the owner signing and minShares from the quote", async () => {
    const { d, sent } = setup();
    const r = await btDepositFlow(d, cfgAddr, { amount: 100_000_000n, shown: quote(books()) });
    expect(sent).toHaveLength(1);
    const [create, dep] = sent[0].instructions;
    expect(create.programId.equals(SystemProgram.programId)).toBe(true);
    const cd = create.data; // SystemProgram.createAccount: u32 index 0, u64 lamports, u64 space, 32 B owner
    expect(cd.readUInt32LE(0)).toBe(0); expect(cd.readBigUInt64LE(4)).toBe(1_650_000n); expect(cd.readBigUInt64LE(12)).toBe(104n); expect(new PublicKey(cd.subarray(20, 52)).equals(prog)).toBe(true);
    expect(create.keys[0].pubkey.equals(user)).toBe(true); expect(create.keys[1].pubkey.equals(r.receipt)).toBe(true);
    expect(dep.programId.equals(prog)).toBe(true);
    expect(dep.data[0]).toBe(bt.BIX.DepositSenior);
    expect(dep.data.readBigUInt64LE(1)).toBe(100_000_000n);                 // amount in atoms
    expect(dep.data.readBigUInt64LE(9)).toBe(r.minShares); expect(r.minShares).toBeGreaterThan(0n); // never 0
    expect(r.minShares).toBe(bt.mintQuote(books(), 100_000_000n).minShares);
    expect(dep.data.readBigUInt64LE(17)).toBe(100_000n);                    // minJunior = the junior the disclosure stated
    const rec = meta(dep, r.receipt), own = meta(dep, user);
    expect(rec.isSigner && rec.isWritable).toBe(true); expect(own.isSigner).toBe(true);
    expect(meta(dep, ata).isWritable).toBe(true); expect(meta(dep, ata).isSigner).toBe(false);
    expect(sent[0].signers.map((s) => s.publicKey.toBase58())).toEqual([r.receipt.toBase58()]);
    expect(sent[0].instructions).toHaveLength(2);                          // no other transfer
    expect(dep.data).toHaveLength(25);
    expect(metas(dep)).toEqual(want([cfgAddr, "w"], [r.receipt, "ws"], [user, "s"], [ata, "w"], ...trailer("w")));
  });
  it("is bound to the terms on screen: minJunior is the SHOWN one; if the terms got worse since (junior share smaller) nothing is sent; minShares comes from the shown books", async () => {
    const worse = setup({ freshMinJunior: 90_000n });
    await expect(btDepositFlow(worse.d, cfgAddr, { amount: 100_000_000n, shown: quote(books()) })).rejects.toThrow(/terms of this buffer changed/);
    expect(worse.sent).toHaveLength(0);
    const better = setup({ freshMinJunior: 150_000n });
    const r = await btDepositFlow(better.d, cfgAddr, { amount: 100_000_000n, shown: quote(books()) });
    expect(better.sent[0].instructions[1].data.readBigUInt64LE(17)).toBe(100_000n);   // the shown limit, not the fresher one
    // the screen's price differs from the fresh one: the limit follows the screen
    const moved = setup({ b: books(1_000_000n, 2_000_000n) });
    const shownBooks = books(1_000_000n, 1_000_000n);
    const r2 = await btDepositFlow(moved.d, cfgAddr, { amount: 100_000_000n, shown: quote(shownBooks) });
    expect(r2.minShares).toBe(bt.mintQuote(shownBooks, 100_000_000n).minShares);
    expect(r.minShares).toBeGreaterThan(0n);
    // a quote that is for another tranche or carries problems is not accepted
    const other = setup();
    await expect(btDepositFlow(other.d, cfgAddr, { amount: 100_000_000n, shown: { ...quote(books()), cfgKey: K() } })).rejects.toThrow(/not for this buffer/);
    expect(other.sent).toHaveLength(0);
  });
  it("only the deployment's own buffers take deposits: another verified one sends nothing, and its withdrawals still work", async () => {
    const ours = setup({ own: [K(), cfgAddr] });
    await btDepositFlow(ours.d, cfgAddr, { amount: 100_000_000n, shown: quote(books()) });
    expect(ours.sent).toHaveLength(1);
    const row = rcRow();
    for (const own of [[K()], []]) {
      const t = setup({ own, rows: [row] });
      await expect(btDepositFlow(t.d, cfgAddr, { amount: 100_000_000n, shown: quote(books()) })).rejects.toThrow(CLOSED_TEXT);
      expect(t.sent).toHaveLength(0);
      await btRequestExitFlow(t.d, cfgAddr, { address: row.pubkey, receipt: bt.parseTrReceipt(row.account.data) }, 200_000n);
      expect(t.sent).toHaveLength(1);
    }
  });
  it("sends nothing when the quote refuses (price guard), the amount is below the minimum, the balance is short, or the tranche is not verified", async () => {
    const gb = books(1_100n, 2_999_999n);
    expect(bt.mintQuote(gb, 10_000n).refusal).toBe("price-guard");             // the client says the program would refuse it
    const guard = setup({ b: gb });
    await expect(btDepositFlow(guard.d, cfgAddr, { amount: 10_000n, shown: quote(gb) })).rejects.toThrow(/noticeably less than what you pay in/);
    const small = setup(); await expect(btDepositFlow(small.d, cfgAddr, { amount: 9_999n, shown: quote(books()) })).rejects.toThrow(/smallest deposit/);
    const poor = setup({ balance: 5n }); await expect(btDepositFlow(poor.d, cfgAddr, { amount: 100_000_000n, shown: quote(books()) })).rejects.toThrow(/enough USDC/);
    const bad = setup({ problems: ["version 6"] }); await expect(btDepositFlow(bad.d, cfgAddr, { amount: 100_000_000n, shown: quote(books()) })).rejects.toThrow(/not verified/);
    const paused = setup({ blocked: true }); await expect(btDepositFlow(paused.d, cfgAddr, { amount: 100_000_000n, shown: quote(books()) })).rejects.toThrow(/paused/);
    const other = setup({ dexMismatch: true }); await expect(btDepositFlow(other.d, cfgAddr, { amount: 100_000_000n, shown: quote(books()) })).rejects.toThrow(/not on this deployment's dex/);
    for (const s of [guard, small, poor, bad, paused, other]) expect(s.sent).toHaveLength(0);
    await expect(btDepositFlow(setup().d, cfgAddr, { amount: 0n, shown: quote(books()) })).rejects.toThrow(/more than 0/);
  });
});

describe("exit flows", () => {
  it("request: only for shares held and with nothing already waiting; one RequestExit instruction signed by the owner", async () => {
    const row = rcRow(); const { d, sent } = setup({ rows: [row] });
    const r0 = { address: row.pubkey, receipt: bt.parseTrReceipt(row.account.data) };
    await btRequestExitFlow(d, cfgAddr, r0, 200_000n);
    expect(sent).toHaveLength(1); const ix = sent[0].instructions[0];
    expect(sent[0].instructions).toHaveLength(1); expect(ix.data[0]).toBe(bt.BIX.RequestExit); expect(ix.data.readBigUInt64LE(1)).toBe(200_000n);
    expect(meta(ix, user).isSigner).toBe(true); expect(meta(ix, row.pubkey).isWritable).toBe(true);
    expect(ix.data).toHaveLength(9);
    expect(metas(ix)).toEqual(want([cfgAddr, "w"], [row.pubkey, "w"], [user, "s"], [cfg.imReceipt, ""], [cfg.pool, ""], [cfg.market, ""]));
    await expect(btRequestExitFlow(d, cfgAddr, r0, 500_001n)).rejects.toThrow(/more shares/);
    await expect(btRequestExitFlow(d, cfgAddr, r0, 0n)).rejects.toThrow(/more than 0/);
    const waiting = rcRow({ pending: 10n, unlock: 500n }), w = setup({ rows: [waiting] });
    await expect(btRequestExitFlow(w.d, cfgAddr, { address: waiting.pubkey, receipt: bt.parseTrReceipt(waiting.account.data) }, 1n)).rejects.toThrow(/already waiting/);
    expect(w.sent).toHaveLength(0);
  });
  it("complete: refused before the unlock slot and after the window, sent inside it, paying the owner's own token account", async () => {
    const mk = (now: bigint) => { const row = rcRow({ pending: 100n, unlock: 150n }); return { ...setup({ rows: [row], now }), row, r: { address: row.pubkey, receipt: bt.parseTrReceipt(row.account.data) } }; };
    const early = mk(100n); await expect(btCompleteExitFlow(early.d, cfgAddr, early.r)).rejects.toThrow(/can be completed in about/);
    const late = mk(150n + 1_001n); await expect(btCompleteExitFlow(late.d, cfgAddr, late.r)).rejects.toThrow(/has passed/);
    const ok = mk(200n); await btCompleteExitFlow(ok.d, cfgAddr, ok.r);
    expect(ok.sent).toHaveLength(1); const [usdc, ix] = ok.sent[0].instructions; expect(isMakeUsdc(usdc)).toBe(true);
    expect(ix.data[0]).toBe(bt.BIX.CompleteExit); expect(meta(ix, ata).isWritable).toBe(true); expect(meta(ix, user).isSigner).toBe(true);
    expect([early.sent.length, late.sent.length]).toEqual([0, 0]);
    expect([...ix.data]).toEqual([5]);
    expect(metas(ix)).toEqual(want([cfgAddr, "w"], [ok.row.pubkey, "w"], [user, "s"], [ata, "w"], ...trailer("")));
    const row = rcRow({ pending: 100n, unlock: 1n }), noDest = setup({ rows: [row], noDest: true });
    // the wallet closed its USDC account meanwhile: it is made again in the same transaction, so the money can leave inside its short window
    await btCompleteExitFlow(noDest.d, cfgAddr, { address: row.pubkey, receipt: bt.parseTrReceipt(row.account.data) });
    expect(noDest.sent).toHaveLength(1); expect(isMakeUsdc(noDest.sent[0].instructions[0])).toBe(true);
  });
  it("complete: refused when the payout would be 0 (the shares would burn for nothing)", async () => {
    const row = rcRow({ pending: 100n, unlock: 150n }), z = setup({ rows: [row], now: 200n, buffer: 0n });
    await expect(btCompleteExitFlow(z.d, cfgAddr, { address: row.pubkey, receipt: bt.parseTrReceipt(row.account.data) })).rejects.toThrow(/payout would be 0/);
    expect(z.sent).toHaveLength(0);
  });
  it("cancel: only with a withdrawal waiting", async () => {
    const waiting = rcRow({ pending: 10n, unlock: 500n }), a = setup({ rows: [waiting] });
    await btCancelExitFlow(a.d, cfgAddr, { address: waiting.pubkey, receipt: bt.parseTrReceipt(waiting.account.data) });
    expect([...a.sent[0].instructions[0].data]).toEqual([6]);
    expect(metas(a.sent[0].instructions[0])).toEqual(want([cfgAddr, ""], [waiting.pubkey, "w"], [user, "s"]));
    const idle = rcRow(), b = setup({ rows: [idle] });
    await expect(btCancelExitFlow(b.d, cfgAddr, { address: idle.pubkey, receipt: bt.parseTrReceipt(idle.account.data) })).rejects.toThrow(/no withdrawal waiting/);
    expect(b.sent).toHaveLength(0);
  });
});

describe("only a version 8 tranche is accepted", () => {
  const read = async (version: number) => {
    const tc = Buffer.alloc(bt.BT_CFG_SIZE); tc.writeUInt32LE(0x46435442, 0); tc[5] = version;
    const ctx = { conn: { getAccountInfo: async (a: PublicKey) => (a.equals(cfgAddr) ? { owner: prog, data: tc } : null) }, dep: { bufferTranche: { program: prog }, launcher: { program: launcher } }, lean: { deployment: { programs: { percolator: perc, insuranceModule: im } } } };
    return readCard(ctx as never, cfgAddr, user);
  };
  it("version 7 is listed with the reason and offers nothing", async () => {
    const c = await read(7);
    expect([c.view, c.quote, c.receipts]).toEqual([null, null, []]);
    expect(c.problems.join(" ")).toMatch(/cfg version 7 != 8/);
    expect((await read(8)).problems.join(" ")).not.toMatch(/cfg version/);
  });
});
