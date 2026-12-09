import { useEffect, useRef, useState } from "react";
/**
 * ux-1209 F10: true once `size` changes while `open` (a fill, a partial close, a full close), until the sheet closes.
 * The first value seen is the baseline (no prompt for a position that was already there when the sheet opened).
 */
export function usePositionChangedWhileOpen(size: bigint | null, open: boolean): boolean {
  const base = useRef<bigint | null | undefined>(undefined);
  const [changed, setChanged] = useState(false);
  useEffect(() => {
    if (!open) { base.current = undefined; setChanged(false); return; }
    if (base.current === undefined) { base.current = size; return; }
    if (size !== null && size !== base.current) setChanged(true);
  }, [size, open]);
  return changed;
}

