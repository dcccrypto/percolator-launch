/** The words of the one fee split */
import { creatorBps, type Split } from "@/lib/engine/addons/launcher/split";

export const pct = (bps: bigint) => `${Number(bps) / 100}%`;
/** what of the trading fee is the creator's, in one line */
export const yourPart = (s: Split): string => `${pct(creatorBps(s))} of it is yours${s.liquidityBps > 0n ? ` and ${pct(s.liquidityBps)} goes into your liquidity` : ""}`;
