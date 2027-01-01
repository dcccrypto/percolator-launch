/**
 * Leaving an email on percolator.trade, the mail with the confirm link, and the
 * button behind it: run through the route handlers against an in-memory table with
 * the live table's unique index on lower(email).
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import bs58 from "bs58";
import nacl from "tweetnacl";

type Row = Record<string, unknown> & { id: string };
const h = vi.hoisted(() => ({
  rows: [] as Record<string, unknown>[],
  dbDown: false,
  countDown: false,
  later: [] as (() => Promise<void>)[],
  sent: [] as { to: string; text: string; html: string; subject: string; replyTo?: string }[],
  resendError: null as null | { name: string },
  used: new Map<string, number>(),
  limitKeys: [] as string[],
  redis: "up" as "up" | "timeout" | "throws",
  human: true,
}));

vi.mock("next/server", async (orig) => ({
  ...(await orig<typeof import("next/server")>()),
  after: (fn: () => Promise<void>) => h.later.push(fn),
}));
vi.mock("resend", () => ({
  Resend: class {
    emails = {
      send: async (m: (typeof h.sent)[number]) => {
        if (h.resendError) return { data: null, error: h.resendError };
        h.sent.push(m);
        return { data: { id: "m" }, error: null };
      },
    };
  },
}));
vi.mock("@upstash/redis", () => ({ Redis: class {} }));
vi.mock("@upstash/ratelimit", () => ({
  Ratelimit: class {
    static slidingWindow = (max: number, window: string) => ({ max, window });
    constructor(private o: { limiter: { max: number }; prefix: string }) {}
    async limit(key: string) {
      if (h.redis === "throws") throw new Error("redis down");
      if (h.redis === "timeout") return { success: true, reason: "timeout" };
      const k = `${this.o.prefix}:${key}`;
      h.limitKeys.push(k);
      const n = (h.used.get(k) ?? 0) + 1;
      h.used.set(k, n);
      return { success: n <= this.o.limiter.max };
    }
    async resetUsedTokens(key: string) {
      h.used.delete(`${this.o.prefix}:${key}`);
    }
  },
}));
vi.mock("@/lib/waitlist/turnstile", () => ({
  verifyTurnstile: async () => (h.human ? { ok: true } : { ok: false, reason: "verification_failed" }),
}));
vi.mock("@/lib/privy-auth", () => ({ verifyPrivyAuth: async () => ({ ok: false }) }));
vi.mock("@/lib/waitlist/supabase", () => ({ getWaitlistServiceSupabase: () => table(), getWaitlistSupabase: () => table() }));

/** Just enough of supabase-js: insert, and select/update with filters. */
function table() {
  return {
    rpc: async (fn: string) => ({ data: fn === "waitlist_tier_for_referrer" ? 3 : null, error: null }),
    from: () => {
      const query = (patch: Record<string, unknown> | null) => {
        const tests: ((r: Record<string, unknown>) => boolean)[] = [];
        const run = () => {
          if (h.dbDown) return { data: null, count: null, error: { code: "57P03" } };
          const hit = h.rows.filter((r) => tests.every((t) => t(r)));
          if (patch) hit.forEach((r) => Object.assign(r, patch));
          return { data: hit[0] ?? null, count: h.countDown && counting ? null : hit.length, error: null };
        };
        let counting = false;
        const q = {
          select: (_c?: string, o?: { head?: boolean }) => ((counting = !!o?.head), q),
          eq: (c: string, v: unknown) => (tests.push((r) => r[c] === v), q),
          in: (c: string, v: unknown[]) => (tests.push((r) => v.includes(r[c])), q),
          neq: (c: string, v: unknown) => (tests.push((r) => r[c] !== v), q),
          gte: (c: string, v: string) => (tests.push((r) => !!r[c] && String(r[c]) >= v), q),
          filter: (c: string, op: string, v: string) => (tests.push((r) => op === "match" && new RegExp(v).test(String(r[c]))), q),
          is: (c: string, v: unknown) => (tests.push((r) => (r[c] ?? null) === v), q),
          maybeSingle: async () => run(),
          then: (ok: (x: unknown) => unknown) => Promise.resolve(run()).then(ok),
        };
        return q;
      };
      return {
        select: (c?: string, o?: { head?: boolean }) => query(null).select(c, o),
        update: (patch: Record<string, unknown>) => query(patch),
        insert: async (row: Record<string, unknown>) => {
          if (h.dbDown) return { error: { code: "57P03", details: String(row.email) } };
          if (h.rows.some((r) => r.email && String(r.email).toLowerCase() === row.email)) return { error: { code: "23505" } };
          h.rows.push({ id: crypto.randomUUID(), ...row });
          return { error: null };
        },
      };
    },
  };
}

// jsdom brings its own Uint8Array; tweetnacl wants the bytes to be of that kind.
const NodeEncoder = TextEncoder;
vi.stubGlobal("TextEncoder", class { encode = (s: string) => new Uint8Array(new NodeEncoder().encode(s)); });

const UA = "Mozilla/5.0 (iPhone; CPU iPhone OS 19_0 like Mac OS X) Safari/605.1.15";
const row = (email: string) => h.rows.find((r) => r.email === email) as Row;

async function press(body: Record<string, unknown>, ip = "203.0.113.1") {
  const { POST } = await import("@/app/api/waitlist/signup/route");
  const res = await POST(
    new Request("https://percolator.trade/api/waitlist/signup", {
      method: "POST",
      headers: { "user-agent": UA, "x-real-ip": ip },
      body: JSON.stringify({ dwell_ms: 5000, turnstile_token: "t", ...body }),
    }),
  );
  const answer = { status: res.status, body: await res.json() };
  while (h.later.length) await h.later.shift()!();
  return answer;
}
async function confirm(id: unknown) {
  const { POST } = await import("@/app/api/waitlist/confirm/route");
  return (await POST(new Request("https://percolator.trade/x", { method: "POST", body: JSON.stringify({ id }) }))).status;
}

beforeEach(() => {
  vi.resetModules();
  vi.unstubAllEnvs();
  Object.assign(h, { rows: [], dbDown: false, countDown: false, later: [], sent: [], resendError: null, used: new Map(), limitKeys: [], redis: "up", human: true });
  vi.stubEnv("UPSTASH_REDIS_REST_URL", "https://r");
  vi.stubEnv("UPSTASH_REDIS_REST_TOKEN", "t");
  vi.stubEnv("RESEND_API_KEY", "k");
  vi.stubEnv("WAITLIST_IP_SALT", "0123456789abcdef");
  for (const level of ["log", "warn", "error"] as const) vi.spyOn(console, level).mockImplementation(() => {});
});

describe("leaving an address", () => {
  it("needs no code: stores the address, marked as not confirmed, and mails the link", async () => {
    expect(await press({ email: " New@Example.com " })).toEqual({ status: 200, body: { ok: true, mail: "sent" } });
    expect(row("new@example.com").source).toBe("mainnet-2027");
    expect(h.sent).toHaveLength(1);
    expect(h.sent[0]!.to).toBe("new@example.com");
    expect(h.sent[0]!.text).toContain(`https://percolator.trade/waitlist/confirm#${row("new@example.com").id}`);
  });

  it("answers the same for an address that is on the list already, and mails it nothing", async () => {
    h.rows.push({ id: "old", email: "old@example.com", source: null, referral_code: "AB23XYZ9" });
    const known = await press({ email: "old@example.com" });
    const fresh = await press({ email: "new@example.com" });
    expect(known).toEqual(fresh);
    expect(h.sent.map((m) => m.to)).toEqual(["new@example.com"]);
    expect(h.rows[0]).toEqual({ id: "old", email: "old@example.com", source: null, referral_code: "AB23XYZ9" });
  });

  it("stores no raw network address, only the salted hash", async () => {
    await press({ email: "a@example.com" });
    expect(JSON.stringify(h.rows)).not.toContain("203.0.113.1");
    expect(row("a@example.com").ip_hash).toMatch(/^[0-9a-f]{64}$/);
  });

  it("the caller cannot choose the mark that means confirmed", async () => {
    await press({ email: "a@example.com", source: "mainnet-2027-confirmed" });
    expect(row("a@example.com").source).toBe("mainnet-2027");
  });

  it("a code brought along counts for its owner; a mistyped one does not stop anybody", async () => {
    await press({ email: "a@example.com", referred_by_code: "ab23xyz9" });
    expect(row("a@example.com")).toMatchObject({ referred_by_code: "AB23XYZ9", tier: 3 });
    expect((await press({ email: "b@example.com", referred_by_code: "nope" })).status).toBe(200);
    expect(row("b@example.com").referred_by_code).toBeUndefined();
  });

  it.each(["", "nobody", "a@b", "a@b.c d", "x<a@b.com>", "a,b@c.com", '"a"@b.com', "a@b.com>", "v..ictim@gmail.com", ".victim@gmail.com", "victim.@gmail.com"])(
    "refuses %j, stores and mails nothing",
    async (email) => {
      const r = await press({ email });
      expect(r.status).toBe(400);
      expect(r.body.reason).toBe("email");
      expect([h.rows.length, h.sent.length]).toEqual([0, 0]);
    },
  );

  it("refuses a throwaway provider", async () => {
    expect((await press({ email: "a@mailinator.com" })).body.reason).toBe("provider");
    expect(h.rows).toHaveLength(0);
  });

  it("refuses without the person check", async () => {
    h.human = false;
    expect((await press({ email: "a@example.com" })).body.captcha).toBe("verification_failed");
    expect(h.rows).toHaveLength(0);
  });

  it("says so when the list cannot be reached, and logs no address", async () => {
    h.dbDown = true;
    expect((await press({ email: "a@example.com" })).status).toBe(503);
    expect(h.sent).toHaveLength(0);
    expect(JSON.stringify(vi.mocked(console.error).mock.calls)).not.toContain("a@example.com");
  });
});

describe("limits on the mail to strangers", () => {
  it("one address gets one mail, however often it is entered", async () => {
    for (let i = 0; i < 4; i++) await press({ email: "a@example.com" }, `203.0.113.${i}`);
    expect(h.sent).toHaveLength(1);
  });

  it("two presses at the same moment send one mail", async () => {
    const { POST } = await import("@/app/api/waitlist/signup/route");
    const one = () =>
      POST(
        new Request("https://x/", {
          method: "POST",
          headers: { "user-agent": UA },
          body: JSON.stringify({ email: "a@example.com", dwell_ms: 5000 }),
        }),
      );
    await Promise.all([one(), one()]);
    await Promise.all(h.later.splice(0).map((f) => f()));
    expect(h.sent).toHaveLength(1);
  });

  it("one mailbox gets one mail under many spellings", async () => {
    for (const email of ["vic.tim@gmail.com", "victim+1@gmail.com", "v.i.c.t.i.m+2@googlemail.com"]) await press({ email });
    expect(h.sent).toHaveLength(1);
  });

  it("over the hourly cap: stored, no mail, and a known address reads the same", async () => {
    vi.stubEnv("WAITLIST_EMAIL_HOURLY_CAP", "1");
    await press({ email: "a@example.com" });
    const fresh = await press({ email: "b@example.com" });
    expect(fresh.body).toEqual({ ok: true, mail: "later" });
    expect(await press({ email: "a@example.com" })).toEqual(fresh);
    expect(row("b@example.com").source).toBe("mainnet-2027");
    expect(h.sent).toHaveLength(1);
  });

  it("many presses at the same moment do not pass the cap", async () => {
    vi.stubEnv("WAITLIST_EMAIL_HOURLY_CAP", "2");
    const { POST } = await import("@/app/api/waitlist/signup/route");
    const one = (i: number) =>
      POST(new Request("https://x/", { method: "POST", headers: { "user-agent": UA }, body: JSON.stringify({ email: `a${i}@example.com`, dwell_ms: 5000 }) }));
    await Promise.all([1, 2, 3, 4, 5].map(one));
    await Promise.all(h.later.splice(0).map((f) => f()));
    expect(h.sent.length).toBeLessThanOrEqual(2);
    // Whoever got none has given the claim back: the next try sends it.
    vi.stubEnv("WAITLIST_EMAIL_HOURLY_CAP", "500");
    for (const i of [1, 2, 3, 4, 5]) await press({ email: `a${i}@example.com` });
    expect(h.sent.map((m) => m.to).sort()).toEqual([1, 2, 3, 4, 5].map((i) => `a${i}@example.com`));
  });

  it("over the daily cap: no mail", async () => {
    vi.stubEnv("WAITLIST_EMAIL_DAILY_CAP", "1");
    await press({ email: "a@example.com" });
    expect((await press({ email: "b@example.com" })).body.mail).toBe("later");
  });

  it("no mail while the mails can not be counted; the address is kept", async () => {
    h.countDown = true;
    expect((await press({ email: "a@example.com" })).body).toEqual({ ok: true, mail: "later" });
    expect(h.rows).toHaveLength(1);
    expect(h.sent).toHaveLength(0);
    h.countDown = false;
    await press({ email: "a@example.com" });
    expect(h.sent).toHaveLength(1);
  });

  it("the mail does not need the counters of another service", async () => {
    vi.stubEnv("NODE_ENV", "production");
    h.redis = "throws";
    expect((await press({ email: "a@example.com" })).body.mail).toBe("sent");
    expect(h.sent).toHaveLength(1);
  });

  it("an hour later the cap is open again; after 30 days a mailbox can get another mail", async () => {
    vi.stubEnv("WAITLIST_EMAIL_HOURLY_CAP", "1");
    await press({ email: "a@example.com" });
    const ago = (h_: number) => new Date(Date.now() - h_ * 3600_000).toISOString();
    row("a@example.com").referral_code_emailed_at = ago(2);
    expect((await press({ email: "b@example.com" })).body.mail).toBe("sent");
    row("b@example.com").referral_code_emailed_at = ago(2);
    await press({ email: "a+1@example.com" });
    expect(h.sent).toHaveLength(2);
    row("a@example.com").referral_code_emailed_at = ago(31 * 24);
    await press({ email: "a+1@example.com" });
    expect(h.sent).toHaveLength(3);
  });

  it("the mailbox pattern takes its own spellings and nobody else's", async () => {
    const { mailboxPattern } = await import("@/lib/waitlist/mainnet-list");
    const hits = (of: string, other: string) => new RegExp(mailboxPattern(of)).test(other);
    expect(hits("a.b+x@gmail.com", "ab@googlemail.com")).toBe(true);
    expect(hits("a.b@x.com", "a.b+1@x.com")).toBe(true);
    for (const other of ["ab@x.com", "aXb@x.com", "xa.b@x.com", "a.b@xXcom", "a.bc@x.com"]) expect(hits("a.b@x.com", other)).toBe(false);
    expect(hits(".*@x.com", "anybody@x.com")).toBe(false);
    expect(hits("a|b@x.com", "b@x.com")).toBe(false);
  });

  it("a mail that was held back or refused goes out on the next try", async () => {
    h.resendError = { name: "rate_limit_exceeded" };
    await press({ email: "a@example.com" });
    expect(h.sent).toHaveLength(0);
    h.resendError = null;
    await press({ email: "a@example.com" });
    expect(h.sent).toHaveLength(1);
  });

  it("ten tries a day from one network; an IPv6 connection is one network", async () => {
    for (let i = 0; i < 10; i++) expect((await press({ email: `a${i}@example.com` }, `2001:db8:1:2::${i + 1}`)).status).toBe(200);
    expect((await press({ email: "b@example.com" }, "2001:db8:1:2:ffff::1")).status).toBe(429);
    expect((await press({ email: "b@example.com" }, "2001:db8:1:3::1")).status).toBe(200);
  });

  it.each(["timeout", "throws"] as const)("ten tries a day also while the counter %s", async (redis) => {
    h.redis = redis;
    for (let i = 0; i < 10; i++) expect((await press({ email: `a${i}@example.com` })).status).toBe(200);
    expect((await press({ email: "b@example.com" })).status).toBe(429);
  });

  it("no address in a limiter key", async () => {
    await press({ email: "a@example.com" });
    expect(h.limitKeys.join()).not.toMatch(/example|203\.0/);
  });
});

describe("somebody who signed up with a wallet before", () => {
  const signIn = async (known: boolean) => {
    const pair = nacl.sign.keyPair();
    const pubkey = bs58.encode(pair.publicKey);
    if (known) h.rows.push({ id: "w", pubkey, source: null, referral_code: "AB23XYZ9" });
    const message = `Joining the Percolator waitlist at ${new Date().toISOString()} | ${pubkey}`;
    const signature = bs58.encode(nacl.sign.detached(new TextEncoder().encode(message), pair.secretKey));
    return press({ pubkey, signature, message });
  };

  it("gets their code back", async () => {
    expect((await signIn(true)).body).toMatchObject({ ok: true, referral_code: "AB23XYZ9", returning: true });
  });

  it("another wallet is told where the field is, and is not added", async () => {
    const r = await signIn(false);
    expect([r.status, r.body.reason, h.rows.length, h.sent.length]).toEqual([404, "not_listed", 0, 0]);
  });
});

describe("the mail", () => {
  it("gives no date and no promise, and says what a stranger should do", async () => {
    await press({ email: "a@example.com" });
    for (const body of [h.sent[0]!.text, h.sent[0]!.html]) {
      expect(body).toMatch(/no date/);
      expect(body).toMatch(/audit comes first/);
      expect(body).toMatch(/Not you\? Then do nothing/);
      expect(body).toContain("contact@percolator.trade");
      expect(body).not.toContain("/pitch"); // the deck still names a quarter
      expect(body).not.toMatch(/Q[1-4]|202\d|soon|token|airdrop|reward|priority|early access/i);
    }
    expect(h.sent[0]!.replyTo).toBe("contact@percolator.trade");
  });

  it("the referral-code mail gives no date either", async () => {
    const { renderReferralCodeEmail } = await import("@/lib/waitlist/email-template");
    const { html, text } = renderReferralCodeEmail("AB23XYZ9");
    expect(html + text).not.toMatch(/Q[1-4] |202\d/);
  });
});

describe("the button behind the link", () => {
  it("confirms that row, again and again", async () => {
    await press({ email: "a@example.com" });
    const { id } = row("a@example.com");
    expect([await confirm(id), await confirm(id)]).toEqual([200, 200]);
    expect(row("a@example.com").source).toBe("mainnet-2027-confirmed");
  });

  it("touches nobody who signed up before, and knows no other id", async () => {
    const id = crypto.randomUUID();
    h.rows.push({ id, email: "old@example.com", source: "twitter" });
    expect(await confirm(id)).toBe(404);
    expect(h.rows[0]!.source).toBe("twitter");
    expect([await confirm(crypto.randomUUID()), await confirm("1 or 1=1"), await confirm(undefined)]).toEqual([404, 404, 404]);
  });

  it("says so when the list cannot be reached", async () => {
    h.dbDown = true;
    expect(await confirm(crypto.randomUUID())).toBe(503);
  });
});
