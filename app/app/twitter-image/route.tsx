import { sharePicture } from "@/lib/share-picture";

// the picture reads its font and mark from disk; it is drawn once, at the build
export const runtime = "nodejs";
export const dynamic = "force-static";

export const GET = (): Promise<Response> => sharePicture();
