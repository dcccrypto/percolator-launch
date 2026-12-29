import { markNotBroadcast, type WalletLike } from "@/lib/tx";

export const STOPPED = "Stopped. Nothing more was sent.";

/** the wallet, and whether it was ever asked: known from the moment its window opens, whatever comes of it */
export function knowsAsked<W extends WalletLike>(w: W): { wallet: W; asked: () => boolean } {
  let asked = false;
  const marks = <A, T>(f: ((x: A) => Promise<T>) | undefined) => f && ((x: A): Promise<T> => { asked = true; return f.call(w, x); });
  return { wallet: { ...w, publicKey: w.publicKey, signTransaction: marks(w.signTransaction), signAndSendTransaction: marks(w.signAndSendTransaction) }, asked: () => asked };
}

/** the wallet, which does not open once the user has left the page, switched wallets or pressed stop: checked at the moment it would open, for every step of every flow */
export function untilStopped<W extends WalletLike>(w: W, stopped: (() => boolean) | undefined): W {
  if (!stopped) return w;
  const stop = () => { if (stopped()) throw markNotBroadcast(new Error(STOPPED)); };
  // `after`: what the wallet only signed is not handed on to be sent
  const guard = <A, T>(f: ((x: A) => Promise<T>) | undefined, after: boolean) => f && (async (x: A): Promise<T> => { stop(); const r = await f.call(w, x); if (after) stop(); return r; });
  return { ...w, publicKey: w.publicKey, signTransaction: guard(w.signTransaction, true), signAndSendTransaction: guard(w.signAndSendTransaction, false) };
}
