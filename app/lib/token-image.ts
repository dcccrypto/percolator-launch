/**
 * A token's picture, fetched by our server so that every page shows it from our own address and a visitor's browser asks nobody else.
 *
 * The address of the picture comes from the token's own metadata, which anybody can set. So: https only, the host must resolve to public addresses (checked on the address the
 * connection is actually made to, so a name that changes its answer gains nothing), a few redirects that are checked again, a size bound, and only real raster images by their
 * first bytes: an SVG or a page served from our origin could run script.
 */
import { lookup } from "node:dns";
import { request } from "node:https";
import { BlockList, isIP, type LookupFunction } from "node:net";

export const MAX_IMAGE_BYTES = 3_000_000;
const TIMEOUT_MS = 6_000, MAX_REDIRECTS = 3;

const shut = new BlockList();
for (const [net, bits] of [["0.0.0.0", 8], ["10.0.0.0", 8], ["100.64.0.0", 10], ["127.0.0.0", 8], ["169.254.0.0", 16], ["172.16.0.0", 12], ["192.0.0.0", 24], ["192.0.2.0", 24], ["192.168.0.0", 16], ["198.18.0.0", 15], ["198.51.100.0", 24], ["203.0.113.0", 24], ["224.0.0.0", 3]] as const) shut.addSubnet(net, bits, "ipv4");
// every v6 address that is not ordinary global unicast (2000::/3), and the tunnels inside it that carry a v4 address
const open6 = new BlockList(); open6.addSubnet("2000::", 3, "ipv6");
const tunnel6 = new BlockList(); tunnel6.addSubnet("2002::", 16, "ipv6"); tunnel6.addSubnet("2001::", 32, "ipv6"); tunnel6.addSubnet("2001:db8::", 32, "ipv6");

export function isPublicAddress(address: string): boolean {
  const v = isIP(address);
  if (v === 4) return !shut.check(address, "ipv4");
  return v === 6 && open6.check(address, "ipv6") && !tunnel6.check(address, "ipv6");
}

/** the URL as it may be asked, or null */
export function imageUrl(raw: string): URL | null {
  let u: URL;
  try { u = new URL(raw); } catch { return null; }
  if (u.protocol !== "https:" || u.username || u.password || (u.port && u.port !== "443") || u.href.length > 1024) return null;
  const host = u.hostname.replace(/^\[|\]$/g, "");
  if (isIP(host) ? !isPublicAddress(host) : !host.includes(".") || /\.(local|internal|localhost)$/i.test(host)) return null;
  return u;
}

/** the answer is no, and asking again would not change it */
class NoPicture extends Error {}
const publicOnly: LookupFunction = (host, options, done) => {
  lookup(host, { ...options, all: true }, (err, list) => {
    if (err) return done(err, "", 0);
    const all = list as { address: string; family: number }[];
    if (!all.length || all.some((a) => !isPublicAddress(a.address))) return done(new NoPicture("not a public address"), "", 0);
    if (options.all) return (done as unknown as (e: null, a: typeof all) => void)(null, all);
    done(null, all[0]!.address, all[0]!.family);
  });
};

/** the image type by its first bytes; anything else is not served */
export function imageType(b: Buffer): string | null {
  if (b.length < 12) return null;
  if (b.readUInt32BE(0) === 0x89504e47) return "image/png";
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return "image/jpeg";
  if (b.toString("latin1", 0, 4) === "GIF8") return "image/gif";
  if (b.toString("latin1", 0, 4) === "RIFF" && b.toString("latin1", 8, 12) === "WEBP") return "image/webp";
  if (b.toString("latin1", 4, 12) === "ftypavif") return "image/avif";
  return null;
}

export interface TokenImage { type: string; body: Buffer }
type Answer = { status: number; location?: string; body: Buffer };
export type Ask = (u: URL) => Promise<Answer>;

const askHttps: Ask = (u) => new Promise((done, fail) => {
  const req = request(u, { lookup: publicOnly, signal: AbortSignal.timeout(TIMEOUT_MS), headers: { accept: "image/*", "user-agent": "token-image" } }, (res) => {
    const status = res.statusCode ?? 0;
    if (status !== 200) { res.resume(); done({ status, location: res.headers.location, body: Buffer.alloc(0) }); return; }
    const parts: Buffer[] = []; let size = 0;
    res.on("data", (c: Buffer) => { size += c.length; if (size > MAX_IMAGE_BYTES) { req.destroy(); fail(new NoPicture("image too large")); return; } parts.push(c); });
    res.on("end", () => done({ status, body: Buffer.concat(parts) }));
    res.on("error", fail);
  });
  req.on("error", fail);
  req.end();
});

/** an answer that says "not now" */
const NOT_NOW = (status: number): boolean => status >= 500 || status === 408 || status === 425 || status === 429;
/** a name that does not exist, a private address and a file that is too large stay so; a connection that broke or took too long does not */
const forGood = (e: unknown): boolean => e instanceof NoPicture || ["ENOTFOUND", "ENODATA"].includes((e as { code?: string } | null)?.code ?? "");
/** null = there is no picture to show: the caller falls back to the token's letter. undefined = its host could not be asked now, so that is not known. Never throws */
export async function fetchImage(raw: string, ask: Ask = askHttps): Promise<TokenImage | null | undefined> {
  let u = imageUrl(raw);
  try {
    for (let i = 0; u && i <= MAX_REDIRECTS; i++) {
      const res = await ask(u);
      if (res.status >= 300 && res.status < 400 && res.location) { u = imageUrl(new URL(res.location, u).href); continue; }
      if (NOT_NOW(res.status)) return undefined;
      const type = res.status === 200 ? imageType(res.body) : null;
      return type ? { type, body: res.body } : null;
    }
  } catch (e) { if (!forGood(e)) return undefined; }
  return null;
}
