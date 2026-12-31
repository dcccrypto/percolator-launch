// @vitest-environment happy-dom
/**
 * What the page must never do: (untrusted input, image proxy bypass, faucet DoS, copycat/bidi ticker spoofing).
 * Each test asserts the EXPECTED secure behavior.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { render, cleanup } from "@testing-library/react";
import { Keypair, PublicKey, type Connection } from "@solana/web3.js";
import { TOKEN_PROGRAM_ID, getAssociatedTokenAddressSync } from "@solana/spl-token";
import { DEVNET_GENESIS_HASH } from "@/lib/server-sol-faucet";
import { claim, resetFaucetLimiter, resetGlobalCap, resetIpCap } from "@/app/api/lean/faucet/core";
import { TokenIcon } from "@/components/lean/addons/TokenPicker";
import { collectFacts, resetCollectCache } from "@/lib/feeds/collect";

const key = Keypair.generate();
const mint = Keypair.generate().publicKey;
const NOW = 1_800_000_000_000;

function mintData(authority: PublicKey): Buffer {
  const b = Buffer.alloc(82);
  b.writeUInt32LE(1, 0);
  authority.toBuffer().copy(b, 4);
  b.writeUInt8(6, 44);
  b.writeUInt8(1, 45);
  return b;
}

const makeConn = () => ({
  // the tickets cannot be read here (fb-5-faucet-servers has them): what is tested below has to hold without them
  getMultipleAccountsInfo: async (ks: unknown[]) => ks.map(() => null), getMinimumBalanceForRentExemption: async () => 890_880,
  getGenesisHash: async () => DEVNET_GENESIS_HASH,
  getAccountInfo: async (a: PublicKey) => {
    if (a.equals(mint)) return { data: mintData(key.publicKey), owner: TOKEN_PROGRAM_ID, lamports: 1, executable: false };
    return null;
  },
  getBalance: async () => 10_000_000_000,
  getSignaturesForAddress: async () => [],
}) as unknown as Connection;

beforeEach(() => {
  process.env.LEAN_FAUCET_MINT = mint.toBase58();
  resetFaucetLimiter();
  resetGlobalCap();
  resetIpCap();
  resetCollectCache();
  delete process.env.LEAN_FAUCET_MAX_PER_HOUR;
  delete process.env.LEAN_FAUCET_MAX_PER_IP_24H;
});
afterEach(() => { cleanup(); delete process.env.LEAN_FAUCET_MINT; });

describe("untrusted input, image proxy bypass, faucet abuse", () => {
  it("one IP sending 60 concurrent faucet requests must NOT exhaust the global hourly cap and lock out all other users", async () => {
    const conn = makeConn();
    const send = vi.fn(async () => "sig");

    // Attacker from single IP sends 60 concurrent requests with 60 random wallets before the first 5 confirm on chain.
    // Only 5 should actually be granted; requests #6-#60 are rejected by ipCapOk, so they MUST NOT consume the 60/hour global budget!
    const attackerBurst = await Promise.all(
      Array.from({ length: 60 }, () =>
        claim(conn, key, Keypair.generate().publicKey.toBase58(), mint.toBase58(), send, NOW, { durable: true, ip: "203.0.113.66" }),
      ),
    );
    expect(attackerBurst.filter((r) => r.ok)).toHaveLength(5);
    expect(send).toHaveBeenCalledTimes(5);

    // Honest user from a completely different IP requests test USDC right after:
    // Expected: succeeds (only 5 of 60 hourly grants were actually used!), NOT 429 "the faucet is busy; try again later"!
    const honest = await claim(conn, key, Keypair.generate().publicKey.toBase58(), mint.toBase58(), send, NOW + 1000, { durable: true, ip: "198.51.100.77" });
    expect(honest.ok).toBe(true);
  });

  it("TokenPicker's TokenIcon must NOT render untrusted third-party / private-network icon URLs directly in <img src>", () => {
    const malicious = {
      symbol: "FAKE",
      icon: "https://127.0.0.1/internal-probe.svg",
    };
    const { container } = render(<TokenIcon token={malicious} />);
    const img = container.querySelector("img");
    // Expected: either routed through our own /api/lean/token-icon/<mint> proxy or omitted — NEVER pointing directly at https://127.0.0.1/...!
    expect(img?.getAttribute("src") ?? "").not.toContain("127.0.0.1");
  });

  it("Bidi override fake ticker '\\u202eLOS' (renders visually as 'SOL') must be sanitized or flagged as copycat", async () => {
    const fakeMint = Keypair.generate().publicKey.toBase58();
    const realSolMint = "So11111111111111111111111111111111111111112";
    const fakeFetch = vi.fn(async (url: string) => {
      if (url.includes("tag?query=verified")) {
        return new Response(JSON.stringify([{ id: realSolMint, symbol: "SOL", name: "Solana", usdPrice: 150, isVerified: true }]), { status: 200 });
      }
      if (url.includes("dexscreener")) {
        return new Response(JSON.stringify([]), { status: 200 });
      }
      // mainnet RPC getMultipleAccounts
      return new Response(JSON.stringify({ jsonrpc: "2.0", id: 1, result: { value: [null] } }), { status: 200 });
    }) as unknown as typeof fetch;

    const [facts] = await collectFacts([fakeMint], fakeFetch, [{
      id: fakeMint, symbol: "\u202eLOS", name: "Wrapped \u202eLOS", icon: null, decimals: 6,
      holderCount: 100, isVerified: false, firstPoolMs: null, usdPrice: 1, topHoldersPct: 10,
    }]);

    // Expected: Bidi override U+202E is stripped from symbol/name (or flagged as copycat) so UI cannot render a fake "SOL"
    expect(facts!.symbol).not.toContain("\u202e");
    expect(facts!.name).not.toContain("\u202e");
  });
});
