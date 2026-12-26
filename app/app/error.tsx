"use client";

import { PageFault } from "@/components/lean/shell/Fault";

export default function AppError(p: { error: Error & { digest?: string }; reset: () => void }) {
  return <PageFault {...p} where="app-error" back={{ href: "/", label: "Start page" }} />;
}
