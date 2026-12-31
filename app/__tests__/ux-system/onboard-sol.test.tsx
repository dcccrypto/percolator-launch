// @vitest-environment happy-dom
/** The line over the order box, when the test money came from the box's own button: it said for up to 30 s that the wallet needs SOL, which had come in the same transaction, and then went away under the finger. */
import { afterEach, expect, it, vi } from "vitest";
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import { SWRConfig } from "swr";
import { Keypair } from "@solana/web3.js";

const h = vi.hoisted(() => ({ usdc: 0n as bigint, lamports: 0, reads: 0, wallet: null as unknown, msg: null as string | null }));
vi.mock("@/components/lean/app/LeanAppProvider", () => ({
  useLeanApp: () => ({ connection: { getBalance: async () => { h.reads++; return h.lamports; } } }),
  useLeanAccount: () => ({ wallet: h.wallet, tokenBalance: h.usdc, refresh: async () => {} }),
  useLeanAppFaucet: () => ({ checked: true, enabled: true, busy: false, msg: h.msg, claim: async () => {} }),
}));
import { LOW_SOL, LOOK_AGAIN_MS, Onboard } from "@/components/lean/app/start/Onboard";

afterEach(cleanup);
const tick = () => act(async () => { await new Promise((r) => setTimeout(r, 20)); });
const page = () => <SWRConfig value={{ provider: () => cache }}><Onboard /></SWRConfig>;
let cache = new Map();

it("money from the order box: SOL is asked for again, and nothing old is said meanwhile", async () => {
  cache = new Map(); Object.assign(h, { usdc: 0n, lamports: 0, reads: 0, wallet: Keypair.generate().publicKey });
  const r = render(page()); await tick(); expect(screen.getByTestId("lean-onboard").textContent).toContain("no test USDC");
  h.usdc = 2_500_000_000n; h.lamports = 6 * LOW_SOL; r.rerender(page()); expect(screen.queryByTestId("lean-onboard")).toBeNull(); await tick(); expect(screen.queryByTestId("lean-onboard")).toBeNull(); expect(h.reads).toBe(2);
});
it("a node that is a second behind shows the money without its SOL: nothing is said, so nothing leaves from over the order box later (27 Dec: the button moved by 102 px at the first fill)", async () => {
  cache = new Map(); Object.assign(h, { usdc: 0n, lamports: 0, reads: 0, wallet: Keypair.generate().publicKey });
  const r = render(page()); await tick(); h.usdc = 2_500_000_000n; r.rerender(page()); await tick(); expect(h.reads).toBe(2); expect(screen.queryByTestId("lean-onboard")).toBeNull();
  h.lamports = 6 * LOW_SOL; await waitFor(() => expect(h.reads).toBe(3), { timeout: LOOK_AGAIN_MS + 1_000 }); await tick(); expect(screen.queryByTestId("lean-onboard")).toBeNull();
});
it("control: money without SOL is still said, after a second look", async () => {
  cache = new Map(); Object.assign(h, { usdc: 0n, lamports: 0, reads: 0, wallet: Keypair.generate().publicKey });
  const r = render(page()); await tick(); h.usdc = 2_500_000_000n; r.rerender(page()); await waitFor(() => expect(screen.getByTestId("lean-onboard").textContent).toContain("needs a little devnet SOL"), { timeout: LOOK_AGAIN_MS + 1_000 });
});
it.each(["Already claimed today. You can claim again after 00:00 UTC.", "This network address has already received test funds several times in the last 24 hours. Try again tomorrow, or use the funds you already have."])("refused for today (%s): the SOL button leads to the public faucet, and the answer stays said", async (msg) => {
  cache = new Map(); Object.assign(h, { usdc: 100_000_000n, lamports: 0, reads: 0, wallet: Keypair.generate().publicKey, msg: null });
  const r = render(page()); await waitFor(() => expect(screen.getByTestId("lean-onboard").textContent).toContain("Get SOL for fees"), { timeout: LOOK_AGAIN_MS + 1_000 });
  h.msg = msg; r.rerender(page());
  const line = screen.getByTestId("lean-onboard");
  expect(line.textContent).toContain(msg); expect(screen.queryByTestId("lean-onboard-claim")).toBeNull();
  expect(line.querySelector("a")?.getAttribute("href")).toBe("https://faucet.solana.com");
  h.msg = null;
});
