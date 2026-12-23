/**
 * In-memory chain stand-in for the Earn / Position NFT tests: exact byte layouts of the programs' accounts (EarnTranche v6 cfg 768 B, ticket 128 B, pins 72 B,
 * PV vault 304 B / receipt 152 B, Core portfolio 976 B, market 464 B, custody record 144 B / cfg 80 B, SPL mint 82 B / token 165 B) behind the RPC calls the SDK reads use.
 */
import { Keypair, PublicKey } from "@solana/web3.js";
import { TOKEN_PROGRAM_ID, getAssociatedTokenAddressSync } from "@solana/spl-token";
import { companions } from "@percolator/lean";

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

// ------------------------------------------------------------------------------------------------ Earn
export interface Earn { chain: Chain; program: PublicKey; core: PublicKey; pv: PublicKey; dex: PublicKey; quote: PublicKey; cfg: PublicKey; vault: PublicKey; receipt: PublicKey; pfl: PublicKey; sMint: PublicKey; jMint: PublicKey }
export interface EarnOpts { pv?: PublicKey; legs?: number; receipt?: boolean; batchActive?: bigint; batchUnlock?: bigint; batchEligible?: bigint; pendS?: bigint; pendJ?: bigint; grpSeqS?: bigint; grpS?: { sh: bigint; pv: bigint; val: bigint }; extActive?: bigint; every?: bigint; window?: bigint; slot?: bigint; /** the liquidity vault's withdraw delay (default 6) */ delay?: bigint; capital?: bigint; tktPv?: bigint }
export function earnWorld(o: EarnOpts = {}): Earn {
  const w: Earn = { chain: new Chain(), program: k(), core: k(), pv: k(), dex: k(), quote: k(), cfg: k(), vault: k(), receipt: k(), pfl: k(), sMint: k(), jMint: k() };
  const { chain: c } = w; if (o.slot !== undefined) c.slot = o.slot;
  const b = Buffer.alloc(768); b.writeUInt32LE(0x4e525445, 0); b[4] = 6;
  w.core.toBuffer().copy(b, 8); w.dex.toBuffer().copy(b, 40); w.quote.toBuffer().copy(b, 72); (o.pv ?? w.pv).toBuffer().copy(b, 104); w.vault.toBuffer().copy(b, 136); w.receipt.toBuffer().copy(b, 168);
  w.pfl.toBuffer().copy(b, 200); w.sMint.toBuffer().copy(b, 232); w.jMint.toBuffer().copy(b, 264);
  u64(b, 296, 3000n); u64(b, 304, 1000n); u64(b, 312, 6n); u64(b, 320, 600_000n); u64(b, 328, 1_400_000n); u64(b, 336, 1000n); u64(b, 344, 1000n); u64(b, 352, 600_000n); u64(b, 360, 2_000_000n);
  u64(b, 384, o.batchActive ?? 0n); u64(b, 400, o.batchUnlock ?? 0n); u64(b, 408, o.batchEligible ?? 0n); u64(b, 416, 6n); u64(b, 480, o.every ?? 16n); u64(b, 488, o.window ?? 8n);
  u64(b, 496, o.pendS ?? 0n); u64(b, 504, o.pendJ ?? 0n); u64(b, 528, o.grpSeqS ?? 0n);
  if (o.grpS) { u64(b, 544, o.grpS.sh); u64(b, 552, o.grpS.pv); u64(b, 560, o.grpS.val); }
  u64(b, 624, o.extActive ?? 0n); u64(b, 432, o.tktPv ?? 0n); u64(b, 424, 9n);
  c.put(w.cfg, w.program, b);
  const pins = Buffer.alloc(72); pins.writeUInt32LE(0x4e505445, 0); w.core.toBuffer().copy(pins, 8); w.pv.toBuffer().copy(pins, 40);
  c.put(companions.earnTranche.derivePins(w.program)[0], w.program, pins);
  const v = Buffer.alloc(304); v.writeUInt32LE(0x544c5650, 0); v[5] = 1; u64(v, 152, 2000n); u64(v, 160, 1_000_000n); u64(v, 264, o.delay ?? 6n); c.put(w.vault, w.pv, v);
  if (o.receipt !== false) { const r = Buffer.alloc(152); r.writeUInt32LE(0x524c5650, 0); u64(r, 72, 2000n); c.put(w.receipt, w.pv, r); }
  const p = Buffer.alloc(976); u64(p, 88, o.capital ?? 2_000_000n); for (let i = 0; i < (o.legs ?? 0); i++) p[144 + 104 * i] = 1; c.put(w.pfl, w.core, p);
  c.put(w.sMint, TOKEN_PROGRAM_ID, mintAcct(599_000n)); c.put(w.jMint, TOKEN_PROGRAM_ID, mintAcct(1_399_000n));
  return w;
}
export const ticketAcct = (o: { cls: number; cfg: PublicKey; owner: PublicKey; shares: bigint; no: bigint; state?: number }) => {
  const b = Buffer.alloc(128); b.writeUInt32LE(0x544b5445, 0); b[4] = o.cls; b[5] = o.state ?? 0; o.cfg.toBuffer().copy(b, 8); o.owner.toBuffer().copy(b, 40); u64(b, 72, o.shares); u64(b, 112, o.no); return b;
};

// ------------------------------------------------------------------------------------------------ Position NFT
export interface Nft { chain: Chain; program: PublicKey; core: PublicKey; dex: PublicKey; quote: PublicKey; market: PublicKey; rec: PublicKey; portfolio: PublicKey; nft: PublicKey; pda: PublicKey; holder: Keypair; holderTok: PublicKey }
export function nftWorld(o: { legs?: boolean; capital?: bigint; holder?: Keypair } = {}): Nft {
  const chain = new Chain(), program = k(), core = k(), dex = k(), quote = k(), market = k(), rec = k(), portfolio = k(), nft = k(), holder = o.holder ?? Keypair.generate(), holderTok = k();
  const [pda, bump] = companions.positionCustody.deriveCustodyPda(program, rec);
  const cfg = Buffer.alloc(80); cfg.writeUInt32LE(0x46434350, 0); cfg[4] = 255; core.toBuffer().copy(cfg, 8); dex.toBuffer().copy(cfg, 40); chain.put(companions.positionCustody.deriveCfgPda(program)[0], program, cfg);
  const r = Buffer.alloc(144); r.writeUInt32LE(0x53554350, 0); r[4] = bump; core.toBuffer().copy(r, 8); dex.toBuffer().copy(r, 40); portfolio.toBuffer().copy(r, 72); nft.toBuffer().copy(r, 104); chain.put(rec, program, r);
  const p = Buffer.alloc(976); p.writeUInt32LE(0x4f4c4650, 0); dex.toBuffer().copy(p, 24); pda.toBuffer().copy(p, 56); u64(p, 88, o.capital ?? 400_000_000n); u64(p, 16, o.legs ? 50_000_000n : 0n);
  if (o.legs) {
    const l = 144; p[l] = 1; p[l + 1] = 1; market.toBuffer().copy(p, l + 16); u64(p, l + 48, 20_000_000n); u64(p, l + 56, 100_000_000n); u64(p, l + 96, 50_000_000n);
    const m = Buffer.alloc(464); k().toBuffer().copy(m, 48); u64(m, 80, 100_000_000n); u64(m, 256, 100_000_000n); u64(m, 264, 100_000_000n); chain.put(market, core, m);
  }
  chain.put(portfolio, core, p);
  const mint = Buffer.alloc(82); u64(mint, 36, 1n); mint.writeUInt32LE(1, 46); pda.toBuffer().copy(mint, 50); chain.put(nft, TOKEN_PROGRAM_ID, mint);
  chain.put(holderTok, TOKEN_PROGRAM_ID, tokenAcct(nft, holder.publicKey, 1n, { frozen: true }));
  return { chain, program, core, dex, quote, market, rec, portfolio, nft, pda, holder, holderTok };
}
