// A read-only Connection stand-in backed by a fixture captured from the GREEN local e2e (scripts/capture-fixtures.mjs).
// Implements exactly the RPC surface the SDK reads use, including getProgramAccounts dataSize/memcmp filters.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { PublicKey, type Connection } from "@solana/web3.js";
import bs58 from "bs58";
import { withClock } from "./clock";

export interface Fixture {
  label: string; slot: number; programs: Record<string, string>; dex: string; usdcMint: string;
  markets: Record<string, { market: string; marketId: string; adapterCfg: string; insPool?: string; bufPool?: string; rewardCfg?: string }>;
  ammCtx: string; ammLpPortfolio: string; vault?: { state: string; portfolio: string; receipt: string; authority: string };
  feeds: Record<string, string>; dexVaultToken: { address: string; amount: string };
  accounts: { address: string; owner: string; program: string; lamports: number; b64: string }[];
}
export const loadFixture = (name: string): Fixture =>
  JSON.parse(readFileSync(join(__dirname, "..", "fixtures", `${name}.json`), "utf8"));

export class FixtureConnection {
  private byAddr = new Map<string, Fixture["accounts"][number]>();
  constructor(readonly fx: Fixture) { for (const a of fx.accounts) this.byAddr.set(a.address, a); }
  private info(a?: Fixture["accounts"][number]) {
    return a ? { data: Buffer.from(a.b64, "base64"), lamports: a.lamports, owner: new PublicKey(a.owner), executable: false, rentEpoch: 0 } : null;
  }
  async getAccountInfo(k: PublicKey) { return this.info(this.byAddr.get(k.toBase58())); }
  async getMultipleAccountsInfo(ks: PublicKey[]) { return ks.map(withClock((k) => this.info(this.byAddr.get(k.toBase58())), this.fx.slot)); }
  async getSlot() { return this.fx.slot; }
  /** the cluster check of createEngineAdapter (lib/engine/cluster.ts): the fixtures are served as devnet, the default cluster of the test environment */
  async getGenesisHash() { return "EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG"; }
  async getMinimumBalanceForRentExemption(space: number) { return (128 + space) * 6960; }
  async getTokenAccountBalance(k: PublicKey) {
    if (k.toBase58() !== this.fx.dexVaultToken.address) throw new Error(`fixture has no token balance for ${k.toBase58()}`);
    return { context: { slot: this.fx.slot }, value: { amount: this.fx.dexVaultToken.amount, decimals: 6, uiAmount: null, uiAmountString: "" } };
  }
  async getProgramAccounts(program: PublicKey, cfg?: { filters?: any[] }) {
    return [...this.byAddr.values()].filter((a) => a.owner === program.toBase58()).flatMap((a) => {
      const data = Buffer.from(a.b64, "base64");
      for (const f of cfg?.filters ?? []) {
        if (f.dataSize !== undefined && data.length !== f.dataSize) return [];
        if (f.memcmp) {
          const want = f.memcmp.encoding === "base64" ? Buffer.from(f.memcmp.bytes, "base64") : Buffer.from(bs58.decode(f.memcmp.bytes));
          if (!data.subarray(f.memcmp.offset, f.memcmp.offset + want.length).equals(want)) return [];
        }
      }
      return [{ pubkey: new PublicKey(a.address), account: this.info(a)! }];
    });
  }
  asConnection(): Connection { return this as unknown as Connection; }
}
