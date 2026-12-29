import { PageLoading } from "@/components/lean/app/PageLoading";
import { isLeanEngine } from "@/lib/engine/config";
import { PageSkeleton } from "@/components/ui/PageSkeleton";

export default function DevnetMintLoading() {
  if (isLeanEngine()) return <PageLoading />;
  return <PageSkeleton titleWidth="w-44" subtitleWidth="w-72" cards={2} />;
}
