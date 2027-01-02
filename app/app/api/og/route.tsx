import { sharePicture } from "@/lib/share-picture";

// the picture reads its font and mark from disk
export const runtime = "nodejs";

/** the same picture as the site's own sharing card, at the older address */
export async function GET() {
  return sharePicture();
}
