// @vitest-environment happy-dom
/** /stake before the market list is read: whether a market is past its date is not known yet, so the list of own stakes is told it takes no more (no Deposit); once read, the market's own state says it. */
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { SWRConfig } from "swr";
import { Keypair } from "@solana/web3.js";

const h = vi.hoisted(() => ({ items: undefined as unknown[] | undefined, error: null as string | null, me: null as unknown, market: "" }));
vi.mock("@/lib/engine/config", async (orig) => ({ ...(await orig<object>()), isLeanEngine: () => true }));
vi.mock("@/lib/engine/indexer-url", () => ({ indexerUrl: () => null }));
vi.mock("next/navigation", () => ({ useParams: () => ({}), useRouter: () => ({ push: () => {} }), usePathname: () => "/stake" }));
vi.mock("@/hooks/useWalletCompat", () => ({ useWalletCompat: () => ({ publicKey: h.me, connected: true }), useConnectionCompat: () => ({ connection: null }) }));
vi.mock("@/lib/engine/addons/views/stake", async (orig) => ({ ...(await orig<object>()), readFunds: async () => ({ funds: [], unread: 0 }) }));
vi.mock("@/components/lean/app/pages/portfolio/names", () => ({ useNamed: () => () => ({ name: "M", mint: null, listed: true, per: 1n }) }));
vi.mock("@/components/wallet/ConnectButton", () => ({ ConnectButton: () => null }));
vi.mock("@/components/lean/addons/BufferPanel", () => ({ useBuffers: () => ({ data: { rows: [] } }), BufferBlock: () => null, BufferStakes: (p: { over: (m: string) => boolean; unlisted?: string }) => <><div data-testid="own-over">{String(p.over(h.market))}</div><div data-testid="own-says">{p.unlisted ?? ""}</div></> }));
vi.mock("@/components/lean/app/LeanAppProvider", () => ({
  useLeanApp: () => ({ adapter: {}, info: { quoteDecimals: 6 }, error: null, connection: {}, addons: { loaded: false, caps: {}, ctx: {}, error: null } }),
  useLeanMarkets: () => ({ items: h.items, early: undefined, lpResults: [], pressCount: 0, busy: null, status: null, actionError: null, loaded: false, addonsError: null, error: h.error }),
  useLeanAccount: () => ({ actions: { busy: null }, wallet: h.me, quoteDecimals: 6, vault: null, tokenBalance: 0n }),
}));
import LeanStake from "@/components/lean/app/pages/LeanStake";

const market = Keypair.generate().publicKey; h.market = market.toBase58(); h.me = Keypair.generate().publicKey;
const page = () => render(<SWRConfig value={{ provider: () => new Map() }}><LeanStake /></SWRConfig>);
afterEach(() => { cleanup(); h.items = undefined; h.error = null; });

describe("/stake and a stake's Deposit", () => {
  it("is not offered while the market list is still on its way", () => { page(); expect(screen.getByTestId("own-over").textContent).toBe("true"); });
  it("is offered once the list is read and the market is not past its date", () => { h.items = []; page(); expect(screen.getByTestId("own-over").textContent).toBe("false"); });
  it.each([["is still on its way", null, "Deposit appears once the market list is read."], ["can not be read", "away", "Deposit is not offered while the market list can not be read. Trying again."]] as const)("a list that %s is said where Deposit would be", (_, error, words) => {
    h.error = error; page(); expect(screen.getByTestId("own-says").textContent).toBe(words);
  });
  it("says nothing of the list once it is read, also after a later read failed", () => { h.items = []; h.error = "away"; page(); expect(screen.getByTestId("own-says").textContent).toBe(""); });
});
