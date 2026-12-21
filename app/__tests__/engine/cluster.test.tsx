// @vitest-environment happy-dom
/**
 * Cluster switching by environment only, failing closed (lib/engine/cluster.ts): an app built for mainnet-beta refuses a devnet manifest / RPC and the other way round,
 * shows the cluster badge, and the devnet faucet cannot be enabled with a mainnet manifest.
 */
import { describe, it, expect, afterEach, vi } from "vitest";
import { render, screen, cleanup } from "@testing-library/react";
import { Connection, Keypair, type Connection as Conn } from "@solana/web3.js";
import { TOKEN_PROGRAM_ID } from "@solana/spl-token";
import devnetStack from "./fixtures/stack-manifest.devnet.public.json";
import { ClusterMismatchError, LEAN_GENESIS, assertConnectionCluster, assertManifestCluster, leanCluster, normalizeLeanCluster } from "@/lib/engine/cluster";
import { __setEngineForTest } from "@/lib/engine/config";
import { createEngineAdapter } from "@/lib/engine/loader";
import { loadAddonDeployment } from "@/lib/engine/addons/deployment";
import { ClusterBadge } from "@/components/lean/ClusterBadge";
import { indexerUrl } from "@/components/lean/HistoryPanel";
import { findPublicRpcKeyLeaks } from "@/lib/public-env-guard";
import { DEVNET_GENESIS_HASH } from "@/lib/server-sol-faucet";
import { claim, clusterAllowsFaucet, faucetEnabled, resetFaucetLimiter, resetGlobalCap } from "@/app/api/lean/faucet/core";

afterEach(() => { cleanup(); __setEngineForTest(null); vi.unstubAllEnvs(); vi.unstubAllGlobals(); resetFaucetLimiter(); resetGlobalCap(); });

const DEV = () => structuredClone(devnetStack) as Record<string, any>;
/** a complete mainnet-beta manifest: the devnet stack with the mainnet cluster constants */
const MAIN = (o: Record<string, unknown> = {}) => ({ ...DEV(), network: "mainnet-beta", genesisHash: LEAN_GENESIS["mainnet-beta"], pythFeeds: Object.fromEntries(Object.entries(DEV().pythFeeds).map(([k, v]: [string, any]) => [k, { ...v, mode: "mainnet-sponsored" }])), ...o });
/** the test environment sets NEXT_PUBLIC_DEFAULT_NETWORK=devnet (vitest.config.ts): a build is configured by both names, and they must agree */
const setCluster = (c: "devnet" | "mainnet-beta" | "local" | ""): void => { vi.stubEnv("NEXT_PUBLIC_LEAN_CLUSTER", c); vi.stubEnv("NEXT_PUBLIC_DEFAULT_NETWORK", c === "mainnet-beta" ? "mainnet" : c === "local" ? "" : c); };
const conn = (g: string) => ({ getGenesisHash: async () => g }) as unknown as Conn;

describe("which cluster this build is for", () => {
  it("NEXT_PUBLIC_LEAN_CLUSTER, else NEXT_PUBLIC_DEFAULT_NETWORK, else devnet; a conflict throws", () => {
    expect(leanCluster({})).toBe("devnet");
    expect(leanCluster({ net: "mainnet" })).toBe("mainnet-beta");
    expect(leanCluster({ lean: "mainnet-beta" })).toBe("mainnet-beta");
    expect(leanCluster({ lean: " Mainnet ", net: "mainnet" })).toBe("mainnet-beta");
    expect(leanCluster({ lean: "local" })).toBe("local");
    expect(() => leanCluster({ lean: "mainnet-beta", net: "devnet" })).toThrow(ClusterMismatchError);
    expect(() => leanCluster({ lean: "moon" })).toThrow(/devnet \| mainnet-beta \| local/);
    expect(normalizeLeanCluster("MAINNET")).toBe("mainnet-beta");
    vi.stubEnv("NEXT_PUBLIC_LEAN_CLUSTER", "mainnet-beta"); vi.stubEnv("NEXT_PUBLIC_DEFAULT_NETWORK", "");
    expect(leanCluster()).toBe("mainnet-beta"); // the default argument reads the process environment
  });
});

describe("manifest vs cluster", () => {
  it("a manifest naming BOTH network and cluster is checked on both keys (review note)", () => {
    const m = { ...DEV(), network: "devnet", cluster: "mainnet-beta" } as Record<string, unknown>;
    expect(() => assertManifestCluster(m, "devnet")).toThrow(ClusterMismatchError);
    expect(() => assertManifestCluster({ ...DEV(), network: "devnet", cluster: "devnet" }, "devnet")).not.toThrow();
  });
  it("a devnet build takes a devnet manifest (and one that names no network) and refuses a mainnet one", () => {
    expect(() => assertManifestCluster(DEV(), "devnet")).not.toThrow();
    const unnamed = DEV(); delete unnamed.network; delete unnamed.genesisHash;
    expect(() => assertManifestCluster(unnamed, "devnet")).not.toThrow();
    expect(() => assertManifestCluster(MAIN(), "devnet")).toThrow(/build is for devnet but the manifest is for mainnet-beta/);
    expect(() => assertManifestCluster({ ...DEV(), genesisHash: LEAN_GENESIS["mainnet-beta"] }, "devnet")).toThrow(/genesisHash is not devnet's/);
  });
  it("a mainnet build refuses a devnet manifest, a missing network or genesis, UNSET values and mock modes", () => {
    expect(() => assertManifestCluster(MAIN(), "mainnet-beta")).not.toThrow();
    expect(() => assertManifestCluster(DEV(), "mainnet-beta")).toThrow(/build is for mainnet-beta but the manifest is for devnet/);
    const noNet = MAIN(); delete (noNet as any).network;
    expect(() => assertManifestCluster(noNet, "mainnet-beta")).toThrow(/names no network/);
    expect(() => assertManifestCluster(MAIN({ genesisHash: undefined }), "mainnet-beta")).toThrow(/no genesisHash/);
    expect(() => assertManifestCluster(MAIN({ genesisHash: LEAN_GENESIS.devnet }), "mainnet-beta")).toThrow(/genesisHash is not mainnet-beta's/);
    expect(() => assertManifestCluster(MAIN({ funder: "UNSET" }), "mainnet-beta")).toThrow(/UNSET value\(s\) \(first: funder\)/);
    const ph = MAIN(); ph.programs.launcher.id = "<from deploy plan>";
    expect(() => assertManifestCluster(ph, "mainnet-beta")).toThrow(/programs\.launcher\.id/);
    const mock = MAIN(); mock.pythFeeds.SOL.mode = "mock";
    expect(() => assertManifestCluster(mock, "mainnet-beta")).toThrow(/mock mode \(pythFeeds\.SOL\.mode\)/);
    expect(() => assertManifestCluster("x", "mainnet-beta")).toThrow(/not an object/);
    expect(() => assertManifestCluster({ ...MAIN(), network: "moon" }, "mainnet-beta")).toThrow(/unknown network/);
  });
  it("Toly's v2 manifest names its cluster in `cluster`", () => {
    expect(() => assertManifestCluster({ abi: "v2", cluster: "devnet" }, "devnet")).not.toThrow();
    expect(() => assertManifestCluster({ abi: "v2", cluster: "devnet" }, "mainnet-beta")).toThrow(/is for devnet/);
    expect(() => assertManifestCluster({ abi: "v2", cluster: "mainnet" }, "devnet")).toThrow(/is for mainnet-beta/);
  });
  it("local: neither public genesis hash; a devnet manifest is refused", () => {
    expect(() => assertManifestCluster({ network: "local", genesisHash: "HfEczkDYAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA" }, "local")).not.toThrow();
    expect(() => assertManifestCluster({ network: "local", genesisHash: LEAN_GENESIS.devnet }, "local")).toThrow(/genesisHash is not local's/);
    expect(() => assertManifestCluster(DEV(), "local")).toThrow(/is for devnet/);
  });
});

describe("the RPC the app reads through is the build's cluster", () => {
  it("devnet / mainnet / local, both directions; an unanswered check refuses", async () => {
    await expect(assertConnectionCluster(conn(LEAN_GENESIS.devnet), "devnet")).resolves.toBeUndefined();
    await expect(assertConnectionCluster(conn(LEAN_GENESIS["mainnet-beta"]), "mainnet-beta")).resolves.toBeUndefined();
    await expect(assertConnectionCluster(conn(LEAN_GENESIS.devnet), "mainnet-beta")).rejects.toThrow(/RPC is not mainnet-beta/);
    await expect(assertConnectionCluster(conn(LEAN_GENESIS["mainnet-beta"]), "devnet")).rejects.toThrow(/RPC is not devnet/);
    await expect(assertConnectionCluster(conn("HfEczkDY"), "local")).resolves.toBeUndefined();
    await expect(assertConnectionCluster(conn(LEAN_GENESIS.devnet), "local")).rejects.toThrow(/RPC is not local/);
    await expect(assertConnectionCluster({ getGenesisHash: async () => { throw new Error("429"); } } as unknown as Conn, "devnet")).rejects.toThrow(/did not answer the cluster check/);
  });
});

describe("the engine loader refuses a mis-pointed deployment before building the adapter", () => {
  it("mainnet build + devnet manifest; devnet build + mainnet manifest; wrong RPC", async () => {
    __setEngineForTest("lean");
    setCluster("mainnet-beta");
    await expect(createEngineAdapter(conn(LEAN_GENESIS["mainnet-beta"]), DEV())).rejects.toThrow(/build is for mainnet-beta but the manifest is for devnet/);
    setCluster("devnet");
    await expect(createEngineAdapter(conn(LEAN_GENESIS.devnet), MAIN())).rejects.toThrow(/build is for devnet but the manifest is for mainnet-beta/);
    // right manifest, wrong RPC
    await expect(createEngineAdapter(conn(LEAN_GENESIS["mainnet-beta"]), DEV())).rejects.toThrow(/RPC is not devnet/);
    setCluster("mainnet-beta");
    await expect(createEngineAdapter(conn(LEAN_GENESIS.devnet), MAIN())).rejects.toThrow(/RPC is not mainnet-beta/);
  });
  it("devnet build + devnet manifest + devnet RPC builds the adapter as before", async () => {
    __setEngineForTest("lean");
    setCluster("devnet");
    const a = await createEngineAdapter(new Connection("http://127.0.0.1:1"), DEV()).catch((e) => e);
    // the connection above does not answer getGenesisHash: refused by the cluster check (not by the manifest)
    expect(String(a.message)).toMatch(/did not answer the cluster check/);
    const ok = { getGenesisHash: async () => LEAN_GENESIS.devnet } as unknown as Conn;
    const adapter = await createEngineAdapter(ok, DEV());
    expect(adapter.kind).toBe("lean");
  });
  it("the add-on loader refuses another cluster's stack manifest (inline and over HTTP)", async () => {
    setCluster("mainnet-beta");
    vi.stubEnv("NEXT_PUBLIC_LEAN_ADDONS", JSON.stringify(DEV()));
    await expect(loadAddonDeployment()).rejects.toThrow(/build is for mainnet-beta but the manifest is for devnet/);
    vi.stubEnv("NEXT_PUBLIC_LEAN_ADDONS", "");
    vi.stubEnv("NEXT_PUBLIC_LEAN_DEPLOYMENT_URL", "https://example.invalid/m.json");
    const f = (async () => ({ ok: true, json: async () => DEV() })) as unknown as typeof fetch;
    await expect(loadAddonDeployment(f)).rejects.toThrow(/is for devnet/);
    setCluster("devnet");
    expect((await loadAddonDeployment(f))?.launcher).toBeTruthy();
  });
});

describe("cluster badge", () => {
  it("shows the build's cluster, marks mainnet as real funds, reports a config conflict", () => {
    setCluster("mainnet-beta");
    render(<ClusterBadge />);
    expect(screen.getByTestId("lean-cluster-badge").textContent).toBe("MAINNET-BETA");
    expect(screen.getByTestId("lean-cluster-badge").getAttribute("title")).toBe("Real funds");
    cleanup();
    setCluster("");
    render(<ClusterBadge />);
    expect(screen.getByTestId("lean-cluster-badge").textContent).toBe("DEVNET");
    cleanup();
    vi.stubEnv("NEXT_PUBLIC_LEAN_CLUSTER", "mainnet-beta"); vi.stubEnv("NEXT_PUBLIC_DEFAULT_NETWORK", "devnet");
    render(<ClusterBadge />);
    expect(screen.getByTestId("lean-cluster-badge").getAttribute("data-cluster")).toBe("invalid");
    cleanup();
    render(<ClusterBadge cluster="local" />);
    expect(screen.getByTestId("lean-cluster-badge").textContent).toBe("LOCAL");
  });
});

describe("indexer url and public env", () => {
  it("a mainnet build takes an https indexer only (loopback http excepted)", () => {
    expect(indexerUrl("http://idx.example", "devnet")).toBe("http://idx.example");
    expect(indexerUrl("http://idx.example", "mainnet-beta")).toBeNull();
    expect(indexerUrl("https://idx.example/", "mainnet-beta")).toBe("https://idx.example");
    expect(indexerUrl("http://127.0.0.1:8791", "mainnet-beta")).toBe("http://127.0.0.1:8791");
    expect(indexerUrl("http://localhost.evil.example", "mainnet-beta")).toBeNull();
    expect(indexerUrl("", "mainnet-beta")).toBeNull();
  });
  it("no key can be a NEXT_PUBLIC_* value of the Lean switches: the build strips it", () => {
    const leaks = findPublicRpcKeyLeaks({
      NEXT_PUBLIC_LEAN_RPC_URL: "https://mainnet.helius-rpc.com/?api-key=abcdef123456",
      NEXT_PUBLIC_LEAN_DEPLOYMENT_URL: "https://x.example/m.json?token=abc",
      NEXT_PUBLIC_LEAN_INDEXER_URL: "https://user:pw@idx.example",
      NEXT_PUBLIC_LEAN_CLUSTER: "mainnet-beta",
      NEXT_PUBLIC_HERMES_API_KEY: "k",
    });
    expect(leaks.map((l) => l.name)).toEqual(expect.arrayContaining(["NEXT_PUBLIC_LEAN_RPC_URL", "NEXT_PUBLIC_LEAN_INDEXER_URL", "NEXT_PUBLIC_HERMES_API_KEY"]));
    expect(leaks.map((l) => l.name)).not.toContain("NEXT_PUBLIC_LEAN_CLUSTER");
  });
});

describe("the faucet is impossible to enable with a mainnet cluster or manifest", () => {
  const key = Keypair.generate(), wallet = Keypair.generate().publicKey.toBase58(), mint = Keypair.generate().publicKey;
  const mintData = () => { const b = Buffer.alloc(82); b.writeUInt32LE(1, 0); key.publicKey.toBuffer().copy(b, 4); b.writeUInt8(6, 44); b.writeUInt8(1, 45); return b; };
  /** a DEVNET rpc that would let the old genesis-only gate through, and a valid mint the key controls */
  const devnetRpc = () => ({ getGenesisHash: async () => DEVNET_GENESIS_HASH, getAccountInfo: async () => ({ data: mintData(), owner: TOKEN_PROGRAM_ID, lamports: 1, executable: false }) }) as unknown as Conn;
  const send = vi.fn(async () => "sig");

  it("devnet build: enabled with the key (as before)", async () => {
    setCluster("devnet");
    expect(clusterAllowsFaucet()).toBe(true);
    expect(await faucetEnabled(devnetRpc(), key)).toBe(true);
    expect((await claim(devnetRpc(), key, wallet, mint.toBase58(), send, 1000)).ok).toBe(true);
  });
  it("mainnet build (LEAN_CLUSTER or DEFAULT_NETWORK): off and every claim refused, even with the key file and a devnet RPC", async () => {
    for (const [name, value] of [["NEXT_PUBLIC_LEAN_CLUSTER", "mainnet-beta"], ["NEXT_PUBLIC_LEAN_CLUSTER", "mainnet"], ["NEXT_PUBLIC_DEFAULT_NETWORK", "mainnet"]] as const) {
      vi.stubEnv("NEXT_PUBLIC_LEAN_CLUSTER", ""); vi.stubEnv("NEXT_PUBLIC_DEFAULT_NETWORK", "");
      vi.stubEnv(name, value);
      send.mockClear(); resetFaucetLimiter();
      expect(clusterAllowsFaucet()).toBe(false);
      expect(await faucetEnabled(devnetRpc(), key)).toBe(false);
      expect(await claim(devnetRpc(), key, wallet, mint.toBase58(), send, 1000)).toMatchObject({ ok: false, status: 503, error: "faucet is off" });
      expect(send).not.toHaveBeenCalled();
    }
  });
  it("a mainnet manifest inlined into a devnet-configured build also turns it off; a conflicting cluster config does too", async () => {
    setCluster("devnet");
    vi.stubEnv("NEXT_PUBLIC_LEAN_DEPLOYMENT", JSON.stringify(MAIN()));
    expect(clusterAllowsFaucet()).toBe(false);
    expect(await faucetEnabled(devnetRpc(), key)).toBe(false);
    vi.stubEnv("NEXT_PUBLIC_LEAN_DEPLOYMENT", JSON.stringify({ network: "devnet", genesisHash: LEAN_GENESIS["mainnet-beta"] }));
    expect(clusterAllowsFaucet()).toBe(false);
    vi.stubEnv("NEXT_PUBLIC_LEAN_DEPLOYMENT", JSON.stringify(DEV()));
    expect(clusterAllowsFaucet()).toBe(true);
    vi.stubEnv("NEXT_PUBLIC_LEAN_DEPLOYMENT", "{not json");
    expect(clusterAllowsFaucet()).toBe(false);
    vi.stubEnv("NEXT_PUBLIC_LEAN_DEPLOYMENT", ""); vi.stubEnv("NEXT_PUBLIC_LEAN_CLUSTER", "mainnet-beta"); vi.stubEnv("NEXT_PUBLIC_DEFAULT_NETWORK", "devnet");
    expect(clusterAllowsFaucet()).toBe(false);
  });
  it("the client hook never asks the server on a non-devnet build", async () => {
    const { renderHook, waitFor } = await import("@testing-library/react");
    const { useLeanFaucet } = await import("@/hooks/lean/useLeanFaucet");
    const f = vi.fn(async () => ({ json: async () => ({ enabled: true }) })) as unknown as typeof fetch;
    setCluster("mainnet-beta");
    const m = renderHook(() => useLeanFaucet("W", "M", f));
    await new Promise((r) => setTimeout(r, 20));
    expect(m.result.current.enabled).toBe(false); expect(f).not.toHaveBeenCalled();
    await m.result.current.claim(); expect(f).not.toHaveBeenCalled();
    m.unmount();
    setCluster("devnet");
    const d = renderHook(() => useLeanFaucet("W", "M", f));
    await waitFor(() => expect(d.result.current.enabled).toBe(true));
  });
});
