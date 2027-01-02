/** Token pictures come from addresses anybody can put into a token's metadata: what our server will and will not fetch and serve. */
import { describe, expect, it } from "vitest";
import { fetchImage, imageType, imageUrl, isPublicAddress, type Ask } from "@/lib/token-image";

const PNG = Buffer.concat([Buffer.from("89504e470d0a1a0a", "hex"), Buffer.alloc(16)]);
const answers = (m: Record<string, { status: number; location?: string; body?: Buffer }>, seen: string[] = []): Ask => async (u) => { seen.push(u.href); const a = m[u.href]; if (!a) throw new Error("unreachable"); return { body: Buffer.alloc(0), ...a }; };

describe("which addresses", () => {
  it("public ones only", () => {
    for (const a of ["1.1.1.1", "104.16.0.1", "2606:4700::1111"]) expect(isPublicAddress(a)).toBe(true);
    for (const a of ["127.0.0.1", "10.1.2.3", "172.16.0.9", "192.168.1.1", "169.254.169.254", "100.64.0.1", "0.0.0.0", "224.0.0.1", "::1", "::", "fe80::1", "fd00::1", "::ffff:127.0.0.1", "64:ff9b::a00:1", "2002:7f00:1::", "2001:0:4136:e378::1", "not-an-ip"]) expect(isPublicAddress(a), a).toBe(false);
  });
  it("https, an ordinary port, a public name", () => {
    expect(imageUrl("https://ipfs.io/ipfs/x.png")?.hostname).toBe("ipfs.io");
    for (const u of ["http://a.com/x", "https://localhost/x", "https://metadata.internal/x", "https://127.0.0.1/x", "https://[::1]/x", "https://2130706433/x", "https://a.com:8443/x", "https://u:p@a.com/x", "data:image/png;base64,AA", "file:///etc/passwd", "nonsense"]) expect(imageUrl(u), u).toBeNull();
  });
});

describe("what is served", () => {
  it("raster images by their first bytes; never SVG or a page", () => {
    expect(imageType(PNG)).toBe("image/png");
    expect(imageType(Buffer.from("<svg xmlns='http://www.w3.org/2000/svg'><script/></svg>"))).toBeNull();
    expect(imageType(Buffer.from("<!doctype html><html></html>"))).toBeNull();
    expect(imageType(Buffer.alloc(3))).toBeNull();
  });
  it("follows a redirect only to an address that passes again", async () => {
    const seen: string[] = [];
    expect(await fetchImage("https://a.com/1", answers({ "https://a.com/1": { status: 302, location: "https://b.com/2" }, "https://b.com/2": { status: 200, body: PNG } }, seen))).toMatchObject({ type: "image/png" });
    for (const to of ["https://127.0.0.1/x", "http://b.com/x", "https://localhost/x"]) {
      const asked: string[] = [];
      expect(await fetchImage("https://a.com/1", answers({ "https://a.com/1": { status: 302, location: to } }, asked))).toBeNull();
      expect(asked).toEqual(["https://a.com/1"]);
    }
  });
  it("no picture, never an error: unreachable, refused, a loop, an SVG", async () => {
    expect(await fetchImage("https://a.com/1", answers({}))).toBeNull();
    expect(await fetchImage("https://a.com/1", answers({ "https://a.com/1": { status: 404 } }))).toBeNull();
    expect(await fetchImage("https://a.com/1", answers({ "https://a.com/1": { status: 302, location: "/1" } }))).toBeNull();
    expect(await fetchImage("https://a.com/1", answers({ "https://a.com/1": { status: 200, body: Buffer.from("<svg></svg><!-- padding -->") } }))).toBeNull();
  });
});

describe("what says nothing about the picture: the host is called away", () => {
  const asked = async (ask: Ask) => { let away = 0; expect(await fetchImage("https://a.com/x.png", ask, () => { away++; })).toBeNull(); return away; };
  const status = (n: number): Ask => async () => ({ status: n, body: Buffer.alloc(0) });
  const fails = (message: string, code?: string): Ask => async () => { throw Object.assign(new Error(message), code ? { code } : {}); };
  it("busy and failing answers, and a broken connection", async () => { for (const n of [408, 425, 429, 500, 503]) expect(await asked(status(n)), `${n}`).toBe(1); expect(await asked(fails("socket hang up", "ECONNRESET"))).toBe(1); });
  it("no such picture, no such name, a private address, too many bytes: that is an answer", async () => { for (const n of [403, 404, 410]) expect(await asked(status(n)), `${n}`).toBe(0); for (const f of [fails("getaddrinfo ENOTFOUND a.com", "ENOTFOUND"), fails("not a public address"), fails("image too large")]) expect(await asked(f)).toBe(0); });
});
