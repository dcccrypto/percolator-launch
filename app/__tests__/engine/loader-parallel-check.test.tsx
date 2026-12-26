/**
 * ui-polish-1223: the adapter loader asked the RPC for the genesis hash only AFTER the manifest download finished, one more serial round trip (~230 ms
 * through /api/rpc) in front of every page's first data. It now starts the check beside the download. Both are still awaited before the adapter is built.
 */
import { describe, it, expect, vi, afterEach } from "vitest";
import type { Connection } from "@solana/web3.js";
import { LEAN_GENESIS } from "@/lib/engine/cluster";
import { __setEngineForTest } from "@/lib/engine/config";
import { createEngineAdapter } from "@/lib/engine/loader";

afterEach(() => { __setEngineForTest(null); vi.unstubAllEnvs(); vi.unstubAllGlobals(); });

describe("createEngineAdapter ordering", () => {
  it("asks for the genesis hash while the manifest is still downloading", async () => {
    __setEngineForTest("lean");
    vi.stubEnv("NEXT_PUBLIC_LEAN_CLUSTER", "devnet"); vi.stubEnv("NEXT_PUBLIC_DEFAULT_NETWORK", "devnet");
    vi.stubEnv("NEXT_PUBLIC_LEAN_DEPLOYMENT", ""); vi.stubEnv("NEXT_PUBLIC_LEAN_DEPLOYMENT_URL", "https://example.invalid/m.json");
    let release!: (r: Response) => void;
    const fetching = new Promise<Response>((r) => { release = r; });
    vi.stubGlobal("fetch", vi.fn(() => fetching));
    const getGenesisHash = vi.fn(async () => LEAN_GENESIS.devnet);
    const p = createEngineAdapter({ getGenesisHash } as unknown as Connection);
    p.catch(() => {});
    await new Promise((r) => setTimeout(r, 20));
    expect(getGenesisHash).toHaveBeenCalledTimes(1); // before the manifest arrived
    release(new Response(JSON.stringify({ network: "mainnet-beta" }), { status: 200 }));
    await expect(p).rejects.toThrow(/manifest is for mainnet-beta/); // the manifest check still decides; the early rejection-free check does not leak
  });
  it("a wrong RPC is still refused, and a wrong manifest is reported first when both are wrong", async () => {
    __setEngineForTest("lean");
    vi.stubEnv("NEXT_PUBLIC_LEAN_CLUSTER", "devnet"); vi.stubEnv("NEXT_PUBLIC_DEFAULT_NETWORK", "devnet");
    const wrongRpc = { getGenesisHash: async () => LEAN_GENESIS["mainnet-beta"] } as unknown as Connection;
    await expect(createEngineAdapter(wrongRpc, { network: "mainnet-beta" })).rejects.toThrow(/manifest is for mainnet-beta/);
    await expect(createEngineAdapter(wrongRpc, { network: "devnet", coreRules: "rewrite-v1" })).rejects.toThrow(/RPC is not devnet/);
  });
});
