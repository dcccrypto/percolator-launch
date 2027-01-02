"use client";

/**
 * What stands between a person and a first trade, as one line with one button that fixes it where they are: test money, or SOL for fees. Nothing when there is nothing
 * to do, while it is not known, and without a wallet (the header's Connect button is that step).
 */
import { useEffect, useState, type FC } from "react";
import useSWR from "swr";
import { Button, ButtonLink, NextStep } from "../../kit";
import { useWalletCompat } from "@/hooks/useWalletCompat";
import { useLeanAccount, useLeanApp, useLeanAppFaucet } from "../LeanAppProvider";

/** a first trade and its account rent cost less than this (lamports) */
export const LOW_SOL = 10_000_000;
export const LOOK_AGAIN_MS = 2_500;
/** the faucet gives nothing, SOL included, to a wallet that already holds half a grant (app/api/lean/faucet/core.ts) */
const HALF_GRANT = 1_250_000_000n;

export type OnboardStep = "money" | "fees" | "fees-elsewhere" | null;
/** an answer of the faucet's that stays the same when it is asked again today (core.ts) */
export const faucetIsDone = (msg: string | null | undefined): boolean => /^(Already claimed|This network address)/.test(msg ?? "");
export const onboardStep = (p: { wallet: boolean; usdc: bigint | null | undefined; lamports: number | null | undefined; faucet: boolean }): OnboardStep => {
  if (!p.wallet || p.usdc === null || p.usdc === undefined) return null;
  if (p.usdc === 0n && p.faucet) return "money";
  if (p.lamports !== null && p.lamports !== undefined && p.lamports < LOW_SOL) return p.faucet && p.usdc < HALF_GRANT ? "fees" : "fees-elsewhere";
  return null;
};

export const Onboard: FC = () => {
  const app = useLeanApp(), a = useLeanAccount(), faucet = useLeanAppFaucet();
  const w = a.wallet?.toBase58() ?? null;
  // the faucet gives SOL in the same transaction as the USDC, also from the button in the order box: once there is money, only a read from after it counts
  const sol = useSWR(w && typeof app.connection?.getBalance === "function" ? ["lean-wallet-sol", w, !!a.tokenBalance] : null, () => app.connection.getBalance(a.wallet!, "confirmed"), { /* SOL is only the next step once there is test money */ refreshInterval: a.tokenBalance ? 30_000 : 0, dedupingInterval: 10_000, revalidateOnFocus: false });
  // a node or a proxy that is a second behind shows the money without the SOL that came with it: only a second look says that it is missing
  const low = !!a.tokenBalance && sol.data !== undefined && sol.data < LOW_SOL, [sure, setSure] = useState<string | null>(null);
  useEffect(() => { if (!low || !w) { setSure(null); return; } let on = true; const t = setTimeout(() => void sol.mutate().then((v) => { if (on && v !== undefined && v < LOW_SOL) setSure(w); }, () => {}), LOOK_AGAIN_MS); return () => { on = false; clearTimeout(t); }; }, [low, w]); // eslint-disable-line react-hooks/exhaustive-deps
  const [claimed, setClaimed] = useState(false);
  // before the faucet has said whether it is on, no step is named: it would change under the finger
  const step = !faucet.checked ? null : onboardStep({ wallet: !!w, usdc: a.tokenBalance, lamports: low && sure !== w ? undefined : sol.data, faucet: faucet.enabled && !(!!a.tokenBalance && faucetIsDone(faucet.msg)) });
  const claim = () => void faucet.claim().then(() => { setClaimed(true); void a.refresh(); void sol.mutate(); });
  if (!step) return claimed && faucet.msg ? <NextStep testid="lean-onboard-done" action={<ButtonLink href="/trade" kind="act" size="s">Trade</ButtonLink>}><span role="status">{faucet.msg}</span></NextStep> : null;
  return (
    <NextStep testid="lean-onboard" action={step === "fees-elsewhere"
      ? <ButtonLink href="https://faucet.solana.com" kind="act" size="s">Get devnet SOL</ButtonLink>
      : <Button size="s" kind="act" data-testid="lean-onboard-claim" busy={faucet.busy} onClick={claim}>{step === "money" ? "Get free test money" : "Get SOL for fees"}</Button>}>
      <span role="status">{faucet.msg ?? (step === "money" ? "Your wallet has no test USDC yet." : "Your wallet needs a little devnet SOL for network fees.")}</span>
    </NextStep>
  );
};

/** the same, asked for only when a wallet is there: a visitor's page asks nothing of the faucet or the chain */
export const OnboardConnected: FC = () => (useWalletCompat().publicKey ? <Onboard /> : null);
