// @vitest-environment node
/** Lean engine on the public RPC: the shared Connection never opens a WebSocket (it is 429'd); callers fall back to polling. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("react", async (orig) => ({ ...(await orig<typeof import("react")>()), useMemo: (f: () => unknown) => f() }));

async function shared() {
  vi.resetModules();
  const mod = await import("@/hooks/useWalletCompat");
  return { conn: mod.useConnectionCompat().connection };
}

describe("shared Connection on the Lean engine", () => {
  beforeEach(() => {
    vi.stubGlobal("window", { location: { origin: "https://devnet.example" } });
    delete process.env.NEXT_PUBLIC_SOLANA_WS_URL;
    delete process.env.NEXT_PUBLIC_HELIUS_WS_API_KEY;
  });
  afterEach(() => {
    delete process.env.NEXT_PUBLIC_PERCOLATOR_ENGINE;
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("subscribing throws (so pushThenPoll / pollConfirmation poll) and no socket is opened", async () => {
    process.env.NEXT_PUBLIC_PERCOLATOR_ENGINE = "lean";
    const { conn } = await shared();
    const ws = (conn as unknown as { _rpcWebSocket: { connect: () => void } })._rpcWebSocket;
    const connect = vi.spyOn(ws, "connect");
    expect(() => conn.onSlotChange(() => {})).toThrow();
    expect(() => conn.onAccountChange(conn.rpcEndpoint as never, () => {})).toThrow();
    expect(() => conn.onSignature("s", () => {})).toThrow();
    expect(connect).not.toHaveBeenCalled();
  });

  it("the rust engine keeps its subscriptions", async () => {
    process.env.NEXT_PUBLIC_PERCOLATOR_ENGINE = "rust";
    const { conn } = await shared();
    const ws = (conn as unknown as { _rpcWebSocket: { connect: () => void } })._rpcWebSocket;
    vi.spyOn(ws, "connect").mockImplementation(() => {});
    expect(() => conn.onSlotChange(() => {})).not.toThrow();
  });
});
