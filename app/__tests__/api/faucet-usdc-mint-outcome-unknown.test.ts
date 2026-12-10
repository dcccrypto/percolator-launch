// @vitest-environment node
/**
 * #3757: /api/faucet USDC — a mint whose outcome is unknown must keep the 24 h claim
 * and say the USDC is on its way (the e665b92b rule auto-fund follows):
 *   landed -> success; landed with an error, or not found once the blockhash expired
 *   -> nothing minted (release); anything else -> keep the claim.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const mocks = vi.hoisted(() => ({
  confirmTransaction: vi.fn(),
  getSignatureStatus: vi.fn(),
  getAccountInfo: vi.fn(),
  getLatestBlockhash: vi.fn(),
  sendRawTransaction: vi.fn(),
  getAssociatedTokenAddress: vi.fn(),
  getAccount: vi.fn(),
  getDevnetMintSigner: vi.fn(),
  tryFaucetGate: vi.fn(),
  releaseFaucetClaim: vi.fn(),
  analyticsInsert: vi.fn(),
  analyticsFrom: vi.fn(),
  captureException: vi.fn(),
}));

vi.mock("@solana/web3.js", () => {
  class PublicKey {
    constructor(private readonly value: unknown) {}
    toBase58(): string {
      return typeof this.value === "string" ? this.value : "11111111111111111111111111111111";
    }
    equals(other: { toBase58?: () => string }): boolean {
      return other?.toBase58?.() === this.toBase58();
    }
  }
  class Transaction {
    recentBlockhash?: string;
    feePayer?: PublicKey;
    add(): this { return this; }
    serialize(): Buffer { return Buffer.from([]); }
  }
  class Connection {
    confirmTransaction = mocks.confirmTransaction;
    getSignatureStatus = mocks.getSignatureStatus;
    getAccountInfo = mocks.getAccountInfo;
    getLatestBlockhash = mocks.getLatestBlockhash;
    sendRawTransaction = mocks.sendRawTransaction;
  }
  return { Connection, PublicKey, Transaction, LAMPORTS_PER_SOL: 1_000_000_000 };
});

vi.mock("@solana/spl-token", () => ({
  getAssociatedTokenAddress: mocks.getAssociatedTokenAddress,
  createAssociatedTokenAccountInstruction: vi.fn(),
  createMintToInstruction: vi.fn(),
  getAccount: mocks.getAccount,
}));

vi.mock("@/lib/server-rpc", async () => {
  const { Connection } = await import("@solana/web3.js");
  return { getServerConnection: () => new Connection() };
});

vi.mock("@/lib/config", () => ({
  getConfig: () => ({
    rpcUrl: "https://api.devnet.solana.com",
    testUsdcMint: "So11111111111111111111111111111111111111112",
  }),
}));

vi.mock("@/lib/devnet-signer", () => ({ getDevnetMintSigner: mocks.getDevnetMintSigner }));
vi.mock("@/lib/supabase", () => ({ getServiceClient: () => ({ from: mocks.analyticsFrom }) }));
vi.mock("@/lib/faucet-rate-gate", () => ({
  tryFaucetGate: mocks.tryFaucetGate,
  releaseFaucetClaim: mocks.releaseFaucetClaim,
}));
vi.mock("@sentry/nextjs", () => ({ captureException: mocks.captureException }));

let POST: typeof import("@/app/api/faucet/route").POST;

function req(): NextRequest {
  return new NextRequest("http://localhost/api/faucet", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ wallet: "11111111111111111111111111111111", type: "usdc" }),
  });
}

function expiredErr(): Error {
  const e = new Error("Signature sig-1 has expired: block height exceeded.");
  e.name = "TransactionExpiredBlockheightExceededError";
  return e;
}

beforeEach(async () => {
  vi.resetModules();
  vi.clearAllMocks();
  process.env.NEXT_PUBLIC_DEFAULT_NETWORK = "devnet";
  delete process.env.NEXT_PUBLIC_SOLANA_NETWORK;
  mocks.tryFaucetGate.mockResolvedValue({ allowed: true, nextClaimAt: null, claimId: 88 });
  mocks.releaseFaucetClaim.mockResolvedValue(undefined);
  mocks.analyticsInsert.mockResolvedValue({ error: null });
  mocks.analyticsFrom.mockReturnValue({ insert: mocks.analyticsInsert });
  mocks.getAssociatedTokenAddress.mockResolvedValue({ toBase58: () => "11111111111111111111111111111111" });
  mocks.getAccount.mockResolvedValue({});
  mocks.getAccountInfo.mockResolvedValue({ data: Buffer.alloc(0) });
  mocks.getLatestBlockhash.mockResolvedValue({ blockhash: "bh", lastValidBlockHeight: 12345 });
  mocks.sendRawTransaction.mockResolvedValue("sig-1");
  mocks.getDevnetMintSigner.mockReturnValue({
    publicKey: () => "11111111111111111111111111111111",
    signTransaction: (t: unknown) => t,
  });
  POST = (await import("@/app/api/faucet/route")).POST;
});

async function expectKept() {
  const res = await POST(req());
  const body = await res.json();
  expect(res.status).toBe(503);
  expect(body.pending).toBe(true);
  expect(body.retryable).toBe(false);
  expect(body.signature).toBe("sig-1");
  expect(body.error).toMatch(/on its way/i);
  expect(body.error).not.toMatch(/nothing was sent/i);
  expect(mocks.releaseFaucetClaim).not.toHaveBeenCalled();
}

async function expectReleased() {
  const res = await POST(req());
  const body = await res.json();
  expect(res.status).toBe(500);
  expect(body.funded).not.toBe(true);
  expect(mocks.releaseFaucetClaim).toHaveBeenCalled();
}

describe("POST /api/faucet USDC: outcome-unknown mint keeps the claim (#3757)", () => {
  it("keeps the claim when the re-check sees the mint only at processed", async () => {
    mocks.confirmTransaction.mockRejectedValue(new Error("timeout"));
    mocks.getSignatureStatus.mockResolvedValue({ value: { err: null, confirmationStatus: "processed" } });
    await expectKept();
  });

  it("keeps the claim when the signature is not found and the blockhash has not expired (e.g. 429 on confirm)", async () => {
    mocks.confirmTransaction.mockRejectedValue(new Error("429 Too Many Requests"));
    mocks.getSignatureStatus.mockResolvedValue({ value: null });
    await expectKept();
  });

  it("keeps the claim when the re-check itself throws", async () => {
    mocks.confirmTransaction.mockRejectedValue(new Error("timeout"));
    mocks.getSignatureStatus.mockRejectedValue(new Error("fetch failed"));
    await expectKept();
  });

  it("releases the claim when the signature is not found after the blockhash expired", async () => {
    mocks.confirmTransaction.mockRejectedValue(expiredErr());
    mocks.getSignatureStatus.mockResolvedValue({ value: null });
    await expectReleased();
  });

  it("releases the claim when the mint landed with an error", async () => {
    mocks.confirmTransaction.mockRejectedValue(expiredErr());
    mocks.getSignatureStatus.mockResolvedValue({ value: { err: { InstructionError: [0, { Custom: 1 }] }, confirmationStatus: "confirmed" } });
    await expectReleased();
  });

  it("releases the claim when confirmTransaction returns an on-chain error", async () => {
    mocks.confirmTransaction.mockResolvedValue({ context: { slot: 1 }, value: { err: { Custom: 1 } } });
    await expectReleased();
  });

  it("succeeds when the re-check finds the mint confirmed", async () => {
    mocks.confirmTransaction.mockRejectedValue(expiredErr());
    mocks.getSignatureStatus.mockResolvedValue({ value: { err: null, confirmationStatus: "confirmed" } });
    const res = await POST(req());
    const body = await res.json();
    expect(res.status).toBe(200);
    expect(body.usdc_minted).toBe(true);
    expect(mocks.releaseFaucetClaim).not.toHaveBeenCalled();
  });
});
