// @vitest-environment node
/**
 * RC19-1/2 (council rc-ux4038-f2b attacker PoCs A1/A2, plus fallback and error cases): once a mint was broadcast the claim is never released and the copy never says "nothing was sent" /
 * "not used up"; a gate insert that commits after the 4 s cap is released by id; GET ?signature= is the check-again.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { NextRequest } from "next/server";
import { Keypair, PublicKey } from "@solana/web3.js";

const MINT = "DJ54k4wH92NTtNP8RuHAwG8si1bevXEknzctDdqYN8eC";
const signerKp = Keypair.generate();
const mocks = vi.hoisted(() => ({ getAccountInfo: vi.fn(), confirmTransaction: vi.fn(), sendRawTransaction: vi.fn(), getLatestBlockhash: vi.fn(), release: vi.fn(), strict: vi.fn(), getTransaction: vi.fn(), gate: vi.fn(), getSignatureStatus: vi.fn() }));

vi.mock("@/lib/config", () => ({ getConfig: () => ({ rpcUrl: "https://api.devnet.solana.com", network: "devnet", testUsdcMint: MINT }) }));
vi.mock("@/lib/supabase", () => ({ getServiceClient: () => ({}) }));
vi.mock("@sentry/nextjs", () => ({ captureException: vi.fn() }));
vi.mock("@/lib/devnet-signer", () => ({
  getDevnetMintSigner: () => ({ publicKey: () => signerKp.publicKey.toBase58(), signTransaction: (tx: { addSignature: (k: unknown, s: Buffer) => void }) => { tx.addSignature(signerKp.publicKey, Buffer.alloc(64, 7)); return tx; } }),
}));
vi.mock("@/lib/server-sol-faucet", () => ({ getSolFaucetSigner: () => null, grantServerSol: vi.fn() }));
vi.mock("@/lib/faucet-rate-gate", () => ({ tryFaucetGate: (...a: unknown[]) => mocks.gate(...a), releaseFaucetClaim: (...a: unknown[]) => mocks.release(...a), releaseFaucetClaimStrict: (...a: unknown[]) => mocks.strict(...a) }));
vi.mock("@/lib/sim-usdc-onchain-claim", () => ({ findRecentOnchainClaim: vi.fn(async () => null), onchainClaimCheckFailure: vi.fn() }));
vi.mock("@/lib/server-rpc", () => ({
  getServerConnection: () => ({
    getAccountInfo: mocks.getAccountInfo, getLatestBlockhash: mocks.getLatestBlockhash, getSignatureStatus: mocks.getSignatureStatus, getTransaction: mocks.getTransaction,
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

describe("attacker f2b PoC", () => {
  beforeEach(() => {
    vi.resetModules(); vi.useFakeTimers();
    Object.values(mocks).forEach((m) => m.mockReset());
    mocks.release.mockResolvedValue(undefined); mocks.strict.mockResolvedValue(true);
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

  async function pendingSig(claimId: number): Promise<string> {
    mocks.gate.mockResolvedValue({ allowed: true, nextClaimAt: null, claimId });
    mocks.sendRawTransaction.mockImplementation(() => new Promise(() => {}));
    const r = await post();
    expect(r.status).toBe(202);
    return r.body.signature as string;
  }

  it("A1: GET releases on an err seen only at 'processed' (not final: a minority fork can be dropped and the tx re-land)", async () => {
    const sig = await pendingSig(77);
    const { GET } = await import("@/app/api/faucet/route");
    mocks.getSignatureStatus.mockResolvedValue({ value: { err: { InstructionError: [1, "Custom"] }, confirmationStatus: "processed", confirmations: 0 } });
    const g = await GET(new NextRequest(`http://localhost/api/faucet?signature=${sig}`));
    expect((await g.json()).status).toBe("unknown"); // RC21-2: a processed-only failure is not "failed" yet
    // No release until the failure is confirmed/finalized.
    expect(mocks.release).not.toHaveBeenCalled(); expect(mocks.strict).not.toHaveBeenCalled();
  });

  it("released:true only when the DB row was actually released (by id); confirmed is enough", async () => {
    const sig = await pendingSig(90);
    const { GET } = await import("@/app/api/faucet/route");
    mocks.getSignatureStatus.mockResolvedValue({ value: { err: { x: 1 }, confirmationStatus: "confirmed" } });
    const j = await (await GET(new NextRequest(`http://localhost/api/faucet?signature=${sig}`))).json();
    expect(mocks.strict).toHaveBeenCalledWith(expect.anything(), { signature: sig });
    expect(j).toMatchObject({ status: "failed", released: true });
  });

  it("a Supabase release error is surfaced: released:false + releaseError, never swallowed into released:true", async () => {
    const sig = await pendingSig(91);
    const { GET } = await import("@/app/api/faucet/route");
    mocks.strict.mockRejectedValue(new Error("faucet_claims release failed: boom"));
    mocks.getSignatureStatus.mockResolvedValue({ value: { err: { x: 1 }, confirmationStatus: "finalized" } });
    const j = await (await GET(new NextRequest(`http://localhost/api/faucet?signature=${sig}`))).json();
    expect(j).toMatchObject({ status: "failed", released: false, releaseError: true });
  });
});
