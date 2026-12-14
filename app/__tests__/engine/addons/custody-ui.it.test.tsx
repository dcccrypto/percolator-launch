// @vitest-environment happy-dom
/**
 * The real PositionNftPanel driven by clicks (happy-dom + real hooks + local validator): mint with $20, see it listed with its equity,
 * check an unknown address (problem list shown), send the NFT to bob by address, bob's own panel lists it and the check passes.
 * Run: IT_LABEL=custodyui IT_PORT=19953 ~/leanmig/work/lean-app-it/addons-stack.sh npx vitest run __tests__/engine/addons/custody-ui.it.test.tsx --testTimeout=600000 --hookTimeout=300000
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { render, screen, waitFor, cleanup, fireEvent } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { Keypair, PublicKey, type Transaction } from "@solana/web3.js";
import { WalletApiContext, type WalletApi } from "@/hooks/walletApiContext";
import { PositionNftPanel } from "@/components/lean/addons/PositionNftPanel";
import { __setEngineForTest } from "@/lib/engine/config";
import { createEngineAdapter } from "@/lib/engine/loader";
import type { LeanAdapter } from "@/lib/engine/lean";
import { addonDeploymentFromManifest } from "@/lib/engine/addons/deployment";
import type { AddonsContext } from "@/lib/engine/addons/context";
import { enabled, loadStack, makeUser, note, type Stack } from "./harness";
import { setupCustody } from "./setup/custody";

const T = 240_000;
describe.skipIf(!enabled)("position NFT panel (happy-dom + local validator)", () => {
  let s: Stack, ctx: AddonsContext, alice: Awaited<ReturnType<typeof makeUser>>, bob: typeof alice;
  const prompts: string[] = [];
  const api = (u: typeof alice): WalletApi => ({
    publicKey: u.kp.publicKey, connected: true, connecting: false, wallet: null,
    signTransaction: async (tx: Transaction) => { prompts.push(tx.instructions.map((i) => i.programId.toBase58().slice(0, 4)).join(",")); tx.partialSign(u.kp); return tx; },
    signAndSendTransaction: undefined, signMessage: undefined, signAllTransactions: undefined, disconnect: async () => {},
  });
  const ui = userEvent.setup();
  const mount = (u: typeof alice) => render(<WalletApiContext.Provider value={api(u)}><PositionNftPanel ctx={ctx} /></WalletApiContext.Provider>);
  const text = (id: string) => screen.getByTestId(id).textContent ?? "";
  let recId = "";

  beforeAll(async () => {
    __setEngineForTest("lean");
    s = loadStack();
    const part = await setupCustody(s);
    const lean = (await createEngineAdapter(s.conn, s.leanManifest)) as unknown as LeanAdapter;
    ctx = { conn: s.conn, lean, dep: addonDeploymentFromManifest(part) };
    const mint = (await lean.info()).quoteMint;
    alice = await makeUser(s, mint, { sol: 2, usdc: 100 });
    bob = await makeUser(s, mint, { sol: 1, usdc: 30 });
  }, T);
  afterAll(() => cleanup());

  it("P1 alice has no NFTs; she mints one with $20 (two prompts) and it is listed with equity $20", async () => {
    mount(alice);
    await waitFor(() => expect(screen.getByTestId("nft-empty")).toBeInTheDocument(), { timeout: 60_000 });
    const p0 = prompts.length;
    await ui.type(screen.getByTestId("nft-fund-input"), "20");
    await ui.click(screen.getByTestId("nft-mint-go"));
    await waitFor(() => expect(document.querySelector("[data-testid^='nft-equity-']")).not.toBeNull(), { timeout: 150_000 });
    expect(prompts.length - p0).toBe(2);
    const el = document.querySelector("[data-testid^='nft-equity-']")!;
    recId = el.getAttribute("data-testid")!.replace("nft-equity-", "");
    note(`P1 listed: ${el.textContent}`);
    expect(el.textContent).toMatch(/Equity \$20 /);
  }, T);

  it("P2 the check box refuses an address that is not a position NFT and lists the problem; an invalid string gets a plain message", async () => {
    mount(alice);
    await waitFor(() => expect(screen.getByTestId("nft-check")).toBeInTheDocument());
    await ui.type(screen.getByTestId("nft-check-input"), "not-an-address");
    await ui.click(screen.getByTestId("nft-check-go"));
    await waitFor(() => expect(screen.getByTestId("nft-check-error")).toBeInTheDocument());
    await ui.clear(screen.getByTestId("nft-check-input"));
    await ui.type(screen.getByTestId("nft-check-input"), Keypair.generate().publicKey.toBase58());
    await ui.click(screen.getByTestId("nft-check-go"));
    await waitFor(() => expect(screen.getByTestId("nft-check-result").getAttribute("data-ok")).toBe("no"), { timeout: 60_000 });
    expect(text("nft-check-problems")).toMatch(/not a position NFT/);
  }, T);

  it("P3 alice creates an offer for bob at $15 (one prompt, NFT stays hers); bob pastes it, the screen shows price, funds and the automatic refusal limits; he accepts (one prompt) and holds it", async () => {
    mount(alice);
    await waitFor(() => expect(screen.getByTestId(`nft-${recId}`)).toBeInTheDocument(), { timeout: 60_000 });
    const a0 = prompts.length;
    await ui.type(screen.getByTestId(`nft-to-${recId}`), bob.kp.publicKey.toBase58());
    await ui.type(screen.getByTestId(`nft-price-${recId}`), "15");
    await ui.click(screen.getByTestId(`nft-offer-${recId}`));
    await waitFor(() => expect(screen.getByTestId(`nft-offer-text-${recId}`)).toBeInTheDocument(), { timeout: 150_000 });
    expect(prompts.length - a0).toBe(1);
    const offer = (screen.getByTestId(`nft-offer-text-${recId}`) as HTMLTextAreaElement).value;
    expect(offer.length).toBeGreaterThan(100);
    cleanup();
    mount(bob);
    await waitFor(() => expect(screen.getByTestId("nft-offer-input")).toBeInTheDocument(), { timeout: 60_000 });
    expect(screen.getByTestId("nft-offer-accept")).toBeDisabled(); // nothing reviewed yet
    fireEvent.change(screen.getByTestId("nft-offer-input"), { target: { value: "garbage" } });
    await ui.click(screen.getByTestId("nft-offer-review"));
    await waitFor(() => expect(screen.getByTestId("nft-offer-review-result").getAttribute("data-ok")).toBe("no"), { timeout: 60_000 });
    expect(text("nft-offer-problems")).toMatch(/not a position offer/);
    fireEvent.change(screen.getByTestId("nft-offer-input"), { target: { value: offer } });
    await ui.click(screen.getByTestId("nft-offer-review"));
    await waitFor(() => expect(screen.getByTestId("nft-offer-review-result").getAttribute("data-ok")).toBe("yes"), { timeout: 60_000 });
    expect(text("nft-offer-price")).toBe("Price $15");
    expect(text("nft-offer-position")).toMatch(/Funds \$20 .*open trades 0/);
    expect(text("nft-offer-guard")).toMatch(/refused automatically/);
    note(`P3 review: ${text("nft-offer-price")} | ${text("nft-offer-position")} | ${text("nft-offer-guard")}`);
    const b0 = prompts.length;
    await ui.click(screen.getByTestId("nft-offer-accept"));
    await waitFor(() => expect(screen.getByTestId(`nft-equity-${recId}`)).toBeInTheDocument(), { timeout: 150_000 });
    expect(prompts.length - b0).toBe(1);
    expect(text(`nft-equity-${recId}`)).toMatch(/Equity \$20 /);
    cleanup();
    mount(alice);
    await waitFor(() => expect(screen.getByTestId("nft-empty")).toBeInTheDocument(), { timeout: 60_000 });
    expect(new PublicKey(recId).toBase58()).toBe(recId);
  }, T);
});
