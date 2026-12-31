// @vitest-environment node
/** resolveTokenLogo tells a source that could not be asked from one that has no picture of the token */
import { afterEach, expect, it, vi } from "vitest";
vi.mock("@/lib/feeds/dex-quota", () => ({ dexFetch: (u: string) => fetch(u) }));
import { resolveTokenLogo } from "@/lib/token-logo";
afterEach(() => vi.unstubAllGlobals());
const PIC = "https://img.example/a.png", none = () => new Response("{}", { status: 200 });
async function ask(gecko: () => Response, dex: () => Response) { const away = vi.fn(); vi.stubGlobal("fetch", async (u: string) => (u.includes("geckoterminal") ? gecko() : dex())); return { url: await resolveTokenLogo("Mint1", "1.2.3.4", away), away: away.mock.calls.length > 0 }; }
it("no picture at both, or a token they do not know: an answer", async () => {
  expect(await ask(none, none)).toEqual({ url: null, away: false }); expect(await ask(() => new Response("", { status: 404 }), none)).toEqual({ url: null, away: false });
});
it("one of them refuses, fails or is not reached: no answer; a picture from the other one counts all the same", async () => {
  for (const status of [429, 500, 503]) expect(await ask(() => new Response("", { status }), none)).toEqual({ url: null, away: true });
  expect(await ask(none, () => new Response("", { status: 429 }))).toEqual({ url: null, away: true }); expect(await ask(none, () => { throw new Error("quota"); })).toEqual({ url: null, away: true });
  expect((await ask(() => new Response("", { status: 429 }), () => Response.json({ pairs: [{ info: { imageUrl: PIC } }] }))).url).toBe(PIC);
});
