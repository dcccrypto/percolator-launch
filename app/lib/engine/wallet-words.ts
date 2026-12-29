/**
 * What a press says around the wallet's window: it speaks of the wallet from the moment the wallet is asked until it has answered, and at no other time.
 * On a busy network half a minute can pass between the press and that moment, and somebody told to look at their wallet finds nothing there.
 */
export const PREPARING = "Preparing…", APPROVED = "Approved. Sending…", WALLET_ASKED = "Waiting for your wallet…";
/** a line that sends the person to the wallet: "Waiting for your wallet…", "… Confirm once more" */
export const asksWallet = (text: string): boolean => /\bwallet\b|\bconfirm\b/i.test(text);
/** the button of a press that is out and that the wallet signs. `wallet`: it is asked now; its words alone do not say so ("Closed. Working out what goes to your wallet…") */
export const buttonWord = (s: { text: string; wallet?: true } | null | undefined): string => (s?.wallet ? "Confirm in wallet" : s?.text === APPROVED ? "Sending" : "Preparing");

/** the same for a button that has a word of its own while its press is out ("Closing", "Adding") */
export const busyWord = (asked: boolean | undefined, own: string): string => (asked ? "Confirm in wallet" : own);

type Call<T> = ((x: T) => Promise<unknown>) | undefined;
/** the wallet, which tells when it is asked and when it has answered. A refusal is told by whoever pressed */
export function tellAsked<W extends object>(w: W, asked: () => void, answered: () => void): W {
  const x = w as { publicKey?: unknown; signTransaction?: Call<never>; signAndSendTransaction?: Call<never>; signAllTransactions?: Call<never> };
  const tell = (f: Call<never>) => f && (async (a: never) => { asked(); const r = await f.call(w, a); answered(); return r; });
  return { ...w, publicKey: x.publicKey, ...(x.signTransaction ? { signTransaction: tell(x.signTransaction) } : {}), ...(x.signAndSendTransaction ? { signAndSendTransaction: tell(x.signAndSendTransaction) } : {}), ...(x.signAllTransactions ? { signAllTransactions: tell(x.signAllTransactions) } : {}) } as W;
}
