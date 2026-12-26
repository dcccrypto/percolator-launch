/** Three panels carry the faucet's button: they ask once whether it is on. */
import { describe, it, expect, vi } from "vitest";
import { renderHook, waitFor } from "@testing-library/react";

import { useLeanFaucet } from "@/hooks/lean/useLeanFaucet";

describe("useLeanFaucet", () => {
  it("shares one request between panels that ask at the same moment, and asks anew later", async () => {
    const fetcher = vi.fn(async () => ({ ok: true, json: async () => ({ enabled: true }) })) as unknown as typeof fetch;
    const a = renderHook(() => [useLeanFaucet(null, null, fetcher), useLeanFaucet(null, null, fetcher), useLeanFaucet(null, null, fetcher)]);
    await waitFor(() => expect(a.result.current.map((f) => f.enabled)).toEqual([true, true, true]));
    expect(fetcher).toHaveBeenCalledTimes(1);
    const b = renderHook(() => useLeanFaucet("W", null, fetcher));
    await waitFor(() => expect(b.result.current.enabled).toBe(true));
    expect(fetcher).toHaveBeenCalledTimes(2);
  });
});
