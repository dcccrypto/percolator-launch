/** GET /api/lean/token-icon/<mint> -> the token's picture, from the source the create page uses, cached here and at the edge. 404 = none: the page shows the token's letter. */
import { NextRequest, NextResponse } from "next/server";
import { isMint, tokenIconUrl } from "@/lib/feeds/collect";
import { getClientIp } from "@/lib/get-client-ip";
import { callerAllowance } from "@/lib/caller-allowance";
import { fetchImage, type TokenImage } from "@/lib/token-image";
import { resolveTokenLogo } from "@/lib/token-logo";

export const dynamic = "force-dynamic";

const HOUR = 3_600_000, KEEP_MS = 24 * HOUR, MISS_MS = 10 * 60_000, MAX_KEPT_BYTES = 40_000_000, MAX_ENTRIES = 500;
const kept = new Map<string, { at: number; image: TokenImage }>();
const asked = new Map<string, Promise<TokenImage | null | undefined>>();
let bytes = 0;
/** tokens without a picture: apart, so that made-up addresses push no picture out */
const missed = new Map<string, number>(), MAX_MISSED = 2_000;
/** the second source shares its small allowance with the charts: this many questions a minute, whoever asks */
const SECOND_PER_MIN = 10, SECOND_PER_CALLER = 3; let second: { at: number; who: string }[] = [];
/** one caller gets a part of it, so nobody can use it up for everybody with made-up addresses */
const maySecond = (who: string, now = Date.now()): boolean => { second = second.filter((t) => now - t.at < 60_000); return second.length < SECOND_PER_MIN && (who === "unknown" || second.filter((t) => t.who === who).length < SECOND_PER_CALLER) && second.push({ at: now, who }) > 0; };
/** what the second source answered of a token, also "none": kept this long, so a picture host that stays down is looked at again each minute and the second source is not */
const others = new Map<string, { at: number; url: string | null; /** times in a row that it could not be asked: that is no answer, so it is kept for a minute, then two, four and eight, never longer than one */ fails: number }>();
const keptFor = (o: { fails: number }): number => (o.fails ? Math.min(MISS_MS, 60_000 * 2 ** (o.fails - 1)) : MISS_MS);
/** pictures not held yet that one caller may have looked up a minute: far more than the lists show, far fewer than would keep the line full */
const firstLooks = callerAllowance(200);
export function __resetIconsForTest() { kept.clear(); missed.clear(); others.clear(); asked.clear(); bytes = 0; second = []; firstLooks.reset(); }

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
async function find(mint: string, who: string): Promise<TokenImage | null | undefined> {
  if (!firstLooks.take(who)) return undefined;
  let failed = false; const away = () => { failed = true; };
  const url = await tokenIconUrl(mint).catch(() => { away(); return null; });
  const first = url ? await fetchImage(url, undefined, away) : null;
  if (first) return first;
  let other = others.get(mint);
  if (!other || Date.now() - other.at >= keptFor(other)) {
    if (!maySecond(who)) return undefined;
    let unasked = false; const at = Date.now(), url = await resolveTokenLogo(mint, who, () => { unasked = true; });
    other = { at, url, fails: url === null && unasked ? (other?.fails ?? 0) + 1 : 0 };
    others.delete(mint); others.set(mint, other); if (others.size > MAX_MISSED) others.delete(others.keys().next().value!);
  }
  if (other.fails) away();
  const second = other.url ? await fetchImage(other.url, undefined, away) : null;
  // "none" is not said when a source, or the host of a picture, could not be asked
  return second ?? (failed ? undefined : null);
}

/** undefined: none was found, but not everything was asked */
function iconFor(mint: string, who: string): Promise<TokenImage | null | undefined> {
  const hit = kept.get(mint);
  if (hit && Date.now() - hit.at < KEEP_MS) return Promise.resolve(hit.image);
  if (!hit && Date.now() - (missed.get(mint) ?? -Infinity) < MISS_MS) return Promise.resolve(null);
  let p = asked.get(mint);
  if (!p) {
    p = find(mint, who).then((image) => {
      const now = image ?? hit?.image ?? image;
      if (now) keep(mint, now); else if (image === null) { missed.delete(mint); missed.set(mint, others.get(mint)?.at ?? Date.now()); /* as old as the oldest answer in it, or the two periods would add up */ if (missed.size > MAX_MISSED) missed.delete(missed.keys().next().value!); }
      return now;
    }).finally(() => asked.delete(mint));
    asked.set(mint, p);
  }
  return p;
}

export async function GET(req: NextRequest, { params }: { params: Promise<{ mint: string }> }): Promise<NextResponse> {
  const { mint } = await params;
  if (!isMint(mint)) return NextResponse.json({ error: "Not a token address." }, { status: 400 });
  const image = await iconFor(mint, getClientIp(req)).catch(() => null);
  if (!image) {
    // a "none" is kept outside for what is left of its time here
    const since = image === null ? missed.get(mint) : undefined, left = since === undefined ? 0 : Math.max(30, Math.ceil((since + MISS_MS - Date.now()) / 1_000));
    return new NextResponse(null, { status: 404, headers: { "Cache-Control": left ? `public, max-age=${left}, s-maxage=${left}` : "public, max-age=60, s-maxage=30" } });
  }
  return new NextResponse(new Uint8Array(image.body), {
    headers: {
      "Content-Type": image.type,
      "Cache-Control": "public, max-age=86400, s-maxage=604800, stale-while-revalidate=86400",
      "X-Content-Type-Options": "nosniff",
      "Content-Security-Policy": "default-src 'none'; sandbox",
    },
  });
}
