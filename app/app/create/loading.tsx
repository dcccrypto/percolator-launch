import { CreateFramePage } from "@/components/lean/app/CreateFrame";
import { isLeanEngine } from "@/lib/engine/config";
import { ShimmerSkeleton } from "@/components/ui/ShimmerSkeleton";

/** the start page's own shape: title, search box, six tokens */
export default function CreateLoading() {
  if (isLeanEngine()) return <CreateFramePage />;
  return (
    <div role="status" aria-label="Loading" className="relative mx-auto min-h-[calc(100dvh-48px)] max-w-[1100px] px-4 pb-12 pt-4 sm:px-6">
      <ShimmerSkeleton className="mb-3 h-3 w-16" />
      <ShimmerSkeleton className="mb-6 h-10 w-64" />
      <ShimmerSkeleton className="mb-10 h-16 w-full" />
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">{[1, 2, 3, 4, 5, 6].map((i) => <ShimmerSkeleton key={i} className="h-[72px] w-full" />)}</div>
    </div>
  );
}
