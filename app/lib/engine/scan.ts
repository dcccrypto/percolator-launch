/**
 * Lists of a program's accounts. Some nodes answer getProgramAccounts with a part of the accounts and no error (Helius devnet, 25 Dec: 4 of 95 missing in four of ten calls), while
 * a read of one address is right. So "not in the list" never means "gone": an account that was seen before and is missing now is read by its address, and forgotten only when that read
 * says so. What has never been seen cannot be missed here: who can work an address out reads it (readMarketItems), who cannot asks again.
 */
import bs58 from "bs58";
import { readsOf } from "./poll";
import type { AccountInfo, Connection, GetProgramAccountsFilter, PublicKey } from "@solana/web3.js";

export type Row = { pubkey: PublicKey; account: AccountInfo<Buffer> };
type Conn = Pick<Connection, "getProgramAccounts" | "getMultipleAccountsInfo">;
const PER_CALL = 100;
/** program -> address -> as last seen. One memory for all lists of a program: what the list of all its accounts showed is known to the list of one market's */
const seen = new Map<string, Map<string, Row>>();
export const forgetScans = (): void => seen.clear();

/** an account this page made a moment ago: read by its address and known from now on, so the next list has it although the list a server keeps (up to 15 s) does not */
export async function rememberAccount(conn: Pick<Connection, "getMultipleAccountsInfo">, program: PublicKey, address: PublicKey): Promise<void> {
  const [account] = await conn.getMultipleAccountsInfo([address], "confirmed");
  if (!account?.owner.equals(program)) return;
  const id = program.toBase58(), known = seen.get(id) ?? new Map<string, Row>(); seen.set(id, known);
  known.set(address.toBase58(), { pubkey: address, account: account as Row["account"] });
}

export const matches = (data: Uint8Array, filters: readonly GetProgramAccountsFilter[]): boolean => filters.every((f) => {
  if ("dataSize" in f) return data.length === f.dataSize;
  const want = bs58.decode(f.memcmp.bytes); return want.every((x, i) => data[f.memcmp.offset + i] === x);
});

export async function scanAccounts(conn: Conn, program: PublicKey, filters: GetProgramAccountsFilter[]): Promise<Row[]> {
  // reads that are not the page's own (the page file's, engine/first-look.ts, and the server's that makes it): what they do not hold is not there to be asked for
  if (readsOf(conn)) return [...(await conn.getProgramAccounts(program, { commitment: "confirmed", filters }))] as Row[];
  const id = program.toBase58(), known = seen.get(id) ?? new Map<string, Row>(); seen.set(id, known);
  const before = [...known.values()].filter((r) => matches(r.account.data, filters)); // as it was when the list was asked for
  const rows = [...(await conn.getProgramAccounts(program, { commitment: "confirmed", filters }))] as Row[], listed = new Set(rows.map((r) => r.pubkey.toBase58()));
  const missing = before.filter((r) => !listed.has(r.pubkey.toBase58()));
  for (let i = 0; i < missing.length; i += PER_CALL) {
    const part = missing.slice(i, i + PER_CALL), infos = await conn.getMultipleAccountsInfo(part.map((r) => r.pubkey), "confirmed"); // a failed read fails the list: it is not known whether they are gone
    part.forEach((r, j) => {
      const a = infos[j] as AccountInfo<Buffer> | null | undefined;
      if (a && a.owner.equals(program) && matches(a.data, filters)) rows.push({ pubkey: r.pubkey, account: a }); else known.delete(r.pubkey.toBase58());
    });
  }
  for (const r of rows) known.set(r.pubkey.toBase58(), r);
  return rows;
}

/** the same connection for code that is not ours (the SDK's finders): its lists go through `scanAccounts` too, so one that comes back short loses nothing that was seen before */
export const scanning = <T extends Conn>(conn: T): T => Object.create(conn, {
  getProgramAccounts: { value: (program: PublicKey, o?: { filters?: GetProgramAccountsFilter[] }) => scanAccounts(conn, program, o?.filters ?? []) },
}) as T;
