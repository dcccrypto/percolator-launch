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
};
export const someone = () => Keypair.generate().publicKey;
const noop = async () => {};
export const provider = () => ({
  useLeanApp: () => ({ adapter: {}, info: { quoteDecimals: 6 }, error: null, connection: {}, addons: { loaded: true, caps: {}, ctx: { dep: {} }, error: null } }),
  useLeanMarkets: () => ({ error: null, status: null, actionError: null, busy: null, loaded: true, addonsError: null, updateFunding: noop, updateLimits: noop, trade: noop, closePosition: noop, closePart: noop, partBusy: () => false, enableTrading: noop, refresh: noop, ...page.data }),
  useLeanAccount: () => ({
    actions: { busy: null, status: null, error: null, deposit: noop, withdraw: noop }, wallet: page.wallet, quoteDecimals: 6, tokenBalance: 5000n * U, refresh: noop,
    account: page.wallet ? { equity: 5000n * U, capital: 5000n * U, lockedMargin: 0n, totalInitialMargin: 0n, totalMaintenanceMargin: 0n, positions: [], healthState: null } : null,
  }),
  useLeanAppFaucet: () => ({ enabled: false, busy: false, msg: null, claim: noop }),
});
export const walletCompat = () => ({
  useWalletCompat: () => ({ publicKey: page.wallet, connected: !!page.wallet, signTransaction: async (t: unknown) => t }),
  useConnectionCompat: () => ({ connection: null }),
});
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
  await settled();
  return r;
}
export const byId = (id: string) => screen.getByTestId(id) as HTMLInputElement & HTMLButtonElement;
export const side = (buys: boolean) => fireEvent.click(byId(buys ? "lean-side-long" : "lean-side-short"));
export const typeSize = (v: string) => fireEvent.change(byId("lean-size-input"), { target: { value: v } });
