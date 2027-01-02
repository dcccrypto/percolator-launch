"use client";

import { PageFault } from "@/components/lean/shell/Fault";

export default function TradeError(p: { error: Error & { digest?: string }; reset: () => void }) {
  return <PageFault {...p} where="trade" />;
}
