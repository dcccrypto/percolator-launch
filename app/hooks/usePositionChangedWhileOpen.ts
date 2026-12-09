import { useEffect, useRef, useState } from "react";
/**
 * ux-1209 F10: true once `size` changes to a non-zero value while `open` (a fill, a partial close), until the sheet
 * closes or the position goes to 0.
 * The first value seen is the baseline (no prompt for a position that was already there when the sheet opened).
 */
export function usePositionChangedWhileOpen(size: bigint | null, open: boolean, ready = true): boolean {
  const base = useRef<bigint | null | undefined>(undefined);
  const [changed, setChanged] = useState(false);
  useEffect(() => {
    if (!open) { base.current = undefined; setChanged(false); return; }
    // Council r2 (clerk C): the baseline is taken only once the account read has finished, so an account that loads
    // after the sheet opened (null -> existing position) is not mistaken for a fill. A wallet with no account at all
    // (ready, null) still prompts after its first fill creates one.
    if (!ready) return;
    if (base.current === undefined) { base.current = size; return; }
    // Council ux1209-4038 r1 #10: only a position to look at (not a full close to 0, not null -> 0).
    if (size !== null && size !== 0n && size !== base.current) setChanged(true);
    else if (size === 0n) setChanged(false);
  }, [size, open, ready]);
  return changed;
}

