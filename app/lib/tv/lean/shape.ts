/** The size of the drawing that stands in for the chart (picture.ts), and its empty grid: in the first code of every page, so nothing else is in here. */
export const PICTURE = { w: 900, h: 400, /** bars, the newest at the right edge */ n: 90, /** the bar size in seconds */ secs: 900 } as const;
export const r = (v: number): string => String(Math.round(v * 10) / 10);
export const GRID = [1, 2, 3, 4, 5].map((i) => `M0 ${r((PICTURE.h * i) / 6)}H${PICTURE.w}M${(PICTURE.w * i) / 6} 0V${PICTURE.h}`).join("");
