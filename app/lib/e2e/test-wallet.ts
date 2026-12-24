/**
 * TEST-ONLY wallet adapter for browser journeys. Reached only through the guarded `require` in
 * components/providers/WalletAdapterProviderClient.tsx, which is dead code (and this file is not bundled) unless the
 * build sets NEXT_PUBLIC_E2E_TEST_WALLET=1. It holds NO key: the page's test harness (Playwright) installs
 * `window.__e2eWallet = { publicKey: string, sign(messageBase64): Promise<string /* signature base64 *\/> }` and every
 * prompt is one call to `sign`, so the harness can count, delay or refuse prompts.
 */
import { BaseSignerWalletAdapter, WalletReadyState, WalletName, WalletNotConnectedError, WalletSignTransactionError } from "@solana/wallet-adapter-base";
import { PublicKey, Transaction, VersionedTransaction, type TransactionVersion } from "@solana/web3.js";

export const E2E_WALLET_NAME = "E2E Test Wallet" as WalletName<"E2E Test Wallet">;

interface Harness { publicKey: string; sign(messageBase64: string): Promise<string> }
const harness = (): Harness => {
  const h = (globalThis as { __e2eWallet?: Harness }).__e2eWallet;
  if (!h) throw new Error("E2E test wallet: window.__e2eWallet is not installed");
  return h;
};
const b64 = (u: Uint8Array): string => btoa(String.fromCharCode(...u));
const unb64 = (s: string): Uint8Array => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));

export class E2ETestWalletAdapter extends BaseSignerWalletAdapter {
  name = E2E_WALLET_NAME;
  url = "https://localhost/e2e-test-wallet";
  icon = "data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHdpZHRoPSIxNiIgaGVpZ2h0PSIxNiI+PHJlY3Qgd2lkdGg9IjE2IiBoZWlnaHQ9IjE2IiBmaWxsPSIjMDAwIi8+PC9zdmc+";
  readonly supportedTransactionVersions: ReadonlySet<TransactionVersion> = new Set(["legacy", 0]);
  private _pk: PublicKey | null = null;
  private _connecting = false;

  get publicKey() { return this._pk; }
  get connecting() { return this._connecting; }
  get readyState() { return typeof window !== "undefined" && (window as { __e2eWallet?: Harness }).__e2eWallet ? WalletReadyState.Installed : WalletReadyState.NotDetected; }

  async connect(): Promise<void> {
    if (this._pk) return;
    this._connecting = true;
    try { this._pk = new PublicKey(harness().publicKey); this.emit("connect", this._pk); }
    finally { this._connecting = false; }
  }
  async disconnect(): Promise<void> { this._pk = null; this.emit("disconnect"); }

  async signTransaction<T extends Transaction | VersionedTransaction>(tx: T): Promise<T> {
    if (!this._pk) throw new WalletNotConnectedError();
    try {
      const message = tx instanceof Transaction ? tx.serializeMessage() : tx.message.serialize();
      const sig = unb64(await harness().sign(b64(message)));
      if (tx instanceof Transaction) tx.addSignature(this._pk, sig as unknown as Buffer);
      else tx.addSignature(this._pk, sig);
      return tx;
    } catch (e) { throw new WalletSignTransactionError(e instanceof Error ? e.message : String(e), e as Error); }
  }
  async signAllTransactions<T extends Transaction | VersionedTransaction>(txs: T[]): Promise<T[]> {
    // one wallet prompt for the batch in a real wallet; the harness sees each message but counts one batch via its own wrapper
    const out: T[] = [];
    for (const t of txs) out.push(await this.signTransaction(t));
    return out;
  }
}
export const createE2ETestWallet = (): E2ETestWalletAdapter => new E2ETestWalletAdapter();
