/**
 * A Wallet Standard wallet ("Journey Wallet") injected into every page of a Playwright context. It is NOT the app's test wallet: it shows up in
 * the normal Connect Wallet list like a browser extension. Signing happens in Node with a throwaway devnet Keypair; prompts are counted.
 * Key bytes are never logged.
 */
import { Keypair, VersionedTransaction, Transaction } from "@solana/web3.js";
import crypto from "node:crypto";
import type { BrowserContext } from "@playwright/test";

export class Signer {
  /** the next wallet window is closed by the user */
  declineNext = false;
  approvals = 0; txPrompts = 0; msgPrompts = 0; log: string[] = [];
  constructor(readonly kp: Keypair) {}
  /** one wallet window, whatever number of transactions it lists */
  approve = async (n: number): Promise<void> => { this.approvals++; this.log.push(`approval#${this.approvals} ${new Date().toISOString()} txs=${n}${this.declineNext ? " DECLINED" : ""}`); if (this.declineNext) { this.declineNext = false; throw new Error("User rejected the request."); } };
  signTx = async (b64: string): Promise<string> => {
    this.txPrompts++;
    const raw = Buffer.from(b64, "base64");
    try {
      const tx = VersionedTransaction.deserialize(raw);
      tx.sign([this.kp]);
      this.log.push(`signTx#${this.txPrompts} ${new Date().toISOString()} ixs=${tx.message.compiledInstructions.length} bytes=${raw.length} keys=${tx.message.staticAccountKeys.length}`);
      return Buffer.from(tx.serialize()).toString("base64");
    } catch {
      const tx = Transaction.from(raw);
      tx.partialSign(this.kp);
      this.log.push(`signTx#${this.txPrompts} legacy ${new Date().toISOString()} ixs=${tx.instructions.length} bytes=${raw.length} keys=${tx.compileMessage().accountKeys.length}`);
      return tx.serialize({ requireAllSignatures: false, verifySignatures: false }).toString("base64");
    }
  };
  signMsg = async (b64: string): Promise<string> => {
    this.msgPrompts++;
    const der = Buffer.concat([Buffer.from("302e020100300506032b657004220420", "hex"), Buffer.from(this.kp.secretKey.slice(0, 32))]);
    return crypto.sign(null, Buffer.from(b64, "base64"), crypto.createPrivateKey({ key: der, format: "der", type: "pkcs8" })).toString("base64");
  };
}

export async function installWallet(ctx: BrowserContext, s: Signer): Promise<void> {
  await ctx.exposeFunction("__jSignTx", s.signTx);
  await ctx.exposeFunction("__jApprove", s.approve);
  await ctx.exposeFunction("__jSignMsg", s.signMsg);
  await ctx.addInitScript("globalThis.__name = globalThis.__name || ((f) => f);");
  await ctx.addInitScript((pkArr: number[]) => {
    const publicKey = new Uint8Array(pkArr);
    const B58 = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
    const toB58 = (u: Uint8Array) => { const d: number[] = []; for (const b of u) { let c = b; for (let j = 0; j < d.length; j++) { c += d[j] << 8; d[j] = c % 58; c = (c / 58) | 0; } while (c) { d.push(c % 58); c = (c / 58) | 0; } } let s = ""; for (const b of u) { if (b === 0) s += "1"; else break; } for (let i = d.length - 1; i >= 0; i--) s += B58[d[i]]; return s; };
    const b64 = (u: Uint8Array) => { let s = ""; for (const x of u) s += String.fromCharCode(x); return btoa(s); };
    const unb64 = (s: string) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
    const icon = "data:image/svg+xml;base64," + btoa('<svg xmlns="http://www.w3.org/2000/svg" width="32" height="32"><rect width="32" height="32" rx="6" fill="#6b4cff"/></svg>');
    const chains = ["solana:devnet"];
    const account = { address: toB58(publicKey), publicKey, chains, features: ["solana:signTransaction", "solana:signMessage", "standard:connect"], label: "Journey" };
    const listeners: Record<string, Set<(e: unknown) => void>> = {};
    let connected = false;
    const emit = (accounts: unknown[]) => (listeners.change ?? new Set()).forEach((f) => f({ accounts }));
    const w = (window as unknown as { __jApprove: (n: number) => Promise<void>; __jSignTx: (s: string) => Promise<string>; __jSignMsg: (s: string) => Promise<string> });
    const wallet = {
      version: "1.0.0", name: "Journey Wallet", icon, chains,
      get accounts() { return connected ? [account] : []; },
      features: {
        "standard:connect": { version: "1.0.0", connect: async () => { connected = true; emit([account]); return { accounts: [account] }; } },
        "standard:disconnect": { version: "1.0.0", disconnect: async () => { connected = false; emit([]); } },
        "standard:events": { version: "1.0.0", on: (ev: string, f: (e: unknown) => void) => { (listeners[ev] ??= new Set()).add(f); return () => listeners[ev].delete(f); } },
        "solana:signTransaction": { version: "1.0.0", supportedTransactionVersions: ["legacy", 0], signTransaction: async (...inputs: { transaction: Uint8Array }[]) => {
          await w.__jApprove(inputs.length);
          const out = []; for (const i of inputs) out.push({ signedTransaction: unb64(await w.__jSignTx(b64(i.transaction))) }); return out; } },
        "solana:signMessage": { version: "1.0.0", signMessage: async (...inputs: { message: Uint8Array }[]) => {
          const out = []; for (const i of inputs) out.push({ signedMessage: i.message, signature: unb64(await w.__jSignMsg(b64(i.message))) }); return out; } },
      },
    };
    const reg = (api: { register: (w: unknown) => void }) => api.register(wallet);
    try { window.dispatchEvent(new CustomEvent("wallet-standard:register-wallet", { detail: reg })); } catch { /* ignore */ }
    window.addEventListener("wallet-standard:app-ready", (e) => { try { reg((e as CustomEvent).detail); } catch { /* ignore */ } });
  }, Array.from(s.kp.publicKey.toBytes()));
}
