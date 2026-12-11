// @vitest-environment node
/**
 * RC17-1/2 (council rc-ux4038-f2 attacker PoC): once a mint was broadcast the claim is never released and the copy never says "nothing was sent" /
 * "not used up"; a gate insert that commits after the 4 s cap is released by id; GET ?signature= is the check-again.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { NextRequest } from "next/server";
import { Keypair, PublicKey } from "@solana/web3.js";

const MINT = "DJ54k4wH92NTtNP8RuHAwG8si1bevXEknzctDdqYN8eC";
const signerKp = Keypair.generate();
const mocks = vi.hoisted(() => ({ getAccountInfo: vi.fn(), confirmTransaction: vi.fn(), sendRawTransaction: vi.fn(), getLatestBlockhash: vi.fn(), release: vi.fn(), gate: vi.fn(), getSignatureStatus: vi.fn() }));

vi.mock("@/lib/config", () => ({ getConfig: () => ({ rpcUrl: "https://api.devnet.solana.com", network: "devnet", testUsdcMint: MINT }) }));
vi.mock("@/lib/supabase", () => ({ getServiceClient: () => ({}) }));
vi.mock("@sentry/nextjs", () => ({ captureException: vi.fn() }));
vi.mock("@/lib/devnet-signer", () => ({
  getDevnetMintSigner: () => ({ publicKey: () => signerKp.publicKey.toBase58(), signTransaction: (tx: { addSignature: (k: unknown, s: Buffer) => void }) => { tx.addSignature(signerKp.publicKey, Buffer.alloc(64, 7)); return tx; } }),
}));
vi.mock("@/lib/server-sol-faucet", () => ({ getSolFaucetSigner: () => null, grantServerSol: vi.fn() }));
vi.mock("@/lib/faucet-rate-gate", () => ({ tryFaucetGate: (...a: unknown[]) => mocks.gate(...a), releaseFaucetClaim: (...a: unknown[]) => mocks.release(...a), releaseFaucetClaimStrict: (...a: unknown[]) => mocks.release(...a) }));
vi.mock("@/lib/sim-usdc-onchain-claim", () => ({ findRecentOnchainClaim: vi.fn(async () => null), onchainClaimCheckFailure: vi.fn() }));
vi.mock("@/lib/server-rpc", () => ({
  getServerConnection: () => ({
    getAccountInfo: mocks.getAccountInfo, getLatestBlockhash: mocks.getLatestBlockhash, getSignatureStatus: mocks.getSignatureStatus,
    sendRawTransaction: mocks.sendRawTransaction, confirmTransaction: mocks.confirmTransaction,
  }),
}));
vi.mock("@/lib/sim-usdc-claim-guard", async (orig) => ({ ...(await orig<Record<string, unknown>>()), buildClaimMarkerInstructions: async () => [] }));
vi.mock("@/lib/transaction-confirmation", () => ({ assertSuccessfulConfirmation: vi.fn() }));
vi.mock("@solana/spl-token", async (orig) => ({ ...(await orig<typeof import("@solana/spl-token")>()), getAccount: async () => { throw new Error("no ata"); } }));
vi.mock("@solana/web3.js", async (orig) => {
  const a = await orig<typeof import("@solana/web3.js")>();
  class Transaction extends a.Transaction { serialize() { return Buffer.from([1]); } }
  return { ...a, Transaction };
});

function mintData(authority: PublicKey): Buffer { const b = Buffer.alloc(82); b.writeUInt32LE(1, 0); authority.toBuffer().copy(b, 4); return b; }
let n = 0;
const req = () => new NextRequest("http://localhost/api/faucet", {
  method: "POST", headers: { "content-type": "application/json", "x-forwarded-for": `10.1.0.${++n}` },
  body: JSON.stringify({ wallet: Keypair.generate().publicKey.toBase58(), type: "usdc" }),
});

describe("RC17-1: the route's own timeout text is never a 429 refusal", () => {
  beforeEach(() => {
    vi.resetModules(); vi.useFakeTimers();
    Object.values(mocks).forEach((m) => m.mockReset());
    mocks.release.mockResolvedValue(undefined);
    mocks.getLatestBlockhash.mockResolvedValue({ blockhash: "11111111111111111111111111111111", lastValidBlockHeight: 1 });
    mocks.getAccountInfo.mockResolvedValue({ data: mintData(signerKp.publicKey) });
    mocks.confirmTransaction.mockResolvedValue({ value: { err: null } });
    process.env.NEXT_PUBLIC_DEFAULT_NETWORK = "devnet";
    delete process.env.NEXT_PUBLIC_SOLANA_NETWORK; delete process.env.FAUCET_EXPECTED_MINT_AUTHORITY;
  });
  afterEach(() => { vi.useRealTimers(); });

  async function post(r: NextRequest = req()) {
    const { POST } = await import("@/app/api/faucet/route");
    const p = POST(r); let done = false; void p.then(() => { done = true; });
    for (let w = 0; !done && w < 60_000; w += 1) await vi.advanceTimersByTimeAsync(1);
    const res = await p; return { status: res.status, body: (await res.json()) as Record<string, unknown> };
  }

  it("isRateLimitError: deadline text with any digits is not a rate limit; real 429s still are", async () => {
    const { isRateLimitError } = await import("@/lib/rpc-429-retry");
    for (let ms = 1; ms <= 22_000; ms++) expect(isRateLimitError(new Error(`Operation timed out after ${ms}ms`))).toBe(false);
    expect(isRateLimitError(new Error("429 Too Many Requests"))).toBe(true);
    expect(isRateLimitError(new Error("Server responded with 429"))).toBe(true);
    expect(isRateLimitError(new Error("code 14290 weird"))).toBe(false);
    expect(isRateLimitError(new Error("rate limit exceeded"))).toBe(true);
  });

  for (const gateMs of [571, 570]) {
    it(`send in flight at the deadline, gate took ${gateMs} ms: 202 pending, claim kept`, async () => {
      mocks.gate.mockImplementation(() => new Promise((res) => setTimeout(() => res({ allowed: true, nextClaimAt: null, claimId: 9 }), gateMs)));
      mocks.sendRawTransaction.mockImplementation(() => new Promise(() => {}));
      const r = await post();
      expect(r.status).toBe(202);
      expect(mocks.release).not.toHaveBeenCalled();
      expect(JSON.stringify(r.body)).not.toMatch(/not used up/i);
    });
  }

  it("RC17-2: check-again finds the mint FAILED on chain -> the claim for that signature is released server-side", async () => {
    mocks.gate.mockResolvedValue({ allowed: true, nextClaimAt: null, claimId: 42 });
    mocks.sendRawTransaction.mockImplementation(() => new Promise(() => {}));
    const r = await post();
    expect(r.status).toBe(202);
    const sig = r.body.signature as string;
    expect(typeof sig).toBe("string");
    expect(mocks.release).not.toHaveBeenCalled();
    const { GET } = await import("@/app/api/faucet/route");
    mocks.getSignatureStatus.mockResolvedValue({ value: { err: { InstructionError: [0, "Custom"] }, confirmationStatus: "confirmed" } });
    const g = await GET(new NextRequest(`http://localhost/api/faucet?signature=${sig}`));
    expect((await g.json()).status).toBe("failed");
    expect(mocks.release).toHaveBeenCalledWith(expect.anything(), { signature: sig }); // RC21: released by the claim's own signature
  });

  it("RC17-2: a failed signature this route never sent releases nothing", async () => {
    const { GET } = await import("@/app/api/faucet/route");
    const sig = (await import("bs58")).default.encode(Buffer.alloc(64, 5));
    mocks.getSignatureStatus.mockResolvedValue({ value: { err: { x: 1 }, confirmationStatus: "confirmed" } });
    mocks.release.mockResolvedValue(false);
    const g = await GET(new NextRequest(`http://localhost/api/faucet?signature=${sig}`)); // RC21: the delete is keyed by signature; no row carries this one
    const j = await g.json();
    expect(j.status).toBe("failed");
    expect(j.released).not.toBe(true);
  });
});
