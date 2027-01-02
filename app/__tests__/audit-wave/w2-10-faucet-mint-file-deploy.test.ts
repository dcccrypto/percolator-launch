// @vitest-environment node
/**
 * Repro + Control for Idea #18:
 * `app/api/lean/faucet/core.ts:249-265` (`faucetMint()` + `claim()`) vs `faucetEnabled()`:
 * `config.ts:6` supports configuring Lean via `NEXT_PUBLIC_LEAN_DEPLOYMENT_URL` (e.g.
 * `/lean-deployment.json`) instead of inline `NEXT_PUBLIC_LEAN_DEPLOYMENT`.
 * In the `hostile-10` fix, `faucetMint()` ONLY checks `LEAN_FAUCET_MINT` and
 * `leanDeploymentInline()` (`NEXT_PUBLIC_LEAN_DEPLOYMENT`), returning `null` when URL-based
 * deployment is used and `LEAN_FAUCET_MINT` is unset.
 * Meanwhile `faucetEnabled()` NEVER checks `faucetMint()`! So `GET /api/lean/faucet` returns
 * `{ enabled: true }`, the UI displays "Get test USDC and SOL", and EVERY `POST /api/lean/faucet`
 * fails with `400 "this faucet does not serve that token"`!
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { Keypair } from "@solana/web3.js";
import { DEVNET_GENESIS_HASH } from "@/lib/server-sol-faucet";
import { claim, faucetEnabled } from "@/app/api/lean/faucet/core";

const savedEnv = { ...process.env };
afterEach(() => {
  process.env = { ...savedEnv };
  vi.restoreAllMocks();
});

function fakeConn(mintAuth: Keypair) {
  // Minimal valid SPL Mint account (82 bytes): mintAuthorityOption=1, mintAuthority=mintAuth, supply=0, decimals=6, isInitialized=1
  const data = Buffer.alloc(82);
  data.writeUInt32LE(1, 0);
  mintAuth.publicKey.toBuffer().copy(data, 4);
  data[44] = 6;
  data[45] = 1;
  return {
    getGenesisHash: async () => DEVNET_GENESIS_HASH,
    getAccountInfo: async () => ({ data, owner: new (require("@solana/web3.js").PublicKey)("TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA"), lamports: 1_461_600, executable: false }),
    getBalance: async () => 5_000_000_000,
    getLatestBlockhash: async () => ({ blockhash: "11111111111111111111111111111111", lastValidBlockHeight: 100 }),
  } as any;
}

describe("aw2-10: faucetEnabled() reports enabled=true when faucetMint() is null (URL deployment), causing every claim to fail 400", () => {
  it("control: when LEAN_FAUCET_MINT is set, faucetEnabled is true and claim succeeds", async () => {
    const key = Keypair.generate(), mint = Keypair.generate().publicKey, wallet = Keypair.generate().publicKey;
    process.env.NEXT_PUBLIC_LEAN_CLUSTER = "devnet";
    process.env.LEAN_FAUCET_MINT = mint.toBase58();
    delete process.env.NEXT_PUBLIC_LEAN_DEPLOYMENT;
    const conn = fakeConn(key);

    expect(await faucetEnabled(conn, key)).toBe(true);
    const r = await claim(conn, key, wallet.toBase58(), mint.toBase58(), async () => "sig-ok");
    expect(r.ok).toBe(true);
  });

  it("repro: when using NEXT_PUBLIC_LEAN_DEPLOYMENT_URL (no inline deployment, no LEAN_FAUCET_MINT), faucetEnabled() falsely returns true while claim() unconditionally fails 400", async () => {
    const key = Keypair.generate(), mint = Keypair.generate().publicKey, wallet = Keypair.generate().publicKey;
    process.env.NEXT_PUBLIC_LEAN_CLUSTER = "devnet";
    process.env.NEXT_PUBLIC_LEAN_DEPLOYMENT_URL = "/lean-deployment.json";
    delete process.env.NEXT_PUBLIC_LEAN_DEPLOYMENT;
    delete process.env.LEAN_FAUCET_MINT;
    const conn = fakeConn(key);

    const enabled = await faucetEnabled(conn, key);
    const r = await claim(conn, key, wallet.toBase58(), mint.toBase58(), async () => "sig-ok");

    // Invariant: if faucetEnabled() advertises the faucet as ON to the UI, claim() must not unconditionally refuse every token for missing config (or faucetEnabled must return false!)
    expect(enabled && !r.ok && r.status === 400).toBe(false);
  });
});
