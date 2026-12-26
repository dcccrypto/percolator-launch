// @vitest-environment node
// The one cause behind aw2-app-crowd-1225-01, -05 and -08: a sender has to say whether anything left the server. Only then is what was counted given back;
// where it may still land, the wallet stays held (no second grant).
import { describe, it, expect, beforeEach } from "vitest";
import { Keypair, PublicKey, SystemProgram, Transaction, type Connection } from "@solana/web3.js";
import { MINT_SIZE, TOKEN_PROGRAM_ID } from "@solana/spl-token";
import { claim, resetFaucetLimiter, resetGlobalCap, resetIpCap, UNCONFIRMED_HOLD_MS } from "@/app/api/lean/faucet/core";
import { sendAndConfirmServerTx, ServerSignatureExecutionError, ServerSignatureTimeoutError, ServerTxNotSentError } from "@/lib/server-rpc";
import { DEVNET_GENESIS_HASH } from "@/lib/server-sol-faucet";

const payer = Keypair.generate();
const tx = () => new Transaction().add(SystemProgram.transfer({ fromPubkey: payer.publicKey, toPubkey: Keypair.generate().publicKey, lamports: 1 }));
const hash = async () => ({ blockhash: Keypair.generate().publicKey.toBase58(), lastValidBlockHeight: 1 });
const thrown = async (conn: object, skipPreflight: boolean): Promise<unknown> =>
  sendAndConfirmServerTx(conn as Connection, tx(), [payer], { skipPreflight, maxSendAttempts: 1 }).then(() => null, (e: unknown) => e);
const sendFails = (message: string) => ({ getLatestBlockhash: hash, sendRawTransaction: async () => { throw new Error(message); } });

describe("sendAndConfirmServerTx says when nothing was sent", () => {
  it("no blockhash, refused for rate, refused in preflight: not sent", async () => {
    expect(await thrown({ getLatestBlockhash: async () => { throw new Error("503"); } }, true)).toBeInstanceOf(ServerTxNotSentError);
    expect(await thrown(sendFails("429 Too Many Requests: slow down"), true)).toBeInstanceOf(ServerTxNotSentError);
    expect(await thrown(sendFails("Simulation failed. Message: Transaction simulation failed: insufficient funds for rent"), false)).toBeInstanceOf(ServerTxNotSentError);
  });
  it("a dropped connection, or 'already processed', may have landed", async () => {
    expect(await thrown(sendFails("fetch failed"), true)).not.toBeInstanceOf(ServerTxNotSentError);
    expect(await thrown(sendFails("RPC upstream unavailable"), false)).not.toBeInstanceOf(ServerTxNotSentError);
    expect(await thrown(sendFails("Transaction simulation failed: This transaction has already been processed"), false)).not.toBeInstanceOf(ServerTxNotSentError);
  });
});

describe("the faucet by what happened to the send", () => {
  const mint = Keypair.generate().publicKey;
  const data = Buffer.alloc(MINT_SIZE);
  data.writeUInt32LE(1, 0); payer.publicKey.toBuffer().copy(data, 4); data[44] = 6; data[45] = 1;
  const conn = {
    getGenesisHash: async () => DEVNET_GENESIS_HASH,
    getAccountInfo: async (a: PublicKey) => (a.equals(mint) ? { data, owner: TOKEN_PROGRAM_ID, lamports: 1, executable: false } : null),
    getBalance: async (a: PublicKey) => (a.equals(payer.publicKey) ? 10_000_000_000 : 0),
  } as unknown as Connection;
  beforeEach(() => {
    resetFaucetLimiter(); resetGlobalCap(); resetIpCap();
    process.env.NEXT_PUBLIC_LEAN_CLUSTER = "devnet"; process.env.NEXT_PUBLIC_DEFAULT_NETWORK = "devnet";
    process.env.LEAN_FAUCET_MINT = mint.toBase58(); process.env.LEAN_FAUCET_MAX_PER_HOUR = "2";
  });
  const go = (w: string, error: Error | null, now: number) =>
    claim(conn, payer, w, mint.toBase58(), async () => { if (error) throw error; return "sig"; }, now);
  const w = () => Keypair.generate().publicKey.toBase58();

  it("may have landed: the wallet stays held and the hour stays counted", async () => {
    const a = w();
    await go(a, new ServerSignatureTimeoutError("s", 1), 1000);
    expect(await go(a, null, 2000)).toMatchObject({ ok: false, status: 429 });
    await go(w(), new Error("fetch failed"), 3000);
    expect(await go(w(), null, 4000)).toMatchObject({ ok: false, status: 429 }); // both of the hour are used
    expect(await go(a, null, 1000 + UNCONFIRMED_HOLD_MS + 3_600_000)).toMatchObject({ ok: true });
  });
  it("landed and failed: the wallet is free at once, the fee it cost stays counted", async () => {
    const a = w();
    await go(a, new ServerSignatureExecutionError("s", {}), 1000);
    expect(await go(a, null, 2000)).toMatchObject({ ok: true });
    expect(await go(w(), null, 3000)).toMatchObject({ ok: false, status: 429 });
  });
  it("never sent: nothing is counted", async () => {
    for (let i = 0; i < 5; i++) await go(w(), new ServerTxNotSentError(new Error("503")), 1000 + i);
    expect(await go(w(), null, 2000)).toMatchObject({ ok: true });
  });
});
