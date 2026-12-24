// @vitest-environment node
/**
 * RC21-1/2 (council rc-ux4038-f2c: attacker PoC B1 and the processed-only case). A claim is released only by its own mint signature, stored on the
 * claim row at 202; a failure seen only at processed answers "unknown". (harness reused from rc19)
 * RC19-1/2 (council rc-ux4038-f2b attacker PoCs A1/A2, plus fallback and error cases): once a mint was broadcast the claim is never released and the copy never says "nothing was sent" /
 * "not used up"; a gate insert that commits after the 4 s cap is released by id; GET ?signature= is the check-again.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { NextRequest } from "next/server";
import { Keypair, PublicKey } from "@solana/web3.js";

const MINT = "DJ54k4wH92NTtNP8RuHAwG8si1bevXEknzctDdqYN8eC";
const signerKp = Keypair.generate();
const mocks = vi.hoisted(() => ({ getAccountInfo: vi.fn(), confirmTransaction: vi.fn(), sendRawTransaction: vi.fn(), getLatestBlockhash: vi.fn(), release: vi.fn(), strict: vi.fn(), record: vi.fn(), getTransaction: vi.fn(), gate: vi.fn(), getSignatureStatus: vi.fn() }));

vi.mock("@/lib/config", () => ({ getConfig: () => ({ rpcUrl: "https://api.devnet.solana.com", network: "devnet", testUsdcMint: MINT }) }));
vi.mock("@/lib/supabase", () => ({ getServiceClient: () => ({}) }));
vi.mock("@sentry/nextjs", () => ({ captureException: vi.fn() }));
vi.mock("@/lib/devnet-signer", () => ({
  getDevnetMintSigner: () => ({ publicKey: () => signerKp.publicKey.toBase58(), signTransaction: (tx: { addSignature: (k: unknown, s: Buffer) => void }) => { tx.addSignature(signerKp.publicKey, Buffer.alloc(64, 7)); return tx; } }),
}));
vi.mock("@/lib/server-sol-faucet", () => ({ getSolFaucetSigner: () => null, grantServerSol: vi.fn() }));
vi.mock("@/lib/faucet-rate-gate", () => ({ tryFaucetGate: (...a: unknown[]) => mocks.gate(...a), releaseFaucetClaim: (...a: unknown[]) => mocks.release(...a), releaseFaucetClaimStrict: (...a: unknown[]) => mocks.strict(...a), recordFaucetClaimSignature: (...a: unknown[]) => mocks.record(...a) }));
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


// A tiny stand-in for the faucet_claims table: rows keyed by id, each with an optional stored signature and a wallet.
let rows: { id: number; wallet: string; signature?: string }[] = [];

describe("RC21 faucet claim release by own signature", () => {
  beforeEach(() => {
    vi.resetModules(); vi.useFakeTimers();
    Object.values(mocks).forEach((m) => m.mockReset());
    rows = [];
    mocks.release.mockResolvedValue(undefined);
    mocks.record.mockImplementation(async (_sb: unknown, id: number, signature: string) => { const r = rows.find((x) => x.id === id); if (!r) return false; r.signature = signature; return true; });
    mocks.strict.mockImplementation(async (_sb: unknown, where: Record<string, unknown>) => {
      // Old wallet-keyed shape (015bd883): any row of that wallet goes. New shape: only the row whose stored signature matches.
      const hit = "signature" in where ? rows.filter((r) => r.signature === where.signature) : rows.filter((r) => r.wallet === where.wallet);
      rows = rows.filter((r) => !hit.includes(r));
      return hit.length > 0;
    });
    mocks.getLatestBlockhash.mockResolvedValue({ blockhash: "11111111111111111111111111111111", lastValidBlockHeight: 1 });
    mocks.getAccountInfo.mockResolvedValue({ data: mintData(signerKp.publicKey) });
    mocks.confirmTransaction.mockResolvedValue({ value: { err: null } });
    process.env.NEXT_PUBLIC_DEFAULT_NETWORK = "devnet";
    delete process.env.NEXT_PUBLIC_SOLANA_NETWORK; delete process.env.FAUCET_EXPECTED_MINT_AUTHORITY;
  });
  afterEach(() => { vi.useRealTimers(); });

  async function post(wallet: string) {
    const { POST } = await import("@/app/api/faucet/route");
    const r = new NextRequest("http://localhost/api/faucet", { method: "POST", headers: { "content-type": "application/json", "x-forwarded-for": `10.2.0.${++n}` }, body: JSON.stringify({ wallet, type: "usdc" }) });
    const p = POST(r); let done = false; void p.then(() => { done = true; });
    for (let w = 0; !done && w < 60_000; w += 1) await vi.advanceTimersByTimeAsync(1);
    const res = await p; return { status: res.status, body: (await res.json()) as Record<string, unknown> };
  }
  async function pending(wallet: string, claimId: number): Promise<string> {
    rows.push({ id: claimId, wallet });
    mocks.gate.mockResolvedValue({ allowed: true, nextClaimAt: null, claimId });
    mocks.sendRawTransaction.mockImplementation(() => new Promise(() => {}));
    const r = await post(wallet);
    expect(r.status).toBe(202);
    return r.body.signature as string;
  }
  const get = async (q: string) => { const { GET } = await import("@/app/api/faucet/route"); return (await GET(new NextRequest(`http://localhost/api/faucet?${q}`))).json(); };

  it("B1: a failed tx that is not this claim's mint (another signature, wallet named) frees nothing", async () => {
    const bob = Keypair.generate().publicKey.toBase58();
    rows.push({ id: 5, wallet: bob }); // Bob's claim, spent on a landed mint (never stored a signature)
    vi.resetModules();
    mocks.getSignatureStatus.mockResolvedValue({ value: { err: { InstructionError: [0, { Custom: 0 }] }, confirmationStatus: "finalized" } });
    // The failed tx is a /api/devnet-airdrop mirror mint: fee payer = the same mint signer, Bob's key in it (attacker PoC B1).
    mocks.getTransaction.mockResolvedValue({ blockTime: Math.floor(Date.now() / 1000), transaction: { message: { staticAccountKeys: [signerKp.publicKey, new PublicKey(bob)] } } });
    const j = await get(`signature=${"5".repeat(87)}&wallet=${bob}`);
    expect(j).toMatchObject({ status: "failed", released: false });
    expect(rows).toHaveLength(1); // the claim row is untouched
  });

  it("202 stores the signature on the claim row; another instance releases exactly that claim once the failure is confirmed", async () => {
    const alice = Keypair.generate().publicKey.toBase58();
    const other = Keypair.generate().publicKey.toBase58();
    rows.push({ id: 200, wallet: other }); // someone else's claim must survive
    const sig = await pending(alice, 201);
    expect(mocks.record).toHaveBeenCalledWith(expect.anything(), 201, sig);
    expect(rows.find((r) => r.id === 201)?.signature).toBe(sig);
    vi.resetModules(); // a different serverless instance: no memory of the send
    mocks.getSignatureStatus.mockResolvedValue({ value: { err: { x: 1 }, confirmationStatus: "confirmed" } });
    const j = await get(`signature=${sig}`);
    expect(j).toMatchObject({ status: "failed", released: true });
    expect(rows.map((r) => r.id)).toEqual([200]);
  });

  it("processed-only failure answers unknown, releases nothing; the same failure at confirmed answers failed", async () => {
    const alice = Keypair.generate().publicKey.toBase58();
    const sig = await pending(alice, 210);
    mocks.getSignatureStatus.mockResolvedValue({ value: { err: { x: 1 }, confirmationStatus: "processed" } });
    const j = await get(`signature=${sig}`);
    expect(j.status).toBe("unknown");
    expect(j.released).toBeUndefined();
    expect(mocks.strict).not.toHaveBeenCalled();
    expect(rows).toHaveLength(1);
    mocks.getSignatureStatus.mockResolvedValue({ value: { err: { x: 1 }, confirmationStatus: "confirmed" } });
    expect(await get(`signature=${sig}`)).toMatchObject({ status: "failed", released: true });
  });

  it("no signature on the row (store failed / column absent) means no release, and the answer says the claim is held", async () => {
    mocks.record.mockResolvedValue(false);
    const alice = Keypair.generate().publicKey.toBase58();
    const sig = await pending(alice, 220);
    vi.resetModules();
    mocks.getSignatureStatus.mockResolvedValue({ value: { err: { x: 1 }, confirmationStatus: "finalized" } });
    const j = await get(`signature=${sig}&wallet=${alice}`);
    expect(j).toMatchObject({ status: "failed", released: false });
    expect(rows).toHaveLength(1);
  });

  it("a store that throws (column absent) still answers 202 and a release error is surfaced, not released:true", async () => {
    mocks.record.mockRejectedValue(new Error("column faucet_claims.signature does not exist"));
    const alice = Keypair.generate().publicKey.toBase58();
    const sig = await pending(alice, 230);
    mocks.strict.mockRejectedValue(new Error("faucet_claims release failed: column does not exist"));
    mocks.getSignatureStatus.mockResolvedValue({ value: { err: { x: 1 }, confirmationStatus: "finalized" } });
    expect(await get(`signature=${sig}`)).toMatchObject({ status: "failed", released: false, releaseError: true });
  });
});
