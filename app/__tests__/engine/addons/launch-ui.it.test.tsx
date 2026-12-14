// @vitest-environment happy-dom
/**
 * The real CreateMarketPanel driven by clicks (happy-dom + real hook + local validator). Run like launch.it.test.ts with this file.
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { render, screen, waitFor, cleanup } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { PublicKey, type Transaction } from "@solana/web3.js";
import { WalletApiContext, type WalletApi } from "@/hooks/walletApiContext";
import { CreateMarketPanel } from "@/components/lean/addons/CreateMarketPanel";
import { createEngineAdapter } from "@/lib/engine/loader";
import { __setEngineForTest } from "@/lib/engine/config";
import type { LeanAdapter } from "@/lib/engine/lean";
import type { AddonsContext } from "@/lib/engine/addons/context";
import { enabled, loadStack, makeUser, type Stack } from "./harness";
import { setupLauncher } from "./setup/launcher";

describe.skipIf(!enabled)("launcher UI journey", () => {
  let ctx: AddonsContext, s: Stack, walletApi: WalletApi;
  const prompts: string[] = [];
  const ui = userEvent.setup();
  const mount = () => render(<WalletApiContext.Provider value={walletApi}><CreateMarketPanel ctx={ctx} /></WalletApiContext.Provider>);
  beforeAll(async () => {
    __setEngineForTest("lean");
    s = loadStack();
    const lean = (await createEngineAdapter(s.conn, s.leanManifest)) as LeanAdapter;
    const setup = await setupLauncher(s);
    ctx = { conn: s.conn, lean, dep: { launcher: { program: s.programs.launcher.programId, cfg: new PublicKey(setup.launcher.cfg) }, feedRelay: s.programs.feed_relay.programId } };
    const u = await makeUser(s, lean.deployment.quoteMint, { sol: 2, usdc: 0 });
    walletApi = {
      publicKey: u.kp.publicKey, connected: true, connecting: false, wallet: null,
      signTransaction: async (tx: Transaction) => { prompts.push("p"); tx.partialSign(u.kp); return tx; },
      signAndSendTransaction: undefined, signMessage: undefined, signAllTransactions: undefined, disconnect: async () => {},
    };
  }, 240_000);
  afterAll(() => cleanup());

  it("U1 the form shows the fee split and refuses a fee below the floor before any wallet prompt", async () => {
    mount();
    await waitFor(() => expect(screen.getByTestId("launcher-split")).toBeInTheDocument(), { timeout: 60_000 });
    expect(screen.getByTestId("launcher-split").textContent).toBe("Every trading fee is split automatically: you 36%, protocol 20%, stakers 12%, Earn vault 32%.");
    const fee = screen.getByTestId("launcher-fee");
    await ui.clear(fee); await ui.type(fee, "0.04");
    expect(screen.getByTestId("launcher-problems").textContent).toMatch(/at least 0.05%/);
    expect(screen.getByTestId("launcher-submit")).toBeDisabled();
    expect(prompts).toHaveLength(0);
  }, 120_000);

  it("U2 Launch market: 3 approvals, the screen says launched and the table shows it Verified", async () => {
    mount();
    await waitFor(() => expect(screen.getByTestId("launcher-submit")).toBeEnabled(), { timeout: 60_000 });
    await ui.click(screen.getByTestId("launcher-submit"));
    await waitFor(() => expect(screen.getByTestId("launcher-done")).toBeInTheDocument(), { timeout: 120_000 });
    expect(prompts).toHaveLength(3);
    const market = screen.getByTestId("launcher-done").textContent!.split(": ")[1];
    await waitFor(() => expect(screen.getByTestId(`launcher-verified-${market}`).textContent).toBe("Verified"), { timeout: 30_000 });
  }, 240_000);

  it("U3 the starting price defaults to the live mark of the picked feed and is editable", async () => {
    mount();
    await waitFor(() => expect((screen.getByTestId("launcher-price") as HTMLInputElement).value).toMatch(/^\d+(\.\d+)?$/), { timeout: 60_000 });
    const btc = (await ctx.lean.getMarkets()).find((m) => m.symbol === "BTC")!;
    const shown = Number((screen.getByTestId("launcher-price") as HTMLInputElement).value);
    expect(Math.abs(shown - Number(btc.markPrice) / 1e6) / shown).toBeLessThan(0.05); // within the price driver's movement since the read
    await ui.clear(screen.getByTestId("launcher-price")); await ui.type(screen.getByTestId("launcher-price"), "123");
    expect(screen.getByTestId("launcher-price")).toHaveValue("123");
  }, 120_000);

  it("U4 Real funding (FeedRelay): 3 approvals, the table shows it Verified with the relay feed label", async () => {
    mount();
    await waitFor(() => expect(screen.getByTestId("launcher-class")).toBeInTheDocument(), { timeout: 60_000 });
    await ui.selectOptions(screen.getByTestId("launcher-class"), "1");
    await waitFor(() => expect(screen.getByTestId("launcher-submit")).toBeEnabled(), { timeout: 60_000 });
    const p0 = prompts.length;
    await ui.click(screen.getByTestId("launcher-submit"));
    await waitFor(() => expect(screen.getByTestId("launcher-done")).toBeInTheDocument(), { timeout: 120_000 });
    expect(prompts.length - p0).toBe(3);
    const market = screen.getByTestId("launcher-done").textContent!.split(": ")[1];
    await waitFor(() => expect(screen.getByTestId(`launcher-verified-${market}`).textContent).toBe("Verified"), { timeout: 30_000 });
    expect(screen.getByTestId(`launcher-market-${market}`).textContent).toContain("real funding (FeedRelay)");
  }, 240_000);
});
