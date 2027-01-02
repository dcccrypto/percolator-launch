import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { MoveFlow } from "@/components/move/MoveFlow";
import { isMoveFlowEnabled } from "@/lib/v21/move/flag";

export const metadata: Metadata = { title: "Move to v2.1", robots: { index: false, follow: false } };

// asked for each time: a page that was built ahead answers 200 also when it says there is nothing here
export const dynamic = "force-dynamic";

/** Flagged: 404 unless NEXT_PUBLIC_DEVNET_V21 and NEXT_PUBLIC_V21_MOVE are both on. */
export default function MovePage() {
  if (!isMoveFlowEnabled()) notFound();
  return <MoveFlow />;
}
