// @vitest-environment happy-dom
/**
 * AUDIT premainnet-audit M-1 / M-2. A manifest is served data; its self-declared network and genesis hash do not say which programs, Dex and quote mint
 * the wallet signs against. A mainnet-beta build must pin them at build time (NEXT_PUBLIC_LEAN_PIN) and refuse a manifest that differs (M-1), and the
 * cluster / UNSET / mock checks must run on every manifest shape, including a plain add-ons JSON (M-2).
 */
import { describe, it, expect, afterEach, vi } from "vitest";
import { Keypair, type Connection as Conn } from "@solana/web3.js";
import devnetStack from "./fixtures/stack-manifest.devnet.public.json";
import { LEAN_GENESIS } from "@/lib/engine/cluster";
import { __setEngineForTest } from "@/lib/engine/config";
import { createEngineAdapter, leanManifestOf } from "@/lib/engine/loader";
import { loadAddonDeployment } from "@/lib/engine/addons/deployment";

afterEach(() => { __setEngineForTest(null); vi.unstubAllEnvs(); });

const DEV = () => structuredClone(devnetStack) as Record<string, any>;
const MAIN = () => ({ ...DEV(), network: "mainnet-beta", genesisHash: LEAN_GENESIS["mainnet-beta"] }) as Record<string, any>;
const setCluster = (c: "devnet" | "mainnet-beta") => { vi.stubEnv("NEXT_PUBLIC_LEAN_CLUSTER", c); vi.stubEnv("NEXT_PUBLIC_DEFAULT_NETWORK", c === "mainnet-beta" ? "mainnet" : "devnet"); };
const conn = (g: string) => ({ getGenesisHash: async () => g }) as unknown as Conn;
const rnd = () => Keypair.generate().publicKey.toBase58();

/** the pin an operator would compile in for manifest `m` (its own program ids, Dex and quote mint) */
async function pinOf(m: unknown, extra: Record<string, unknown> = {}) {
  const { deploymentFromManifest } = await import("@percolator/lean");
  const d = deploymentFromManifest(leanManifestOf(m));
  return JSON.stringify({ programs: Object.fromEntries(Object.entries(d.programs).map(([k, v]) => [k, v.toBase58()])), dex: d.dex.toBase58(), quoteMint: d.quoteMint.toBase58(), ...extra });
}

describe("M-1: the build pins the program ids, Dex and quote mint (mainnet-beta)", () => {
  it("a mainnet build with NO pin refuses a manifest that merely declares the right network and genesis hash", async () => {
    __setEngineForTest("lean"); setCluster("mainnet-beta");
    await expect(createEngineAdapter(conn(LEAN_GENESIS["mainnet-beta"]), MAIN())).rejects.toThrow(/NEXT_PUBLIC_LEAN_PIN/);
  });
  it("with the pin, the genuine manifest builds; swapped program ids, Dex or quote mint are refused", async () => {
    __setEngineForTest("lean"); setCluster("mainnet-beta");
    vi.stubEnv("NEXT_PUBLIC_LEAN_PIN", await pinOf(MAIN()));
    const ok = conn(LEAN_GENESIS["mainnet-beta"]);
    expect((await createEngineAdapter(ok, MAIN())).kind).toBe("lean");
    const swappedProg = MAIN(); swappedProg.legacy.percolator = rnd(); // the Core program the adapter uses (legacy block of a stack manifest)
    await expect(createEngineAdapter(ok, swappedProg)).rejects.toThrow(/percolator program .* is not the pinned one/);
    const swappedDex = MAIN(); swappedDex.dex = rnd(); if (swappedDex.legacy) swappedDex.legacy.dex = swappedDex.dex;
    await expect(createEngineAdapter(ok, swappedDex)).rejects.toThrow(/Dex .* is not the pinned one/);
    const swappedMint = MAIN(); swappedMint.usdc = rnd(); if (swappedMint.legacy) swappedMint.legacy.usdc = swappedMint.usdc;
    await expect(createEngineAdapter(ok, swappedMint)).rejects.toThrow(/quote mint .* is not the pinned one/);
  });
  it("the quote mint of a mainnet build is native USDC unless the pin names another", async () => {
    __setEngineForTest("lean"); setCluster("mainnet-beta");
    const p = JSON.parse(await pinOf(MAIN())); delete p.quoteMint;
    vi.stubEnv("NEXT_PUBLIC_LEAN_PIN", JSON.stringify(p));
    await expect(createEngineAdapter(conn(LEAN_GENESIS["mainnet-beta"]), MAIN())).rejects.toThrow(/not native USDC/);
  });
  it("a pin that names no Dex, or leaves a listed program unpinned, does not count on mainnet", async () => {
    __setEngineForTest("lean"); setCluster("mainnet-beta");
    const p = JSON.parse(await pinOf(MAIN())); const noDex = { ...p }; delete noDex.dex;
    vi.stubEnv("NEXT_PUBLIC_LEAN_PIN", JSON.stringify(noDex));
    await expect(createEngineAdapter(conn(LEAN_GENESIS["mainnet-beta"]), MAIN())).rejects.toThrow(/names no dex/);
    const noProg = { ...p, programs: { ...p.programs } }; delete noProg.programs.percolatorVault;
    vi.stubEnv("NEXT_PUBLIC_LEAN_PIN", JSON.stringify(noProg));
    await expect(createEngineAdapter(conn(LEAN_GENESIS["mainnet-beta"]), MAIN())).rejects.toThrow(/does not pin program "percolatorVault"/);
  });
  it("a malformed pin is an error, never ignored", async () => {
    __setEngineForTest("lean"); setCluster("devnet");
    vi.stubEnv("NEXT_PUBLIC_LEAN_PIN", "{not json");
    await expect(createEngineAdapter(conn(LEAN_GENESIS.devnet), DEV())).rejects.toThrow(/NEXT_PUBLIC_LEAN_PIN is not valid JSON/);
    vi.stubEnv("NEXT_PUBLIC_LEAN_PIN", JSON.stringify({ dex: "nope" }));
    await expect(createEngineAdapter(conn(LEAN_GENESIS.devnet), DEV())).rejects.toThrow(/dex is not a base58/);
  });
  it("devnet: the pin is optional (no pin builds as before) and enforced when set", async () => {
    __setEngineForTest("lean"); setCluster("devnet");
    const ok = conn(LEAN_GENESIS.devnet);
    expect((await createEngineAdapter(ok, DEV())).kind).toBe("lean");
    vi.stubEnv("NEXT_PUBLIC_LEAN_PIN", await pinOf(DEV()));
    expect((await createEngineAdapter(ok, DEV())).kind).toBe("lean");
    vi.stubEnv("NEXT_PUBLIC_LEAN_PIN", JSON.stringify({ dex: rnd() }));
    await expect(createEngineAdapter(ok, DEV())).rejects.toThrow(/Dex .* is not the pinned one/);
  });
});

describe("M-2: every add-on manifest shape gets the cluster check and the pin", () => {
  const plain = (extra: Record<string, unknown> = {}) => ({ launcher: { program: rnd(), cfg: rnd() }, feedRelay: rnd(), custody: { program: rnd() }, earn: { program: rnd() }, risk: { program: rnd() }, bufferTranche: { program: rnd() }, ...extra });
  it("a plain add-ons JSON on a mainnet build needs network + genesisHash", async () => {
    setCluster("mainnet-beta");
    vi.stubEnv("NEXT_PUBLIC_LEAN_ADDONS", JSON.stringify(plain()));
    await expect(loadAddonDeployment()).rejects.toThrow(/names no network/);
    vi.stubEnv("NEXT_PUBLIC_LEAN_ADDONS", JSON.stringify(plain({ network: "devnet", genesisHash: LEAN_GENESIS.devnet })));
    await expect(loadAddonDeployment()).rejects.toThrow(/is for devnet/);
    vi.stubEnv("NEXT_PUBLIC_LEAN_ADDONS", JSON.stringify(plain({ network: "mainnet-beta" })));
    await expect(loadAddonDeployment()).rejects.toThrow(/no genesisHash/);
    vi.stubEnv("NEXT_PUBLIC_LEAN_ADDONS", JSON.stringify(plain({ network: "mainnet-beta", genesisHash: LEAN_GENESIS["mainnet-beta"], launcher: { program: "UNSET", cfg: rnd() } })));
    await expect(loadAddonDeployment()).rejects.toThrow(/UNSET/);
  });
  it("on mainnet every add-on id must be pinned and equal", async () => {
    setCluster("mainnet-beta");
    const m = plain({ network: "mainnet-beta", genesisHash: LEAN_GENESIS["mainnet-beta"] }) as any;
    vi.stubEnv("NEXT_PUBLIC_LEAN_ADDONS", JSON.stringify(m));
    await expect(loadAddonDeployment()).rejects.toThrow(/needs NEXT_PUBLIC_LEAN_PIN/);
    const addons = { "launcher.program": m.launcher.program, "launcher.cfg": m.launcher.cfg, feedRelay: m.feedRelay, "custody.program": m.custody.program, "earn.program": m.earn.program, "risk.program": m.risk.program, "bufferTranche.program": m.bufferTranche.program };
    vi.stubEnv("NEXT_PUBLIC_LEAN_PIN", JSON.stringify({ addons }));
    expect((await loadAddonDeployment())?.launcher?.program.toBase58()).toBe(m.launcher.program);
    const partial = { ...addons } as Record<string, string>; delete partial["custody.program"];
    vi.stubEnv("NEXT_PUBLIC_LEAN_PIN", JSON.stringify({ addons: partial }));
    await expect(loadAddonDeployment()).rejects.toThrow(/does not pin the add-on "custody.program"/);
    vi.stubEnv("NEXT_PUBLIC_LEAN_PIN", JSON.stringify({ addons: { ...addons, "earn.program": rnd() } }));
    await expect(loadAddonDeployment()).rejects.toThrow(/earn\.program .* is not the pinned one/);
  });
  it("devnet: a plain add-ons JSON still loads without a pin", async () => {
    setCluster("devnet");
    vi.stubEnv("NEXT_PUBLIC_LEAN_ADDONS", JSON.stringify(plain()));
    expect((await loadAddonDeployment())?.launcher).toBeTruthy();
  });
});

describe("the page shows the ids it signs against", () => {
  it("DeploymentIds lists the quote mint and every Core-side program id in full", async () => {
    const { render, screen, cleanup } = await import("@testing-library/react");
    const { DeploymentIds } = await import("@/components/lean/DeploymentIds");
    const { Keypair } = await import("@solana/web3.js");
    const q = Keypair.generate().publicKey, p = Keypair.generate().publicKey;
    render(<DeploymentIds info={{ quoteMint: q, programs: { percolator: p } } as never} />);
    expect(screen.getByTestId("lean-id-quote").textContent).toContain(q.toBase58());
    expect(screen.getByTestId("lean-id-percolator").textContent).toContain(p.toBase58());
    cleanup();
  });
});
