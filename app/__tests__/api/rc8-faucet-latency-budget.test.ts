// @vitest-environment node
/**
 * RC8.5: one retry budget (our withRateLimitRetry; web3.js 429 retry off on the faucet reads), a 15 s total deadline,
 * route maxDuration set. Under sustained 429 / a hung RPC the request ends inside the deadline.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { NextRequest } from "next/server";
import { Keypair, PublicKey } from "@solana/web3.js";

const MINT = "DJ54k4wH92NTtNP8RuHAwG8si1bevXEknzctDdqYN8eC";
const signerKp = Keypair.generate();
const mocks = vi.hoisted(() => ({ getAccountInfo: vi.fn(), requestAirdrop: vi.fn(), confirmTransaction: vi.fn(), sendRawTransaction: vi.fn(), serverConn: vi.fn(), ctor: vi.fn() }));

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
  getServerConnection: (...a: unknown[]) => (mocks.serverConn(...a), {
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
  class Connection { constructor(...a: unknown[]) { mocks.ctor(...a); } requestAirdrop = mocks.requestAirdrop; confirmTransaction = mocks.confirmTransaction; }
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


describe("/api/faucet latency budget (RC8.5)", () => {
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

  async function post(type: "usdc" | "sol", maxMs = 30_000) {
    const { POST } = await import("@/app/api/faucet/route");
    const t0 = Date.now();
    const p = POST(req(type));
    let done = false;
    void p.then(() => { done = true; });
    let waited = 0;
    while (!done && waited < maxMs) { await vi.advanceTimersByTimeAsync(250); waited += 250; }
    const res = await p;
    return { status: res.status, ms: Date.now() - t0, body: (await res.json()) as Record<string, unknown> };
  }

  it("exports a maxDuration for the route", async () => {
    const mod = await import("@/app/api/faucet/route");
    expect((mod as { maxDuration?: number }).maxDuration).toBeGreaterThanOrEqual(15);
    expect((mod as { maxDuration?: number }).maxDuration).toBeLessThanOrEqual(60);
  });

  it("no web3.js 429 retry under our own: the authority read and every airdrop connection disable it", async () => {
    mocks.getAccountInfo.mockResolvedValue({ data: mintData(signerKp.publicKey) });
    await post("usdc");
    expect(mocks.serverConn).toHaveBeenCalledWith("confirmed", { disableRetryOnRateLimit: true });
    mocks.requestAirdrop.mockRejectedValue(e429());
    await post("sol");
    const opts = mocks.ctor.mock.calls.map((c) => c[1] as { disableRetryOnRateLimit?: boolean });
    expect(opts.length).toBeGreaterThan(0);
    for (const o of opts) expect(o.disableRetryOnRateLimit).toBe(true);
  });

  it("sustained 429 on the SOL airdrop: three tries (one retry budget), a 429 answer, inside the deadline", async () => {
    mocks.requestAirdrop.mockRejectedValue(e429());
    const r = await post("sol");
    expect(r.status).toBe(429);
    expect(mocks.requestAirdrop).toHaveBeenCalledTimes(3);
    expect(r.ms).toBeLessThanOrEqual(15_000);
  });

  it("a hung authority read ends at the 15 s deadline and the claim still funds (signer is the expected authority)", async () => {
    mocks.getAccountInfo.mockImplementation(() => new Promise(() => {}));
    const r = await post("usdc");
    expect(r.status).toBe(200);
    expect(r.ms).toBeGreaterThanOrEqual(14_000);
    expect(r.ms).toBeLessThanOrEqual(16_000);
  });

  it("a hung SOL airdrop answers inside the deadline, not never", async () => {
    mocks.requestAirdrop.mockImplementation(() => new Promise(() => {}));
    const r = await post("sol");
    expect(r.ms).toBeLessThanOrEqual(16_000);
    expect([429, 500, 503]).toContain(r.status);
  });
});
