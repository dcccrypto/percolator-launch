"use client";

import { PageFault } from "@/components/lean/shell/Fault";

export default function MyMarketsError(p: { error: Error & { digest?: string }; reset: () => void }) {
  return <PageFault {...p} where="my-markets" />;
}
