import { markNotBroadcast, type WalletLike } from "@/lib/tx";

export const STOPPED = "Stopped. Nothing more was sent.";

/** the wallet, which does not open once the user has left the page, switched wallets or pressed stop: checked at the moment it would open, for every step of every flow */
export function untilStopped<W extends WalletLike>(w: W, stopped: (() => boolean) | undefined): W {
  if (!stopped) return w;
  const guard = <A, T>(f: ((x: A) => Promise<T>) | undefined) => f && (async (x: A): Promise<T> => { if (stopped()) throw markNotBroadcast(new Error(STOPPED)); return f.call(w, x); });
  return { ...w, publicKey: w.publicKey, signTransaction: guard(w.signTransaction), signAndSendTransaction: guard(w.signAndSendTransaction) };
}
