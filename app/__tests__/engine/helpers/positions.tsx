/** the open positions as the trade page draws them, with the page's own rows (terminal/Positions.tsx) */
import { Positions } from "@/components/lean/app/terminal/Positions";
import { usePositions } from "@/components/lean/app/shared";

export const PositionsTable = () => <Positions p={usePositions()} market="" d={{ busy: null, view: null } as never} onClose={() => {}} />;
