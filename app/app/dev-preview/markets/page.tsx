/** The markets page with made-up markets: /dev-preview/markets?n=2400. 404 unless the server runs with NEXT_PUBLIC_DEV_PREVIEW=1, and never on a production deployment. */
import { notFound } from "next/navigation";
import { devPreviewAllowed } from "@/lib/v22/dev-preview-gate";
import { FakeList } from "./preview";

export default function PageMarketsPreview() {
  if (!devPreviewAllowed({ NEXT_PUBLIC_DEV_PREVIEW: process.env.NEXT_PUBLIC_DEV_PREVIEW, VERCEL_ENV: process.env.VERCEL_ENV })) notFound();
  return <FakeList />;
}
