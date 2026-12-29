/** GET /api/lean/token-icon/<mint> -> the token's picture, from the source the create page uses, cached here and at the edge. 404 = none: the page shows the token's letter. */
import { NextRequest, NextResponse } from "next/server";
import { isMint, tokenIconUrl } from "@/lib/feeds/collect";
import { getClientIp } from "@/lib/get-client-ip";
import { callerAllowance } from "@/lib/caller-allowance";
import { fetchImage, type TokenImage } from "@/lib/token-image";
import { resolveTokenLogo } from "@/lib/token-logo";

export const dynamic = "force-dynamic";

const HOUR = 3_600_000, KEEP_MS = 24 * HOUR, MISS_MS = 10 * 60_000, AWAY_MS = 60_000, MAX_KEPT_BYTES = 40_000_000, MAX_ENTRIES = 500;
const kept = new Map<string, { at: number; image: TokenImage }>();
/** `AWAY`: the host of the picture did not answer */
const AWAY = "away"; type Found = TokenImage | null | undefined;
const asked = new Map<string, Promise<Found>>();
let bytes = 0;
/** tokens without a picture: apart, so that made-up addresses push no picture out */
const missed = new Map<string, { until: number; wait: number; none: boolean }>(), MAX_MISSED = 2_000;
/** until when the second source is not asked again about a token that it had no picture of: its few questions are for the others too. One that it had is asked for again as soon as it is pushed out of `kept` */
const rests = new Map<string, number>();
/** "none" for ten minutes; a host that is away for one, and twice as long each time it still is, but never past the moment when the second source may be asked again */
function miss(mint: string, none: boolean) {
  const was = missed.get(mint), wait = none ? MISS_MS : was && !was.none ? Math.min(2 * was.wait, MISS_MS) : AWAY_MS;
  missed.delete(mint); missed.set(mint, { until: Math.min(Date.now() + wait, rests.get(mint) ?? Infinity), wait, none });
  if (missed.size > MAX_MISSED) missed.delete(missed.keys().next().value!);
}
/** the second source shares its small allowance with the charts: this many questions a minute, whoever asks */
const SECOND_PER_MIN = 10, SECOND_PER_CALLER = 3; let second: { at: number; who: string }[] = [];
/** one caller gets a part of it, so nobody can use it up for everybody with made-up addresses */
const maySecond = (who: string, now = Date.now()): boolean => { second = second.filter((t) => now - t.at < 60_000); return second.length < SECOND_PER_MIN && (who === "unknown" || second.filter((t) => t.who === who).length < SECOND_PER_CALLER) && second.push({ at: now, who }) > 0; };
/** pictures not held yet that one caller may have looked up a minute: far more than the lists show, far fewer than would keep the line full */
const firstLooks = callerAllowance(200);
export function __resetIconsForTest() { kept.clear(); missed.clear(); rests.clear(); asked.clear(); bytes = 0; second = []; firstLooks.reset(); }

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
async function find(mint: string, who: string): Promise<Found | typeof AWAY> {
  if (!firstLooks.take(who)) return undefined;
  let failed = false;
  const url = await tokenIconUrl(mint).catch(() => { failed = true; return null; });
  const first = url ? await fetchImage(url) : null;
  if (first) return first;
  const away = first === undefined;
  if (Date.now() < (rests.get(mint) ?? 0)) return failed ? undefined : AWAY;
  // its turn did not come: no wait for that, it is asked at the next look
  if (!maySecond(who)) return undefined;
  for (const [k, t] of rests) if (t <= Date.now()) rests.delete(k);
  if (!failed) rests.set(mint, Date.now() + MISS_MS);
  const other = await resolveTokenLogo(mint, who);
  const second = other ? await fetchImage(other) : null;
  if (second) rests.delete(mint);
  // "none" is not said when the first source could not be asked
  return second ?? (failed ? undefined : away || second === undefined ? AWAY : null);
}

/** undefined: none was found, but not everything was asked */
function iconFor(mint: string, who: string): Promise<Found> {
  const hit = kept.get(mint);
  if (hit && Date.now() - hit.at < KEEP_MS) return Promise.resolve(hit.image);
  const none = missed.get(mint);
  if (!hit && none && Date.now() < none.until) return Promise.resolve(none.none ? null : undefined);
  let p = asked.get(mint);
  if (!p) {
    p = find(mint, who).then((got) => {
      const image = got === AWAY ? undefined : got, now = image ?? hit?.image ?? image;
      if (now) { keep(mint, now); missed.delete(mint); } else if (got === null || got === AWAY) miss(mint, got === null);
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
  if (!image) return new NextResponse(null, { status: 404, headers: { "Cache-Control": image === null ? "public, max-age=600, s-maxage=600" : "public, max-age=60, s-maxage=30" } });
  return new NextResponse(new Uint8Array(image.body), {
    headers: {
      "Content-Type": image.type,
      "Cache-Control": "public, max-age=86400, s-maxage=604800, stale-while-revalidate=86400",
      "X-Content-Type-Options": "nosniff",
      "Content-Security-Policy": "default-src 'none'; sandbox",
    },
  });
}
