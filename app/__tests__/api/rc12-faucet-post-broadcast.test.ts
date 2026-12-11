// @vitest-environment node
/**
 * RC12 (council r3 #3): once a mint was broadcast the claim is never released and the copy never says "nothing was sent" /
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
vi.mock("@/lib/faucet-rate-gate", () => ({ tryFaucetGate: (...a: unknown[]) => mocks.gate(...a), releaseFaucetClaim: (...a: unknown[]) => mocks.release(...a) }));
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

describe("/api/faucet after the broadcast (RC12)", () => {
  beforeEach(() => {
    vi.resetModules(); vi.useFakeTimers();
    Object.values(mocks).forEach((m) => m.mockReset());
    mocks.gate.mockResolvedValue({ allowed: true, nextClaimAt: null, claimId: 5 });
    mocks.release.mockResolvedValue(undefined);
    mocks.getLatestBlockhash.mockResolvedValue({ blockhash: "11111111111111111111111111111111", lastValidBlockHeight: 1 });
    mocks.getAccountInfo.mockResolvedValue({ data: mintData(signerKp.publicKey) });
    mocks.sendRawTransaction.mockResolvedValue("sigX");
    mocks.confirmTransaction.mockResolvedValue({ value: { err: null } });
    process.env.NEXT_PUBLIC_DEFAULT_NETWORK = "devnet";
    delete process.env.NEXT_PUBLIC_SOLANA_NETWORK; delete process.env.FAUCET_EXPECTED_MINT_AUTHORITY;
  });
  afterEach(() => { vi.useRealTimers(); });

  async function post(r: NextRequest = req()) {
    const { POST } = await import("@/app/api/faucet/route");
    const p = POST(r); let done = false; void p.then(() => { done = true; });
    for (let w = 0; !done && w < 60_000; w += 250) await vi.advanceTimersByTimeAsync(250);
    const res = await p; return { status: res.status, body: (await res.json()) as Record<string, unknown> };
  }

  it("attacker PoC A: deadline fires while the send is in flight -> 202 pending, claim kept, no 'not used up'", async () => {
    mocks.sendRawTransaction.mockImplementation(() => new Promise(() => {}));
    const r = await post();
    expect(r.status).toBe(202);
    expect(r.body.pending).toBe(true);
    expect(mocks.release).not.toHaveBeenCalled();
    expect(JSON.stringify(r.body)).not.toMatch(/not used up|nothing was sent/i);
    expect(typeof r.body.signature).toBe("string");
  });

  it("post-broadcast status look fails with a 429: 202 pending, never 500 'nothing was sent', claim kept", async () => {
    mocks.confirmTransaction.mockRejectedValue(new Error("block height exceeded"));
    mocks.getSignatureStatus.mockRejectedValue(new Error("429 Too Many Requests"));
    const r = await post();
    expect(r.status).toBe(202);
    expect(r.body.pending).toBe(true);
    expect(JSON.stringify(r.body)).not.toMatch(/nothing was sent/i);
    expect(mocks.release).not.toHaveBeenCalled();
  });

  it("the chain says the tx FAILED: not pending, the claim is given back", async () => {
    mocks.confirmTransaction.mockRejectedValue(new Error("block height exceeded"));
    mocks.getSignatureStatus.mockResolvedValue({ value: { err: { InstructionError: [0, "Custom"] }, confirmationStatus: "confirmed" } });
    const r = await post();
    expect(r.status).toBe(500);
    expect(mocks.release).toHaveBeenCalled();
  });

  it("the RPC refuses the send (preflight failure): nothing was sent, claim released", async () => {
    mocks.sendRawTransaction.mockRejectedValue(new Error("failed to send transaction: Transaction simulation failed: Blockhash not found"));
    const r = await post();
    expect(r.status).toBe(500);
    expect(mocks.release).toHaveBeenCalled();
  });

  it("attacker PoC D: a gate insert that commits after the 4 s cap is released by id", async () => {
    let commit: (v: unknown) => void = () => {};
    mocks.gate.mockImplementation(() => new Promise((res) => { commit = res; }));
    const r = await post();
    expect(r.status).toBe(200);
    commit({ allowed: true, nextClaimAt: null, claimId: 77 });
    await vi.advanceTimersByTimeAsync(10);
    expect(mocks.release).toHaveBeenCalledWith(expect.anything(), 77);
  });

  it("GET ?signature= is the check-again: landed / failed / unknown; bad input 400", async () => {
    const { GET } = await import("@/app/api/faucet/route");
    const sig = (await import("bs58")).default.encode(Buffer.alloc(64, 3));
    const call = async (q: string) => { const res = await GET(new NextRequest(`http://localhost/api/faucet?signature=${q}`)); return { s: res.status, b: await res.json() }; };
    mocks.getSignatureStatus.mockResolvedValue({ value: { err: null, confirmationStatus: "confirmed" } });
    expect((await call(sig)).b.status).toBe("landed");
    mocks.getSignatureStatus.mockResolvedValue({ value: { err: { x: 1 }, confirmationStatus: "confirmed" } });
    expect((await call(sig)).b.status).toBe("failed");
    mocks.getSignatureStatus.mockRejectedValue(new Error("429"));
    expect((await call(sig)).b.status).toBe("unknown");
    expect((await call("nope")).s).toBe(400);
  });
});
