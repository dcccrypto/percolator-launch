/**
 * useReclaimSlabRent Hook Tests — PERC-515
 *
 * Verifies that confirmTransaction result.value.err is checked and surfaces
 * on-chain rejections as errors instead of false "success" states.
 *
 * Test Cases:
 * - Happy path: confirmed tx with no error → status = "success"
 * - On-chain rejection: confirmTransaction returns value.err → status = "error"
 * - Wallet not connected → early error
 * - Wallet cannot sign → early error
 * - Slab not found on-chain → early error
 * - Slab already initialised (magic = MAGIC) → early error
 * - Slab not owned by program → early error
 */

import { describe, it, expect, vi, beforeEach } from "vitest";
import { renderHook } from "@testing-library/react";
import { act } from "react";
import { Keypair, PublicKey, SendTransactionError, TransactionExpiredBlockheightExceededError } from "@solana/web3.js";

// ─── Mock @solana/web3.js Transaction (avoids real serialization in unit tests) ─

// The signature the mocked tx carries once "signed" (null = an unsigned mock).
const txMock = vi.hoisted(() => ({ signature: null as Uint8Array | null }));

vi.mock("@solana/web3.js", async () => {
  const actual = await vi.importActual<typeof import("@solana/web3.js")>("@solana/web3.js");
  // Must use regular function expressions (not arrow functions) for constructors
  /* eslint-disable prefer-arrow-callback */
  function MockTransaction(this: Record<string, unknown>) {
    this.add = vi.fn().mockReturnThis();
    this.partialSign = vi.fn();
    this.serialize = vi.fn().mockReturnValue(Buffer.from([1, 2, 3]));
    this.feePayer = null;
    this.signature = txMock.signature;
  }
  function MockTransactionInstruction(this: Record<string, unknown>, args: unknown) {
    Object.assign(this, args);
  }
  /* eslint-enable prefer-arrow-callback */

  // Mock SystemProgram.transfer to avoid @solana/buffer-layout Uint8Array encoding
  // failures in the vitest test environment (bigint-buffer CJS/ESM mismatch).
  const MockSystemProgram = {
    ...(actual.SystemProgram as object),
    transfer: vi.fn().mockReturnValue({
      keys: [],
      programId: actual.SystemProgram.programId,
      data: Buffer.from([]),
    }),
  };

  return {
    ...actual,
    Transaction: MockTransaction,
    TransactionInstruction: MockTransactionInstruction,
    SystemProgram: MockSystemProgram,
  };
});

// ─── Mock wallet/connection hooks ─────────────────────────────────────────────

vi.mock("@/hooks/useWalletCompat", () => ({
  useWalletCompat: vi.fn(),
  useConnectionCompat: vi.fn(),
}));

import { useWalletCompat, useConnectionCompat } from "@/hooks/useWalletCompat";
import { useReclaimSlabRent } from "../../hooks/useReclaimSlabRent";
import { DEVNET_PROGRAM_IDS } from "@/lib/program-ids";

// ─── Constants ────────────────────────────────────────────────────────────────

// The configured wrapper (lib/program-ids.ts). P0b: this used to be the arbitrary
// NEXT_PUBLIC_PROGRAM_ID from vitest.config.ts, which the hook trusted — the bug.
const PROGRAM_ID = new PublicKey(DEVNET_PROGRAM_IDS.wrapper);
// vitest.config.ts still sets NEXT_PUBLIC_PROGRAM_ID to this unrelated key.
const STRAY_ENV_PROGRAM_ID = new PublicKey("5BZWY6XWPxuWFxs2nPCLLsVaKRWZVnzZh3FkJDLJBkJf");

// ─── Helpers ──────────────────────────────────────────────────────────────────

/** Build an uninitialised slab account info (magic = 0). */
function makeUninitialisedSlabData(): Buffer {
  return Buffer.alloc(32, 0);
}

/** Build an initialised slab account info (magic = PERCOLA T). */
function makeInitialisedSlabData(): Buffer {
  const buf = Buffer.alloc(72, 0);
  buf.writeBigUInt64LE(0x504552434f4c4154n, 0);
  buf.writeUInt32LE(1, 8);
  buf[12] = 1;
  return buf;
}

interface ConnectionOverrides {
  /** What getAccountInfo resolves to (undefined = uninitialised slab; null = not found). */
  accountInfoResult?: ReturnType<typeof makeDefaultAccountInfo> | null;
  /** If set, confirmTransaction returns value.err = this object. */
  confirmError?: object | null;
}

function makeDefaultAccountInfo() {
  return {
    data: makeUninitialisedSlabData(),
    lamports: 2_000_000_000,
    owner: PROGRAM_ID,
    executable: false,
  };
}

function makeMockConnection(overrides: ConnectionOverrides = {}) {
  const accountInfoResult =
    "accountInfoResult" in overrides
      ? overrides.accountInfoResult
      : makeDefaultAccountInfo();

  const confirmError = overrides.confirmError ?? null;

  return {
    getAccountInfo: vi.fn().mockResolvedValue(accountInfoResult),
    getLatestBlockhash: vi.fn().mockResolvedValue({
      blockhash: "4vJ9JU1bJJE96FWSJKvHsmmFADCg4gpZQff4P3bkLKi",
      lastValidBlockHeight: 999999,
    }),
    sendRawTransaction: vi.fn().mockResolvedValue("test-tx-sig"),
    // What web3.js does when its subscription misses a tx that landed: the expiry race wins.
    // The hook must NOT depend on this (#3121); it confirms by polling getSignatureStatuses.
    confirmTransaction: vi.fn(async () => {
      throw new TransactionExpiredBlockheightExceededError("test-tx-sig");
    }),
    getSignatureStatuses: vi.fn().mockResolvedValue({
      value: [{ err: confirmError, confirmationStatus: "confirmed" }],
    }),
  };
}

function makeMockWallet(overrides: {
  publicKey?: PublicKey | null;
  signTransaction?: ((tx: object) => Promise<object>) | null;
} = {}) {
  const walletPubkey = new PublicKey("7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU");
  return {
    publicKey: "publicKey" in overrides ? overrides.publicKey : walletPubkey,
    signTransaction:
      "signTransaction" in overrides
        ? overrides.signTransaction
        : vi.fn().mockImplementation(async (tx: object) => tx),
  };
}

// ─── Tests ────────────────────────────────────────────────────────────────────

describe("useReclaimSlabRent", () => {
  let mockConnection: ReturnType<typeof makeMockConnection>;
  let mockWallet: ReturnType<typeof makeMockWallet>;
  let slabKeypair: Keypair;

  beforeEach(() => {
    vi.clearAllMocks();
    slabKeypair = Keypair.generate();
    mockConnection = makeMockConnection();
    mockWallet = makeMockWallet();

    vi.mocked(useWalletCompat).mockReturnValue(mockWallet as ReturnType<typeof useWalletCompat>);
    vi.mocked(useConnectionCompat).mockReturnValue({
      connection: mockConnection,
    } as ReturnType<typeof useConnectionCompat>);
  });

  // ── Happy path ───────────────────────────────────────────────────────────

  it("sets status to success when the polled signature status has no error", async () => {
    const { result } = renderHook(() => useReclaimSlabRent());
    expect(result.current.status).toBe("idle");

    await act(async () => {
      await result.current.reclaim(slabKeypair);
    });

    expect(result.current.status).toBe("success");
    expect(result.current.txSig).toBe("test-tx-sig");
    expect(result.current.error).toBeNull();
    expect(mockConnection.getSignatureStatuses).toHaveBeenCalled();
  });

  // ── #3121 follow-up: a reclaim that landed is never reported as failed ──

  it("a landed reclaim is success even when blockheight-bound confirmation would throw 'expired'", async () => {
    const { result } = renderHook(() => useReclaimSlabRent());

    await act(async () => {
      await result.current.reclaim(slabKeypair);
    });

    expect(result.current.status).toBe("success");
    expect(result.current.txSig).toBe("test-tx-sig");
    expect(result.current.error).toBeNull();
  });

  // ── PERC-515: on-chain rejection check ───────────────────────────────────

  it("sets status to error when the signature status has err (on-chain rejection)", async () => {
    const onChainError = { InstructionError: [0, { Custom: 42 }] };
    mockConnection = makeMockConnection({ confirmError: onChainError });
    vi.mocked(useConnectionCompat).mockReturnValue({
      connection: mockConnection,
    } as ReturnType<typeof useConnectionCompat>);

    const { result } = renderHook(() => useReclaimSlabRent());

    await act(async () => {
      await result.current.reclaim(slabKeypair);
    });

    expect(result.current.status).toBe("error");
    expect(result.current.error).toMatch(/Transaction failed/i);
    expect(result.current.error).toContain("InstructionError");
    // txSig must NOT be set — caller should not treat this as success
    expect(result.current.txSig).toBeNull();
  });

  // ── Preflight guards ─────────────────────────────────────────────────────

  it("errors early when wallet is not connected", async () => {
    mockWallet = makeMockWallet({ publicKey: null });
    vi.mocked(useWalletCompat).mockReturnValue(mockWallet as ReturnType<typeof useWalletCompat>);

    const { result } = renderHook(() => useReclaimSlabRent());

    await act(async () => {
      await result.current.reclaim(slabKeypair);
    });

    expect(result.current.status).toBe("idle");
    expect(result.current.error).toMatch(/Wallet not connected/i);
    expect(mockConnection.sendRawTransaction).not.toHaveBeenCalled();
  });

  it("errors early when wallet cannot sign", async () => {
    mockWallet = makeMockWallet({ signTransaction: null });
    vi.mocked(useWalletCompat).mockReturnValue(mockWallet as ReturnType<typeof useWalletCompat>);

    const { result } = renderHook(() => useReclaimSlabRent());

    await act(async () => {
      await result.current.reclaim(slabKeypair);
    });

    expect(result.current.status).toBe("idle");
    expect(result.current.error).toMatch(/does not support signing/i);
    expect(mockConnection.sendRawTransaction).not.toHaveBeenCalled();
  });

  it("errors when slab account not found on-chain", async () => {
    mockConnection = makeMockConnection({ accountInfoResult: null });
    vi.mocked(useConnectionCompat).mockReturnValue({
      connection: mockConnection,
    } as ReturnType<typeof useConnectionCompat>);

    const { result } = renderHook(() => useReclaimSlabRent());

    await act(async () => {
      await result.current.reclaim(slabKeypair);
    });

    expect(result.current.status).toBe("error");
    expect(result.current.error).toMatch(/not found on-chain/i);
    expect(mockConnection.sendRawTransaction).not.toHaveBeenCalled();
  });

  it("errors when slab is already initialised (magic = MAGIC)", async () => {
    mockConnection = makeMockConnection({
      accountInfoResult: {
        data: makeInitialisedSlabData(),
        lamports: 2_000_000_000,
        owner: PROGRAM_ID,
        executable: false,
      },
    });
    vi.mocked(useConnectionCompat).mockReturnValue({
      connection: mockConnection,
    } as ReturnType<typeof useConnectionCompat>);

    const { result } = renderHook(() => useReclaimSlabRent());

    await act(async () => {
      await result.current.reclaim(slabKeypair);
    });

    expect(result.current.status).toBe("error");
    expect(result.current.error).toMatch(/already initialised/i);
    expect(mockConnection.sendRawTransaction).not.toHaveBeenCalled();
  });

  it("errors when slab is not owned by the Percolator program", async () => {
    const foreignOwner = Keypair.generate().publicKey;
    mockConnection = makeMockConnection({
      accountInfoResult: {
        data: makeUninitialisedSlabData(),
        lamports: 2_000_000_000,
        owner: foreignOwner,
        executable: false,
      },
    });
    vi.mocked(useConnectionCompat).mockReturnValue({
      connection: mockConnection,
    } as ReturnType<typeof useConnectionCompat>);

    const { result } = renderHook(() => useReclaimSlabRent());

    await act(async () => {
      await result.current.reclaim(slabKeypair);
    });

    expect(result.current.status).toBe("error");
    expect(result.current.error).toMatch(/not owned by a? Percolator program/i);
    expect(mockConnection.sendRawTransaction).not.toHaveBeenCalled();
  });

  it("P0b NEGATIVE CONTROL: a slab owned by the stray NEXT_PUBLIC_PROGRAM_ID is refused", async () => {
    mockConnection = makeMockConnection({
      accountInfoResult: {
        data: makeUninitialisedSlabData(),
        lamports: 2_000_000_000,
        owner: STRAY_ENV_PROGRAM_ID,
        executable: false,
      },
    });
    vi.mocked(useConnectionCompat).mockReturnValue({
      connection: mockConnection,
    } as ReturnType<typeof useConnectionCompat>);

    const { result } = renderHook(() => useReclaimSlabRent());
    await act(async () => {
      await result.current.reclaim(slabKeypair);
    });

    expect(process.env.NEXT_PUBLIC_PROGRAM_ID).toBe(STRAY_ENV_PROGRAM_ID.toBase58());
    expect(result.current.status).toBe("error");
    expect(result.current.error).toMatch(/not owned by a? Percolator program/i);
    expect(mockConnection.sendRawTransaction).not.toHaveBeenCalled();
  });

  // ── Friendly error message translation ───────────────────────────────────

  it("shows friendly message when user rejects the signing request", async () => {
    mockWallet = makeMockWallet({
      signTransaction: vi.fn().mockRejectedValue(new Error("User rejected the request")),
    });
    vi.mocked(useWalletCompat).mockReturnValue(mockWallet as ReturnType<typeof useWalletCompat>);

    const { result } = renderHook(() => useReclaimSlabRent());

    await act(async () => {
      await result.current.reclaim(slabKeypair);
    });

    expect(result.current.status).toBe("error");
    expect(result.current.error).toMatch(/cancelled|rejected/i);
    // Must NOT contain raw stack trace or internal noise
    expect(result.current.error).not.toMatch(/Error:/);
  });

  it("a network error after a signed send may have reached Solana: it is confirmed (here it landed), not reported as a network error", async () => {
    txMock.signature = new Uint8Array(64).fill(7);
    try {
      mockConnection = makeMockConnection();
      mockConnection.sendRawTransaction = vi.fn().mockRejectedValue(new Error("Failed to fetch: network error ECONNRESET"));
      vi.mocked(useConnectionCompat).mockReturnValue({
        connection: mockConnection,
      } as ReturnType<typeof useConnectionCompat>);

      const { result } = renderHook(() => useReclaimSlabRent());

      await act(async () => {
        await result.current.reclaim(slabKeypair);
      });

      expect(mockConnection.sendRawTransaction).toHaveBeenCalledTimes(1);
      expect(mockConnection.getSignatureStatuses).toHaveBeenCalled();
      expect(result.current.status).toBe("success");
    } finally {
      txMock.signature = null;
    }
  });

  it("GH#1488: a blockhash miss on the first send (wrapped by broadcastSignedTx) retries once with a fresh blockhash", async () => {
    mockConnection = makeMockConnection();
    mockConnection.sendRawTransaction = vi
      .fn()
      .mockRejectedValueOnce(new Error("Blockhash not found"))
      .mockResolvedValueOnce("test-tx-sig");
    vi.mocked(useConnectionCompat).mockReturnValue({
      connection: mockConnection,
    } as ReturnType<typeof useConnectionCompat>);

    const { result } = renderHook(() => useReclaimSlabRent());

    await act(async () => {
      await result.current.reclaim(slabKeypair);
    });

    expect(mockConnection.sendRawTransaction).toHaveBeenCalledTimes(2);
    expect(mockConnection.getLatestBlockhash).toHaveBeenCalledTimes(2); // fresh blockhash per attempt
    expect(result.current.status).toBe("success");
    expect(result.current.txSig).toBe("test-tx-sig");
  });

  it("a rate limit, then 'Blockhash not found' from a node that lags: the wallet is not opened again by itself", async () => {
    mockConnection = makeMockConnection();
    mockConnection.sendRawTransaction = vi.fn()
      .mockRejectedValueOnce(new Error("429 Too Many Requests: rate limited"))
      .mockRejectedValueOnce(new Error("Blockhash not found"))
      .mockResolvedValue("second-tx");
    mockConnection.getSignatureStatuses = vi.fn().mockResolvedValue({ value: [null] });
    vi.mocked(useConnectionCompat).mockReturnValue({ connection: mockConnection } as ReturnType<typeof useConnectionCompat>);

    const { result } = renderHook(() => useReclaimSlabRent());
    await act(async () => { await result.current.reclaim(slabKeypair); });

    expect(mockWallet.signTransaction).toHaveBeenCalledTimes(1);
    expect(mockConnection.sendRawTransaction).toHaveBeenCalledTimes(2); // the same bytes, once more
    expect(result.current.status).toBe("error");
    expect(result.current.txSig).toBeNull();
  });

  it("logs the SendTransactionError logs carried on the wrapped error's cause", async () => {
    const sendErr = new SendTransactionError({ action: "send", signature: "s", transactionMessage: "boom", logs: ["Program log: x"] });
    mockConnection = makeMockConnection();
    mockConnection.sendRawTransaction = vi.fn().mockRejectedValue(sendErr);
    vi.mocked(useConnectionCompat).mockReturnValue({
      connection: mockConnection,
    } as ReturnType<typeof useConnectionCompat>);
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});

    const { result } = renderHook(() => useReclaimSlabRent());
    await act(async () => {
      await result.current.reclaim(slabKeypair);
    });

    expect(spy).toHaveBeenCalledWith("[useReclaimSlabRent] logs:", ["Program log: x"]);
    spy.mockRestore();
  });

  it("shows friendly message for blockhash expiry", async () => {
    mockConnection = makeMockConnection();
    mockConnection.sendRawTransaction = vi.fn().mockRejectedValue(new Error("Blockhash not found"));
    vi.mocked(useConnectionCompat).mockReturnValue({
      connection: mockConnection,
    } as ReturnType<typeof useConnectionCompat>);

    const { result } = renderHook(() => useReclaimSlabRent());

    await act(async () => {
      await result.current.reclaim(slabKeypair);
    });

    expect(result.current.status).toBe("error");
    expect(result.current.error).toMatch(/expired/i);
  });

  it("shows friendly message for 0x4 program error in message", async () => {
    mockConnection = makeMockConnection();
    mockConnection.sendRawTransaction = vi.fn().mockRejectedValue(
      new Error("Transaction simulation failed: Error processing Instruction 0: custom program error: 0x4")
    );
    vi.mocked(useConnectionCompat).mockReturnValue({
      connection: mockConnection,
    } as ReturnType<typeof useConnectionCompat>);

    const { result } = renderHook(() => useReclaimSlabRent());

    await act(async () => {
      await result.current.reclaim(slabKeypair);
    });

    expect(result.current.status).toBe("error");
    // 0x4 = account already cleaned up / reclaimed
    expect(result.current.error).toMatch(/already been reclaimed|no longer on-chain/i);
  });

  it("an unrecognised program code is plain words, never a raw hex code (copy QA item 5)", async () => {
    for (const hex of ["0x9", "0xf", "0x1b"]) {
      mockConnection = makeMockConnection();
      mockConnection.sendRawTransaction = vi.fn().mockRejectedValue(
        new Error(`Transaction simulation failed: Error processing Instruction 0: custom program error: ${hex}`),
      );
      vi.mocked(useConnectionCompat).mockReturnValue({ connection: mockConnection } as ReturnType<typeof useConnectionCompat>);
      const { result, unmount } = renderHook(() => useReclaimSlabRent());
      await act(async () => {
        await result.current.reclaim(slabKeypair);
      });
      expect(result.current.status).toBe("error");
      expect(result.current.error).not.toMatch(/0x[0-9a-f]+|error code/i);
      expect(result.current.error).toMatch(/refused this request/i);
      unmount();
    }
  });
});
