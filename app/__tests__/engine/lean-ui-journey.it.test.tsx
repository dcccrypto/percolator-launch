// @vitest-environment happy-dom
/**
 * The same journey driven THROUGH THE UI (components/lean/LeanJourney) in jsdom: a keypair-backed WalletApi is injected
 * through WalletApiContext (what the Privy / wallet-adapter bridges do in the app), a user clicks, the real hooks plan,
 * sign (lib/tx sendTx) and send to a live local validator, and every assertion reads the screen or the chain.
 * Skipped unless LEAN_IT_RPC / LEAN_IT_MANIFEST / LEAN_IT_FUNDER are set (see lean-journey.it.test.ts).
 */
import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import { readFileSync, appendFileSync } from "node:fs";
import { render, screen, waitFor, cleanup, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { Connection, Keypair, LAMPORTS_PER_SOL, SystemProgram, type Transaction } from "@solana/web3.js";
import { getOrCreateAssociatedTokenAccount, mintTo } from "@solana/spl-token";
import { sendIxs } from "@percolator/lean";
import { WalletApiContext, type WalletApi } from "@/hooks/walletApiContext";
import { LeanJourney } from "@/components/lean/LeanJourney";
import { __setEngineForTest } from "@/lib/engine/config";
import { rateLimitRetryFetch } from "@/lib/engine/rpc";

const RPC = process.env.LEAN_IT_RPC, MANIFEST = process.env.LEAN_IT_MANIFEST, FUNDER = process.env.LEAN_IT_FUNDER;
const enabled = !!(RPC && MANIFEST && FUNDER);
const note = (s: string) => { if (process.env.LEAN_IT_OBS) appendFileSync(process.env.LEAN_IT_OBS, `${s}\n`); };
const T = 240_000;
const text = (id: string) => screen.getByTestId(id).textContent ?? "";

const retry = async <T,>(fn: () => Promise<T>, n = 6): Promise<T> => { // public devnet: "Blockhash not found" / dropped sockets before anything landed
  for (let i = 1; ; i++) { try { return await fn(); } catch (e) { if (i >= n || !/blockhash|fetch failed|429|timed? ?out|socket/i.test(String(e))) throw e; await new Promise((r) => setTimeout(r, 2000 * i)); } }
};

describe.skipIf(!enabled)("lean UI journey (jsdom + real hooks + local validator)", () => {
  beforeAll(() => { vi.stubEnv("NEXT_PUBLIC_LEAN_CLUSTER", "local"); }); // a loopback validator: the cluster guard (lib/engine/cluster.ts) must be told
  const user = Keypair.generate();
  let manifest: unknown, conn: Connection;
  const prompts: string[] = [];
  const walletApi: WalletApi = {
    publicKey: user.publicKey, connected: true, connecting: false, wallet: null,
    signTransaction: async (tx: Transaction) => { prompts.push(tx.instructions.map((i) => i.programId.toBase58().slice(0, 4)).join(",")); tx.partialSign(user); return tx; },
    signAndSendTransaction: undefined, signMessage: undefined, signAllTransactions: undefined, disconnect: async () => {},
  };
  const ui = userEvent.setup();

  beforeAll(async () => {
    process.env.NEXT_PUBLIC_LEAN_RPC_URL = RPC!;
    __setEngineForTest("lean");
    conn = new Connection(RPC!, { commitment: "confirmed", fetch: rateLimitRetryFetch() });
    manifest = JSON.parse(readFileSync(MANIFEST!, "utf8"));
    const funder = Keypair.fromSecretKey(Uint8Array.from(JSON.parse(readFileSync(FUNDER!, "utf8"))));
    await retry(() => sendIxs(conn, funder, [SystemProgram.transfer({ fromPubkey: funder.publicKey, toPubkey: user.publicKey, lamports: Math.round(Number(process.env.LEAN_IT_USER_SOL ?? "1") * LAMPORTS_PER_SOL) })]));
    const mint = (await import("@percolator/lean")).deploymentFromManifest(manifest).quoteMint;
    const ata = await retry(() => getOrCreateAssociatedTokenAccount(conn, funder, mint, user.publicKey));
    await retry(() => mintTo(conn, funder, mint, ata.address, funder, 500_000_000n));
  }, T);
  afterAll(() => cleanup());
  // the global afterEach in __tests__/setup unmounts after every test: each step mounts a fresh page (chain state carries over)
  const mount = async () => {
    render(<WalletApiContext.Provider value={walletApi}><LeanJourney manifest={manifest} /></WalletApiContext.Provider>);
    await waitFor(() => expect(screen.getByTestId("lean-market-ETH")).toBeInTheDocument(), { timeout: 60_000 });
    await waitFor(() => expect(text("lean-capital")).not.toBe("…"), { timeout: 30_000 });
  };

  it("U1 markets render with live marks; the account panel says there is no account yet", async () => {
    await mount();
    expect(screen.getByTestId("lean-market-BTC")).toBeInTheDocument();
    expect(text("lean-market-ETH")).toMatch(/\$\d/);
    await waitFor(() => expect(text("lean-wallet-balance")).toBe("$500"), { timeout: 30_000 });
    expect(text("lean-capital")).toBe("no account yet");
    expect(screen.getByTestId("lean-deposit-submit")).toHaveTextContent("Create account & deposit");
    expect(screen.getByTestId("lean-create-market-note")).toBeInTheDocument();
  }, T);

  it("U2 deposit $100: ONE wallet prompt creates the account and funds it; the screen shows $100 collateral and $400 left in the wallet", async () => {
    await mount();
    const p0 = prompts.length;
    await ui.type(screen.getByTestId("lean-deposit-input"), "100");
    await ui.click(screen.getByTestId("lean-deposit-submit"));
    await waitFor(() => expect(text("lean-capital")).toMatch(/^\$100/), { timeout: 120_000 });
    expect(prompts.length - p0).toBe(1);
    await waitFor(() => expect(text("lean-wallet-balance")).toBe("$400"), { timeout: 30_000 });
    expect(screen.getByTestId("lean-deposit-submit")).toHaveTextContent("Deposit");
  }, T);

  it("U3 open a $20 ETH long: the position row appears with side long and a notional of about $20", async () => {
    await mount();
    await ui.selectOptions(screen.getByTestId("lean-market-select"), "ETH");
    await ui.click(screen.getByTestId("lean-side-long"));
    await ui.type(screen.getByTestId("lean-size-input"), "20");
    await ui.click(screen.getByTestId("lean-open-submit"));
    await waitFor(() => expect(screen.getByTestId("lean-position-ETH")).toBeInTheDocument(), { timeout: 150_000 });
    expect(text("lean-position-side-ETH")).toBe("long");
    const notional = Number(within(screen.getByTestId("lean-position-ETH")).getAllByRole("cell")[3].textContent!.replace("$", ""));
    expect(notional).toBeGreaterThan(18); expect(notional).toBeLessThan(22);
    expect(screen.getByTestId("lean-position-pnl-ETH").getAttribute("data-sign")).toMatch(/[+\-0]/);
    note(`U3 ETH long row: ${screen.getByTestId("lean-position-ETH").textContent}`);
  }, T);

  it("U4 close it: the position disappears and the collateral is about what it was ($100 less fees/spread)", async () => {
    await mount();
    await ui.click(screen.getByTestId("lean-close-ETH"));
    await waitFor(() => expect(screen.getByTestId("lean-no-positions")).toBeInTheDocument(), { timeout: 150_000 });
    const cap = Number(text("lean-capital").replace("$", ""));
    note(`U4 capital after round trip: ${cap}`);
    expect(cap).toBeGreaterThan(98); expect(cap).toBeLessThan(101);
  }, T);

  it("U5 LP vault: deposit $10 -> shows value; request withdrawal -> queued; an early withdraw is refused with a vault-decoded message on screen", async () => {
    await mount();
    await waitFor(() => expect(screen.getByTestId("lean-vault")).toBeInTheDocument(), { timeout: 30_000 });
    await ui.type(screen.getByTestId("lean-lp-input"), "10");
    await ui.click(screen.getByTestId("lean-lp-deposit"));
    await waitFor(() => expect(text("lean-vault-value")).toMatch(/^\$(9\.9|10)/), { timeout: 150_000 });
    await ui.click(screen.getByTestId("lean-lp-request"));
    await waitFor(() => expect(Number(text("lean-vault-pending"))).toBeGreaterThan(0), { timeout: 150_000 });
    await ui.click(screen.getByTestId("lean-lp-withdraw"));
    await waitFor(() => expect(screen.getByTestId("lean-status").getAttribute("data-kind")).toBe("error"), { timeout: 150_000 });
    note(`U5 early LP withdraw message: ${text("lean-status")}`);
    expect(text("lean-status")).toMatch(/refused/i);
    expect(text("lean-status")).toMatch(/vault\./i);
  }, T);

  it("U6 withdraw all collateral: the wallet balance on screen goes back up by the collateral and the account closes", async () => {
    await mount();
    const cap = Number(text("lean-capital").replace("$", "")), wal = Number(text("lean-wallet-balance").replace("$", ""));
    await ui.click(screen.getByTestId("lean-withdraw-submit"));
    await waitFor(() => expect(text("lean-capital")).toMatch(/^\$0/), { timeout: 150_000 });
    await waitFor(() => expect(Number(text("lean-wallet-balance").replace("$", ""))).toBeCloseTo(wal + cap, 1), { timeout: 30_000 });
    await ui.click(screen.getByTestId("lean-close-account"));
    await waitFor(() => expect(text("lean-capital")).toBe("no account yet"), { timeout: 150_000 });
  }, T);
});
