// @vitest-environment happy-dom
/**
 * Repro & control for aw3-app-last-1226-09:
 * useLeanFaucet initializes `enabled = false` with no loading/checked state, and LeanFaucet.tsx:26-40
 * renders `<Notice tone="warn" testid="lean-faucet-off">The test-funds faucet is off on this deployment right now...</Notice>`
 * whenever `!f.enabled`. On a slow phone (or while retrying a transient 503), a connected visitor on /faucet
 * immediately sees a false "faucet is off ... check back later" banner even though the faucet IS on.
 */
import React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render, screen } from "@testing-library/react";
import { PublicKey } from "@solana/web3.js";
import { useLeanFaucet } from "@/hooks/lean/useLeanFaucet";

let mockFaucet: ReturnType<typeof useLeanFaucet>;
const MINT = new PublicKey("11111111111111111111111111111111");
const WALLET = new PublicKey("So11111111111111111111111111111111111111112");

vi.mock("@/components/lean/app/LeanAppProvider", () => ({
  useLeanApp: () => ({ adapter: {}, error: null, info: { quoteMint: MINT } }),
  useLeanAccount: () => ({ wallet: WALLET, tokenBalance: 0n, refresh: vi.fn() }),
  useLeanAppFaucet: () => mockFaucet,
}));

import LeanFaucet from "@/components/lean/app/pages/LeanFaucet";

function Harness({ fetcher }: { fetcher: typeof fetch }) {
  mockFaucet = useLeanFaucet(WALLET.toBase58(), MINT.toBase58(), fetcher);
  return <LeanFaucet />;
}

describe("aw3-09: /faucet falsely says 'faucet is off' while slow GET /api/lean/faucet is in flight", () => {
  beforeEach(() => {
    vi.stubEnv("NEXT_PUBLIC_LEAN_CLUSTER", "devnet");
    vi.stubEnv("NEXT_PUBLIC_DEFAULT_NETWORK", "devnet");
  });
  afterEach(() => {
    cleanup();
    vi.unstubAllEnvs();
  });

  it("REPRO: while GET /api/lean/faucet is still pending on a slow phone, LeanFaucet must NOT display 'faucet is off'", async () => {
    let resolveFetch!: (res: Response) => void;
    const pending = new Promise<Response>((r) => { resolveFetch = r; });
    const fetcher = vi.fn(() => pending) as unknown as typeof fetch;

    render(<Harness fetcher={fetcher} />);
    await act(async () => { await Promise.resolve(); });

    // GET /api/lean/faucet has NOT returned yet — we do not know whether the faucet is off!
    expect(fetcher).toHaveBeenCalledTimes(1);
    const falseOffBanner = screen.queryByTestId("lean-faucet-off");
    expect(falseOffBanner).toBeNull();

    // Clean up pending promise
    await act(async () => {
      resolveFetch(new Response(JSON.stringify({ enabled: true }), { status: 200 }));
      await pending;
    });
  });

  it("CONTROL: once GET /api/lean/faucet resolves, enabled=true shows claim button and enabled=false shows off notice", async () => {
    const fetcherOn = vi.fn(async () => new Response(JSON.stringify({ enabled: true }), { status: 200 })) as unknown as typeof fetch;
    const { unmount } = render(<Harness fetcher={fetcherOn} />);
    await act(async () => { await new Promise((r) => setTimeout(r, 10)); });
    expect(screen.queryByTestId("lean-faucet-claim-btn")).not.toBeNull();
    expect(screen.queryByTestId("lean-faucet-off")).toBeNull();
    unmount();

    const fetcherOff = vi.fn(async () => new Response(JSON.stringify({ enabled: false }), { status: 200 })) as unknown as typeof fetch;
    render(<Harness fetcher={fetcherOff} />);
    await act(async () => { await new Promise((r) => setTimeout(r, 10)); });
    expect(screen.queryByTestId("lean-faucet-off")).not.toBeNull();
    expect(screen.queryByTestId("lean-faucet-claim-btn")).toBeNull();
  });
});
