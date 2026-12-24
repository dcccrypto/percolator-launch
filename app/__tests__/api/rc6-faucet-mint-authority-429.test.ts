// @vitest-environment node
/**
 * RC6 r4c: /api/faucet must still fund when the chain read for the mint authority is rate-limited.
 *  - the authority is cached after one good read (the next claim makes no read);
 *  - a 429 read is retried with backoff, and if it stays 429 the signer is the expected authority;
 *  - the SOL airdrop retries a 429 before reporting a rate limit.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { NextRequest } from "next/server";
import { Keypair, PublicKey } from "@solana/web3.js";

const MINT = "DJ54k4wH92NTtNP8RuHAwG8si1bevXEknzctDdqYN8eC";
const signerKp = Keypair.generate();
const mocks = vi.hoisted(() => ({ getAccountInfo: vi.fn(), requestAirdrop: vi.fn(), confirmTransaction: vi.fn(), sendRawTransaction: vi.fn() }));

vi.mock("@/lib/config", () => ({ getConfig: () => ({ rpcUrl: "https://api.devnet.solana.com", network: "devnet", testUsdcMint: MINT }) }));
vi.mock("@/lib/supabase", () => ({ getServiceClient: () => null }));
vi.mock("@sentry/nextjs", () => ({ captureException: vi.fn() }));
vi.mock("@/lib/devnet-signer", () => ({
  getDevnetMintSigner: () => ({ publicKey: () => signerKp.publicKey.toBase58(), signTransaction: (tx: unknown) => tx }),
}));
vi.mock("@/lib/server-sol-faucet", () => ({ getSolFaucetSigner: () => null, grantServerSol: vi.fn() }));
vi.mock("@/lib/faucet-rate-gate", () => ({ tryFaucetGate: vi.fn(async () => ({ allowed: true, nextClaimAt: null, claimId: 1 })), releaseFaucetClaim: vi.fn() }));
vi.mock("@/lib/sim-usdc-onchain-claim", () => ({ findRecentOnchainClaim: vi.fn(async () => null), onchainClaimCheckFailure: vi.fn() }));
vi.mock("@/lib/server-rpc", () => ({
  getServerConnection: () => ({
    getAccountInfo: mocks.getAccountInfo,
    getLatestBlockhash: async () => ({ blockhash: "11111111111111111111111111111111", lastValidBlockHeight: 1 }),
    sendRawTransaction: mocks.sendRawTransaction,
    confirmTransaction: mocks.confirmTransaction,
  }),
}));
vi.mock("@/lib/transaction-confirmation", () => ({ assertSuccessfulConfirmation: vi.fn() }));
vi.mock("@solana/spl-token", async (orig) => ({
  ...(await orig<typeof import("@solana/spl-token")>()),
  getAccount: async () => { throw new Error("no ata"); },
}));
vi.mock("@solana/web3.js", async (orig) => {
  const a = await orig<typeof import("@solana/web3.js")>();
  class Connection { requestAirdrop = mocks.requestAirdrop; confirmTransaction = mocks.confirmTransaction; }
  class Transaction extends a.Transaction { serialize() { return Buffer.from([1]); } }
  return { ...a, Connection, Transaction };
});

function mintData(authority: PublicKey): Buffer {
  const b = Buffer.alloc(82);
  b.writeUInt32LE(1, 0);
  authority.toBuffer().copy(b, 4);
  return b;
}
const ctr = { n: 0 };
function req(type: "usdc" | "sol") {
  const w = Keypair.generate().publicKey.toBase58();
  ctr.n++;
  return new NextRequest("http://localhost/api/faucet", {
    method: "POST",
    headers: { "content-type": "application/json", "x-forwarded-for": `10.0.0.${ctr.n}` },
    body: JSON.stringify({ wallet: w, type }),
  });
}
const e429 = () => new Error("429 Too Many Requests: max usage reached");

describe("/api/faucet under a rate-limited RPC", () => {
  beforeEach(() => {
    vi.resetModules();
    vi.useFakeTimers();
    Object.values(mocks).forEach((m) => m.mockReset());
    mocks.sendRawTransaction.mockResolvedValue("sig1");
    mocks.confirmTransaction.mockResolvedValue({ value: { err: null } });
    mocks.requestAirdrop.mockResolvedValue("airsig");
    process.env.NEXT_PUBLIC_DEFAULT_NETWORK = "devnet";
    delete process.env.NEXT_PUBLIC_SOLANA_NETWORK;
    delete process.env.FAUCET_EXPECTED_MINT_AUTHORITY;
  });
  afterEach(() => { vi.useRealTimers(); });

  async function post(type: "usdc" | "sol") {
    const { POST } = await import("@/app/api/faucet/route");
    const p = POST(req(type));
    await vi.advanceTimersByTimeAsync(30_000);
    const res = await p;
    return { status: res.status, body: (await res.json()) as Record<string, unknown> };
  }

  it("mint authority read 429s every time: still funds (signer is the expected authority)", async () => {
    mocks.getAccountInfo.mockRejectedValue(e429());
    const r = await post("usdc");
    expect(r.status).toBe(200);
    expect(r.body.funded).toBe(true);
    expect(mocks.getAccountInfo.mock.calls.length).toBeGreaterThan(1); // retried first
  });

  it("a 429 then a good read: retried and verified", async () => {
    mocks.getAccountInfo.mockRejectedValueOnce(e429()).mockResolvedValue({ data: mintData(signerKp.publicKey) });
    const r = await post("usdc");
    expect(r.status).toBe(200);
    expect(mocks.getAccountInfo).toHaveBeenCalledTimes(2);
  });

  it("the authority is cached after one good read: the next claim reads nothing", async () => {
    mocks.getAccountInfo.mockResolvedValue({ data: mintData(signerKp.publicKey) });
    expect((await post("usdc")).status).toBe(200);
    mocks.getAccountInfo.mockReset().mockRejectedValue(e429());
    expect((await post("usdc")).status).toBe(200);
    expect(mocks.getAccountInfo).not.toHaveBeenCalled();
  });

  it("a real mismatch still returns 400", async () => {
    mocks.getAccountInfo.mockResolvedValue({ data: mintData(Keypair.generate().publicKey) });
    expect((await post("usdc")).status).toBe(400);
  });

  it("a non-429 read failure is still a retryable 503", async () => {
    mocks.getAccountInfo.mockRejectedValue(new Error("boom"));
    const r = await post("usdc");
    expect(r.status).toBe(503);
  });

  it("SOL airdrop: a 429 is retried and then succeeds", async () => {
    mocks.requestAirdrop.mockRejectedValueOnce(e429()).mockResolvedValue("airsig");
    const r = await post("sol");
    expect(r.status).toBe(200);
    expect(mocks.requestAirdrop).toHaveBeenCalledTimes(2);
  });
});
