// @vitest-environment node
/**
 * gb-3 (review B, round 2): three addresses took all 12 wakes of every hour, for nothing: "one each" began at the 12th start of the hour, which is after the last wake. A wake is one for each
 * address an hour from the first one on, and the chain keeps it, so another server gives no second one.
 */
import { beforeEach, expect, it, vi } from "vitest";
import { resetCollectCache } from "@/lib/feeds/collect";
import { resetFeedLog } from "@/lib/feeds/feed-log";
import { deriveFeedKey, registerFeed, resetRegistrar, type Deps } from "@/lib/feeds/registrar";
import { RULES } from "@/lib/feeds/rules";
import { TICKET_SIZE } from "@/lib/feeds/pushfeed";
import { Chain, HOUR, NOW, World } from "../feeds/world";

let w: World, c: Chain, t = NOW;
beforeEach(() => { vi.spyOn(console, "error").mockImplementation(() => {}); resetCollectCache(); resetFeedLog(); resetRegistrar(); w = new World(); c = new Chain(); t = NOW; c.now = () => t; });
const deps = (): Deps => ({ conn: c.conn, admin: c.admin, ids: { program: c.program, set: c.set }, send: c.send, fetch: w.fetch, now: () => t });
const ask = (mint: string, ip: string, quote = false) => registerFeed(deps(), mint, ip, quote);
const priced = (mint: string) => c.accounts.get(deriveFeedKey(c.admin, c.set, mint).publicKey.toBase58())!.data.writeBigUInt64LE(BigInt(c.slot), 24);
/** `n` tokens whose feeds sleep, and one that is pushed */
const sleeping = async (n: number) => {
  const mints = Array.from({ length: n + 1 }, (_, i) => w.add({ symbol: `T${i}` }).mint); for (const [i, m] of mints.entries()) { c.fund(m); expect((await ask(m, `10.0.0.${i}`)).status).toBe("created"); priced(m); }
  return { mints: mints.slice(0, n), tick: () => { t += 2 * HOUR; c.slot += 18_000; c.balance = 5e9; resetCollectCache(); priced(mints[n]!); } };
};
/** another server: nothing of what this one remembers */
const server = () => { resetRegistrar(); resetFeedLog(); resetCollectCache(); };
const LATER = { status: "limited", error: expect.stringContaining("each visitor can do that once an hour") };

it("three addresses get three wakes, not twelve; everybody else still has theirs, and is told so before", async () => {
  const { mints, tick } = await sleeping(13);
  for (let hour = 0; hour < 2; hour++) {
    tick(); let woken = 0; const spent = c.spent;
    for (let i = 0; i < 12; i++) { const r = await ask(mints[i]!, `6.6.6.${Math.floor(i / 4)}`); if (r.status === "woken") woken++; else expect(r).toMatchObject(LATER); }
    expect(woken).toBe(3); expect(c.spent - spent).toBeLessThanOrEqual(3 * 4 * (TICKET_SIZE + 128) * 6_960);
    expect((await ask(mints[12]!, "1.1.1.1", true)).status).toBe("asleep"); expect((await ask(mints[12]!, "1.1.1.1")).status).toBe("woken");
  }
});
it("another server gives the same address no second one, in the quote or the press, also at the same moment", async () => {
  const { mints, tick } = await sleeping(4); tick();
  expect((await ask(mints[0]!, "6.6.6.6")).status).toBe("woken"); server();
  expect(await ask(mints[1]!, "6.6.6.6", true)).toMatchObject({ ...LATER, retryAfterSec: 55 * 60 }); expect(await ask(mints[1]!, "6.6.6.6")).toMatchObject(LATER);
  server(); expect((await Promise.all([1, 2, 3].map((i) => ask(mints[i]!, "7.7.7.7")))).filter((r) => r.status === "woken")).toHaveLength(1);
  t += HOUR; expect((await ask(mints[1]!, "6.6.6.6")).status).toBe("woken"); // the next hour
});
it("a node that is behind does not show the first one yet: the server that gave it knows, and sends nothing more", async () => {
  const { mints, tick } = await sleeping(2); tick(); const before = new Map(c.accounts), now = c.conn.getMultipleAccountsInfo; expect((await ask(mints[0]!, "a")).status).toBe("woken"); let sends = 0;
  const behind = Object.assign(Object.create(c.conn), { getMultipleAccountsInfo: async (...a: Parameters<typeof now>) => { const all = c.accounts; c.accounts = before; try { return await now(...a); } finally { c.accounts = all; } } }) as typeof c.conn;
  const r = await registerFeed({ ...deps(), conn: behind, send: (...a) => { sends++; return c.send(...a); } }, mints[1]!, "a"); expect(r).toMatchObject(LATER); expect(sends).toBe(0);
});
it("who asks again for the feed they woke goes on with it: it is not a second wake", async () => {
  const { mints, tick } = await sleeping(1); tick();
  expect((await ask(mints[0]!, "a")).status).toBe("woken"); const n = c.sent.length;
  t += 20 * 60_000; server(); expect((await ask(mints[0]!, "a", true)).status).toBe("ready"); expect((await ask(mints[0]!, "a")).status).toBe("ready"); expect(c.sent).toHaveLength(n);
});
it("somebody who had their wake can still have a new feed", async () => {
  const { mints, tick } = await sleeping(1); tick(); await ask(mints[0]!, "a"); const m = w.add().mint; c.fund(m); expect((await ask(m, "a")).status).toBe("created");
});
it("the chain does not show who asked", async () => {
  const { mints, tick } = await sleeping(1); tick(); await ask(mints[0]!, "203.0.113.77");
  const seen = Buffer.concat(c.sent.at(-1)!.tx.instructions.map((i) => i.data)).toString("utf8"); expect(seen).toMatch(/c:[\w-]{11}:\d+/); expect(seen).not.toContain("203.0.113");
  expect(RULES.devnet.oneWakeEach && RULES.mainnet.oneWakeEach).toBe(true);
});
