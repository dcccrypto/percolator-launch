import { createContext } from "react";

/** the entry price a Lean market's chart draws its Entry line at, in USD; null = none known. A file of its own: the chart must not load Lean code on the other engine. */
export const ChartEntry = createContext<number | null>(null);
