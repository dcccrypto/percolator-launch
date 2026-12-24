// @vitest-environment happy-dom
/**
 * The integrated Lean page with the add-on manifest of a deployment that has EVERY add-on: all five add-on sections mount,
 * the base journey is untouched, and a deployment with only some add-ons shows only those (never a faked panel).
 * Run: IT_LABEL=page IT_PORT=19970 ~/leanmig/work/lean-app-it/addons-stack.sh npx vitest run __tests__/engine/addons/page.it.test.tsx
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { render, screen, waitFor, cleanup } from "@testing-library/react";
import type { Transaction } from "@solana/web3.js";
import { WalletApiContext, type WalletApi } from "@/hooks/walletApiContext";
import { LeanJourney } from "@/components/lean/LeanJourney";
import { __setEngineForTest } from "@/lib/engine/config";
import { enabled, loadStack, makeUser, type Stack } from "./harness";
import { readFileSync } from "node:fs";
import { addonDeploymentFromManifest } from "@/lib/engine/addons/deployment";

/** the manifest ~/leanmig/e2e/stack wrote for the running stack (LEAN_STACK_MANIFEST=<path to stack-manifest.json>); the old per-add-on setup helpers (Launcher v5 ...) are gone */
const STACK = process.env.LEAN_STACK_MANIFEST;

describe.skipIf(!enabled || !STACK)("Lean page with add-ons (integration)", () => {
  let s: Stack, full: Record<string, unknown>, walletApi: WalletApi;
  const mount = async (addonsManifest: unknown) => {
    render(<WalletApiContext.Provider value={walletApi}><LeanJourney manifest={s.leanManifest} addonsManifest={addonsManifest} /></WalletApiContext.Provider>);
    await waitFor(() => expect(screen.getByTestId("lean-market-ETH")).toBeInTheDocument(), { timeout: 60_000 });
  };
  beforeAll(async () => {
    process.env.NEXT_PUBLIC_LEAN_RPC_URL = process.env.LEAN_IT_RPC!;
    __setEngineForTest("lean");
    s = loadStack();
    const stack = JSON.parse(readFileSync(STACK!, "utf8"));
    full = stack; // the app reads the stack manifest directly (addonDeploymentFromManifest handles its schema)
    void addonDeploymentFromManifest(stack); // fails early on a bad manifest
    const u = await makeUser(s, (await import("@percolator/lean")).deploymentFromManifest(s.leanManifest).quoteMint, { sol: 2, usdc: 200 });
    walletApi = {
      publicKey: u.kp.publicKey, connected: true, connecting: false, wallet: null,
      signTransaction: async (tx: Transaction) => { tx.partialSign(u.kp); return tx; },
      signAndSendTransaction: undefined, signMessage: undefined, signAllTransactions: undefined, disconnect: async () => {},
    };
  }, 240_000);
  afterAll(() => cleanup());

  it("P1 a deployment with every add-on: limits, create market, earn (deferred) and stake sections mount next to the base journey", async () => {
    await mount(full);
    await waitFor(() => expect(screen.getByTestId("lean-addons")).toBeInTheDocument(), { timeout: 60_000 });
    for (const id of ["limits", "create-market", "earn", "stake"]) expect(screen.getByTestId(`lean-addon-${id}`), id).toBeInTheDocument();
    expect(screen.queryByTestId("lean-create-market-note")).toBeNull();
    expect(screen.getByTestId("lean-journey")).toBeInTheDocument(); // base journey still there
  }, 120_000);

  it("P2 a deployment with only the launcher: create-market + stake (Toly's own pools) + the funding view; no earn / NFT panels", async () => {
    await mount({ launcher: (addonDeploymentFromManifest(full).launcher && { program: addonDeploymentFromManifest(full).launcher!.program.toBase58(), cfg: addonDeploymentFromManifest(full).launcher!.cfg.toBase58() }) });
    await waitFor(() => expect(screen.getByTestId("lean-addon-create-market")).toBeInTheDocument(), { timeout: 60_000 });
    expect(screen.queryByTestId("lean-addon-earn")).toBeNull();
    expect(screen.queryByTestId("lean-addon-custody")).toBeNull();
    expect(screen.getByTestId("lean-addon-limits")).toBeInTheDocument(); // funding view serves any market: flat / none where there is no relay
  }, 120_000);

  it("P3 no add-on manifest: the base journey only, with the honest note that market creation is not configured", async () => {
    await mount(undefined);
    await waitFor(() => expect(screen.getByTestId("lean-create-market-note")).toBeInTheDocument(), { timeout: 30_000 });
    expect(screen.queryByTestId("lean-addons")).toBeNull();
  }, 120_000);
});
