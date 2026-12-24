// @vitest-environment node
// The test-only wallet adapter signs through window.__e2eWallet (no key in the bundle) and its bundle guard flags leaks.
import { describe, it, expect, afterEach } from "vitest";
import nacl from "tweetnacl";
import { Keypair, SystemProgram, Transaction, TransactionInstruction, TransactionMessage, VersionedTransaction } from "@solana/web3.js";
import { E2ETestWalletAdapter } from "../../lib/e2e/test-wallet";

const kp = Keypair.generate();
const install = (counter: { n: number }) => {
  (globalThis as any).window = globalThis; // adapter reads typeof window
  (globalThis as any).__e2eWallet = {
    publicKey: kp.publicKey.toBase58(),
    sign: async (m64: string) => { counter.n++; return Buffer.from(nacl.sign.detached(Buffer.from(m64, "base64"), kp.secretKey)).toString("base64"); },
  };
};
afterEach(() => { delete (globalThis as any).__e2eWallet; });

describe("E2ETestWalletAdapter", () => {
  it("signs a legacy and a versioned transaction with the harness key; each is one prompt", async () => {
    const c = { n: 0 }; install(c);
    const a = new E2ETestWalletAdapter();
    await a.connect();
    expect(a.publicKey!.equals(kp.publicKey)).toBe(true);
    const bh = "11111111111111111111111111111111";
    const ix = new TransactionInstruction({ programId: SystemProgram.programId, keys: [{ pubkey: kp.publicKey, isSigner: true, isWritable: true }], data: Buffer.from([1, 2]) });
    const legacy = new Transaction({ feePayer: kp.publicKey, recentBlockhash: bh }).add(ix);
    const sl = await a.signTransaction(legacy);
    expect(sl.verifySignatures()).toBe(true);
    const v = new VersionedTransaction(new TransactionMessage({ payerKey: kp.publicKey, recentBlockhash: bh, instructions: [ix] }).compileToV0Message());
    const sv = await a.signTransaction(v);
    expect(nacl.sign.detached.verify(sv.message.serialize(), sv.signatures[0], kp.publicKey.toBytes())).toBe(true);
    expect(c.n).toBe(2);
  });
  it("is NotDetected without the harness and refuses to connect", async () => {
    const a = new E2ETestWalletAdapter();
    expect(a.readyState).toBe("NotDetected");
    await expect(a.connect()).rejects.toThrow(/__e2eWallet/);
  });
});

describe("scripts/check-bundle-e2e-wallet.mjs", () => {
  it("flags a chunk that carries the test wallet and passes a clean one", async () => {
    const { chunksWithMarkers } = await import("../../scripts/check-bundle-e2e-wallet.mjs");
    expect(chunksWithMarkers([["a.js", "var x=1"], ["b.js", "globalThis.__e2eWallet.sign"], ["c.js", 'name="E2E Test Wallet"']])).toEqual(["b.js", "c.js"]);
  });
});
