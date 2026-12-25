/** GET /api/lean/token-icon/<mint> -> the token's picture, from the source the create page uses, cached here and at the edge. 404 = none: the page shows the token's letter. */
import { NextRequest, NextResponse } from "next/server";
import { isMint, tokenIconUrl } from "@/lib/feeds/collect";
import { fetchImage, type TokenImage } from "@/lib/token-image";
import { resolveTokenLogo } from "@/lib/token-logo";

export const dynamic = "force-dynamic";

const HOUR = 3_600_000, KEEP_MS = 24 * HOUR, MISS_MS = 10 * 60_000, MAX_KEPT_BYTES = 40_000_000, MAX_ENTRIES = 500;
const kept = new Map<string, { at: number; image: TokenImage }>();
const asked = new Map<string, Promise<TokenImage | null>>();
let bytes = 0;
/** tokens without a picture: apart, so that made-up addresses push no picture out */
const missed = new Map<string, number>(), MAX_MISSED = 2_000;
/** the second source shares its small allowance with the charts: this many questions a minute, whoever asks */
const SECOND_PER_MIN = 10; let second: number[] = [];
const maySecond = (now = Date.now()): boolean => { second = second.filter((t) => now - t < 60_000); return second.length < SECOND_PER_MIN && second.push(now) > 0; };
export function __resetIconsForTest() { kept.clear(); missed.clear(); asked.clear(); bytes = 0; second = []; }

function keep(mint: string, image: TokenImage) {
  bytes -= kept.get(mint)?.image.body.length ?? 0;
  kept.delete(mint);
  kept.set(mint, { at: Date.now(), image });
  bytes += image.body.length;
  for (const [k, v] of kept) {
    if (bytes <= MAX_KEPT_BYTES && kept.size <= MAX_ENTRIES) break;
    bytes -= v.image.body.length; kept.delete(k);
  }
}

/** undefined: not looked everywhere, so not known */
async function find(mint: string): Promise<TokenImage | null | undefined> {
  const url = await tokenIconUrl(mint).catch(() => null);
  const first = url ? await fetchImage(url) : null;
  if (first) return first;
  if (!maySecond()) return undefined;
  const other = await resolveTokenLogo(mint);
  return other ? fetchImage(other) : null;
}

function iconFor(mint: string): Promise<TokenImage | null> {
  const hit = kept.get(mint);
  if (hit && Date.now() - hit.at < KEEP_MS) return Promise.resolve(hit.image);
  if (!hit && Date.now() - (missed.get(mint) ?? -Infinity) < MISS_MS) return Promise.resolve(null);
  let p = asked.get(mint);
  if (!p) {
    p = find(mint).then((image) => {
      const now = image ?? hit?.image ?? null;
      if (now) keep(mint, now); else if (image === null) { missed.delete(mint); missed.set(mint, Date.now()); if (missed.size > MAX_MISSED) missed.delete(missed.keys().next().value!); }
      return now;
    }).finally(() => asked.delete(mint));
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
