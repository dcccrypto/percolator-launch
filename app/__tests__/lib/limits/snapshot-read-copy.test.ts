// @vitest-environment node
import { afterEach, describe, expect, it, vi } from "vitest";
import { Keypair } from "@solana/web3.js";
import { SnapshotReadError, readTradeSnapshot } from "@/lib/v22/trade-snapshot";
import { resolveUserMessage } from "@/lib/limits/user-message";
import { NETWORK_BUSY_MESSAGE } from "@/lib/limits/copy";

const ctx = { surface: "trade" as const, side: "long" as const, symbol: "SOL" };
const resolve = (cause: unknown) => resolveUserMessage(new SnapshotReadError(cause), ctx);
const pk = () => Keypair.generate().publicKey;

afterEach(() => vi.useRealTimers());

describe("SnapshotReadError copy (cause kept in message)", () => {
  it("429 -> network busy", () => {
    const m = resolve(new Error("429 Too Many Requests"));
    expect(m.title).toBe("Network busy");
    expect(m.body).toBe(NETWORK_BUSY_MESSAGE);
    expect(m.body).not.toMatch(/may still have gone through/i);
  });
  it("Failed to fetch -> couldn't reach Solana", () => {
    const m = resolve(new TypeError("Failed to fetch"));
    expect(m.body).toBe("Couldn't reach Solana. Nothing was sent.");
    expect(m.body).not.toMatch(/may still have gone through/i);
  });
  it("market account missing -> page out of date", () => {
    const m = resolve(new Error("market account missing"));
    expect(m.title).toBe("Page out of date");
    expect(m.body).toContain("Nothing was sent");
    expect(m.body).not.toMatch(/may still have gone through/i);
  });
  it("market read timed out -> couldn't read the market", () => {
    const m = resolve(new Error("market read timed out"));
    expect(m.body).toBe("Couldn't read the market from Solana. Nothing was sent.");
    expect(m.body).not.toMatch(/may still have gone through/i);
  });
  it("end to end: readTradeSnapshot rejecting 429 twice resolves to the network-busy line", async () => {
    vi.useFakeTimers();
    const getMultipleAccountsInfoAndContext = vi.fn(async () => { throw new Error("429 Too Many Requests"); });
    const keys = { programId: pk(), market: pk(), taker: pk(), lp: pk(), matcherCtx: pk(), busyLp: null };
    const p = readTradeSnapshot({ getMultipleAccountsInfoAndContext } as never, keys, { withGuard: false });
    const caught = p.then(() => null, (e: unknown) => e);
    await vi.advanceTimersByTimeAsync(300);
    const err = await caught;
    expect(getMultipleAccountsInfoAndContext).toHaveBeenCalledTimes(2);
    expect(err).toBeInstanceOf(SnapshotReadError);
    const m = resolveUserMessage(err, ctx);
    expect(m.title).toBe("Network busy");
    expect(m.body).toBe(NETWORK_BUSY_MESSAGE);
    expect(m.body).not.toMatch(/may still have gone through/i);
  });
});
