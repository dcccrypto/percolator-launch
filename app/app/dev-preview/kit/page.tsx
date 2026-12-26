/** Every piece of the kit in every state, in both themes. 404 unless the server runs with NEXT_PUBLIC_DEV_PREVIEW=1, and never on a production deployment. */
import { notFound } from "next/navigation";
import { devPreviewAllowed } from "@/lib/v22/dev-preview-gate";
import { KitGallery } from "./gallery";

export default function PageKit() {
  if (!devPreviewAllowed({ NEXT_PUBLIC_DEV_PREVIEW: process.env.NEXT_PUBLIC_DEV_PREVIEW, VERCEL_ENV: process.env.VERCEL_ENV })) notFound();
  return <KitGallery />;
}
