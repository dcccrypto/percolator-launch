// @vitest-environment happy-dom
/** /create offers "Finish opening" for a market that was never opened, not for one whose creator took the liquidity out. */
import { afterEach, expect, it, vi } from "vitest";
import { cleanup, render } from "@testing-library/react";
import { Keypair } from "@solana/web3.js";

const s = vi.hoisted(() => ({ items: [] as unknown[], unfinished: [] as { name: string }[] }));
const me = Keypair.generate().publicKey;
vi.mock("next/navigation", () => ({ useParams: () => ({}), useRouter: () => ({ push: () => {} }), usePathname: () => "/create" }));
vi.mock("@/hooks/useWalletCompat", () => ({ useWalletCompat: () => ({ publicKey: me, connected: true }), useConnectionCompat: () => ({ connection: null }) }));
vi.mock("@/components/lean/addons/CreateMarketPanel", () => ({ CreateMarketPanel: (p: { unfinished: { name: string }[] }) => { s.unfinished = p.unfinished; return null; } }));
vi.mock("@/components/lean/app/LeanAppProvider", () => ({ useLeanApp: () => ({ adapter: {}, error: null, addons: { loaded: true, caps: { createMarket: true }, ctx: {}, error: null } }), useLeanAccount: () => ({ wallet: me, refresh: () => {} }), useLeanAppFaucet: () => ({ enabled: false }), useLeanMarkets: () => ({ items: [] }) }));
vi.mock("@/components/lean/app/shared", async (o) => ({ ...(await o<typeof import("@/components/lean/app/shared")>()), useOrderedMarkets: () => ({ ordered: s.items, nameOf: (it: { label: string }) => it.label, refresh: () => {} }) }));
import LeanCreate from "@/components/lean/app/pages/LeanCreate";

afterEach(cleanup);
const item = (label: string, stage: string) => ({ label, address: Keypair.generate().publicKey, record: Keypair.generate().publicKey, creator: me, trading: { stage, lpEquity: 0n, lpAuth: null } });
it("only the never-opened market is offered", () => {
  s.items = [item("new", "no-risk"), item("emptied", "no-liquidity"), item("open", "ready")];
  render(<LeanCreate />);
  expect(s.unfinished.map((u) => u.name)).toEqual(["new"]);
});
