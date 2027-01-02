/**
 * One press, bound to what the person saw at it: the wallet, the page, the market and the size of the position. It is asked right before every signature and every send,
 * and before anything is sent a second time. On any difference the flow stops and says what changed. Every path that signs gets its wallet from `sign()` (__tests__/engine/press-paths.test.ts).
 */
import type { PublicKey, Transaction } from "@solana/web3.js";
import { markNotBroadcast } from "@/lib/tx";

/** what is on the screen now */
export interface Screen {
  wallet: string | null;
  /** the address of the page; leaving it leaves what was pressed */
  page: string;
  /** the part of the page that was pressed is still there */
  here: boolean;
  /** the market shown there, where the press belongs to one; null = not known just now (a list that is being read again) */
  market?: string | null;
}

export class PressChanged extends Error {
  /** `now`: where the position is what changed, the signed size it has */
  constructor(what: string, readonly now?: bigint) { super(`${what} Nothing more was sent.`); this.name = "PressChanged"; }
}

export const WENT = {
  wallet: "You switched wallets after you pressed.",
  page: "You left the page after you pressed.",
  market: "You went to another market after you pressed.",
} as const;

/** sizes read off a side that was auto-deleveraged are rounded up: one unit apart is the same position */
export const sameSize = (a: bigint, b: bigint): boolean => (a - b <= 1n && b - a <= 1n) && (a === 0n) === (b === 0n);
/** `was`, `now`: signed sizes of the position */
export const positionChanged = (was: bigint, now: bigint): string => {
  const what = now === 0n ? "it is closed now" : was === 0n ? "there is one now" : (now > 0n) !== (was > 0n) ? "it is on the other side now" : (now > 0n ? now : -now) < (was > 0n ? was : -was) ? "it is smaller now" : "it is larger now";
  return `Your position changed after you pressed: ${what}. Check it and press again.`;
};

type Sign = (tx: Transaction) => Promise<unknown>;
/** the parts of a wallet that can make a signature */
export interface Signing { signTransaction?: unknown; signAndSendTransaction?: unknown; signAllTransactions?: unknown }

export interface Press {
  /** the signed size of the position that was on the screen; undefined = this press is not about a position */
  readonly held: bigint | undefined;
  /** what differs from the press, in words; null = nothing */
  changed(): string | null;
  /** throws when something differs: before every send */
  check(): void;
  /** the position as it was just read: throws when it is not the one that was seen */
  holds(held: bigint): void;
  /** the wallet for this press: it does not open, and what it signed is not sent, once something differs */
  sign<W extends Signing>(wallet: W): W;
  /** what a flow takes: the wallet for this press (`owner`: the address it had at the click), the press itself, and whether to stop waiting */
  deps<W extends Signing>(wallet: W, owner: PublicKey): { wallet: W & { publicKey: PublicKey }; press: Press; stopped: () => boolean };
}

/**
 * `follows`: a press that only makes a position smaller still goes out after the user has gone to another page, with the same wallet and only for the same position:
 * stopping it would leave open what they asked to have closed. An opening never does.
 */
export function makePress(at: () => Screen, held?: bigint, follows = false): Press {
  const was = at();
  const changed = (): string | null => {
    const now = at();
    if (now.wallet !== was.wallet) return WENT.wallet;
    if (follows) return null;
    if (!now.here || now.page !== was.page) return WENT.page;
    if (was.market && now.market && now.market !== was.market) return WENT.market;
    return null;
  };
  const check = () => { const what = changed(); if (what) throw markNotBroadcast(new PressChanged(what)); };
  const press: Press = {
    held, changed, check,
    holds: (now) => { check(); if (held !== undefined && !sameSize(held, now)) throw markNotBroadcast(new PressChanged(positionChanged(held, now), now)); },
    sign: <W extends Signing>(wallet: W): W => {
      const w = wallet as W & { publicKey?: unknown; signTransaction?: Sign; signAndSendTransaction?: Sign; signAllTransactions?: (txs: Transaction[]) => Promise<unknown> };
      /** asked before the wallet opens and, where the app sends what comes back, again before that */
      const guard = <A>(f: ((x: A) => Promise<unknown>) | undefined, after: boolean) => f && (async (x: A) => { check(); const r = await f.call(wallet, x); if (after) check(); return r; });
      return {
        ...w, publicKey: w.publicKey,
        ...(w.signTransaction ? { signTransaction: guard(w.signTransaction, true) } : {}),
        ...(w.signAndSendTransaction ? { signAndSendTransaction: guard(w.signAndSendTransaction, false) } : {}),
        ...(w.signAllTransactions ? { signAllTransactions: guard(w.signAllTransactions, true) } : {}),
      } as W;
    },
    deps: <W extends Signing>(wallet: W, owner: PublicKey) => ({ wallet: press.sign({ ...wallet, publicKey: owner }), press, stopped: () => changed() !== null }),
  };
  return press;
}
