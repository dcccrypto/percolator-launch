/**
 * DexScreener allows one address 300 requests a minute, and the server is one address. Every request the server sends it goes through `dexFetch`, which counts them.
 * About a third is kept for launches (a quote or a start of a feed for one mint): searches and lists cannot use it up.
 */
export const DEX_PER_MINUTE = 270, DEX_FOR_LAUNCHES = 90;
const MINUTE = 60_000;
/** nothing was sent: the share of this minute is used up */
export class DexBusyError extends Error { override name = "DexBusyError"; constructor() { super("busy: this minute's requests are used up"); } }
export type DexShare = "launch" | "other";

// on globalThis: each route may be bundled with its own copy of this module, in one process
const g = globalThis as typeof globalThis & { __dexSent?: { at: number; share: DexShare }[] };
export const resetDexQuota = (): void => { g.__dexSent = []; };

export function dexFetch(url: string, init?: RequestInit, f: typeof fetch = fetch, share: DexShare = "other"): Promise<Response> {
  const now = Date.now(), sent = (g.__dexSent ??= []);
  while (sent.length && now - sent[0]!.at >= MINUTE) sent.shift();
  if (sent.length >= DEX_PER_MINUTE || (share === "other" && sent.filter((x) => x.share === "other").length >= DEX_PER_MINUTE - DEX_FOR_LAUNCHES)) return Promise.reject(new DexBusyError());
  sent.push({ at: now, share });
  return f(url, init);
}
