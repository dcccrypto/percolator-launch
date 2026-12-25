"use client";

/**
 * The core user journey on the Lean engine, in one screen: connect -> markets -> deposit -> open / close -> position +
 * PnL -> withdraw -> LP vault. Everything goes through lib/engine (EngineAdapter + flows); this component knows no
 * Lean account layout and builds no instruction. `data-testid`s are the contract with the journey tests.
 */
import { ACCOUNT_EQUITY_HINT, ACCOUNT_EQUITY_LABEL, ACCOUNT_MM_HINT, ACCOUNT_MM_LABEL } from "@/lib/engine/leg-health-copy";
import { FC, useEffect, useMemo, useState } from "react";
import { useWalletCompat } from "@/hooks/useWalletCompat";
import { ConnectButton } from "@/components/wallet/ConnectButton";
import { useLeanAdapter, useLeanData, useLeanActions } from "@/hooks/lean/useLeanEngine";
import { formatUnits, parseUnits } from "@/lib/engine/units";
import type { Side } from "@/lib/engine/types";
import { useLeanFaucet } from "@/hooks/lean/useLeanFaucet";
import { DeploymentIds } from "./DeploymentIds";
import { ClusterBadge } from "./ClusterBadge";
import { OpenPreview } from "./OpenPreview";
import { useAddons } from "@/hooks/lean/addons/useAddons";
import { AddonsSection, LimitsSection, hasLimits } from "@/components/lean/addons/AddonsSection";
import { pointerState, POINTER_TEXT } from "@/lib/engine/addons/views/market-order";
import { LeanHistory } from "@/components/lean/HistoryPanel";
import { isMarketPaused, PAUSED_HINT, PAUSED_LABEL } from "@/lib/engine/market-paused";
import { vaultDepositBlocked, VAULT_DEPOSIT_QUEUED } from "@/lib/engine/core-rules";
import { useChoice, useTypedAmount, useTypedOwner } from "@/hooks/lean/useTypedAmount";
import { BoxNote } from "@/components/lean/BoxNote";

const box = "rounded-sm border border-[var(--border)] p-4";
const btn = "min-h-10 rounded-sm border border-[var(--border)] px-4 text-[13px] font-medium disabled:opacity-50";
const input = "min-h-10 w-full rounded-sm border border-[var(--border)] bg-transparent px-3 text-[13px]";

export const LeanJourney: FC<{ manifest?: unknown; addonsManifest?: unknown }> = ({ manifest, addonsManifest }) => {
  const wallet = useWalletCompat();
  const { adapter, info, error: adapterError, connection } = useLeanAdapter(manifest);
  const data = useLeanData(adapter, connection, wallet.publicKey);
  const act = useLeanActions(adapter, connection, data.refresh, data.seedAccount);
  const addons = useAddons(adapter, connection, addonsManifest);
  const faucet = useLeanFaucet(wallet.publicKey?.toBase58() ?? null, info?.quoteMint.toBase58() ?? null);
  const dec = info?.quoteDecimals ?? 6;
  const usd = (v: bigint | null | undefined, f = 2) => (v == null ? "-" : formatUnits(v, dec, f));

  const [marketId, setMarketId] = useState("");

  // the market on screen stays the one of this ticket, picked or not: a read of the list without it changes neither market, side nor amount, and what is typed meanwhile is for that market.
  // typedFor: an amount was typed, the page was left and opened again
  const typedFor = useTypedOwner("core-order"), of = marketId || typedFor || data.markets?.[0]?.id || "";
  useEffect(() => { if (!marketId && of) setMarketId(of); }, [marketId, of]);
  const market = useMemo(() => data.markets?.find((m) => m.id === of), [data.markets, of]);
  const depBox = useTypedAmount("deposit"), wdBox = useTypedAmount("withdraw", "", true), sizeBox = useTypedAmount("core-order", of), lpBox = useTypedAmount("lp");
  const [side, setSide] = useChoice<Side>("core-order", of, "long");
  const depositText = depBox.text ?? "", withdrawText = wdBox.text ?? "", notionalText = sizeBox.text ?? "", lpText = lpBox.text ?? "";
  const notional = parseUnits(notionalText, dec);
  const deposit = parseUnits(depositText, dec);
  /** empty text = withdraw everything; text that does not parse (or is <= 0) must NOT fall through to "everything" */
  const withdrawAmount = parseUnits(withdrawText, dec);
  const lp = parseUnits(lpText, dec);
  const connected = !!wallet.publicKey;
  const busy = act.busy !== null;
  // a launcher deployment lists no market in its base manifest: the core table and ticket would be empty, so the launcher's list goes first instead
  const coreEmpty = data.markets?.length === 0;
  const launcherFirst = coreEmpty && !!addons.ctx && !!addons.caps && hasLimits(addons.caps);

  if (adapterError) return <div data-testid="lean-unavailable" className={box}>{adapterError}</div>;
  if (!adapter) return <div data-testid="lean-loading" className={box}>Loading the Lean deployment…</div>;

  return (
    <div data-testid="lean-journey" className="mx-auto flex max-w-5xl flex-col gap-4 p-4">
      <header className="flex items-center justify-between">
        <div>
          <h1 className="flex items-center gap-2 text-lg font-semibold">Percolator on Lean <ClusterBadge /></h1>
          <p data-testid="lean-cluster" className="text-[12px] text-[var(--text-muted)]">{info?.cluster ?? "unknown cluster"} · quote token {info?.quoteMint.toBase58().slice(0, 6)}…</p>
          {info && <DeploymentIds info={info} />}
        </div>
        <ConnectButton />
      </header>

      {(act.error || act.status) && (
        <div data-testid="lean-status" data-kind={act.error ? "error" : "ok"} className={box} role="status">
          {act.error ?? act.status}
        </div>
      )}

      {coreEmpty ? (
        <section data-testid="lean-markets" data-empty="true" className={box}>
          <p data-testid="lean-markets-pointer" className="text-[13px]">
            {POINTER_TEXT[pointerState({ loaded: addons.loaded, error: addons.error, launcherFirst })]}
          </p>
        </section>
      ) : (
        <section data-testid="lean-markets" className={box}>
          <h2 className="mb-2 font-medium">Markets</h2>
          <table className="w-full text-[13px]">
            <thead><tr className="text-left text-[var(--text-muted)]"><th>Market</th><th>Mark</th><th>Status</th><th>Open interest (L / S)</th></tr></thead>
            <tbody>
              {data.markets?.map((m) => (
                <tr key={m.id} data-testid={`lean-market-${m.symbol}`} className="cursor-pointer" onClick={() => setMarketId(m.id)}>
                  <td>{m.symbol}</td><td>${usd(m.markPrice)}</td><td data-testid={`lean-market-status-${m.symbol}`} title={isMarketPaused(m) ? PAUSED_HINT : undefined}>{isMarketPaused(m) ? PAUSED_LABEL : m.status}</td>
                  <td>{formatUnits(m.oiLong, 6, 4)} / {formatUnits(m.oiShort, 6, 4)}</td>
                </tr>
              )) ?? <tr><td colSpan={4}>Loading…</td></tr>}
            </tbody>
          </table>
        </section>
      )}
      {launcherFirst && addons.ctx ? <LimitsSection ctx={addons.ctx} /> : null}

      {!connected ? (
        <div data-testid="lean-connect-prompt" className={box}>Connect a wallet to deposit and trade.</div>
      ) : (
        <>
          <section data-testid="lean-account" className={box}>
            <h2 className="mb-2 font-medium">Your account</h2>
            <dl className="grid grid-cols-2 gap-1 text-[13px] md:grid-cols-4">
              <div><dt className="text-[var(--text-muted)]">Wallet balance</dt><dd data-testid="lean-wallet-balance">{data.tokenBalance == null ? (wallet.publicKey ? "…" : "$-") : `$${usd(data.tokenBalance)}`}</dd></div>
              <div><dt className="text-[var(--text-muted)]">Collateral</dt><dd data-testid="lean-capital">{data.account === undefined ? "…" : data.account ? `$${usd(data.account.capital, 6)}` : "no account yet"}</dd></div>
              <div><dt className="text-[var(--text-muted)]" title={ACCOUNT_EQUITY_HINT}>{ACCOUNT_EQUITY_LABEL}</dt><dd data-testid="lean-equity">{data.account ? `$${usd(data.account.equity, 6)}` : "-"}</dd></div>
              <div><dt className="text-[var(--text-muted)]" title={ACCOUNT_MM_HINT}>{ACCOUNT_MM_LABEL}</dt><dd data-testid="lean-mm">{data.account ? `$${usd(data.account.totalMaintenanceMargin, 6)}` : "-"}</dd></div>
            </dl>
            {faucet.enabled && connected && (
              <div className="mt-2 flex items-center gap-2">
                <button data-testid="lean-faucet" className={btn} disabled={faucet.busy} onClick={() => faucet.claim().then(() => data.refresh())}>Get test USDC</button>
                {faucet.msg && <span data-testid="lean-faucet-msg" className="text-[13px]">{faucet.msg}</span>}
              </div>
            )}
            <div className="mt-3 flex flex-wrap gap-2">
              <input data-testid="lean-deposit-input" className={`${input} max-w-40`} inputMode="decimal" placeholder="USDC" value={depositText} readOnly={depBox.locked} onChange={(e) => depBox.type(e.target.value)} />
              <button data-testid="lean-deposit-submit" className={btn} disabled={depBox.resting || busy || data.account === undefined || !deposit || deposit <= 0n} onClick={() => deposit && act.deposit(deposit, depBox.sending())}>
                {data.account ? "Deposit" : "Create account & deposit"}
              </button>
              <input data-testid="lean-withdraw-input" className={`${input} max-w-40`} inputMode="decimal" placeholder="all" value={withdrawText} readOnly={wdBox.locked} onChange={(e) => wdBox.type(e.target.value)} />
              <button data-testid="lean-withdraw-submit" className={btn} disabled={busy || wdBox.resting || !data.account || (withdrawText.trim() !== "" && !withdrawAmount)} onClick={() => act.withdraw(withdrawText.trim() ? (withdrawAmount ?? undefined) : undefined, wdBox.sending())}>
                Withdraw
              </button>
              <button data-testid="lean-close-account" className={btn} disabled={busy || !data.account || data.account.capital > 0n || data.account.positions.length > 0} onClick={() => act.closeAccount()}>Close account</button>
              <BoxNote boxes={[depBox, wdBox, sizeBox, lpBox]} busy={busy} testid="lean-withdraw-wait" />
            </div>
          </section>

          {!coreEmpty && <section data-testid="lean-ticket" className={box}>
            <h2 className="mb-2 font-medium">Trade</h2>
            <div className="flex flex-wrap items-center gap-2">
              <select data-testid="lean-market-select" className={`${input} max-w-32`} value={market?.id ?? ""} onChange={(e) => setMarketId(e.target.value)}>
                {!market && <option value="" disabled>Loading</option>}
                {data.markets?.map((m) => <option key={m.id} value={m.id}>{isMarketPaused(m) ? `${m.symbol} (paused)` : m.symbol}</option>)}
              </select>
              <button data-testid="lean-side-long" aria-pressed={side === "long"} className={btn} disabled={sizeBox.locked} onClick={() => setSide("long")}>Long</button>
              <button data-testid="lean-side-short" aria-pressed={side === "short"} className={btn} disabled={sizeBox.locked} onClick={() => setSide("short")}>Short</button>
              <input data-testid="lean-size-input" className={`${input} max-w-40`} inputMode="decimal" placeholder="Size in USDC" value={notionalText} readOnly={sizeBox.locked} onChange={(e) => sizeBox.type(e.target.value)} />
              <button data-testid="lean-open-submit" className={btn} disabled={sizeBox.resting || busy || !data.account || !market || isMarketPaused(market) || !notional || notional <= 0n}
                onClick={() => market && notional && act.open({ marketId: market.id, side, notional, markPrice: market.markPrice }, sizeBox.sending())}>
                Open {side} {market?.symbol}
              </button>
            </div>
            {market && isMarketPaused(market) && <p data-testid="lean-market-paused" role="status" className="mt-2 text-[13px] text-[var(--text-muted)]">{PAUSED_LABEL}. {PAUSED_HINT}</p>}
            {market && notional !== null && notional > 0n && <OpenPreview symbol={market.symbol} side={side} notional={notional} mark={market.markPrice} quoteDecimals={dec} />}
          </section>}

          <section data-testid="lean-positions" className={box}>
            <h2 className="mb-2 font-medium">Positions</h2>
            {!data.account?.positions.length ? <p data-testid="lean-no-positions" className="text-[13px] text-[var(--text-muted)]">No open positions.</p> : (
              <table className="w-full text-[13px]">
                <thead><tr className="text-left text-[var(--text-muted)]"><th>Market</th><th>Side</th><th>Size</th><th>Notional</th><th>PnL</th><th /></tr></thead>
                <tbody>
                  {data.account.positions.map((p) => (
                    <tr key={p.marketId} data-testid={`lean-position-${p.symbol}`}>
                      <td>{p.symbol}</td><td data-testid={`lean-position-side-${p.symbol}`}>{p.side}</td>
                      <td>{formatUnits(p.size, 6, 6)}</td><td>${usd(p.notional)}</td>
                      <td data-testid={`lean-position-pnl-${p.symbol}`} data-sign={p.pnl > 0n ? "+" : p.pnl < 0n ? "-" : "0"}>${usd(p.pnl, 4)}</td>
                      <td>{p.foreign
                        ? <span data-testid={`lean-close-elsewhere-${p.marketId}`} className="text-[12px] text-[var(--text-muted)]">Close it on its market card</span>
                        : <button data-testid={`lean-close-${p.symbol}`} className={btn} disabled={busy} onClick={() => act.close(p.marketId)}>Close</button>}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </section>

          <LeanHistory trader={wallet.publicKey?.toBase58() ?? null} />

          {adapter.capabilities.lpVault && data.vault && (
            <section data-testid="lean-vault" className={box}>
              <h2 className="mb-2 font-medium">Earn vault</h2>
              <dl className="grid grid-cols-2 gap-1 text-[13px] md:grid-cols-4">
                <div><dt className="text-[var(--text-muted)]">Vault size</dt><dd data-testid="lean-vault-nav">${usd(data.vault.nav)}</dd></div>
                <div><dt className="text-[var(--text-muted)]">Share price</dt><dd>${formatUnits(data.vault.sharePriceE6, 6, 6)}</dd></div>
                <div><dt className="text-[var(--text-muted)]">Your value</dt><dd data-testid="lean-vault-value">{data.vault.receipt ? `$${usd(data.vault.receipt.value, 4)}` : "-"}</dd></div>
                <div><dt className="text-[var(--text-muted)]">Queued withdrawal</dt><dd data-testid="lean-vault-pending">{data.vault.receipt ? data.vault.receipt.pendingWithdrawShares.toString() : "-"}</dd></div>
              </dl>
              <div className="mt-3 flex flex-wrap gap-2">
                <input data-testid="lean-lp-input" className={`${input} max-w-40`} inputMode="decimal" placeholder="USDC" value={lpText} readOnly={lpBox.locked} onChange={(e) => lpBox.type(e.target.value)} />
                <button data-testid="lean-lp-deposit" className={btn} disabled={lpBox.resting || busy || vaultDepositBlocked(data.vault.receipt?.pendingWithdrawShares) || !lp || lp <= 0n} onClick={() => lp && act.vaultDeposit(lp, lpBox.sending())}>Deposit</button>
                <button data-testid="lean-lp-request" className={btn} disabled={busy || !data.vault.receipt || data.vault.receipt.shares === 0n || data.vault.receipt.pendingWithdrawShares > 0n} onClick={() => act.vaultRequestWithdraw()}>Request withdrawal</button>
                <button data-testid="lean-lp-withdraw" className={btn} disabled={busy || !data.vault.receipt || data.vault.receipt.pendingWithdrawShares === 0n} onClick={() => act.vaultWithdraw()}>Withdraw</button>
              </div>
              {vaultDepositBlocked(data.vault.receipt?.pendingWithdrawShares) && <p data-testid="lean-lp-blocked" className="mt-2 text-[12px] text-[var(--warning)]">{VAULT_DEPOSIT_QUEUED}</p>}
              <p className="mt-2 text-[12px] text-[var(--text-muted)]">Withdrawals are queued first and can be completed after about {Math.max(1, Math.ceil(Number(data.vault.withdrawDelaySlots) * 0.4 / 60))} min. A withdrawal request you leave open does not expire: you can complete it any time after the wait.</p>
            </section>
          )}

        </>
      )}

      {addons.ctx && addons.caps ? <AddonsSection ctx={addons.ctx} caps={addons.caps} skipLimits={launcherFirst} /> : null}
      {addons.error ? <div data-testid="lean-addons-error" className={box}>Add-ons unavailable: {addons.error}</div> : null}
      {!addons.caps?.createMarket && !addons.error ? (
        <p data-testid="lean-create-market-note" className="text-[12px] text-[var(--text-muted)]">Creating a market needs the launcher add-on, which is not configured on this deployment.</p>
      ) : null}
    </div>
  );
};
