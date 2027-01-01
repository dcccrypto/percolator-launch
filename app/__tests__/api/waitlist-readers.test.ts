/** What the other readers of the list leave out: addresses that nobody confirmed. */
import { beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({ filters: [] as string[] }));
vi.mock("@/lib/admin-session", () => ({ requireAdminSession: async () => ({ ok: true }) }));
vi.mock("@/lib/waitlist/supabase", () => ({
  getWaitlistServiceSupabase: () => {
    const q: Record<string, unknown> = {
      or: (f: string) => (h.filters.push(f), q),
      then: (ok: (x: unknown) => unknown) => Promise.resolve({ count: 7, data: [], error: null }).then(ok),
    };
    for (const m of ["select", "eq", "is", "not", "limit"]) q[m] = () => q;
    return { from: () => q };
  },
}));

const pending = "source.is.null,source.neq.mainnet-2027";
const earlier = "source.is.null,source.not.in.(mainnet-2027,mainnet-2027-confirmed)";
beforeEach(() => {
  h.filters = [];
  vi.resetModules();
  vi.stubEnv("RESEND_API_KEY", "k");
});

describe("readers of the list", () => {
  it("the public count leaves them out, so entering an address does not move it", async () => {
    const { GET } = await import("@/app/api/waitlist/count/route");
    expect(await (await GET()).json()).toEqual({ count: 7 });
    expect(h.filters).toEqual([pending]);
  });

  it("a code's count moves for nobody on the mainnet list, confirmed or not", async () => {
    const { GET } = await import("@/app/api/waitlist/my-referrals/route");
    await GET(new Request("https://x/?code=AB23XYZ9"));
    expect(h.filters).toEqual([earlier]);
  });

  it("the referral-code mail goes to earlier sign-ups only: every query of it", async () => {
    const { GET, POST } = await import("@/app/api/admin/waitlist/backfill-emails/route");
    await GET(new Request("https://x/"));
    await POST(new Request("https://x/", { method: "POST" }));
    expect(h.filters).toEqual([earlier, earlier, earlier]);
  });
});
