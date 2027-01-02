// @vitest-environment node
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { Keypair, PublicKey, type Connection } from "@solana/web3.js";
import { ACCOUNT_SIZE, MINT_SIZE, MintLayout, AccountLayout, TOKEN_PROGRAM_ID, getAssociatedTokenAddress } from "@solana/spl-token";
import { DEVNET_GENESIS_HASH } from "@/lib/server-sol-faucet";
import { claim, resetFaucetLimiter, resetGlobalCap, resetIpCap } from "@/app/api/lean/faucet/core";

function encodeMint(mintAuthority: PublicKey, decimals: number): Buffer {
  const b = Buffer.alloc(MINT_SIZE);
  MintLayout.encode({
    mintAuthorityOption: 1,
    mintAuthority,
    supply: 0n,
    decimals,
    isInitialized: true,
    freezeAuthorityOption: 0,
    freezeAuthority: PublicKey.default,
  }, b);
  return b;
}

function encodeTokenAccount(mint: PublicKey, owner: PublicKey, amount: bigint): Buffer {
  const b = Buffer.alloc(ACCOUNT_SIZE);
  AccountLayout.encode({
    mint,
    owner,
    amount,
    delegateOption: 0,
    delegate: PublicKey.default,
    state: 1,
    isNativeOption: 0,
    isNative: 0n,
    delegatedAmount: 0n,
    closeAuthorityOption: 0,
    closeAuthority: PublicKey.default,
  }, b);
  return b;
}

describe("Idea #10: Faucet minting mode trusts ANY attacker-created mint whose mintAuthority is set to the faucet pubkey", () => {
  const prevCluster = process.env.NEXT_PUBLIC_LEAN_CLUSTER;
  const prevMint = process.env.LEAN_FAUCET_MINT;
  const prevNet = process.env.NEXT_PUBLIC_DEFAULT_NETWORK;

  beforeEach(() => {
    process.env.NEXT_PUBLIC_LEAN_CLUSTER = "devnet";
    process.env.NEXT_PUBLIC_DEFAULT_NETWORK = "devnet";
    resetFaucetLimiter();
    resetGlobalCap();
    resetIpCap();
  });

  afterEach(() => {
    if (prevCluster === undefined) delete process.env.NEXT_PUBLIC_LEAN_CLUSTER; else process.env.NEXT_PUBLIC_LEAN_CLUSTER = prevCluster;
    if (prevMint === undefined) delete process.env.LEAN_FAUCET_MINT; else process.env.LEAN_FAUCET_MINT = prevMint;
    if (prevNet === undefined) delete process.env.NEXT_PUBLIC_DEFAULT_NETWORK; else process.env.NEXT_PUBLIC_DEFAULT_NETWORK = prevNet;
  });

  it("10a-repro: attacker creates a fake mint with mintAuthority=faucetKey (no faucet signature needed on Solana) and drains SOL + ATA rent + mints fake tokens, bypassing LEAN_FAUCET_MINT & alreadyHolds", async () => {
    const faucetKey = Keypair.generate();
    const realUsdcMint = Keypair.generate().publicKey;
    const evilMint = Keypair.generate().publicKey; // attacker's own mint with mintAuthority = faucetKey.publicKey!
    const attackerWallet = Keypair.generate().publicKey;
    process.env.LEAN_FAUCET_MINT = realUsdcMint.toBase58();

    const realAta = await getAssociatedTokenAddress(realUsdcMint, attackerWallet);
    const evilAta = await getAssociatedTokenAddress(evilMint, attackerWallet);

    const accounts = new Map<string, { owner: PublicKey; data: Buffer; lamports: number }>([
      [realUsdcMint.toBase58(), { owner: TOKEN_PROGRAM_ID, data: encodeMint(faucetKey.publicKey, 6), lamports: 1_461_600 }],
      [evilMint.toBase58(), { owner: TOKEN_PROGRAM_ID, data: encodeMint(faucetKey.publicKey, 6), lamports: 1_461_600 }],
      // Attacker ALREADY holds 50,000 real test USDC (should be rejected by alreadyHolds!), but 0 of evilMint
      [realAta.toBase58(), { owner: TOKEN_PROGRAM_ID, data: encodeTokenAccount(realUsdcMint, attackerWallet, 50_000_000_000n), lamports: 2_039_280 }],
    ]);

    const conn = {
      getGenesisHash: async () => DEVNET_GENESIS_HASH,
      getAccountInfo: async (pk: PublicKey) => {
        const a = accounts.get(pk.toBase58());
        return a ? { ...a, executable: false } : null;
      },
      getBalance: async (pk: PublicKey) => (pk.equals(faucetKey.publicKey) ? 5_000_000_000 : 0),
      getSignaturesForAddress: async () => [],
    } as unknown as Connection;

    const send = vi.fn(async () => "FakeTxSig11111111111111111111111111111111111");

    // Control check first: calling with realUsdcMint IS rejected because attacker already holds 50,000 USDC
    const rReal = await claim(conn, faucetKey, attackerWallet.toBase58(), realUsdcMint.toBase58(), send, Date.now(), { durable: true, ip: "203.0.113.10" });
    expect(rReal.ok).toBe(false);
    expect(send).toHaveBeenCalledTimes(0);

    // Repro: calling with attacker's evilMint (whose mintAuthority was set to faucetKey.publicKey) SUCCEEDS, minting evilMint + paying ATA rent + sending 0.25 SOL!
    const rEvil = await claim(conn, faucetKey, attackerWallet.toBase58(), evilMint.toBase58(), send, Date.now(), { durable: true, ip: "203.0.113.10" });
    // Expected safe behavior: faucet must REFUSE any mint other than configured LEAN_FAUCET_MINT!
    expect(rEvil.ok).toBe(false);
    expect(send).toHaveBeenCalledTimes(0);
    expect(evilAta).toBeTruthy();
  });

  it("10-control: a mint whose mintAuthority is NOT faucetKey is rejected when it does not match LEAN_FAUCET_MINT", async () => {
    const faucetKey = Keypair.generate();
    const otherAuth = Keypair.generate().publicKey;
    const realUsdcMint = Keypair.generate().publicKey;
    const randomMint = Keypair.generate().publicKey;
    const wallet = Keypair.generate().publicKey;
    process.env.LEAN_FAUCET_MINT = realUsdcMint.toBase58();

    const accounts = new Map<string, { owner: PublicKey; data: Buffer; lamports: number }>([
      [randomMint.toBase58(), { owner: TOKEN_PROGRAM_ID, data: encodeMint(otherAuth, 6), lamports: 1_461_600 }],
    ]);
    const conn = {
      getGenesisHash: async () => DEVNET_GENESIS_HASH,
      getAccountInfo: async (pk: PublicKey) => {
        const a = accounts.get(pk.toBase58());
        return a ? { ...a, executable: false } : null;
      },
      getBalance: async () => 5_000_000_000,
      getSignaturesForAddress: async () => [],
    } as unknown as Connection;
    const send = vi.fn(async () => "Sig");

    const r = await claim(conn, faucetKey, wallet.toBase58(), randomMint.toBase58(), send, Date.now(), { durable: false, ip: "203.0.113.10" });
    expect(r.ok).toBe(false);
    expect(send).toHaveBeenCalledTimes(0);
  });
});
