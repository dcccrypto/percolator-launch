/**
 * Lists of accounts, read cheaply. web3.js checks and turns every field of every row with a general checker (superstruct): on the market list's own 560 accounts that is about ten
 * times the work of reading them, a second and more of a phone's first look and again at every round of reads (ux2-speed, 27 Dec, CPU profile).
 * Here the library still builds the call, sends it and judges the answer and its errors, but sees an empty list; the rows are read by `row` below, which insists on the same fields and
 * types. If a single row is not what a base64 read gives, the whole untouched answer goes the library's way, and what it says (value or error) is what the caller gets.
 */
import { Connection, PublicKey, type AccountInfo } from "@solana/web3.js";

type Raw = Record<string, unknown>;
type Answer = { result?: unknown };
type Inner = { _rpcRequest(method: string, args: unknown[]): Promise<Answer> };
/** a program's accounts all have the same owner: one key for all of them (a PublicKey is never changed) */
const owners = new Map<string, PublicKey>();
const ownerOf = (s: string): PublicKey => { let k = owners.get(s); if (!k) { if (owners.size > 500) owners.clear(); owners.set(s, (k = new PublicKey(s))); } return k; };
const odd = (): never => { throw new Error("not a plain row"); };

function account(v: unknown): AccountInfo<Buffer> {
  const a = v as Raw | null, d = a?.data as unknown[] | undefined;
  if (!a || typeof a !== "object" || typeof a.owner !== "string" || typeof a.executable !== "boolean" || typeof a.lamports !== "number" || typeof a.rentEpoch !== "number"
    || !Array.isArray(d) || d.length !== 2 || typeof d[0] !== "string" || d[1] !== "base64") return odd();
  return { ...a, owner: ownerOf(a.owner), data: Buffer.from(d[0], "base64") } as unknown as AccountInfo<Buffer>;
}
const row = (v: unknown) => { const r = v as Raw | null; return r && typeof r.pubkey === "string" ? { ...r, pubkey: new PublicKey(r.pubkey), account: account(r.account) } : odd(); };
const all = <T>(list: unknown, one: (v: unknown) => T): T[] | null => { if (!Array.isArray(list)) return null; try { return list.map(one); } catch { return null; } };

/** the library's own method, run on a view of `conn` that takes the rows out of the answer first. It asks through `conn` itself: whoever puts his own `_rpcRequest` on a view of a connection (lib/v21/sdk/txv1.ts, for sends) does not see these two reads */
async function read<T>(conn: Connection, call: (view: Connection) => Promise<T>, take: (a: Answer) => { rest: Answer; put: (lib: T) => T } | null): Promise<T> {
  let put: ((lib: T) => T) | undefined;
  const view = Object.create(conn, { _rpcRequest: { value: async (method: string, args: unknown[]) => {
    const a = await (conn as unknown as Inner)._rpcRequest(method, args), t = a && typeof a === "object" && "result" in a ? take(a) : null;
    put = t?.put; return t ? t.rest : a;
  } } }) as Connection;
  const lib = await call(view); return put ? put(lib) : lib;
}

/** `conn` itself, with its two list reads made cheap; everything else, sends above all, is untouched */
export function plainReads(conn: Connection): Connection {
  const own = Connection.prototype;
  conn.getProgramAccounts = ((...args: Parameters<Connection["getProgramAccounts"]>) => read<unknown>(conn, (v) => own.getProgramAccounts.apply(v, args), (a) => {
    const rows = all(a.result, row); return rows && { rest: { ...a, result: [] }, put: () => rows };
  })) as Connection["getProgramAccounts"];
  conn.getMultipleAccountsInfoAndContext = (...args) => read(conn, (v) => own.getMultipleAccountsInfoAndContext.apply(v, args), (a) => {
    const r = a.result as Raw | null, value = all(r?.value, (v) => (v === null ? null : account(v))); return value && { rest: { ...a, result: { ...r, value: [] } }, put: (lib) => ({ ...lib, value }) };
  });
  return conn;
}
