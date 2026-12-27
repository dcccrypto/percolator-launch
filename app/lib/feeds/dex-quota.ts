/**
 * DexScreener allows one address 300 requests a minute, and the server is one address. Every request the server sends it goes through `dexFetch`, which counts them.
 * Three parts, so that nobody can use it up for everybody: searches and lists ("other"); quotes, which cost whoever asks nothing ("asked"); and what is left is for launches whose rent is
 * paid. And one caller gets only a part of the first two: a dozen searches a minute (tokens.ts MAX_RESULTS each) or twenty quotes are in it, and whoever sends requests by a script stops only themselves.
 */
export type DexShare = "launch" | "asked" | "other";
export const DEX_PER_MINUTE = 270, DEX_PARTS: Record<Exclude<DexShare, "launch">, { all: number; caller: number }> = { other: { all: 150, caller: 75 }, asked: { all: 90, caller: 20 } };
const MINUTE = 60_000;
/** nothing was sent: the share of this minute is used up */
export class DexBusyError extends Error { override name = "DexBusyError"; constructor() { super("busy: this minute's requests are used up"); } }

// on globalThis: each route may be bundled with its own copy of this module, in one process
const g = globalThis as typeof globalThis & { __dexSent?: { at: number; share: DexShare; who?: string }[] };
export const resetDexQuota = (): void => { g.__dexSent = []; };

/** `who` = the caller's address (get-client-ip.ts); "unknown" is not one caller and has no part of its own */
export function dexFetch(url: string, init?: RequestInit, f: typeof fetch = fetch, share: DexShare = "other", who?: string): Promise<Response> {
  const now = Date.now(), sent = (g.__dexSent ??= []);
  while (sent.length && now - sent[0]!.at >= MINUTE) sent.shift();
  const part = share === "launch" ? null : DEX_PARTS[share], same = part ? sent.filter((x) => x.share === share) : [];
  if (sent.length >= DEX_PER_MINUTE || (part && (same.length >= part.all || (who && who !== "unknown" && same.filter((x) => x.who === who).length >= part.caller)))) return Promise.reject(new DexBusyError());
  sent.push({ at: now, share, ...(who ? { who } : {}) });
  return f(url, init);
}
