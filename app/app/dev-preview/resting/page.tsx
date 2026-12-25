/**
 * Dev-only preview of the resting-order screens (stop loss, take profit, limit) with fixtures and no wallet. 404 unless the dev server runs with NEXT_PUBLIC_DEV_PREVIEW=1 and not on a Vercel
 * production deployment. /dev-preview/resting?state=waiting&part=panel|dialog|ticket|chart
 */
import { notFound } from "next/navigation";
import { RestingPreview } from "./preview";
import { devPreviewAllowed } from "@/lib/v22/dev-preview-gate";

export default async function Page({ searchParams }: { searchParams?: Promise<Record<string, string | string[] | undefined>> } = {}) {
  if (!devPreviewAllowed({ NEXT_PUBLIC_DEV_PREVIEW: process.env.NEXT_PUBLIC_DEV_PREVIEW, VERCEL_ENV: process.env.VERCEL_ENV })) notFound();
  const q = (await searchParams) ?? {}, one = (k: string) => (Array.isArray(q[k]) ? q[k]![0] : (q[k] as string | undefined));
  return <RestingPreview state={one("state") ?? "waiting"} part={one("part") ?? "all"} stop={one("stop")} take={one("take")} />;
}
