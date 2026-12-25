// @vitest-environment node
// aw2-app-crowd-1225-15: a SOL-quoted pool is priced again once the SOL price is back.
import { describe, it, expect, afterEach } from "vitest";
import { Keypair, PublicKey, type Connection } from "@solana/web3.js";
import { PriceHub } from "@/lib/live/hub";
import { PoolSource } from "@/lib/live/sources/pool";
import { mintKey } from "@/lib/live/protocol";

const WSOL_MINT = new PublicKey("So11111111111111111111111111111111111111112");
const CPMM_PROGRAM = new PublicKey("CPMMoo8L3F4NbTegBCKVNunggL7H1ZpdTHKxQB5qKP1C");

function buildCpmmPoolBytes(tokenMint: PublicKey, vaultA: PublicKey, vaultB: PublicKey): Buffer {
  const b = Buffer.alloc(637);
  // Raydium CPMM offsets from pools-more.ts:
  // token0Vault = 72, token1Vault = 104, token0Mint = 168, token1Mint = 200, decA = 331, decB = 332
  vaultA.toBuffer().copy(b, 72);
  vaultB.toBuffer().copy(b, 104);
  tokenMint.toBuffer().copy(b, 168);
  WSOL_MINT.toBuffer().copy(b, 200);
  b[331] = 6; // token decimals
  b[332] = 9; // WSOL decimals
  return b;
}

function buildTokenVaultBytes(amount: bigint): Buffer {
  const b = Buffer.alloc(165);
  b.writeBigUInt64LE(amount, 64);
  return b;
}

describe("aw2-crowd-16: PoolSource never reprices quiet SOL-quoted pools after a brief SOL/USD feed outage", () => {
  let poolSrc: PoolSource | null = null;

  afterEach(async () => {
    await poolSrc?.stop();
    poolSrc = null;
  });

  function setup(solRef: { current: bigint | undefined }) {
    const tokenMint = Keypair.generate().publicKey;
    const poolPk = Keypair.generate().publicKey;
    const vaultA = Keypair.generate().publicKey;
    const vaultB = Keypair.generate().publicKey;
    const poolData = buildCpmmPoolBytes(tokenMint, vaultA, vaultB);
    const vaultAData = buildTokenVaultBytes(1_000_000_000_000n); // 1,000,000 tokens
    const vaultBData = buildTokenVaultBytes(10_000_000_000n); // 10 SOL -> 0.00001 SOL/token

    let slotCb: (() => void) | null = null;
    const conn = {
      onSlotChange: (cb: () => void) => {
        slotCb = cb;
        return 1;
      },
      removeSlotChangeListener: async () => {},
      onAccountChange: () => 1,
      removeAccountChangeListener: async () => {},
      getAccountInfo: async (pk: PublicKey) => {
        if (pk.equals(poolPk)) return { data: poolData, owner: CPMM_PROGRAM, lamports: 1, executable: false };
        if (pk.equals(vaultA)) return { data: vaultAData, owner: PublicKey.default, lamports: 1, executable: false };
        if (pk.equals(vaultB)) return { data: vaultBData, owner: PublicKey.default, lamports: 1, executable: false };
        return null;
      },
    } as unknown as Connection;

    const hub = new PriceHub();
    poolSrc = new PoolSource({
      hub,
      conn,
      solUsdE6: () => solRef.current,
      retryMs: 50,
      resolve: async () => ({ pool: poolPk.toBase58(), dex: "raydium-cpmm" }),
    });
    poolSrc.start();
    return { hub, poolSrc, tokenMint, tickSlot: () => slotCb?.() };
  }

  it("control: when SOL/USD is live at open(), the SOL-quoted pool publishes its live USD price immediately", async () => {
    const sol = { current: 150_000_000n as bigint | undefined };
    const { hub, poolSrc, tokenMint } = setup(sol);
    const k = mintKey(tokenMint.toBase58());
    poolSrc.ensure(k);
    await new Promise((r) => setTimeout(r, 80));

    const cur = hub.current(k);
    expect(cur).not.toBeNull();
    expect(cur!.price).toBeCloseTo(0.0015, 6);
  });

  it("repro: when SOL/USD is briefly unavailable during open() (exchange blip) and recovers 50ms later, quiet SOL-quoted pool stays unpriced indefinitely", async () => {
    const sol = { current: undefined as bigint | undefined };
    const { hub, poolSrc, tokenMint, tickSlot } = setup(sol);
    const k = mintKey(tokenMint.toBase58());
    poolSrc.ensure(k);
    await new Promise((r) => setTimeout(r, 50));
    expect(hub.current(k)).toBeNull();

    // SOL/USD exchange feed recovers! And Solana slots keep ticking normally!
    sol.current = 150_000_000n;
    for (let i = 0; i < 5; i++) {
      tickSlot();
      await new Promise((r) => setTimeout(r, 40));
    }

    // EXPECTED: once SOL/USD recovers, PoolSource retries/reprices the SOL-quoted pool so hub.current(k) becomes live!
    // ACTUAL: repriceMore returned early without scheduling a retry, so hub.current(k) stays null forever until a mainnet swap hits that pool!
    expect(hub.current(k)).not.toBeNull();
  });
});
