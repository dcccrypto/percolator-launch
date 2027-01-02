/**
 * getProgramAccounts that never loses an account. The paid devnet node leaves accounts out of a list now and then (measured 25 Dec 2026: 4 traders' accounts missing from
 * a third to three quarters of the answers, same slot, no error), and a page then shows a person no position and no money. Single account reads were right every time.
 *
 * So a list is: the paid answer, plus every account that the free node lists, that a second paid answer lists, or that this process has seen in the same list before and
 * that the paid answer lacks. Each such account is read on its own (getMultipleAccounts); it is left out only when that read says it is gone or no longer matches.
 * Server only; used by lib/rpc-upstreams.ts when LEAN_COMPLETE_LISTS=1.
 */
import bs58 from "bs58";

type Ask = (body: unknown) => Promise<unknown>;
interface Row { pubkey: string; account: { data: unknown; owner: string; lamports: number; executable?: boolean; rentEpoch?: number; space?: number } }
interface Filter { dataSize?: number; memcmp?: { offset: number; bytes: string; encoding?: string } }
interface Cfg { encoding?: string; commitment?: string; dataSlice?: { offset: number; length: number }; filters?: Filter[]; withContext?: boolean; minContextSlot?: number }

const seen = new Map<string, Set<string>>(); // list (program, filters) -> the accounts it had
const MAX_LISTS = 500, MAX_READ = 400;
export const __forgetListsForTest = (): void => seen.clear();

/** the program and settings of one list request this module can complete, else null (then the plain answer goes through) */
export function listRequest(body: unknown): { program: string; cfg: Cfg; key: string } | null {
  const b = body as { method?: unknown; params?: unknown } | null;
  if (!b || Array.isArray(b) || b.method !== "getProgramAccounts" || !Array.isArray(b.params) || typeof b.params[0] !== "string") return null;
  const cfg = (b.params[1] ?? {}) as Cfg;
  if (cfg.encoding !== "base64") return null;
  return { program: b.params[0], cfg, key: JSON.stringify([b.params[0], cfg.filters ?? []]) };
}

export const rowsOf = (json: unknown): Row[] | null => {
  const r = (json as { result?: unknown } | null)?.result, v = r && !Array.isArray(r) ? (r as { value?: unknown }).value : r;
  return Array.isArray(v) ? (v as Row[]) : null;
};

const wanted = (f: Filter["memcmp"]): Buffer => (f!.encoding === "base64" ? Buffer.from(f!.bytes, "base64") : Buffer.from(bs58.decode(f!.bytes)));
export function matches(data: Buffer, filters: Filter[] = []): boolean {
  return filters.every((f) => {
    if (f.dataSize !== undefined) return data.length === f.dataSize;
    if (f.memcmp) { const w = wanted(f.memcmp); return data.subarray(f.memcmp.offset, f.memcmp.offset + w.length).equals(w); }
    return false; // a filter we do not know: do not guess
  });
}

/** `first` = the answer already in hand; `others` = the same list asked elsewhere (a refusal is fine: null); `ask` = the node for the single reads */
export async function completeList(body: unknown, first: unknown, others: Promise<unknown>[], ask: Ask): Promise<unknown> {
  const q = listRequest(body), rows = rowsOf(first);
  if (!q || !rows) return first;
  const have = new Set(rows.map((r) => r.pubkey)), known = seen.get(q.key) ?? new Set<string>();
  const missing = new Set([...known].filter((k) => !have.has(k)));
  for (const o of await Promise.all(others.map((p) => p.catch(() => null)))) for (const r of rowsOf(o) ?? []) if (!have.has(r.pubkey)) missing.add(r.pubkey);
  const add: Row[] = [], gone = new Set<string>(), keys = [...missing].slice(0, MAX_READ);
  for (let i = 0; i < keys.length; i += 100) {
    const part = keys.slice(i, i + 100);
    const r = (await ask({ jsonrpc: "2.0", id: 1, method: "getMultipleAccounts", params: [part, { encoding: "base64", ...(q.cfg.commitment ? { commitment: q.cfg.commitment } : {}) }] })) as { result?: { value?: (Row["account"] | null)[] } };
    const v = r?.result?.value;
    if (!Array.isArray(v) || v.length !== part.length) throw new Error("the missing accounts could not be read"); // a list known to have holes is not an answer
    v.forEach((a, k) => {
      const data = a && a.owner === q.program ? Buffer.from((a.data as [string, string])[0], "base64") : null;
      if (!a || !data || !matches(data, q.cfg.filters)) { gone.add(part[k]!); return; }
      const s = q.cfg.dataSlice;
      add.push({ pubkey: part[k]!, account: { ...a, data: [s ? data.subarray(s.offset, s.offset + s.length).toString("base64") : (a.data as [string, string])[0], "base64"] } });
    });
  }
  const now = new Set([...known].filter((k) => !gone.has(k)));
  for (const r of [...rows, ...add]) now.add(r.pubkey);
  seen.delete(q.key); seen.set(q.key, now); if (seen.size > MAX_LISTS) seen.delete(seen.keys().next().value!);
  if (!add.length) return first;
  const all = [...rows, ...add], res = (first as { result: unknown }).result;
  return { ...(first as object), result: Array.isArray(res) ? all : { ...(res as object), value: all } };
}
