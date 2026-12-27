/**
 * What the server may ask of the two token services in a minute, and who gets how much of it. DexScreener allows one address 300 requests a minute, Jupiter about 60, and the server is one address.
 *
 * Each service's minute is cut into parts: DexScreener's into searches and lists ("other"), quotes, which cost whoever asks nothing ("asked"), and launches whose rent is paid ("launch"), which
 * get what the other two leave, 60 at least; Jupiter's words that people search for are one part here, and the rest of it goes out in batches with a pace of its own (collect.ts), which cannot be used up.
 *
 * In every part the first `few` requests of a caller stand before everything else: all that callers send beyond their `few` shares `many`, and one caller gets `caller` at most. So whoever sends
 * requests by a script leaves (all - many) for everybody else, and takes it away only with (all - many) / few addresses at once. Over IPv6 one connection is given up to 65,536 blocks of the kind
 * that names a caller, so the first few are counted for the /48 that they are all in.
 *
 * On top of DexScreener's parts a few requests are kept for looks at tokens whose price feed runs ("running"), used only when the part a look belongs to is used up by others. An answer is kept for
 * a minute, so they last while fewer than that many tokens with a running feed are asked for anew in one.
 */
export type DexShare = "launch" | "asked" | "other" | "running";
interface Part { all: number; caller: number; few: number; many: number }
export const DEX_PER_MINUTE = 270;
export const DEX_PARTS: Record<DexShare, Part> = { other: { all: 120, caller: 72, few: 12, many: 72 }, asked: { all: 90, caller: 20, few: 2, many: 40 }, launch: { all: DEX_PER_MINUTE, caller: 20, few: 2, many: 40 }, running: { all: 20, caller: 8, few: 3, many: 10 } };
/** searches by word at Jupiter. An address that is pasted, a quote and a launch do not need one */
export const WORDS_PART: Part = { all: 30, caller: 12, few: 2, many: 14 };
/**
 * Mints looked up by address at Jupiter, as mints and not as requests: up to 100 go in one (collect.ts), and what may be asked in a minute is less than what its lines send in one, so no line grows.
 * "first": launches whose rent is paid and looks at running feeds. "rest": quotes and pasted addresses
 */
export type MintShare = "first" | "rest";
export const MINT_PARTS: Record<MintShare, Part> = { first: { all: 600, caller: 60, few: 6, many: 200 }, rest: { all: 480, caller: 30, few: 6, many: 120 } };
const MINUTE = 60_000;
/** nothing was sent: the share of this minute is used up. `own`: by whoever asks */
export class DexBusyError extends Error { override name = "DexBusyError"; constructor(readonly own = false) { super("busy: this minute's requests are used up"); } }

// on globalThis: each route may be bundled with its own copy of this module, in one process
interface Sent { at: number; share: string; who?: string; /** beyond the caller's first few */ more: boolean }
const g = globalThis as typeof globalThis & { __dexSent?: Sent[] };
export const resetDexQuota = (): void => { g.__dexSent = []; };

const wide = (who: string): string => /^([0-9a-f]+:[0-9a-f]+:[0-9a-f]+):[0-9a-f]+::\/64$/.exec(who)?.[1] ?? who;
/** takes one request out of a part (null), or says who has used it up. `who` = the caller's address (get-client-ip.ts); "unknown" is nobody's first: everybody would share it. Without `who` it is the server's own question (a list, the page's price), which its own cache keeps rare */
function take(share: string, part: Part, who?: string): DexBusyError | null {
  const now = Date.now(), sent = (g.__dexSent ??= []);
  while (sent.length && now - sent[0]!.at >= MINUTE) sent.shift();
  const same = sent.filter((x) => x.share === share), named = !!who && who !== "unknown", own = named ? same.filter((x) => x.who === who).length : 0, more = who === "unknown" || named && same.filter((x) => x.who && wide(x.who) === wide(who)).length >= part.few;
  if (own >= part.caller) return new DexBusyError(true);
  if (same.length >= part.all || (COUNTED.has(share) && sent.filter((x) => COUNTED.has(x.share)).length >= DEX_PER_MINUTE) || (more && same.filter((x) => x.more).length >= part.many)) return new DexBusyError();
  sent.push({ at: now, share, more, ...(named ? { who } : {}) });
  return null;
}
/** the parts that share DEX_PER_MINUTE */
const COUNTED = new Set<string>(["other", "asked", "launch"] satisfies DexShare[]);
const sendOr = (busy: DexBusyError | null, send: () => Promise<Response>): Promise<Response> => (busy ? Promise.reject(busy) : send());
export const dexFetch = (url: string, init?: RequestInit, f: typeof fetch = fetch, share: DexShare = "other", who?: string): Promise<Response> =>
  sendOr(take(share, DEX_PARTS[share], who), () => f(url, init));
/** a search by word at Jupiter */
export const wordsFetch = (url: string, init: RequestInit | undefined, f: typeof fetch, who?: string): Promise<Response> =>
  sendOr(take("words", WORDS_PART, who), () => f(url, init));
/** one mint to look up; throws when this minute's are used up */
export function takeMint(share: MintShare, who?: string): void { const busy = take(`mint:${share}`, MINT_PARTS[share], who); if (busy) throw busy; }
