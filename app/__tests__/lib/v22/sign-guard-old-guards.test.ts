// @vitest-environment node
// Signing guard (lib/v22/sign-guard.ts): what a user signing a transaction, or an operator reading the sign log, relies on.
// Cases from pull requests #3967 and #3863, with real transactions and fake connections.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ComputeBudgetProgram, Keypair, PublicKey, SystemProgram, Transaction, TransactionInstruction } from "@solana/web3.js";
import { __setDevnetV22ForTest } from "@/lib/v22/flag";
import { DEVNET_GENESIS_HASH } from "@/lib/v22/devnet-guard";
import {
  __resetSignGuardForTest, dismissSignProblem, forbiddenKeysIn, formatSignEntry, guardSign, isSignDebugEnabled, lastSignProblem, noteBlockhash,
  SignGuardError, signLog, subscribeSignGuard, WalletRequestClosedError,
} from "@/lib/v22/sign-guard";

const MAINNET_GENESIS = "5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d";
const WRAPPER = new PublicKey("6kpg2wi7vwkn7E9rvodXSktYRhna8TWjiZrC1dBek6NM");
const payer = Keypair.generate();
const BH = "9WzDXwBbmkg8ZTbNMqUxvQRAyrZzDsGYdLVL9zYtAWWM";

beforeEach(() => {
  __setDevnetV22ForTest(true);
  __resetSignGuardForTest();
  vi.spyOn(console, "error").mockImplementation(() => {});
  vi.spyOn(console, "info").mockImplementation(() => {});
});
afterEach(() => { __setDevnetV22ForTest(null); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

describe("declines, expiry and forbidden programs", () => {
  const OTHER = new PublicKey("4seJWjv3R5qfXY8R5ntuPHWsoqcVvaxvfFSnU2AnGMhT");
  const conn = (extra: Record<string, unknown> = {}, valid: boolean | Error = true) => ({
    getGenesisHash: vi.fn(async () => DEVNET_GENESIS_HASH),
    isBlockhashValid: vi.fn(async () => { if (valid instanceof Error) throw valid; return { context: { slot: 1 }, value: valid }; }),
    ...extra,
  });
  function wrapperTx(blockhash: string | null = BH, data = Buffer.from([10, 1, 2]), extraKey?: PublicKey): Transaction {
    const tx = new Transaction();
    tx.add(ComputeBudgetProgram.setComputeUnitLimit({ units: 800_000 }));
    const keys = [{ pubkey: payer.publicKey, isSigner: true, isWritable: true }];
    if (extraKey) keys.push({ pubkey: extraKey, isSigner: false, isWritable: false }, { pubkey: extraKey, isSigner: false, isWritable: true });
    tx.add(new TransactionInstruction({ programId: WRAPPER, keys, data }));
    if (blockhash) tx.recentBlockhash = blockhash;
    tx.feePayer = payer.publicKey;
    return tx;
  }
  const declined = () => Object.assign(new Error("User rejected the request"), { code: 4001 });

  it("a transaction that touches a forbidden program or account is reported with that key", () => {
    const tx = wrapperTx(BH, Buffer.from([1]), OTHER);
    expect(forbiddenKeysIn(tx, new Set([WRAPPER.toBase58(), OTHER.toBase58()])).sort()).toEqual([WRAPPER.toBase58(), OTHER.toBase58()].sort());
    expect(forbiddenKeysIn(tx, new Set(["nothing"]))).toEqual([]);
    expect(forbiddenKeysIn({} as Pick<Transaction, "instructions">, new Set(["x"]))).toEqual([]);
  });

  it("declining a transaction without a blockhash reads as a plain cancel, not as an expired one", async () => {
    const c = conn();
    await expect(guardSign({ txs: [wrapperTx(null)], via: "v", connection: c, chain: "c", sign: async () => { throw declined(); }, now: () => 10 })).rejects.toBeTruthy();
    expect(c.isBlockhashValid.mock.calls.filter((x) => (x[1] as { commitment: string }).commitment === "confirmed")).toHaveLength(0);
    expect(lastSignProblem()!.classified).toContain("cancelled (decline-class, not expired)");
  });

  it("an expired wallet popup reads as expired; a failing or silent RPC does not turn a cancel into an expiry", async () => {
    // first guard probe (before the wallet) answers valid, the later one (after the decline) answers invalid
    const answers = [true, false];
    const c1 = conn();
    c1.isBlockhashValid = vi.fn(async () => ({ context: { slot: 1 }, value: answers.shift() ?? false }));
    noteBlockhash(BH, "p", c1, 1_000);
    await expect(guardSign({ txs: [wrapperTx()], via: "v", connection: c1, chain: "c", sign: async () => { throw declined(); }, now: () => 1_100 })).rejects.toBeInstanceOf(WalletRequestClosedError);
    expect(lastSignProblem()!.classified).toContain("rpc-invalid");

    let n = 0;
    const c2 = conn();
    c2.isBlockhashValid = vi.fn(async () => { n += 1; if (n <= 1) return { context: { slot: 1 }, value: true }; throw new Error("rpc down"); });
    noteBlockhash(BH, "p", c2, 1_000);
    await expect(guardSign({ txs: [wrapperTx()], via: "v", connection: c2, chain: "c", sign: async () => { throw declined(); }, now: () => 1_100 })).rejects.toBeTruthy();
    expect(lastSignProblem()!.classified).toContain("cancelled (decline-class, not expired)");
    expect(n).toBe(2);

    let m = 0;
    const c3 = conn();
    c3.isBlockhashValid = vi.fn(() => { m += 1; return m <= 1 ? Promise.resolve({ context: { slot: 1 }, value: true }) : new Promise(() => {}); }) as never;
    noteBlockhash(BH, "p", c3, 1_000);
    await expect(guardSign({ txs: [wrapperTx()], via: "v", connection: c3, chain: "c", sign: async () => { throw declined(); }, now: () => 1_100, rpcTimeoutMs: 5 })).rejects.toBeTruthy();
    expect(lastSignProblem()!.classified).toContain("cancelled (decline-class, not expired)");
    expect(m).toBe(2);
  });
});

describe("refused signature line and debug switch", () => {
  function tradeTx(): Transaction {
    const tx = new Transaction();
    tx.add(ComputeBudgetProgram.setComputeUnitLimit({ units: 800_000 }));
    tx.add(new TransactionInstruction({
      programId: WRAPPER,
      keys: [{ pubkey: payer.publicKey, isSigner: true, isWritable: true }, { pubkey: SystemProgram.programId, isSigner: false, isWritable: false }],
      data: Buffer.from([10, 1, 2]),
    }));
    tx.recentBlockhash = BH;
    tx.feePayer = payer.publicKey;
    return tx;
  }

  const stubWindow = (search: string, store: Record<string, string>, throws = false) => vi.stubGlobal("window", {
    location: { search },
    localStorage: {
      getItem: (k: string) => { if (throws) throw new Error("denied"); return store[k] ?? null; },
      setItem: (k: string, v: string) => { store[k] = v; },
      removeItem: (k: string) => { delete store[k]; },
    },
  });

  it("the warning for a refused signature appears on screen and goes away when dismissed", async () => {
    const c = { getGenesisHash: vi.fn(async () => MAINNET_GENESIS), isBlockhashValid: vi.fn(async () => ({ context: { slot: 1 }, value: true })) };
    noteBlockhash(BH, "sendTx attempt 1", c, 1_000);
    const fn = vi.fn();
    const off = subscribeSignGuard(fn);
    try {
      const sign = vi.fn(async () => "signed");
      await expect(guardSign({ txs: [tradeTx()], via: "adapter signTransaction", connection: c, chain: "solana:devnet", sign, now: () => 2_000 })).rejects.toBeInstanceOf(SignGuardError);
      expect(sign).not.toHaveBeenCalled();
      expect(fn).toHaveBeenCalledTimes(1);
      expect(lastSignProblem()).not.toBeNull();

      dismissSignProblem();
      expect(lastSignProblem()).toBeNull();
      expect(fn).toHaveBeenCalledTimes(2);

    } finally { off(); }
    dismissSignProblem();
    expect(fn).toHaveBeenCalledTimes(2);
  });

  it("a browser that blocks storage does not show the debug line", () => {
    stubWindow("", {}, true);
    expect(isSignDebugEnabled()).toBe(false);
  });
});

describe("refusals, wallet errors and the sign log", () => {
  const UNKNOWN_PROGRAM = new PublicKey("6kpg2wi7vwkn7E9rvodXSktYRhna8TWjiZrC1dBek6NM");
  type Conn = Parameters<typeof guardSign>[0]["connection"];
  function conn(opts: { genesis?: string | Error; valid?: boolean | Error; accounts?: unknown } = {}): Conn & { isBlockhashValid: ReturnType<typeof vi.fn> } {
    const { genesis = DEVNET_GENESIS_HASH, valid = true } = opts;
    const c: Record<string, unknown> = {
      getGenesisHash: vi.fn(async () => { if (genesis instanceof Error) throw genesis; return genesis; }),
      isBlockhashValid: vi.fn(async () => { if (valid instanceof Error) throw valid; return { context: { slot: 1 }, value: valid }; }),
    };
    if (opts.accounts !== undefined) c.getMultipleAccountsInfo = vi.fn(async () => opts.accounts);
    return c as never;
  }
  function tx(blockhash: string | null = BH, programId = UNKNOWN_PROGRAM, keys: PublicKey[] = [payer.publicKey]): Transaction {
    const t = new Transaction().add(new TransactionInstruction({
      programId, keys: keys.map((pubkey) => ({ pubkey, isSigner: false, isWritable: true })), data: Buffer.alloc(0),
    }));
    if (blockhash !== null) t.recentBlockhash = blockhash;
    t.feePayer = payer.publicKey;
    return t;
  }
  const params = (c: Conn, t: Transaction[], sign: () => Promise<unknown>, extra: object = {}) =>
    ({ txs: t, via: "adapter signTransaction", connection: c, chain: "solana:devnet", sign, now: () => 5_000, ...extra }) as Parameters<typeof guardSign>[0];

  it("a blockhash from devnet is still refused, before the wallet opens, when the app is connected to mainnet", async () => {
    const origin = conn();
    noteBlockhash(BH, "p", origin, 1_000);
    const sign = vi.fn(async () => "s");
    await expect(guardSign(params(conn({ genesis: MAINNET_GENESIS }), [tx()], sign))).rejects.toBeInstanceOf(SignGuardError);
    expect(sign).not.toHaveBeenCalled();
    expect(lastSignProblem()).toMatchObject({ verdict: "REFUSED-wrong-cluster", path: "p" });
  });

  it("the sign log keeps the newest 50 requests and does not grow without end", async () => {
    for (let i = 0; i < 52; i++) { const k = conn(); noteBlockhash(BH, `p${i}`, k, 4_000); await guardSign(params(k, [tx()], async () => "s")); }
    expect(signLog()).toHaveLength(50);
    expect(signLog()[0].path).toBe("p2");
  });

  const c = () => { const k = conn(); noteBlockhash(BH, "p", k, 4_000); return k; };

  it("a wallet that answers with plain text: a decline stays a decline, anything else reads as a closed window", async () => {
    const k = c();
    await expect(guardSign(params(k, [tx()], async () => { throw "User rejected the request"; }))).rejects.toBe("User rejected the request");
    expect(signLog()[0].classified).toContain("decline-class");
    const k2 = c();
    await expect(guardSign(params(k2, [tx()], async () => { throw "weird"; }))).rejects.toBeInstanceOf(WalletRequestClosedError);
    expect(signLog()[1].walletError).toBe("weird");
  });

  describe("accounts the transaction names", () => {
    it("an account the transaction creates is not reported to the operator as missing", async () => {
      const created = Keypair.generate().publicKey;
      const t = new Transaction().add(SystemProgram.createAccount({ fromPubkey: payer.publicKey, newAccountPubkey: created, lamports: 1, space: 1, programId: UNKNOWN_PROGRAM }));
      t.recentBlockhash = BH; t.feePayer = payer.publicKey;
      const c = conn({ accounts: [null, null, null] }); noteBlockhash(BH, "p", c, 4_000);
      await guardSign(params(c, [t], async () => "s"));
      const e = signLog()[0];
      expect(e.absentCreated).toEqual([`w:${created.toBase58()}`]);
      expect(formatSignEntry(e)).toContain("1 new account this tx creates");
    });

    it("a failing or silent account lookup never blocks signing and never reads as checked", async () => {
      const c1 = conn(); (c1 as { getMultipleAccountsInfo?: unknown }).getMultipleAccountsInfo = vi.fn(async () => { throw new Error("boom"); });
      noteBlockhash(BH, "p", c1, 4_000);
      await guardSign(params(c1, [tx()], async () => "s"));
      expect(signLog()[0].absentOnDevnet).toBeNull();
      expect(formatSignEntry(signLog()[0])).toContain("accounts not checked");

      const c2 = conn(); (c2 as { getMultipleAccountsInfo?: unknown }).getMultipleAccountsInfo = vi.fn(() => new Promise(() => {}));
      noteBlockhash(BH, "p", c2, 4_000);
      await guardSign(params(c2, [tx()], async () => "s", { rpcTimeoutMs: 5 }));
      expect(signLog()[1].absentOnDevnet).toBeNull();

      const c3 = conn(); noteBlockhash(BH, "p", c3, 4_000);
      await guardSign(params(c3, [tx()], async () => "s"));
      expect(signLog()[2].absentOnDevnet).toBeNull();

      const c4 = conn({ accounts: [] }); noteBlockhash(BH, "p", c4, 4_000);
      const empty = new Transaction(); empty.recentBlockhash = BH; empty.feePayer = payer.publicKey;
      await guardSign(params(c4, [empty], async () => "s"));
      expect(signLog()[3].absentOnDevnet).toEqual([]);
      expect(formatSignEntry(signLog()[3])).toContain("all accounts on devnet");
    });
  });
});
