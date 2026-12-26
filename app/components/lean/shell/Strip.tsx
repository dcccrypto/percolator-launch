import type { FC, ReactNode } from "react";

/** one line over the header that everybody has to read now */
export const Strip: FC<{ children: ReactNode; testid?: string }> = ({ children, testid }) => (
  <div data-testid={testid} data-obs="off" role="alert" className="shrink-0 border-b border-warn/30 bg-warn/10 px-3 py-1 text-center text-[12px] font-medium leading-[18px] text-warn">{children}</div>
);
