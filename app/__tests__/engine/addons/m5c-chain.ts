/**
 * In-memory chain stand-in for the Position NFT tests: byte layouts of the programs' accounts (Core portfolio 904 B and market 424 B at the
 * SDK's offsets, custody record 144 B / cfg 80 B, SPL mint 82 B / token 165 B) behind the RPC calls the reads use.
 */
import { Keypair, PublicKey } from "@solana/web3.js";
import { TOKEN_PROGRAM_ID, getAssociatedTokenAddressSync } from "@solana/spl-token";
import { companions, LegOff, MktOff, PflOff, MAGIC, PORTFOLIO_SIZE, PORTFOLIO_HEADER_SIZE, MARKET_SIZE } from "@percolator/lean";

export const k = () => Keypair.generate().publicKey;
export const u64 = (b: Buffer, o: number, v: bigint) => b.writeBigUInt64LE(v, o);

export class Chain {
  accts = new Map<string, { owner: PublicKey; data: Buffer }>();
  slot = 1000n; height = 5000;
  put(key: PublicKey, owner: PublicKey, data: Buffer) { this.accts.set(key.toBase58(), { owner, data }); }
  patch(key: PublicKey, f: (b: Buffer) => void) { f(this.accts.get(key.toBase58())!.data); }
  private info(x: PublicKey) { const a = this.accts.get(x.toBase58()); return a ? { owner: a.owner, data: Buffer.from(a.data), lamports: 1_000_000, executable: false } : null; }
  async getAccountInfo(x: PublicKey) { return this.info(x); }
  async getMultipleAccountsInfo(ks: PublicKey[]) { return ks.map((x) => this.info(x)); }
  async getMultipleAccountsInfoAndContext(ks: PublicKey[]) { return { context: { slot: Number(this.slot) }, value: ks.map((x) => this.info(x)) }; }
  async getSlot() { return Number(this.slot); }
  async getBlockHeight() { return this.height; }
  async getLatestBlockhash() { return { blockhash: "11111111111111111111111111111111", lastValidBlockHeight: this.height + 150 }; }
  async getMinimumBalanceForRentExemption(n: number) { return 1000 + n; }
  async getTokenAccountBalance(x: PublicKey) { const a = this.accts.get(x.toBase58()); if (!a) throw new Error("no account"); return { value: { amount: a.data.readBigUInt64LE(64).toString() } }; }
  /** the app's /api/rpc proxy does not serve this method (its allowlist, app/api/rpc/route.ts): nothing in the panels may need it */
  async getTokenLargestAccounts(): Promise<never> { throw new Error("Method not allowed: getTokenLargestAccounts"); }
  async getParsedAccountInfo(x: PublicKey) { const a = this.accts.get(x.toBase58()); return { value: a ? { data: { parsed: { info: { owner: new PublicKey(a.data.subarray(32, 64)).toBase58() } } } } : null }; }
  async getParsedTokenAccountsByOwner(owner: PublicKey) {
    const value: unknown[] = [];
    for (const [a, v] of this.accts) if (v.owner.equals(TOKEN_PROGRAM_ID) && v.data.length === 165 && new PublicKey(v.data.subarray(32, 64)).equals(owner))
      value.push({ pubkey: new PublicKey(a), account: { data: { parsed: { info: { mint: new PublicKey(v.data.subarray(0, 32)).toBase58(), state: v.data[108] === 2 ? "frozen" : "initialized", tokenAmount: { amount: v.data.readBigUInt64LE(64).toString(), decimals: 0 } } } } } });
    return { value };
  }
  async getTokenAccountsByOwner(owner: PublicKey, f: { mint?: PublicKey; programId?: PublicKey }) {
    return { value: [...this.accts].filter(([, v]) => v.owner.equals(TOKEN_PROGRAM_ID) && v.data.length === 165 && v.data.subarray(32, 64).equals(owner.toBuffer()) && (!f.mint || v.data.subarray(0, 32).equals(f.mint.toBuffer())))
      .map(([a, v]) => ({ pubkey: new PublicKey(a), account: { owner: v.owner, data: Buffer.from(v.data) } })) };
  }
  async getProgramAccounts(program: PublicKey, cfg: { filters?: { dataSize?: number; memcmp?: { offset: number; bytes: string } }[] }) {
    return [...this.accts].filter(([, v]) => v.owner.equals(program)).filter(([, v]) => (cfg.filters ?? []).every((f) => f.dataSize !== undefined ? v.data.length === f.dataSize
      : new PublicKey(v.data.subarray(f.memcmp!.offset, f.memcmp!.offset + 32)).toBase58() === f.memcmp!.bytes)).map(([a, v]) => ({ pubkey: new PublicKey(a), account: { owner: v.owner, data: v.data } }));
  }
}

export const tokenAcct = (mint: PublicKey, owner: PublicKey, amount: bigint, o: { frozen?: boolean } = {}) => {
  const b = Buffer.alloc(165); mint.toBuffer().copy(b, 0); owner.toBuffer().copy(b, 32); u64(b, 64, amount); b[108] = o.frozen ? 2 : 1; return b;
};
export const mintAcct = (supply: bigint) => { const b = Buffer.alloc(82); u64(b, 36, supply); b[44] = 6; b[45] = 1; return b; };
export const ata = (mint: PublicKey, owner: PublicKey) => getAssociatedTokenAddressSync(mint, owner);

// ------------------------------------------------------------------------------------------------ Position NFT
export interface Nft { chain: Chain; program: PublicKey; core: PublicKey; dex: PublicKey; quote: PublicKey; market: PublicKey; rec: PublicKey; portfolio: PublicKey; nft: PublicKey; pda: PublicKey; holder: Keypair; holderTok: PublicKey }
/** `legs`: one open long. `closedGain`: a flat place that still holds unpaid profit (0n = a flat place with nothing in it) */
export function nftWorld(o: { legs?: boolean; capital?: bigint; holder?: Keypair; closedGain?: bigint } = {}): Nft {
  const chain = new Chain(), program = k(), core = k(), dex = k(), quote = k(), market = k(), rec = k(), portfolio = k(), nft = k(), holder = o.holder ?? Keypair.generate(), holderTok = k();
  const [pda, bump] = companions.positionCustody.deriveCustodyPda(program, rec);
  const cfg = Buffer.alloc(80); cfg.writeUInt32LE(0x46434350, 0); cfg[4] = 255; core.toBuffer().copy(cfg, 8); dex.toBuffer().copy(cfg, 40); chain.put(companions.positionCustody.deriveCfgPda(program)[0], program, cfg);
  const r = Buffer.alloc(144); r.writeUInt32LE(0x53554350, 0); r[4] = bump; core.toBuffer().copy(r, 8); dex.toBuffer().copy(r, 40); portfolio.toBuffer().copy(r, 72); nft.toBuffer().copy(r, 104); chain.put(rec, program, r);
  const p = Buffer.alloc(PORTFOLIO_SIZE); p.writeUInt32LE(MAGIC.PORTFOLIO, 0); dex.toBuffer().copy(p, PflOff.dex); pda.toBuffer().copy(p, PflOff.owner);
  u64(p, PflOff.capital, o.capital ?? 400_000_000n); u64(p, PflOff.totalLockedMm, o.legs ? 50_000_000n : 0n);
  if (o.legs || o.closedGain !== undefined) {
    const l = PORTFOLIO_HEADER_SIZE; p[l + LegOff.active] = 1; p[l + LegOff.side] = o.legs ? 1 : 0; u64(p, l + LegOff.marketId, 1n); market.toBuffer().copy(p, l + LegOff.market);
    if (o.legs) { u64(p, l + LegOff.rawBasis, 20_000_000n); u64(p, l + LegOff.entryK, 100_000_000n); u64(p, l + LegOff.lockedMm, 50_000_000n); }
    else u64(p, l + LegOff.posPnl, o.closedGain!);
    const m = Buffer.alloc(MARKET_SIZE); m.writeUInt32LE(MAGIC.MARKET, 0); u64(m, MktOff.marketId, 1n); chain.put(market, core, m);
  }
  chain.put(portfolio, core, p);
  const mint = Buffer.alloc(82); u64(mint, 36, 1n); mint.writeUInt32LE(1, 46); pda.toBuffer().copy(mint, 50); chain.put(nft, TOKEN_PROGRAM_ID, mint);
  chain.put(holderTok, TOKEN_PROGRAM_ID, tokenAcct(nft, holder.publicKey, 1n, { frozen: true }));
  return { chain, program, core, dex, quote, market, rec, portfolio, nft, pda, holder, holderTok };
}
