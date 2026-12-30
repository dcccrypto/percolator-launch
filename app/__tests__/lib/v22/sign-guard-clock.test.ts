// @vitest-environment node
/**
 * Port of launch #3911: sign-guard must not misclassify a backwards wall-clock step
 * while a wallet popup is open as a "wallet busy" rejection or shrink blockhash age.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Keypair, PublicKey, Transaction, TransactionInstruction } from "@solana/web3.js";
import { __setDevnetV22ForTest } from "@/lib/v22/flag";
import { DEVNET_GENESIS_HASH } from "@/lib/v22/devnet-guard";
import {
  __resetSignGuardForTest,
  guardSign,
  isWalletBusyRejection,
  noteBlockhash,
  signLog,
  WalletBusyError,
  WalletRequestClosedError,
} from "@/lib/v22/sign-guard";

const BH = "9WzDXwBbmkg8ZTbNMqUxvQRAyrZzDsGYdLVL9zYtAWWM";
const payer = Keypair.generate();

function tx(): Transaction {
  const t = new Transaction();
  t.add(
    new TransactionInstruction({
      programId: new PublicKey("6kpg2wi7vwkn7E9rvodXSktYRhna8TWjiZrC1dBek6NM"),
      keys: [],
      data: Buffer.from([10]),
    }),
  );
  t.recentBlockhash = BH;
  t.feePayer = payer.publicKey;
  return t;
}

const cancel = () => Object.assign(new Error("Transaction cancelled"), { name: "JsonRpcError" });
const bareCancelled = () => ({ code: 4001, message: "Cancelled" });

async function run(err: unknown, ageAtOpenMs: number, delta: number): Promise<unknown> {
  let clock = 1_000_000;
  const c = {
    getGenesisHash: async () => DEVNET_GENESIS_HASH,
    isBlockhashValid: async () => {
      throw new Error("rpc down");
    },
  };
  noteBlockhash(BH, "sendTx attempt 1", c, clock - ageAtOpenMs);
  return guardSign({
    txs: [tx()],
    via: "adapter signTransaction",
    connection: c,
    chain: "solana:devnet",
    now: () => clock,
    sign: async () => {
      clock += delta;
      throw err;
    },
  }).catch((e) => e);
}

describe("sign-guard backwards clock step (#3911)", () => {
  beforeEach(() => {
    __setDevnetV22ForTest(true);
    __resetSignGuardForTest();
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(console, "info").mockImplementation(() => {});
  });
  afterEach(() => {
    __setDevnetV22ForTest(null);
    vi.restoreAllMocks();
  });

  it("blockhash already 50s old at open + clock steps back 60s -> still classifies as expiry", async () => {
    expect(await run(cancel(), 50_000, -60_000)).toBeInstanceOf(WalletRequestClosedError);
  });

  it("negative elapsed time is not classified as WalletBusyError", async () => {
    expect(isWalletBusyRejection(bareCancelled(), -60_000)).toBe(false);
    expect(await run(bareCancelled(), 5_000, -60_000)).not.toBeInstanceOf(WalletBusyError);
  });

  it("control: genuine fast bare Cancelled (< 1.5s, >= 0) still classifies as busy", () => {
    expect(isWalletBusyRejection(bareCancelled(), 100)).toBe(true);
    expect(isWalletBusyRejection(bareCancelled(), NaN)).toBe(false);
  });

  it("backwards clock step before popup opens clamps blockhashAgeMs at 0 so expiry still fires", async () => {
    // ageAtOpenMs = -60_000 (clock stepped back 60s before popup opened), popup open for 60s -> still expires
    expect(await run(cancel(), -60_000, 60_000)).toBeInstanceOf(WalletRequestClosedError);
    expect(signLog().at(-1)?.blockhashAgeMs).toBe(0);
  });
});
