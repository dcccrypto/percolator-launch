import type { FC, ReactNode } from "react";

/** one line over the header that everybody has to read now */
export const Strip: FC<{ children: ReactNode; testid?: string }> = ({ children, testid }) => (
  <div data-testid={testid} data-obs="off" role="alert" className="shrink-0 border-b border-line bg-page px-4 py-1.5 text-center text-body font-medium text-warn">{children}</div>
);
