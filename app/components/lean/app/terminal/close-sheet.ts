import { useEffect, useState } from "react";
import type { SeatDesk } from "@/hooks/lean/addons/useSeat";

/**
 * The close has one sheet, whichever Close was pressed: the row's, the order box's, the card's on a phone. It goes when the close is filled. One that is only asked for: beside the chart the order box
 * says how long it takes, on a phone, where that box is folded away, the sheet stays and says it.
 * The token's pool far from the price here: nothing was sent, and the answer is asked for in that sheet, also when it was shut meanwhile. Shut then, it is a no.
 */
export function useCloseSheet(seat: Pick<SeatDesk, "status" | "far" | "dropFar">, phone: boolean): { closing: boolean; open: () => void; shut: () => void } {
  const [closing, setClosing] = useState(false), good = seat.status?.tone === "good" && (!phone || seat.status.was === undefined);
  useEffect(() => { if (good) setClosing(false); }, [good]);
  useEffect(() => { if (seat.far) setClosing(true); }, [seat.far]);
  return { closing, open: () => setClosing(true), shut: () => { setClosing(false); if (seat.far) seat.dropFar(); } };
}
