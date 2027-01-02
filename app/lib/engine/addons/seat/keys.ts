/**
 * The trading key of this browser: made here, kept here, one for each seat. It signs orders and can never withdraw. WebCrypto makes it and never gives the secret out; a browser
 * without Ed25519 gets a key that lives as long as the tab. It is never derived from a wallet signature: a false site could ask for the same one.
 */
import { Keypair, PublicKey } from "@solana/web3.js";
import nacl from "tweetnacl";

export interface TradeKey { readonly publicKey: PublicKey; /** false: gone with the tab */ readonly kept: boolean; sign(message: Uint8Array): Promise<Uint8Array> }
export interface KeyStore { get(seat: string): Promise<TradeKey | null>; make(): Promise<TradeKey>; put(seat: string, key: TradeKey): Promise<void>; drop(seat: string): Promise<void> }

const DB = "percolator-trading-keys", TABLE = "keys";
type Row = { pub: Uint8Array; secret: CryptoKey };
const rows = new WeakMap<TradeKey, Row>();
const fromRow = (r: Row): TradeKey => {
  const k: TradeKey = { publicKey: new PublicKey(r.pub), kept: true, sign: async (m) => new Uint8Array(await crypto.subtle.sign("Ed25519", r.secret, m as BufferSource)) };
  rows.set(k, r);
  return k;
};
const inTab = (): TradeKey => { const kp = Keypair.generate(); return { publicKey: kp.publicKey, kept: false, sign: async (m) => nacl.sign.detached(m, kp.secretKey) }; };

const ask = <T>(r: IDBRequest<T>) => new Promise<T>((ok, no) => { r.onsuccess = () => ok(r.result); r.onerror = () => no(r.error); });
async function table(mode: IDBTransactionMode): Promise<IDBObjectStore> {
  const open = indexedDB.open(DB, 1);
  open.onupgradeneeded = () => { open.result.createObjectStore(TABLE); };
  return (await ask(open)).transaction(TABLE, mode).objectStore(TABLE);
}

export function browserKeys(): KeyStore {
  const tab = new Map<string, TradeKey>();
  return {
    async get(seat) {
      const had = tab.get(seat);
      if (had) return had;
      try { const r = await ask<Row | undefined>((await table("readonly")).get(seat)); if (!r) return null; const k = fromRow(r); tab.set(seat, k); return k; } catch { return null; }
    },
    async make() {
      try {
        const k = await crypto.subtle.generateKey("Ed25519", false, ["sign", "verify"]) as CryptoKeyPair;
        return fromRow({ pub: new Uint8Array(await crypto.subtle.exportKey("raw", k.publicKey)), secret: k.privateKey });
      } catch { return inTab(); }
    },
    async put(seat, key) {
      tab.set(seat, key);
      const r = rows.get(key);
      if (r) { try { await ask((await table("readwrite")).put(r, seat)); } catch { /* private mode: it lives as long as the tab */ } }
    },
    async drop(seat) { tab.delete(seat); try { await ask((await table("readwrite")).delete(seat)); } catch { /* nothing kept */ } },
  };
}
