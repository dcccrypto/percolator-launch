"use client";

/** My markets: the pool has lost much of its best value of the last 7 days, so the price servers take no new positions. Its owner sees the loss and can open it again with a signature that moves no money. */
import { useContext, useEffect, useMemo, useRef, useState, useSyncExternalStore, type FC } from "react";
import type { PublicKey } from "@solana/web3.js";
import { Button } from "@/components/ui/Button";
import { useWalletCompat } from "@/hooks/useWalletCompat";
import { LiveServers } from "@/hooks/lean/addons/useLivePrice";
import { friendlyRpcError } from "@/lib/engine/friendly-error";
import { laneFor } from "@/lib/engine/addons/seat/servers";
import { STOP_NEAR_PCT, type StopSaid } from "@/lib/engine/addons/seat/stop";

const none = () => () => {};
export const PoolStop: FC<{ pool: PublicKey; /** the market's address, for the test ids */ id: string }> = ({ pool, id }) => {
  const urls = useContext(LiveServers), lane = useMemo(() => (urls && typeof WebSocket !== "undefined" ? laneFor(urls) : null), [urls]), w = useWalletCompat(), k = pool.toBase58();
  useEffect(() => lane?.watch(pool), [lane, k]); // eslint-disable-line react-hooks/exhaustive-deps
  const text = useSyncExternalStore(lane ? (f) => lane.subscribe(f) : none, () => JSON.stringify(lane?.state(pool).stop ?? null), () => "null"), s = JSON.parse(text) as StopSaid | null;
  const [busy, setBusy] = useState(false), [said, setSaid] = useState<{ bad: boolean; text: string } | null>(null), pressed = useRef(false);
  if (!lane || (!said && (!s || (!s.stopped && s.lostPct < STOP_NEAR_PCT)))) return null;
  const press = async () => {
    if (pressed.current || !s) return; if (!w.signMessage) { setSaid({ bad: true, text: "This wallet cannot sign a text. Use another wallet app with the same key." }); return; }
    pressed.current = true; setBusy(true); setSaid(null);
    try { const r = await lane.goOn(pool, s.lostPct, w.signMessage); setSaid(r.open ? { bad: false, text: "Open again. The loss is counted anew from now on." } : { bad: true, text: r.why ?? "The price servers said no." }); }
    catch (e) { setSaid({ bad: true, text: friendlyRpcError(e) }); } finally { pressed.current = false; setBusy(false); }
  };
  const lost = s ? `${s.lostPct.toFixed(1)} %` : "";
  return (
    <div data-testid={`pool-stop-${id}`} data-stopped={s?.stopped ? "yes" : "no"} className="mt-3 rounded-sm border border-[var(--warning)] p-3">
      {s && (s.stopped || s.lostPct >= STOP_NEAR_PCT) ? <>
        <p className="text-[13px] font-medium">{s.stopped ? "No new positions: your liquidity has lost " : "Your liquidity has lost "}<span data-testid={`pool-stop-lost-${id}`} className="tabular-nums">{lost}</span></p>
        <p className="mt-1 text-[12px] text-[var(--text-secondary)]">Measured from its best value of the last 7 days; money you or others paid in or took out does not count. {s.stopped
          ? "Traders can still close. It opens by itself if the liquidity wins most of it back. If the token's price was pushed up or down to take your money, it can happen again: you can lose about as much again before it stops the next time."
          : "The market now takes smaller positions, and at 10 % it takes no new ones."}</p>
        <Button size="sm" variant="secondary" className="mt-2" data-testid={`pool-stop-go-${id}`} disabled={busy} loading={busy} onClick={() => void press()}>{s.stopped ? `Take new positions again, after a loss of ${lost}` : "Count the loss anew"}</Button>
      </> : null}
      {said ? <p data-testid={`pool-stop-said-${id}`} role="status" className={`mt-2 text-[12px] ${said.bad ? "text-[var(--warning)]" : "text-[var(--text-secondary)]"}`}>{said.text}</p> : null}
    </div>
  );
};
