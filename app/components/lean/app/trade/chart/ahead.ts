/** the chart this browser will draw: its code and its library, asked for before the page that holds it is there (LeanChart asks for the same two, and gets these) */
import { chartQueryParam } from "@/lib/chart-engine";
import { selectChartEngine, tvLibraryVersion } from "@/lib/tv/config";
import { PHONE } from "../../terminal/kept";
import { loadTradingView } from "@/lib/tv/loadLibrary";

export const tvPanel = () => import("./LeanTvPanel"), plainChart = () => import("./LeanPlainChart");
export const engineHere = () => selectChartEngine({ libraryVersion: tvLibraryVersion(), envEngine: process.env.NEXT_PUBLIC_CHART_ENGINE, query: chartQueryParam() });
/** on a phone our own light chart stands in the page and TradingView opens over it: the library is 800 KB in four steps, and took a phone from "can trade" to "has a chart" in three seconds. `?chart=tv` asks for it all the same */
export const lightOn = (engine: "tv" | "lwc", phone: boolean): boolean => engine === "tv" && phone && chartQueryParam() !== "tv";
export function chartAhead(): void {
  if (engineHere() === "tv" && !lightOn("tv", !!window.matchMedia?.(PHONE).matches)) { tvPanel().catch(() => {}); loadTradingView().catch(() => {}); } else plainChart().catch(() => {});
}
