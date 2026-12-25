// @vitest-environment node
/** what a step reads before the wallet opens is asked again while the RPC is busy; a refusal is not, and a wait never ends in a prompt on a page the user left */
import { describe, expect, it, vi } from "vitest";
import { readAgain } from "@/lib/engine/addons/context";
import { isBusyError } from "@/lib/engine/friendly-error";

const BUSY = () => new Error('429 : {"jsonrpc":"2.0","error":{"code":-32429,"message":"Too many requests: the RPC is rate limited."}}');
const deps = () => { const waits: number[] = [], said: string[] = []; return { waits, said, d: { sleep: async (ms: number) => { waits.push(ms); }, onStatus: (m: string) => { said.push(m); } } }; };

describe("readAgain", () => {
  it("asks again while busy, says so, and gives the answer", async () => {
    const t = deps(), read = vi.fn().mockRejectedValueOnce(BUSY()).mockRejectedValueOnce(new Error("Upstream RPC request failed")).mockResolvedValue(7);
    expect(await readAgain(t.d, read)).toBe(7);
    expect(t.waits).toEqual([1_000, 2_000]);
    expect(t.said).toEqual(["The network is busy. Trying again…", "The network is busy. Trying again…", "Preparing…"]);
  });
  it("nothing to wait for: one read, no message", async () => {
    const t = deps();
    expect(await readAgain(t.d, async () => 1)).toBe(1);
    expect(t.said).toEqual([]);
  });
  it("gives up after 12 s with the busy error", async () => {
    const t = deps(), read = vi.fn(async () => { throw BUSY(); });
    await expect(readAgain(t.d, read)).rejects.toThrow(/429/);
    expect(read).toHaveBeenCalledTimes(5);
    expect(t.waits.reduce((a, b) => a + b, 0)).toBe(12_000);
  });
  it.each(["This market was opened before.", "custom program error: 0x12", "User rejected the request.", "Confirmation timeout (90s) \u2014 tx may still land. Check explorer: 5abc"])("not repeated: %s", async (m) => {
    const t = deps(), read = vi.fn(async () => { throw new Error(m); });
    await expect(readAgain(t.d, read)).rejects.toThrow(m);
    expect(read).toHaveBeenCalledTimes(1);
    expect(isBusyError(new Error(m))).toBe(false);
  });
  it("the user left during the wait: it ends, nothing is read or prepared any more", async () => {
    let left = false;
    const read = vi.fn(async () => { throw BUSY(); });
    await expect(readAgain({ sleep: async () => { left = true; }, stopped: () => left }, read)).rejects.toThrow(/429/);
    expect(read).toHaveBeenCalledTimes(1);
  });
});
