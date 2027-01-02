/** A fake outside world for the feed tests: Jupiter, DexScreener, a mainnet RPC (accounts) and a devnet chain that applies the registrar's transactions. */
import { Keypair, PublicKey, SystemProgram, Transaction, type Connection, type Signer } from "@solana/web3.js";
import { Buffer as NpmBuffer } from "buffer/";
import { MEMO_PROGRAM, QUOTES, SOL_MINT, type QuoteCode } from "@/lib/feeds/user-policy";
import { FEED_MAGIC, FEED_SIZE } from "@/lib/feeds/pushfeed";
import { deriveFeedKey } from "@/lib/feeds/registrar";
import type { Look, Stays } from "@/lib/feeds/rules";

export const FEED_RENT = (576 + 128) * 5_080;
import { POOL_PROGRAMS } from "@/lib/feeds/collect";

export const NOW = Date.parse("2026-12-23T12:05:00Z");
export const HOUR = 3_600_000;
const TOKEN_PROGRAM = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";
export const key = (): string => Keypair.generate().publicKey.toBase58();
export const programOf = (dex: string): string => Object.entries(POOL_PROGRAMS).find(([, p]) => p.dex === dex)![0];

export function mintData(decimals = 6, mintable = false, freezable = false): Buffer {
  const d = Buffer.alloc(82); d[44] = decimals; d[45] = 1; d.writeUInt32LE(mintable ? 1 : 0, 0); d.writeUInt32LE(freezable ? 1 : 0, 46); return d;
}
/** where a pool states the liquidity at its price, and the root of that price */
const LIQUIDITY: Record<string, [number, number]> = { wp: [49, 65], rl: [237, 253], m2: [360, 456] };
export const put128 = (d: Buffer, o: number, v: bigint): void => { d.writeBigUInt64LE(v & (2n ** 64n - 1n), o); d.writeBigUInt64LE(v >> 64n, o + 8); };
/** the settings accounts that CPMM and CLMM pools name for their fee, where their pool account names one */
const SETTINGS = { rc: { at: 8, field: 12, key: key() }, rl: { at: 9, field: 47, key: key() } } as const;
/** a 25 bp fee, where each kind states it */
function putFee(d: Buffer, dex: string): void {
  if (dex === "wp") d.writeUInt16LE(2_500, 45);
  if (dex === "r4") { d.writeBigUInt64LE(25n, 176); d.writeBigUInt64LE(10_000n, 184); }
  if (dex === "m2") d.writeBigUInt64LE(2_500_000n, 8);
  if (dex === "rc" || dex === "rl") new PublicKey(SETTINGS[dex].key).toBuffer().copy(d, SETTINGS[dex].at);
}
/** `at`: liquidity and root of the price; without it more lies at the price than any vault holds */
export function poolData(dex: string, a: string, b: string, at: [bigint, bigint] = [1n << 120n, 1n << 64n]): Buffer {
  const p = POOL_PROGRAMS[programOf(dex)]!;
  const d = Buffer.alloc(p.sizes.at(-1)!); d.set(p.kind ?? [6]);
  if (dex in LIQUIDITY) { put128(d, LIQUIDITY[dex]![0], at[0]); put128(d, LIQUIDITY[dex]![1], at[1]); }
  if (dex === "m2") { put128(d, 424, 4_295_048_016n); put128(d, 440, 79_226_673_521_066_979_257_578_248_091n); } // one range over all prices
  putFee(d, dex);
  new PublicKey(a).toBuffer().copy(d, p.mints[0]); new PublicKey(b).toBuffer().copy(d, p.mints[1]);
  return d;
}

export interface PoolSpec { dex?: string; quote?: QuoteCode; liq?: number; quoteUsd?: number; /** dollars of the token in the pool; as much as the other side unless said */ tokenUsd?: number; /** dollars for one SOL */ solUsd?: number; price?: number; ageH?: number; address?: string; flipped?: boolean; /** DexScreener's 24 h volume of the pair, dollars */ vol24h?: number; /** what the chain really holds there */ account?: { owner: string; data: Buffer } | null }
export interface TokenSpec { mint?: string; symbol?: string; verified?: boolean; price?: number | null; decimals?: number; mintable?: boolean; freezable?: boolean; pools?: PoolSpec[]; /** the mint account itself, when it is not a plain one */ account?: { owner: string; data: Buffer } }

export class World {
  tokens: Record<string, unknown>[] = [];
  prices: Record<string, { usdPrice: number }> = { [SOL_MINT]: { usdPrice: 100 } };
  pairs = new Map<string, unknown[]>();
  accounts = new Map<string, { owner: string; data: Buffer }>();
  requests: { url: string; body?: string; headers?: unknown }[] = [];
  /** hourly price bars [time, open, high, low, close, volume] by pool; "down" = the history service does not answer */
  bars = new Map<string, number[][] | "down">();

  constructor() {
    for (const [dex, s] of Object.entries(SETTINGS)) { const data = Buffer.alloc(236); data.writeUInt32LE(2_500, s.field); this.accounts.set(s.key, { owner: programOf(dex), data }); }
  }

  add(t: TokenSpec = {}): { mint: string; pools: string[] } {
    const mint = t.mint ?? key(), symbol = t.symbol ?? "TKN", price = t.price === undefined ? 0.01 : t.price;
    this.tokens.push({ id: mint, symbol, name: `${symbol} token`, icon: "https://example.org/i.png", decimals: t.decimals ?? 6, holderCount: 1234, isVerified: t.verified ?? true, firstPool: { createdAt: new Date(NOW - 1000 * HOUR).toISOString() } });
    if (price !== null) this.prices[mint] = { usdPrice: price };
    this.accounts.set(mint, t.account ?? { owner: TOKEN_PROGRAM, data: mintData(t.decimals ?? 6, t.mintable, t.freezable) });
    const pools = (t.pools ?? [{ liq: 150_000 }, { dex: "m2", quote: "USDC" as const, liq: 50_000 }]).map((p) => {
      const address = p.address ?? key(), dex = p.dex ?? "wp", quote = p.quote ?? "SOL", q = QUOTES[quote].mint;
      const quoteUsd = quote === "SOL" ? p.solUsd ?? 100 : 1; // a USDC or USDT pair is quoted in dollars
      const liq = p.liq ?? 150_000, quoteAmount = (p.quoteUsd ?? liq / 2) / quoteUsd, usd = p.price ?? price ?? 0.01, tokens = (p.tokenUsd ?? liq / 2) / usd;
      const account = p.account === undefined ? { owner: programOf(dex), data: poolData(dex, mint, q) } : p.account;
      if (account) this.accounts.set(address, account);
      const list = this.pairs.get(mint) ?? [];
      // flipped: the pair lists SOL/USDC as base and the token as quote
      list.push({ pairAddress: address, pairCreatedAt: NOW - (p.ageH ?? 1000) * HOUR, baseToken: { address: p.flipped ? q : mint }, quoteToken: { address: p.flipped ? mint : q },
        priceUsd: String(p.flipped ? quoteUsd : usd), priceNative: String(p.flipped ? quoteUsd / usd : usd / quoteUsd), liquidity: { usd: liq, base: p.flipped ? quoteAmount : tokens, quote: p.flipped ? tokens : quoteAmount }, ...(p.vol24h === undefined ? {} : { volume: { h24: p.vol24h } }) });
      this.pairs.set(mint, list);
      return address;
    });
    return { mint, pools };
  }

  /** a look at a pool that finds these owners, and in it what the token services say there is */
  look(pool: string, stays: Stays): Look {
    type Pair = { pairAddress: string; quoteToken: { address: string }; priceNative: string; liquidity: { base: number; quote: number } };
    const x = ([...this.pairs.values()].flat() as Pair[]).find((y) => y.pairAddress === pool); if (!x) return { ...stays, holds: { quoteSide: 0, tokenSide: 0 } };
    const quoted = Object.values(QUOTES).some((q) => q.mint === x.quoteToken.address), { base, quote } = x.liquidity, price = Number(x.priceNative);
    return { ...stays, holds: quoted ? { quoteSide: quote, tokenSide: base * price } : { quoteSide: base, tokenSide: quote / price } };
  }

  fetch: typeof fetch = async (input, init) => {
    const url = new URL(String(input));
    this.requests.push({ url: url.toString(), body: init?.body as string | undefined, headers: init?.headers });
    const json = (v: unknown) => new Response(JSON.stringify(v), { status: 200 });
    const row = (t: Record<string, unknown>) => ({ ...t, usdPrice: this.prices[t.id as string]?.usdPrice });
    if (url.pathname === "/tokens/v2/search") {
      const q = url.searchParams.get("query")!.toLowerCase();
      return json(this.tokens.filter((t) => url.searchParams.get("query")!.split(",").includes(t.id as string) || String(t.symbol).toLowerCase().includes(q)).map(row));
    }
    if (url.pathname === "/tokens/v2/toptrending/24h") return json(this.tokens.map(row));
    if (url.pathname === "/tokens/v2/tag") return json([...this.tokens.filter((t) => t.isVerified).map(row), { id: SOL_MINT, symbol: "SOL", isVerified: true }]);
    if (url.pathname === "/price/v3") return json(Object.fromEntries(url.searchParams.get("ids")!.split(",").flatMap((m) => (this.prices[m] ? [[m, this.prices[m]]] : []))));
    if (url.pathname.includes("/ohlcv/")) {
      const rows = this.bars.get(url.pathname.split("/pools/")[1]!.split("/")[0]!);
      if (rows === "down") return new Response("no", { status: 500 });
      return json({ data: { attributes: { ohlcv_list: rows ?? [[NOW / 1000 - 3600, 1, 1.1, 1, 1.05, 10]] } } });
    }
    if (url.host === "api.dexscreener.com") return json(this.pairs.get(url.pathname.split("/").pop()!) ?? []);
    const [keys, cfg] = (JSON.parse(init!.body as string) as { params: [string[], { dataSlice: { length: number } }] }).params;
    return json({ result: { value: keys.map((k) => { const a = this.accounts.get(k); return a ? { owner: a.owner, data: [a.data.subarray(0, cfg.dataSlice.length).toString("base64"), "base64"] } : null; }) } });
  };
}

const refused = (why: string) => Object.assign(new Error(why), { name: "ServerSignatureExecutionError" });
/** devnet: applies createAccount/InitFeed/memo like the programs would, and serves the log */
export class Chain {
  program = Keypair.generate().publicKey;
  set = Keypair.generate().publicKey;
  admin = Keypair.generate();
  slot = 1_000_000;
  accounts = new Map<string, { owner: PublicKey; data: Buffer; lamports: number }>();
  sigs: { signature: string; memo: string | null; err: unknown; blockTime: number; address: string; /** who signed it, fee payer first */ signers?: string[]; accounts?: string[] }[] = [];
  sent: { tx: Transaction; signers: Signer[] }[] = [];
  now = () => NOW;
  fail: Error | null = null;
  balance = 1_000_000_000;
  /** lamports the admin key gave away, fees not counted */
  spent = 0;
  /** what the caller's wallet does before it asks for a feed: send the rent to the feed's address */
  fund(mint: string, lamports = FEED_RENT): void {
    const k = deriveFeedKey(this.admin, this.set, mint).publicKey.toBase58(), had = this.accounts.get(k);
    if (!had) this.accounts.set(k, { owner: SystemProgram.programId, data: Buffer.alloc(0), lamports });
  }

  /** as in the bundled server: account data is the npm Buffer, whose equals() throws on a Node one */
  private read = (k: PublicKey) => { const a = this.accounts.get(k.toBase58()); return a ? { ...a, data: NpmBuffer.from(a.data) } : null; };

  conn = {
    getGenesisHash: async () => "EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG",
    getAccountInfo: async (k: PublicKey) => this.read(k),
    getMultipleAccountsInfo: async (ks: PublicKey[]) => ks.map(this.read),
    getProgramAccounts: async (p: PublicKey, o: { filters: [{ dataSize: number }, { memcmp: { offset: number; bytes: string } }] }) => {
      const [{ dataSize }, { memcmp: m }] = o.filters, want = new PublicKey(m.bytes).toBuffer();
      return [...this.accounts].filter(([, a]) => a.owner.equals(p) && a.data.length === dataSize && a.data.subarray(m.offset, m.offset + 32).equals(want)).map(([k]) => ({ pubkey: new PublicKey(k), account: this.read(new PublicKey(k))! }));
    },
    getMinimumBalanceForRentExemption: async (n: number) => (n + 128) * 5_080,
    getBalance: async () => this.balance,
    getSlot: async () => this.slot,
    getTransaction: async (signature: string) => {
      const s = this.sigs.find((x) => x.signature === signature);
      return s ? { meta: { err: s.err }, transaction: { message: { header: { numRequiredSignatures: s.signers?.length ?? 0 }, staticAccountKeys: [...(s.signers ?? []), ...(s.accounts ?? [])].map((k) => new PublicKey(k)) } } } : null;
    },
    getSignaturesForAddress: async (address: PublicKey, o: { limit: number; before?: string; until?: string }) => {
      let list = this.sigs.filter((s) => s.address === address.toBase58()).reverse();
      if (o.before) list = list.slice(list.findIndex((s) => s.signature === o.before) + 1);
      const stop = o.until ? list.findIndex((s) => s.signature === o.until) : -1;
      return (stop >= 0 ? list.slice(0, stop) : list).slice(0, o.limit);
    },
  } as unknown as Connection;

  /** a memo in the log; unless said otherwise, signed by a stranger */
  log(address: string, memo: string, err: unknown = null, at = this.now(), signers: string[] = [key()], accounts: string[] = []): string {
    const signature = `sig${this.sigs.length}`;
    this.sigs.push({ signature, memo: `[${memo.length}] ${memo}`, err, blockTime: Math.floor(at / 1000), address, signers, accounts });
    return signature;
  }

  send = async (_c: Connection, tx: Transaction, signers: Signer[]): Promise<string> => {
    await new Promise((r) => setTimeout(r, 1)); // lets concurrent requests interleave
    if (this.fail) throw this.fail;
    // the System program allocates an address once: checked before anything is applied, a transaction is all or nothing. Lamports alone do not stop it
    const allocated = tx.instructions.filter((ix) => ix.programId.equals(SystemProgram.programId) && ix.data.readUInt32LE(0) === 9);
    for (const ix of allocated) {
      const base = new PublicKey(ix.data.subarray(4, 36)), n = ix.data.readUInt32LE(36);
      const at = await PublicKey.createWithSeed(base, ix.data.toString("utf8", 44, 44 + n), SystemProgram.programId);
      if (!at.equals(ix.keys[0]!.pubkey) || !base.equals(ix.keys[1]!.pubkey) || !signers.some((s) => s.publicKey.equals(base))) throw refused("wrong address or signer");
      if (this.accounts.get(at.toBase58())?.data.length) throw refused("already in use");
    }
    for (const ix of tx.instructions) if (ix.programId.equals(SystemProgram.programId) && ix.data.readUInt32LE(0) === 1) { // Assign: the feed's account
      const a = this.accounts.get(ix.keys[0]!.pubkey.toBase58());
      if (!a || a.data.length || a.lamports < FEED_RENT) throw refused("no rent, or already in use");
    }
    for (const ix of tx.instructions) if (ix.programId.equals(SystemProgram.programId) && [0, 2].includes(ix.data.readUInt32LE(0)) && ix.keys[0]!.pubkey.equals(this.admin.publicKey) && !ix.keys[1]!.pubkey.equals(this.admin.publicKey)) this.spent += Number(ix.data.readBigUInt64LE(4));
    for (const ix of allocated) { const at = ix.keys[0]!.pubkey.toBase58(); this.accounts.set(at, { owner: SystemProgram.programId, data: Buffer.alloc(1), lamports: this.accounts.get(at)?.lamports ?? 0 }); }
    this.sent.push({ tx, signers });
    let memo = "", logAddress = "";
    for (const ix of tx.instructions) {
      if (ix.programId.toBase58() === MEMO_PROGRAM) memo = ix.data.toString("utf8");
      else if (ix.programId.equals(this.program)) {
        const feed = this.accounts.get(ix.keys[0]!.pubkey.toBase58())!;
        ix.data.copy(feed.data, 72, 8, 40); feed.data.writeInt8(ix.data.readInt8(1), 38); feed.data.write("PFDA", 32); feed.data.write(FEED_MAGIC, 0); ix.data.copy(feed.data, 528, 40, 48); this.set.toBuffer().copy(feed.data, 40);
        logAddress = ix.keys[4]!.pubkey.toBase58();
      } else if (ix.programId.equals(SystemProgram.programId)) {
        const tag = ix.data.readUInt32LE(0);
        if (tag === 1) this.accounts.set(ix.keys[0]!.pubkey.toBase58(), { owner: this.program, data: Buffer.alloc(FEED_SIZE), lamports: FEED_RENT });
        if (tag === 2 && ix.keys[2]) logAddress = ix.keys[2].pubkey.toBase58();
      }
    }
    return this.log(logAddress, memo, null, this.now(), signers.map((s) => s.publicKey.toBase58()));
  };
}
