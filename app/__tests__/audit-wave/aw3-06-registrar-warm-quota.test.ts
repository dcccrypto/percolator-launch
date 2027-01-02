// @vitest-environment node
import { afterEach, describe, expect, it, vi } from "vitest";
import { Keypair, PublicKey, type Connection } from "@solana/web3.js";
import { warmFeed, registerFeed, resetRegistrar, MAX_REJECTIONS, WARM_PER_IP } from "@/lib/feeds/registrar";
import { resetFeedLog } from "@/lib/feeds/feed-log";
import { resetCollectCache } from "@/lib/feeds/collect";
import { ServerTxNotSentError } from "@/lib/server-rpc";
import type { FeedEvent } from "@/lib/feeds/user-policy";

afterEach(() => {
  resetRegistrar();
  resetFeedLog();
  resetCollectCache();
  vi.restoreAllMocks();
});

const mkEvent = (): FeedEvent => ({
  pf: 1,
  op: "feed",
  f: Keypair.generate().publicKey.toBase58(),
  m: Keypair.generate().publicKey.toBase58(),
  s: "TEST",
  d: 6,
  u: -6,
  p: [["ps", Keypair.generate().publicKey.toBase58(), "SOL"]],
  t: "standard",
  g: [],
});

describe("aw3-06: registrar warmFeed low-balance quota leak", () => {
  it("repro: warmFeed low admin balance leaks WARM_PER_IP quota even though 0 transactions were sent", async () => {
    const admin = Keypair.generate();
    const ids = { program: Keypair.generate().publicKey, set: Keypair.generate().publicKey };
    const conn = { getBalance: vi.fn(async () => 0) } as unknown as Connection;
    const send = vi.fn(async () => "sig");

    // Admin briefly low on SOL: WARM_PER_IP calls abort without sending anything
    for (let i = 0; i < WARM_PER_IP; i++) {
      expect(await warmFeed({ conn, admin, ids, send }, mkEvent(), "203.0.113.10")).toBe(false);
    }
    expect(send).toHaveBeenCalledTimes(0);

    // Admin is topped up -> next warm note from the same IP should succeed!
    (conn.getBalance as any).mockResolvedValue(10_000_000_000);
    const ok = await warmFeed({ conn, admin, ids, send }, mkEvent(), "203.0.113.10");
    expect(ok).toBe(true);
    expect(send).toHaveBeenCalledTimes(1);
  });

  it("control: when send throws ServerTxNotSentError, warmFeed releases the quota so the next mint succeeds", async () => {
    const admin = Keypair.generate();
    const ids = { program: Keypair.generate().publicKey, set: Keypair.generate().publicKey };
    const conn = { getBalance: vi.fn(async () => 10_000_000_000) } as unknown as Connection;
    const send = vi.fn(async () => { throw new ServerTxNotSentError(new Error("429 Too Many Requests")); });

    for (let i = 0; i < WARM_PER_IP; i++) {
      expect(await warmFeed({ conn, admin, ids, send }, mkEvent(), "203.0.113.11")).toBe(false);
    }
    send.mockResolvedValue("sig-ok");
    expect(await warmFeed({ conn, admin, ids, send }, mkEvent(), "203.0.113.11")).toBe(true);
  });
});
