// @vitest-environment node
/**
 * RC9 (council r2 #3, operator PoC): the WHOLE route (DB gate, authority read, USDC mint, airdrop) ends by one deadline below
 * maxDuration, so a hung mint-phase RPC can never get the request killed with its claim reserved (24 h lockout, no USDC).
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { NextRequest } from "next/server";
import { Keypair, PublicKey } from "@solana/web3.js";

const MINT = "DJ54k4wH92NTtNP8RuHAwG8si1bevXEknzctDdqYN8eC";
const signerKp = Keypair.generate();
const mocks = vi.hoisted(() => ({ getAccountInfo: vi.fn(), requestAirdrop: vi.fn(), confirmTransaction: vi.fn(), sendRawTransaction: vi.fn(), getLatestBlockhash: vi.fn(), release: vi.fn(), gate: vi.fn(), getSignatureStatus: vi.fn(), serverConn: vi.fn(), ctor: vi.fn() }));

vi.mock("@/lib/config", () => ({ getConfig: () => ({ rpcUrl: "https://api.devnet.solana.com", network: "devnet", testUsdcMint: MINT }) }));
vi.mock("@/lib/supabase", () => ({ getServiceClient: () => ({}) }));
vi.mock("@sentry/nextjs", () => ({ captureException: vi.fn() }));
vi.mock("@/lib/devnet-signer", () => ({
  getDevnetMintSigner: () => ({ publicKey: () => signerKp.publicKey.toBase58(), signTransaction: (tx: { addSignature: (k: unknown, s: Buffer) => void }) => { tx.addSignature(signerKp.publicKey, Buffer.alloc(64, 7)); return tx; } }),
}));
vi.mock("@/lib/server-sol-faucet", () => ({ getSolFaucetSigner: () => null, grantServerSol: vi.fn() }));
vi.mock("@/lib/faucet-rate-gate", () => ({ tryFaucetGate: (...a: unknown[]) => mocks.gate(...a), releaseFaucetClaim: (...a: unknown[]) => mocks.release(...a) }));
vi.mock("@/lib/sim-usdc-onchain-claim", () => ({ findRecentOnchainClaim: vi.fn(async () => null), onchainClaimCheckFailure: vi.fn() }));
vi.mock("@/lib/server-rpc", () => ({
  getServerConnection: (...a: unknown[]) => (mocks.serverConn(...a), {
    getAccountInfo: mocks.getAccountInfo,
    getLatestBlockhash: mocks.getLatestBlockhash,
    getSignatureStatus: mocks.getSignatureStatus,
    sendRawTransaction: mocks.sendRawTransaction,
    confirmTransaction: mocks.confirmTransaction,
  }),
}));
vi.mock("@/lib/sim-usdc-claim-guard", async (orig) => ({ ...(await orig<Record<string, unknown>>()), buildClaimMarkerInstructions: async () => [] }));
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



describe("/api/faucet whole-route deadline (RC9)", () => {
  beforeEach(() => {
    vi.resetModules();
    vi.useFakeTimers();
    Object.values(mocks).forEach((m) => m.mockReset());
    mocks.gate.mockResolvedValue({ allowed: true, nextClaimAt: null, claimId: 1 });
    mocks.release.mockResolvedValue(undefined);
    mocks.getLatestBlockhash.mockResolvedValue({ blockhash: "11111111111111111111111111111111", lastValidBlockHeight: 1 });
    mocks.getAccountInfo.mockResolvedValue({ data: mintData(signerKp.publicKey) });
    mocks.sendRawTransaction.mockResolvedValue("sig1");
    mocks.confirmTransaction.mockResolvedValue({ value: { err: null } });
    process.env.NEXT_PUBLIC_DEFAULT_NETWORK = "devnet";
    delete process.env.NEXT_PUBLIC_SOLANA_NETWORK;
    delete process.env.FAUCET_EXPECTED_MINT_AUTHORITY;
  });
  afterEach(() => { vi.useRealTimers(); });

  async function post(maxMs = 60_000) {
    const { POST } = await import("@/app/api/faucet/route");
    const t0 = Date.now();
    const p = POST(req("usdc"));
    let done = false;
    void p.then(() => { done = true; });
    let waited = 0;
    while (!done && waited < maxMs) { await vi.advanceTimersByTimeAsync(250); waited += 250; }
    if (!done) return { status: -1, ms: Date.now() - t0, body: {} as Record<string, unknown> };
    const res = await p;
    return { status: res.status, ms: Date.now() - t0, body: (await res.json()) as Record<string, unknown> };
  }

  it("the route deadline plus the status look sits below maxDuration with margin", async () => {
    const m = (await import("@/app/api/faucet/route")) as { maxDuration: number; FAUCET_ROUTE_DEADLINE_MS: number };
    expect(m.FAUCET_ROUTE_DEADLINE_MS + 3_000 + 2_000).toBeLessThanOrEqual(m.maxDuration * 1000);
  });

  it("operator PoC (RC12): a send that hangs past the deadline may still land: 202 pending with the signature, claim KEPT", async () => {
    mocks.sendRawTransaction.mockImplementation(() => new Promise(() => {}));
    const r = await post();
    expect(r.status).toBe(202);
    expect(r.ms).toBeLessThanOrEqual(23_000);
    expect(mocks.release).not.toHaveBeenCalled();
    expect(r.body.pending).toBe(true);
    expect(r.body.funded).toBe(false);
    expect(typeof r.body.signature).toBe("string");
    expect(String(r.body.error)).not.toMatch(/not used up|nothing was sent/i);
  });

  it("a hung getLatestBlockhash ends inside the deadline, 503, claim given back", async () => {
    mocks.getLatestBlockhash.mockImplementation(() => new Promise(() => {}));
    const r = await post();
    expect(r.status).toBe(503);
    expect(r.ms).toBeLessThanOrEqual(23_000);
    expect(mocks.release).toHaveBeenCalledTimes(1);
  });

  it("a hung authority read AND a hung send still end inside maxDuration (the send started: pending, claim kept)", async () => {
    mocks.getAccountInfo.mockImplementation(() => new Promise(() => {}));
    mocks.sendRawTransaction.mockImplementation(() => new Promise(() => {}));
    const r = await post();
    expect(r.status).toBe(202);
    expect(r.ms).toBeLessThanOrEqual(23_000);
    expect(mocks.release).not.toHaveBeenCalled();
  });

  it("sent but the confirm hangs: 202 pending with the signature, claim kept (the mint very likely landed), inside maxDuration", async () => {
    mocks.confirmTransaction.mockImplementation(() => new Promise(() => {}));
    mocks.getSignatureStatus.mockImplementation(() => new Promise(() => {}));
    const r = await post();
    expect(r.status).toBe(202);
    expect(r.body.pending).toBe(true);
    expect(r.body.signature).toBe("sig1");
    expect(r.ms).toBeLessThanOrEqual(26_000);
    expect(mocks.release).not.toHaveBeenCalled();
  });

  it("sent, confirm hangs, but the status look says it landed: normal success", async () => {
    mocks.confirmTransaction.mockImplementation(() => new Promise(() => {}));
    mocks.getSignatureStatus.mockResolvedValue({ value: { err: null, confirmationStatus: "confirmed" } });
    const r = await post();
    expect(r.status).toBe(200);
    expect(r.body.funded).toBe(true);
    expect(mocks.release).not.toHaveBeenCalled();
  });

  it("a hung DB gate is cut at 4 s (in-memory limiter), and the RPC budget starts after it", async () => {
    mocks.gate.mockImplementation(() => new Promise(() => {}));
    mocks.getAccountInfo.mockImplementation(() => new Promise(() => {}));
    const r = await post();
    expect(r.status).toBe(200);
    // 4 s gate + 15 s authority read, not 15 s from request start
    expect(r.ms).toBeGreaterThanOrEqual(18_000);
    expect(r.ms).toBeLessThanOrEqual(22_500);
  });
});
