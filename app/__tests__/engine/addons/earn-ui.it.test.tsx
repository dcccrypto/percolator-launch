// @vitest-environment happy-dom
/**
 * The real Earn + Stake panels driven by clicks (happy-dom + real hooks + local validator), pattern of lean-ui-journey.it.test.tsx.
 * Run: IT_LABEL=earnui IT_PORT=19962 ~/leanmig/work/lean-app-it/addons-stack.sh npx vitest run __tests__/engine/addons/earn-ui.it.test.tsx --testTimeout=600000 --hookTimeout=300000
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { render, screen, waitFor, cleanup } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { Keypair, type Transaction } from "@solana/web3.js";
import { deploymentFromManifest } from "@percolator/lean";
import { WalletApiContext, type WalletApi } from "@/hooks/walletApiContext";
import { __setEngineForTest } from "@/lib/engine/config";
import { LeanAdapter, memoryHints } from "@/lib/engine/lean";
import { addonDeploymentFromManifest } from "@/lib/engine/addons/deployment";
import type { AddonsContext } from "@/lib/engine/addons/context";
import { EarnTranchePanel } from "@/components/lean/addons/EarnTranchePanel";
import { StakePanel } from "@/components/lean/addons/StakePanel";
import { enabled, loadStack, makeUser, note } from "./harness";
import { setupTranche } from "./setup/tranche";

const T = 300_000;
const text = (id: string) => screen.getByTestId(id).textContent ?? "";

describe.skipIf(!enabled)("earn + stake panels (happy-dom + local validator)", () => {
  let ctx: AddonsContext, walletApi: WalletApi, user: Awaited<ReturnType<typeof makeUser>>;
  const ui = userEvent.setup();
  afterAll(() => cleanup());
  beforeAll(async () => {
    __setEngineForTest("lean");
    const s = loadStack(), lean = deploymentFromManifest(s.leanManifest);
    ctx = { conn: s.conn, lean: new LeanAdapter(s.conn, lean, memoryHints()), dep: addonDeploymentFromManifest(await setupTranche(s)) };
    user = await makeUser(s, lean.quoteMint, { usdc: 500 });
    const kp: Keypair = user.kp;
    walletApi = {
      publicKey: kp.publicKey, connected: true, connecting: false, wallet: null,
      signTransaction: async (tx: Transaction) => { user.prompts.push("ui"); tx.partialSign(kp); return tx; },
      signAndSendTransaction: undefined, signMessage: undefined, signAllTransactions: undefined, disconnect: async () => {},
    };
  }, T);
  const mount = (el: React.ReactElement) => render(<WalletApiContext.Provider value={walletApi}>{el}</WalletApiContext.Provider>);

  it("U1 Earn: both cards show; a deposit that breaks the cover shows the reason before the wallet opens; a junior deposit then a senior one land with ONE prompt each", async () => {
    mount(<EarnTranchePanel ctx={ctx} />);
    await waitFor(() => expect(screen.getByTestId("earn-card-senior")).toBeInTheDocument(), { timeout: 60_000 });
    expect(text("earn-card-senior")).toMatch(/Lower risk/);
    expect(text("earn-card-junior")).toMatch(/takes losses first/);
    await ui.type(screen.getByTestId("earn-input-senior"), "100");
    await waitFor(() => expect(text("earn-quote-senior")).toMatch(/too small to cover/));
    const p0 = user.prompts.length;
    await ui.clear(screen.getByTestId("earn-input-junior")); await ui.type(screen.getByTestId("earn-input-junior"), "20");
    await ui.click(screen.getByTestId("earn-deposit-junior"));
    await waitFor(() => expect(text("earn-position-junior")).toMatch(/^\$(19\.9|20)/), { timeout: 150_000 });
    expect(user.prompts.length - p0).toBe(1);
    await ui.clear(screen.getByTestId("earn-input-senior")); await ui.type(screen.getByTestId("earn-input-senior"), "50");
    await ui.click(screen.getByTestId("earn-deposit-senior"));
    await waitFor(() => expect(text("earn-position-senior")).toMatch(/^\$(49\.9|50)/), { timeout: 150_000 });
    expect(user.prompts.length - p0).toBe(2);
    await waitFor(() => expect(text("earn-wallet")).toBe("$430"), { timeout: 30_000 });
    note(`U1 earn positions ${text("earn-position-senior")} / ${text("earn-position-junior")}`);
  }, T);

  it("U2 Earn: request withdrawal shows the waiting time; the early Withdraw press is refused and the screen names the program error", async () => {
    mount(<EarnTranchePanel ctx={ctx} />);
    await waitFor(() => expect(text("earn-position-senior")).toMatch(/^\$(49\.9|50)/), { timeout: 60_000 });
    await ui.click(screen.getByTestId("earn-request-senior"));
    await waitFor(() => expect(screen.getByTestId("earn-ticket")).toBeInTheDocument(), { timeout: 150_000 });
    expect(text("earn-ticket-state")).toMatch(/Available in about/);
    expect(text("earn-ticket-claim")).toMatch(/^\$(49\.9|50)/);
    await ui.click(screen.getByTestId("earn-withdraw"));
    await waitFor(() => expect(screen.getByTestId("earn-status").getAttribute("data-kind")).toBe("error"), { timeout: 150_000 });
    expect(text("earn-status")).toMatch(/tranche\.delayActive \(1012\)/);
    await ui.click(screen.getByTestId("earn-cancel"));
    await waitFor(() => expect(screen.queryByTestId("earn-ticket")).toBeNull(), { timeout: 150_000 });
  }, T);

  it("U3 Stake: stake $5 -> total and your stake rise; request unstake -> shows waiting; the early Unstake is refused with the pool's error", async () => {
    mount(<StakePanel ctx={ctx} />);
    await waitFor(() => expect(screen.getAllByTestId(/^stake-(BTC|ETH)$/).length).toBeGreaterThan(0), { timeout: 60_000 });
    const sym = (screen.getAllByTestId(/^stake-(BTC|ETH)$/)[0].getAttribute("data-testid") ?? "").replace("stake-", "");
    await ui.type(screen.getByTestId(`stake-input-${sym}`), "5");
    await ui.click(screen.getByTestId(`stake-submit-${sym}`));
    await waitFor(() => expect(text(`stake-mine-${sym}`)).toMatch(/^\$(4\.9|5)/), { timeout: 150_000 });
    await ui.click(screen.getByTestId(`stake-request-${sym}`));
    await waitFor(() => expect(text(`stake-pending-${sym}`)).not.toBe("none"), { timeout: 150_000 });
    await ui.click(screen.getByTestId(`stake-unstake-${sym}`));
    await waitFor(() => expect(screen.getByTestId("stake-status").getAttribute("data-kind")).toBe("error"), { timeout: 150_000 });
    note(`U3 early unstake message: ${text("stake-status")}`);
    expect(text("stake-status")).toMatch(/\(513\)|withdrawTimerActive/);
  }, T);
});
