"use client";

/**
 * One Lean engine adapter and one add-on context for the whole app (mounted once in app/providers.tsx on a Lean build), so every page shares
 * them across client navigation. Page data comes from SWR-backed hooks (useLeanData, useMarketLimits) whose keys are global: two pages, or two
 * panels on one page, asking for the same read share one request and one cache.
 */
import { createContext, useContext, useMemo, type FC, type ReactNode } from "react";
import type { Connection, PublicKey } from "@solana/web3.js";
import { useWalletCompat } from "@/hooks/useWalletCompat";
import { useLeanAdapter, useLeanData, useLeanActions, type LeanData, type LeanActions } from "@/hooks/lean/useLeanEngine";
import { useAddons } from "@/hooks/lean/addons/useAddons";
import { useMarketLimits, type MarketLimitsData } from "@/hooks/lean/addons/useMarketLimits";
import { useLeanFaucet } from "@/hooks/lean/useLeanFaucet";
import type { EngineAdapter, EngineInfo } from "@/lib/engine/types";
import type { AddonsContext } from "@/lib/engine/addons/context";
import type { AddonCapabilities } from "@/lib/engine/addons/deployment";

export interface LeanApp {
  adapter: EngineAdapter | null;
  info: EngineInfo | null;
  /** the deployment could not be loaded (plain sentence) */
  error: string | null;
  connection: Connection;
  addons: { ctx: AddonsContext | null; caps: AddonCapabilities | null; error: string | null; loaded: boolean };
}

const Ctx = createContext<LeanApp | null>(null);

export const LeanAppProvider: FC<{ children: ReactNode }> = ({ children }) => {
  const { adapter, info, error, connection } = useLeanAdapter();
  const addons = useAddons(adapter, connection);
  const value = useMemo(() => ({ adapter, info, error, connection, addons }), [adapter, info, error, connection, addons]);
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
};

export function useLeanApp(): LeanApp {
  const v = useContext(Ctx);
  if (!v) throw new Error("useLeanApp outside LeanAppProvider (the page is rendered on a non-Lean build)");
  return v;
}

/** the connected wallet's trading account (collateral, equity, positions), its quote-token balance and the account actions */
export function useLeanAccount(): LeanData & { actions: LeanActions; wallet: PublicKey | null; quoteDecimals: number } {
  const app = useLeanApp();
  const w = useWalletCompat();
  const data = useLeanData(app.adapter, app.connection, w.publicKey ?? null);
  const actions = useLeanActions(app.adapter, app.connection, data.refresh);
  return { ...data, actions, wallet: w.publicKey ?? null, quoteDecimals: app.info?.quoteDecimals ?? 6 };
}

/** every launcher / risk-controlled market with mark, funding, limits, trading state and the wallet's position, plus the trade / enable actions */
export function useLeanMarkets(): MarketLimitsData & { loaded: boolean; addonsError: string | null } {
  const app = useLeanApp();
  const w = useWalletCompat();
  const d = useMarketLimits(app.addons.ctx, w.publicKey ?? null);
  return { ...d, loaded: app.addons.loaded, addonsError: app.addons.error };
}

/** devnet faucet (test USDC + a little SOL), when the server has it on */
export function useLeanAppFaucet() {
  const app = useLeanApp();
  const w = useWalletCompat();
  return useLeanFaucet(w.publicKey?.toBase58() ?? null, app.info?.quoteMint.toBase58() ?? null);
}
