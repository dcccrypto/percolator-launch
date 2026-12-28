/**
 * The real /trade page over a fixed market list, for tests of what one market shows and sends. Each test file mocks the modules with the factories here:
 *   vi.mock("@/components/lean/app/LeanAppProvider", async () => (await import("../helpers/trade-page")).provider());
 */
import { Keypair, PublicKey } from "@solana/web3.js";
import { act, render, screen, fireEvent } from "@testing-library/react";
import type { MarketItem } from "@/lib/engine/addons/views/read";

const U = 1_000_000n;
export const page = {
  wallet: null as PublicKey | null,
  data: {} as Record<string, unknown>,
  desk: {} as Record<string, unknown>,
  of: null as MarketItem | null,
};
export const someone = () => Keypair.generate().publicKey;
const noop = async () => {};
export const provider = () => ({
  useLeanApp: () => ({ adapter: {}, info: { quoteDecimals: 6 }, error: null, connection: {}, addons: { loaded: true, caps: {}, ctx: { dep: {} }, error: null } }),
  useLeanMarkets: () => ({ error: null, status: null, actionError: null, busy: null, loaded: true, addonsError: null, updateFunding: noop, updateLimits: noop, enableTrading: noop, refresh: noop, ...page.data }),
  useLeanAccount: () => ({ wallet: page.wallet, quoteDecimals: 6, tokenBalance: 5000n * U, refresh: noop }),
  useLeanAppFaucet: () => ({ enabled: false, busy: false, msg: null, claim: noop }),
});
export const walletCompat = () => ({
  useWalletCompat: () => ({ publicKey: page.wallet, connected: !!page.wallet, signTransaction: async (t: unknown) => t }),
  useConnectionCompat: () => ({ connection: null }),
});
/** the desk of the wallet's seat (hooks/lean/addons/useSeat): a seat with money and no position, the price servers up. `page.desk` = what a test changes; `page.of` = the market it was asked for */
export const seatDesk = (o: object = {}) => ({
  view: { address: someone(), seat: { asked: false, askTime: 0n, askSlot: 0n, ownSlot: 0n, askQty: 0n, keys: [], portfolio: someone() }, account: { equity: 500n * U, capital: 500n * U, lockedMargin: 0n, positions: [] } },
  readError: null, lane: { alive: 3, away: false, slot: 1000n, prices: [100n * U, 100n * U, 100n * U], capUsd: 10_000_000n * U, minUsd: null }, mayTrade: true, knows: true, myKey: null, busy: null, status: null, far: null,
  trade: async () => true, enter: async () => true, leave: async () => true, close: async () => true, askClose: async () => true, dropFar: noop, ...o,
});
export const seat = async (orig: () => Promise<object>) => ({ ...(await orig()), useSeat: (_ctx: unknown, it: MarketItem | null) => { page.of = it; return seatDesk(page.desk); } });
export const chart = () => ({ LeanChart: () => null });
export const indexStats = async (orig: () => Promise<object>) => ({ ...(await orig()), useIndexStats: () => ({ forMarket: () => null, volumeOf: () => null }) });
export const navigation = () => ({ useParams: () => ({}), useRouter: () => ({ push: () => {}, replace: () => {} }), usePathname: () => "/trade" });
export const shared = async (orig: () => Promise<object>) => ({ ...(await orig()), HistoryTable: () => null, LiquidationsTable: () => null, PositionsTable: () => null });

export const settled = () => act(async () => { await new Promise((r) => setTimeout(r, 0)); });
/** /trade/<market of `it`> with `wallet` connected (null = not connected) and `data` over the market list's defaults */
export async function renderTrade(it: MarketItem, o: { wallet?: PublicKey | null; data?: Record<string, unknown>; LeanTrade: (p: { market?: string }) => unknown }) {
  page.wallet = o.wallet ?? null;
  page.data = { items: [it], ...o.data };
  const Page = o.LeanTrade as React.FC<{ market?: string }>;
  const r = render(<Page market={it.address.toBase58()} />);
  // the rules of a market are a part of the page whose code comes after it (trade/later.tsx)
  await act(async () => { await import("@/components/lean/app/trade/MarketInfo"); });
  await settled();
  return r;
}
export const byId = (id: string) => screen.getByTestId(id) as HTMLInputElement & HTMLButtonElement;
export const side = (buys: boolean) => fireEvent.click(byId(buys ? "seat-side-long" : "seat-side-short"));
export const typeSize = (v: string) => fireEvent.change(byId("seat-size-input"), { target: { value: v } });
