// @vitest-environment node
/**
 * A busy RPC refuses a send with HTTP 429 before it is forwarded. The signed bytes are still good, so they are sent
 * again; the user is not asked to sign a second time. Anything that may have been broadcast is sent once, as before.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Keypair, SendTransactionError, Transaction, TransactionInstruction } from "@solana/web3.js";

vi.mock("@/lib/config", () => ({
  getConfig: () => ({ network: "devnet", rpcUrl: "https://api.devnet.solana.com" }),
  getNetwork: () => "devnet",
}));

import { broadcastSignedTx, sendTx } from "@/lib/tx";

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
  for (let i = 0; i < 200 && !out; i++) await vi.advanceTimersByTimeAsync(500);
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

  it("gives up after 4 sends with the busy error, still one signature", async () => {
    const t = setup(Array(10).fill(BUSY));
    const r = await settle(sendTx({ connection: t.connection, wallet: t.wallet, instructions: [ix()] }));
    expect(r.error?.message).toMatch(/429/);
    expect(t.sign).toHaveBeenCalledTimes(1);
    expect(t.sent).toHaveLength(4);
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
