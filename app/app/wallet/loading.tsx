import { PageLoading } from "@/components/lean/app/PageLoading";
import { isLeanEngine } from "@/lib/engine/config";
import { PageSkeleton } from "@/components/ui/PageSkeleton";

export default function Loading() {
  if (isLeanEngine()) return <PageLoading />;
  return <PageSkeleton titleWidth="w-36" subtitleWidth="w-72" cards={4} maxWidth="max-w-5xl" />;
}
