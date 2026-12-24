/**
 * RC6 r4c: at 390 px the order-ticket sheet (z-[60] backdrop, z-[61] sheet) opened under the fund modal's
 * backdrop in the screenshots but its taps still reached the sheet. The fund modal must stack above the sheet
 * and count as an open dialog (the sheet's Escape handler stands down).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, render, screen } from "@testing-library/react";
import { readFileSync } from "node:fs";
import { PublicKey } from "@solana/web3.js";

const pk = new PublicKey("B9X6rCaUNzJFvv2SMyVANEfRuVrVMCMny77ipnFfKnRf");
const conn = { getBalance: vi.fn(async () => 0), getTokenAccountBalance: vi.fn(async () => ({ value: { amount: "0" } })) };
vi.mock("next/navigation", () => ({ usePathname: () => "/trade/abc", useRouter: () => ({ push: vi.fn() }) }));
vi.mock("@/hooks/useWalletCompat", () => ({ useWalletCompat: () => ({ publicKey: pk, connected: true }), useConnectionCompat: () => ({ connection: conn }) }));
vi.mock("@/hooks/usePortfolio", () => ({ usePortfolio: () => ({ positions: [], loading: false, error: null }), isOpenPosition: () => false }));
vi.mock("@/lib/config", async (orig) => ({ ...(await orig<typeof import("@/lib/config")>()), getConfig: () => ({ testUsdcMint: "So11111111111111111111111111111111111111112" }) }));

import { DevnetFaucetModal } from "@/components/devnet/DevnetFaucetModal";

beforeEach(() => { vi.useFakeTimers(); process.env.NEXT_PUBLIC_DEFAULT_NETWORK = "devnet"; localStorage.clear(); });
afterEach(() => vi.useRealTimers());

const z = (cls: string) => Number(/z-\[(\d+)\]/.exec(cls)?.[1] ?? /\bz-(\d+)\b/.exec(cls)?.[1] ?? 0);

describe("fund modal vs mobile order sheet", () => {
  it("the fund modal's layer is above the sheet's backdrop and sheet", async () => {
    render(<DevnetFaucetModal />);
    await act(async () => { await vi.advanceTimersByTimeAsync(100); });
    const root = screen.getByTestId("fund-modal-root");
    const page = readFileSync("app/trade/[slab]/RustPage.tsx", "utf8");
    const sheetZ = [...page.matchAll(/fixed (?:inset-0|inset-x-0 bottom-0) (z-\[\d+\])/g)].map((m) => z(m[1]));
    expect(sheetZ.length).toBeGreaterThanOrEqual(2);
    expect(z(root.className)).toBeGreaterThan(Math.max(...sheetZ));
  });

  it("counts as an open dialog while shown (the sheet's Escape stands down)", async () => {
    const { unmount } = render(<DevnetFaucetModal />);
    await act(async () => { await vi.advanceTimersByTimeAsync(100); });
    expect(document.body.dataset.percOpenDialogs).toBe("1");
    unmount();
    expect(document.body.dataset.percOpenDialogs).toBeUndefined();
  });
});
