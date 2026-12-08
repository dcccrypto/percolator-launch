import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PublicKey, type AccountInfo, type Connection } from "@solana/web3.js";
import { pushThenPoll, retainWsHeartbeat, wsHealthy, PUSH_SAFETY_POLL_MS } from "@/lib/accountPush";

function fakeConn() {
  let slotCb: (() => void) | null = null;
  const acct = new Map<number, (i: AccountInfo<Buffer>) => void>();
  let next = 1;
  const c = {
    onSlotChange: vi.fn((cb: () => void) => { slotCb = cb; return 99; }),
    removeSlotChangeListener: vi.fn(async () => { slotCb = null; }),
    onAccountChange: vi.fn((_k: PublicKey, cb: (i: AccountInfo<Buffer>) => void) => { const id = next++; acct.set(id, cb); return id; }),
    removeAccountChangeListener: vi.fn(async (id: number) => { acct.delete(id); }),
  };
  return {
    conn: c as unknown as Connection,
    raw: c,
    slot: () => slotCb?.(),
    push: (info: Partial<AccountInfo<Buffer>>) => acct.forEach((cb) => cb(info as AccountInfo<Buffer>)),
    subs: () => acct.size,
  };
}
const KEY = new PublicKey("11111111111111111111111111111111");

describe("accountPush", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("socket healthy: no fallback polling, pushes delivered, one safety read per PUSH_SAFETY_POLL_MS", async () => {
    const f = fakeConn();
    const read = vi.fn();
    const onPush = vi.fn();
    const stop = pushThenPoll({ connection: f.conn, keys: [KEY], onPush, read, fallbackMs: 3000 });
    expect(read).toHaveBeenCalledTimes(1); // initial read
    const beat = setInterval(() => f.slot(), 400);
    f.slot();
    for (let t = 0; t < 29; t++) await vi.advanceTimersByTimeAsync(1000);
    expect(read).toHaveBeenCalledTimes(1); // the old 3 s poll would have read ~9 more times
    f.push({ lamports: 5, data: Buffer.alloc(0) });
    expect(onPush).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(PUSH_SAFETY_POLL_MS);
    expect(read).toHaveBeenCalledTimes(2); // safety read
    clearInterval(beat);
    stop();
    expect(f.subs()).toBe(0);
    expect(f.raw.removeSlotChangeListener).toHaveBeenCalledTimes(1);
  });

  it("socket silent (negative control): falls back to the old cadence", async () => {
    const f = fakeConn();
    const read = vi.fn();
    const stop = pushThenPoll({ connection: f.conn, keys: [KEY], onPush: vi.fn(), read, fallbackMs: 3000 });
    await vi.advanceTimersByTimeAsync(9000);
    expect(read).toHaveBeenCalledTimes(4); // initial + 3 polls
    stop();
  });

  it("heartbeat is shared and ref-counted per connection; health expires", async () => {
    const f = fakeConn();
    const a = retainWsHeartbeat(f.conn);
    const b = retainWsHeartbeat(f.conn);
    expect(f.raw.onSlotChange).toHaveBeenCalledTimes(1);
    f.slot();
    expect(wsHealthy(f.conn)).toBe(true);
    await vi.advanceTimersByTimeAsync(3500);
    expect(wsHealthy(f.conn)).toBe(false);
    a();
    a(); // double release is a no-op
    expect(f.raw.removeSlotChangeListener).not.toHaveBeenCalled();
    b();
    expect(f.raw.removeSlotChangeListener).toHaveBeenCalledTimes(1);
  });

  it("no pushes after stop", () => {
    const f = fakeConn();
    const onPush = vi.fn();
    const stop = pushThenPoll({ connection: f.conn, keys: [KEY], onPush, read: vi.fn(), fallbackMs: 3000, initialRead: false });
    stop();
    f.push({ lamports: 1, data: Buffer.alloc(0) });
    expect(onPush).not.toHaveBeenCalled();
  });
});
