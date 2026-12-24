// @vitest-environment node
/**
 * A busy RPC refuses a send with HTTP 429 before it is forwarded. The signed bytes are still good, so they are sent
 * again; the user is not asked to sign a second time. Anything that may have been broadcast is sent once, as before.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Connection, Keypair, SendTransactionError, Transaction, TransactionInstruction } from "@solana/web3.js";

const net = vi.hoisted(() => ({ name: "devnet" }));
vi.mock("@/lib/config", () => ({
  getConfig: () => ({ network: net.name, rpcUrl: "https://api.devnet.solana.com" }),
  getNetwork: () => net.name,
}));

import { rateLimitRetryFetch } from "@/lib/engine/rpc";
import { humanizeError, withTransientRetry } from "@/lib/errorMessages";
import { NETWORK_BUSY_MESSAGE } from "@/lib/limits/copy";
import { broadcastSignedTx, isBlockhashExpiredError, sendTx } from "@/lib/tx";

const BUSY = () => new Error('429 Too Many Requests:  {"jsonrpc":"2.0","error":{"code":429,"message":"rate limited"}}');
const SIG = "sent";
const ix = () => new TransactionInstruction({ programId: Keypair.generate().publicKey, keys: [], data: Buffer.from([1]) });

function setup(answers: (() => Error)[]) {
  const sent: string[] = [];
  const kp = Keypair.generate();
  const sign = vi.fn(async (tx: Transaction) => { tx.partialSign(kp); return tx; });
  const connection = {
    rpcEndpoint: "https://api.devnet.solana.com",
    getRecentPrioritizationFees: vi.fn().mockResolvedValue([]),
    getBalance: vi.fn().mockResolvedValue(1_000_000_000),
    getLatestBlockhash: vi.fn(async () => ({ blockhash: Keypair.generate().publicKey.toBase58(), lastValidBlockHeight: 10_000_000 })),
    getBlockHeight: vi.fn().mockResolvedValue(1),
    isBlockhashValid: vi.fn().mockResolvedValue({ value: true }),
    simulateTransaction: vi.fn().mockResolvedValue({ value: { err: null, logs: [], unitsConsumed: 5_000 } }),
    sendRawTransaction: vi.fn(async (wire: Uint8Array) => {
      sent.push(Buffer.from(wire).toString("base64"));
      const fail = answers[sent.length - 1];
      if (fail) throw fail();
      return SIG;
    }),
    getSignatureStatuses: vi.fn().mockResolvedValue({ value: [{ confirmationStatus: "confirmed", err: null }] }),
  };
  return { sent, sign, kp, connection: connection as never, wallet: { publicKey: kp.publicKey, signTransaction: sign } as never };
}
/** runs `p` to its end under fake time */
async function settle<T>(p: Promise<T>): Promise<{ value?: T; error?: Error }> {
  let out: { value?: T; error?: Error } | undefined;
  p.then((value) => { out = { value }; }, (error) => { out = { error }; });
  for (let i = 0; i < 600 && !out; i++) await vi.advanceTimersByTimeAsync(500);
  if (!out) throw new Error("did not settle");
  return out;
}

describe("a send refused with HTTP 429", () => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); });

  it("sendTx sends the same signed bytes again: one signature from the user", async () => {
    const t = setup([BUSY, BUSY]);
    const r = await settle(sendTx({ connection: t.connection, wallet: t.wallet, instructions: [ix()] }));
    expect(r).toEqual({ value: SIG });
    expect(t.sign).toHaveBeenCalledTimes(1);
    expect(t.sent).toHaveLength(3);
    expect(new Set(t.sent).size).toBe(1);
  });

  it("gives up after 5 sends in 12 s with the busy error, still one signature", async () => {
    const t = setup(Array(10).fill(BUSY));
    const r = await settle(sendTx({ connection: t.connection, wallet: t.wallet, instructions: [ix()] }));
    expect(r.error?.message).toMatch(/429/);
    expect(t.sign).toHaveBeenCalledTimes(1);
    expect(t.sent).toHaveLength(5);
  });

  it("refusals that take 8 s each: no send starts later than 15 s after the first", async () => {
    const t = setup(Array(10).fill(BUSY)), at: number[] = [];
    const c = t.connection as unknown as { sendRawTransaction: (w: Uint8Array) => Promise<string> }, fast = c.sendRawTransaction;
    c.sendRawTransaction = async (w) => { at.push(Date.now()); await new Promise((r) => setTimeout(r, 8_000)); return fast(w); };
    expect((await settle(sendTx({ connection: t.connection, wallet: t.wallet, instructions: [ix()] }))).error?.message).toMatch(/429/);
    expect(at.length).toBeGreaterThan(1);
    expect(at[at.length - 1] - at[0]).toBeLessThanOrEqual(15_000);
  });

  it("maxRetries 0 (the liquidity withdrawal) still sends once", async () => {
    const t = setup([BUSY]);
    const r = await settle(sendTx({ connection: t.connection, wallet: t.wallet, instructions: [ix()], maxRetries: 0 }));
    expect(r.error?.message).toMatch(/429/);
    expect(t.sent).toHaveLength(1);
  });

  it("Stop pressed while it waits ends it at once: nothing is sent any more", async () => {
    const t = setup([BUSY]), stop = new AbortController();
    const p = sendTx({ connection: t.connection, wallet: t.wallet, instructions: [ix()], abortSignal: stop.signal });
    const done = settle(p);
    while (t.sent.length < 1) await vi.advanceTimersByTimeAsync(1);
    stop.abort();
    expect((await done).error?.message).toMatch(/429/);
    await vi.advanceTimersByTimeAsync(20_000);
    expect(t.sent).toHaveLength(1);
  });

  it("without preflight there is one send: an expired transaction would be taken in and never land", async () => {
    const t = setup([BUSY]);
    const tx = new Transaction({ feePayer: t.kp.publicKey, recentBlockhash: Keypair.generate().publicKey.toBase58() }).add(ix());
    tx.sign(t.kp);
    expect((await settle(broadcastSignedTx(t.connection, tx, { skipPreflight: true }))).error?.message).toMatch(/429/);
    expect(t.sent).toHaveLength(1);
  });

  it("a send that may have gone out after a 429 is followed to its result, never sent again", async () => {
    const t = setup([BUSY, () => new Error("502 Bad Gateway: ")]);
    const r = await settle(sendTx({ connection: t.connection, wallet: t.wallet, instructions: [ix()] }));
    expect(r.error).toBeUndefined();
    expect(t.sent).toHaveLength(2);
    expect(t.sign).toHaveBeenCalledTimes(1);
  });

  it.each([1, 3, 4, 8, 40])("inside the ticket's retry helper: %i refusals never open the wallet a second time", async (refusals) => {
    const t = setup(Array(refusals).fill(BUSY));
    const r = await settle(withTransientRetry(() => sendTx({ connection: t.connection, wallet: t.wallet, instructions: [ix()] }), { maxRetries: 2, delayMs: 3_000 }));
    expect(t.sign).toHaveBeenCalledTimes(1);
    expect(r.value ?? r.error?.message).toMatch(refusals <= 4 ? /^sent$/ : /429/);
  });

  it("a rate limit before the wallet opened is still retried by that helper", async () => {
    let n = 0;
    const r = await settle(withTransientRetry(async () => { if (++n === 1) throw BUSY(); return "ok"; }, { maxRetries: 2, delayMs: 3_000 }));
    expect([r.value, n]).toEqual(["ok", 2]);
  });

  describe("the transaction expired by the time it was sent again", () => {
    const EXPIRED = () => new SendTransactionError({ action: "send", signature: "", transactionMessage: "Transaction simulation failed: Blockhash not found", logs: [] });
    const status = (t: ReturnType<typeof setup>, f: () => Promise<unknown>, valid = false) => {
      const c = t.connection as unknown as { getSignatureStatuses: unknown; isBlockhashValid: unknown };
      c.getSignatureStatuses = vi.fn(f); c.isBlockhashValid = vi.fn(async () => ({ value: valid }));
    };
    const send = (t: ReturnType<typeof setup>) => settle(sendTx({ connection: t.connection, wallet: t.wallet, instructions: [ix()] }).then((sig) => ({ sig }), (e: Error) => ({ failed: e.message })));

    it("it landed after all: its signature is the answer, no second one is asked for", async () => {
      const t = setup([BUSY, EXPIRED]);
      status(t, async () => ({ value: [{ confirmationStatus: "confirmed", err: null }] }));
      expect((await send(t)).value).toHaveProperty("sig");
      expect(t.sign).toHaveBeenCalledTimes(1);
    });
    it.each([1, 2])("its status cannot be read from look %i on: no second signature, and the busy error at once instead of a minute of Confirming", async (from) => {
      const t = setup([BUSY, EXPIRED]);
      let n = 0;
      status(t, async () => { if (++n >= from) throw new Error("503 Service Unavailable: "); return { value: [null] }; });
      const t0 = Date.now();
      expect((await send(t)).value).toEqual({ failed: expect.stringMatching(/^429 Too Many Requests/) });
      expect(Date.now() - t0).toBeLessThan(5_000);
      expect(t.sign).toHaveBeenCalledTimes(1);
      expect(t.sent).toHaveLength(2);
    });
    it("the chain is past the last block that could take it and it has no status: only then a new signature by itself", async () => {
      const t = setup([BUSY, EXPIRED]);
      (t.connection as unknown as { getBlockHeight: unknown }).getBlockHeight = vi.fn().mockResolvedValue(10_000_001);
      status(t, async () => ({ value: [t.sent.length >= 3 ? { confirmationStatus: "confirmed", err: null } : null] }));
      expect((await send(t)).value).toHaveProperty("sig");
      expect(t.sign).toHaveBeenCalledTimes(2);
      expect(new Set(t.sent).size).toBe(2);
    });
    it.each([true, false])("broadcastSignedTx (launch, rent reclaim, orders of 3+ legs; blockhash called valid: %s): the busy error, not the expiry its callers open the wallet again for", async (valid) => {
      const t = setup([BUSY, EXPIRED]);
      status(t, async () => ({ value: [null] }), valid);
      const tx = new Transaction({ feePayer: t.kp.publicKey, recentBlockhash: Keypair.generate().publicKey.toBase58() }).add(ix());
      tx.sign(t.kp);
      const { error } = await settle(withTransientRetry(() => broadcastSignedTx(t.connection, tx), { maxRetries: 2, delayMs: 3_000 }));
      expect(error?.message).toMatch(/^429 Too Many Requests/);
      expect(isBlockhashExpiredError(error)).toBe(false);
      expect(t.sent).toHaveLength(2);
    });
    it("broadcastSignedTx without a rate limit before it: the expiry, as before", async () => {
      const t = setup([EXPIRED]);
      const tx = new Transaction({ feePayer: t.kp.publicKey, recentBlockhash: Keypair.generate().publicKey.toBase58() }).add(ix());
      tx.sign(t.kp);
      expect(isBlockhashExpiredError((await settle(broadcastSignedTx(t.connection, tx))).error)).toBe(true);
      expect(t.sent).toHaveLength(1);
    });
    // a node that lags calls a new blockhash invalid as well, so neither answer is proof
    it.each([[1, true], [3, true], [1, false], [3, false]])("nobody has seen it, after %i rate limits, blockhash called valid: %s: the busy error at once, no second signature even inside the retry helper", async (limits, valid) => {
      const t = setup([...Array(limits).fill(BUSY), EXPIRED]);
      status(t, async () => ({ value: [null] }), valid);
      const t0 = Date.now();
      const r = await settle(withTransientRetry(() => sendTx({ connection: t.connection, wallet: t.wallet, instructions: [ix()] }), { maxRetries: 2, delayMs: 3_000 }));
      expect(r.error?.message).toMatch(/^429 Too Many Requests/);
      expect(humanizeError(r.error!.message)).toBe(NETWORK_BUSY_MESSAGE);
      expect(Date.now() - t0).toBeLessThan(13_000);
      expect(t.sign).toHaveBeenCalledTimes(1);
      expect(t.sent).toHaveLength(limits + 1);
    });
    it("a node has seen it (processed): it is followed to its result, not called busy", async () => {
      const t = setup([BUSY, EXPIRED]);
      let n = 0;
      status(t, async () => ({ value: [{ confirmationStatus: ++n < 4 ? "processed" : "confirmed", err: null }] }), true);
      expect((await send(t)).value).toHaveProperty("sig");
      expect(t.sign).toHaveBeenCalledTimes(1);
    });
    it("without a rate limit before it, a plain expiry is signed again within seconds, as before", async () => {
      const t = setup([EXPIRED]);
      status(t, async () => ({ value: [t.sent.length >= 2 ? { confirmationStatus: "confirmed", err: null } : null] }), true);
      const t0 = Date.now();
      expect((await send(t)).value).toHaveProperty("sig");
      expect(t.sign).toHaveBeenCalledTimes(2);
      expect(Date.now() - t0).toBeLessThan(10_000);
    });
  });

  it("a wallet that signs and sends itself: a rate limit never opens it again; an unclear failure still reads may still land", async () => {
    net.name = "mainnet";
    try {
      const t = setup([]);
      for (const [fail, says] of [[BUSY(), /429/], [new Error("socket hang up"), /may still land/]] as const) {
        const open = vi.fn(async () => { throw fail; });
        const wallet = { publicKey: t.kp.publicKey, signTransaction: t.sign, signAndSendTransaction: open } as never;
        const r = await settle(withTransientRetry(() => sendTx({ connection: t.connection, wallet, instructions: [ix()] }), { maxRetries: 2, delayMs: 3_000 }));
        expect(r.error?.message).toMatch(says);
        expect(open).toHaveBeenCalledTimes(1);
      }
    } finally { net.name = "devnet"; }
  });

  it("a build with its own RPC url: 5 sends in 12 s, reads still ride out a rate limit", async () => {
    let sends = 0, reads = 0;
    const fetchImpl = (async (_u: unknown, init: { body: string }) => {
      const { method, id } = JSON.parse(init.body) as { method: string; id: string };
      if (method === "sendTransaction") { sends++; return new Response("rate limited", { status: 429, statusText: "Too Many Requests" }); }
      if (++reads < 4) return new Response("rate limited", { status: 429, statusText: "Too Many Requests" });
      return new Response(JSON.stringify({ jsonrpc: "2.0", id, result: 7 }), { status: 200 });
    }) as unknown as typeof fetch;
    // the options useLeanConnection passes (hooks/lean/useLeanEngine.ts)
    const c = new Connection("http://rpc.test", { commitment: "confirmed", disableRetryOnRateLimit: true, fetch: rateLimitRetryFetch({ sendsOnce: true, fetchImpl }) });
    const t = setup([]), tx = new Transaction({ feePayer: t.kp.publicKey, recentBlockhash: Keypair.generate().publicKey.toBase58() }).add(ix());
    tx.sign(t.kp);
    const t0 = Date.now();
    expect((await settle(broadcastSignedTx(c, tx))).error?.message).toMatch(/^429/);
    expect(sends).toBe(5);
    expect(Date.now() - t0).toBeLessThan(13_000);
    expect((await settle(c.getBlockHeight())).value).toBe(7);
    expect(reads).toBe(4);
  });

  it("a refusal by the program is not sent again, whatever numbers it carries", async () => {
    const refused = () => new SendTransactionError({ action: "send", signature: "", transactionMessage: "Transaction simulation failed: 429 custom program error: 0x1", logs: [] });
    const t = setup([refused]);
    const r = await settle(sendTx({ connection: t.connection, wallet: t.wallet, instructions: [ix()] }));
    expect(r.error).toBeInstanceOf(Error);
    expect(t.sent).toHaveLength(1);
  });

  it("broadcastSignedTx (one approval for several transactions) does the same", async () => {
    const t = setup([BUSY]);
    const tx = new Transaction({ feePayer: t.kp.publicKey, recentBlockhash: Keypair.generate().publicKey.toBase58() }).add(ix());
    tx.sign(t.kp);
    expect(await settle(broadcastSignedTx(t.connection, tx))).toEqual({ value: SIG });
    expect(t.sent).toHaveLength(2);
    expect(t.sent[0]).toBe(t.sent[1]);
  });
});
