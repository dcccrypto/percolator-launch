/** GET /api/lean/token-icon/<mint> -> the token's picture, from the source the create page uses, cached here and at the edge. 404 = none: the page shows the token's letter. */
import { NextRequest, NextResponse } from "next/server";
import { isMint, tokenIconUrl } from "@/lib/feeds/collect";
import { fetchImage, type TokenImage } from "@/lib/token-image";
import { resolveTokenLogo } from "@/lib/token-logo";

export const dynamic = "force-dynamic";

const HOUR = 3_600_000, KEEP_MS = 24 * HOUR, MISS_MS = 10 * 60_000, MAX_KEPT_BYTES = 40_000_000, MAX_ENTRIES = 500;
const kept = new Map<string, { at: number; image: TokenImage | null }>();
const asked = new Map<string, Promise<TokenImage | null>>();
let bytes = 0;

function keep(mint: string, image: TokenImage | null) {
  bytes -= kept.get(mint)?.image?.body.length ?? 0;
  kept.delete(mint);
  kept.set(mint, { at: Date.now(), image });
  bytes += image?.body.length ?? 0;
  for (const [k, v] of kept) {
    if (bytes <= MAX_KEPT_BYTES && kept.size <= MAX_ENTRIES) break;
    bytes -= v.image?.body.length ?? 0; kept.delete(k);
  }
}

async function find(mint: string): Promise<TokenImage | null> {
  const url = await tokenIconUrl(mint).catch(() => null);
  const first = url ? await fetchImage(url) : null;
  if (first) return first;
  const other = await resolveTokenLogo(mint);
  return other ? fetchImage(other) : null;
}

function iconFor(mint: string): Promise<TokenImage | null> {
  const hit = kept.get(mint);
  if (hit && Date.now() - hit.at < (hit.image ? KEEP_MS : MISS_MS)) return Promise.resolve(hit.image);
  let p = asked.get(mint);
  if (!p) {
    p = find(mint).then((image) => { keep(mint, image ?? hit?.image ?? null); return image ?? hit?.image ?? null; }).finally(() => asked.delete(mint));
    asked.set(mint, p);
  }
  return p;
}

export async function GET(_req: NextRequest, { params }: { params: Promise<{ mint: string }> }): Promise<NextResponse> {
  const { mint } = await params;
  if (!isMint(mint)) return NextResponse.json({ error: "Not a token address." }, { status: 400 });
  const image = await iconFor(mint).catch(() => null);
  if (!image) return new NextResponse(null, { status: 404, headers: { "Cache-Control": "public, max-age=600, s-maxage=600" } });
  return new NextResponse(new Uint8Array(image.body), {
    headers: {
      "Content-Type": image.type,
      "Cache-Control": "public, max-age=86400, s-maxage=604800, stale-while-revalidate=86400",
      "X-Content-Type-Options": "nosniff",
      "Content-Security-Policy": "default-src 'none'; sandbox",
    },
  });
}
