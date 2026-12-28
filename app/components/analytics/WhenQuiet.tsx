"use client";
import { useEffect, useState, type FC, type ReactNode } from "react";
import { whenQuiet } from "@/lib/quiet";

/** draws nothing until the page's own part stands: the statistics scripts (190 KB) took the line from the chart on a phone */
export const WhenQuiet: FC<{ children: ReactNode }> = ({ children }) => {
  const [on, setOn] = useState(false);
  useEffect(() => whenQuiet(() => setOn(true)), []);
  return on ? <>{children}</> : null;
};
