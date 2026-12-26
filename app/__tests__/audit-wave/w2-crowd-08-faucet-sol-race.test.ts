// @vitest-environment node
// aw2-app-crowd-1225-08: claims that run at the same moment leave room for each other's SOL.
import { describe, it, expect, beforeEach } from "vitest";
import { Keypair, PublicKey, SystemProgram, type Connection, type Transaction } from "@solana/web3.js";
import { MINT_SIZE, TOKEN_PROGRAM_ID } from "@solana/spl-token";
import {
  claim,
  resetFaucetLimiter,
  resetGlobalCap,
  resetIpCap,
  FAUCET_SOL_FLOOR_LAMPORTS,
} from "@/app/api/lean/faucet/core";
import { DEVNET_GENESIS_HASH } from "@/lib/server-sol-faucet";

function encodeMint(authority: PublicKey, decimals = 6): Buffer {
  const buf = Buffer.alloc(MINT_SIZE);
  buf.writeUInt32LE(1, 0);
  authority.toBuffer().copy(buf, 4);
  buf.writeBigUInt64LE(1_000_000_000_000n, 36);
  buf[44] = decimals;
  buf[45] = 1;
  buf.writeUInt32LE(0, 46);
  return buf;
}

describe("aw2-crowd-08: Concurrent faucet claims race on faucet SOL balance — breaches FAUCET_SOL_FLOOR_LAMPORTS and fails batch on-chain", () => {
  const faucetKey = Keypair.generate();
  const mintKey = Keypair.generate().publicKey;

  beforeEach(() => {
    resetFaucetLimiter();
    resetGlobalCap();
    resetIpCap();
    process.env.NEXT_PUBLIC_LEAN_CLUSTER = "devnet";
    process.env.NEXT_PUBLIC_DEFAULT_NETWORK = "devnet";
    process.env.LEAN_FAUCET_MINT = mintKey.toBase58();
    process.env.LEAN_FAUCET_SOL_TARGET_LAMPORTS = "250000000"; // 0.25 SOL default
    process.env.LEAN_FAUCET_MAX_PER_HOUR = "60";
  });

  function makeChain(startFaucetLamports: bigint) {
    let faucetLamports = startFaucetLamports;
    const mintData = encodeMint(faucetKey.publicKey, 6);
    const conn = {
      // the tickets cannot be read here (fb-5-faucet-servers has them): what is tested below has to hold without them
      getMultipleAccountsInfo: async () => { throw new Error("rpc"); }, getMinimumBalanceForRentExemption: async () => 890_880,
      getGenesisHash: async () => DEVNET_GENESIS_HASH,
      getAccountInfo: async (pk: PublicKey) => {
        if (pk.equals(mintKey)) return { data: mintData, owner: TOKEN_PROGRAM_ID, lamports: 1_461_600, executable: false };
        return null;
      },
      getSignaturesForAddress: async () => [],
      getBalance: async (pk: PublicKey) => {
        await new Promise((r) => setTimeout(r, 5));
        return pk.equals(faucetKey.publicKey) ? Number(faucetLamports) : 0;
      },
    } as unknown as Connection;

    // Simulates real Solana runtime balance debit + ATA rent + tx fee with realistic confirmation delay (> getBalance latency)
    const send = async (_c: Connection, tx: Transaction) => {
      await new Promise((r) => setTimeout(r, 60));
      let cost = 5_000n + 2_039_280n; // fee + new recipient ATA rent
      for (const ix of tx.instructions) {
        if (ix.programId.equals(SystemProgram.programId) && ix.data.length === 12 && ix.data.readUInt32LE(0) === 2) {
          cost += ix.data.readBigUInt64LE(4);
        }
      }
      if (faucetLamports < cost) throw new Error("InsufficientFundsForSpend");
      faucetLamports -= cost;
      return `sig_${Math.random().toString(36).slice(2)}`;
    };
    return { conn, send, balance: () => faucetLamports };
  }

  it("control: sequential claims stop sending SOL once near FAUCET_SOL_FLOOR_LAMPORTS, keeping floor intact and granting USDC to all 5 visitors", async () => {
    // 0.53 SOL = enough for 1 SOL top-up (0.252 SOL) + floor (0.05 SOL), NOT 2 top-ups (0.504 SOL -> 0.026 < 0.05 floor)
    const chain = makeChain(530_000_000n);
    const results = [];
    for (let i = 0; i < 5; i++) {
      results.push(
        await claim(chain.conn, faucetKey, Keypair.generate().publicKey.toBase58(), mintKey.toBase58(), chain.send, 1_700_000_000_000 + i * 1000, {
          durable: true,
          ip: `198.51.100.${i + 1}`,
        }),
      );
    }
    expect(results.every((r) => r.ok)).toBe(true);
    expect(chain.balance()).toBeGreaterThanOrEqual(FAUCET_SOL_FLOOR_LAMPORTS);
  });

  it("repro: 5 concurrent new visitors when faucet holds 0.53 SOL ALL read 0.53 SOL, breach FAUCET_SOL_FLOOR_LAMPORTS, and fail 3/5 grants on chain", async () => {
    const chain = makeChain(530_000_000n);
    const results = await Promise.all(
      Array.from({ length: 5 }, (_, i) =>
        claim(chain.conn, faucetKey, Keypair.generate().publicKey.toBase58(), mintKey.toBase58(), chain.send, 1_700_000_000_000, {
          durable: true,
          ip: `198.51.100.${i + 10}`,
        }),
      ),
    );
    const succeeded = results.filter((r) => r.ok).length;

    // EXPECTED: faucet serializes or reserves pending SOL spend so floor (0.05 SOL) is NEVER breached and all 5 get USDC (with SOL skipped for #2..5).
    // ACTUAL: tx #1 and #2 both transfer 0.25 SOL (draining faucet to 0.026 SOL < 0.05 SOL floor!), and txs #3..5 revert with InsufficientFundsForSpend!
    expect(succeeded).toBe(5);
    expect(chain.balance()).toBeGreaterThanOrEqual(FAUCET_SOL_FLOOR_LAMPORTS);
  });
});
