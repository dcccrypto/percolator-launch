"use client";

/**
 * Create a market through the Percolator launcher: pick a price feed, set the rules (defaults filled in), see the fee split the launcher
 * will apply, launch in 2 wallet approvals ("1/2 ..."). Below: the launcher's markets with a Verified badge.
 * Props follow the add-on panel contract: `{ ctx }` only; the wallet comes from useWalletCompat.
 */
import { FC, useMemo, useState } from "react";
import { useWalletCompat } from "@/hooks/useWalletCompat";
import { useLauncher } from "@/hooks/lean/addons/useLauncher";
import type { AddonsContext } from "@/lib/engine/addons/context";
import { DEFAULT_LAUNCH, feeSplit, validateLaunch, type LaunchInputs } from "@/lib/engine/addons/launcher";
import { formatUnits, parseUnits } from "@/lib/engine/units";
import { LauncherMarketsTable } from "./LauncherMarketsTable";

const box = "rounded-sm border border-[var(--border)] p-4";
const btn = "min-h-10 rounded-sm border border-[var(--border)] px-4 text-[13px] font-medium disabled:opacity-50";
const input = "min-h-10 w-full rounded-sm border border-[var(--border)] bg-transparent px-3 text-[13px]";
const pct = (bps: bigint) => `${Number(bps) / 100}%`;
const parseBps = (t: string): bigint | null => { const v = parseUnits(t, 2); return v === null ? null : v; }; // "0.10" (percent) -> 10 bps

export const CreateMarketPanel: FC<{ ctx: AddonsContext }> = ({ ctx }) => {
  const wallet = useWalletCompat();
  const L = useLauncher(ctx, wallet.publicKey);
  const [feedKey, setFeedKey] = useState("");
  const [price, setPrice] = useState<string | null>(null); // null = follow the picked feed's live market price
  const [klass, setKlass] = useState<0 | 1>(0);
  const [f, setF] = useState({ im: "10", mm: "5", liq: "0.5", fee: "0.1", move: "0.5", oi: "10000", age: "240", minMm: "0.001" });
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) => setF((o) => ({ ...o, [k]: e.target.value }));
  const feed = useMemo(() => L.feeds?.find((x) => x.symbol === (feedKey || L.feeds?.[0]?.symbol)), [L.feeds, feedKey]);

  const mark = feed ? L.marks?.[feed.symbol] : undefined;
  const priceText = price ?? (mark !== undefined ? formatUnits(mark, 6, 2) : "");
  const inputs: Partial<LaunchInputs> = {
    feed, oracleClass: klass, initPrice: parseUnits(priceText, 6) ?? undefined, imBps: parseBps(f.im) ?? undefined, mmBps: parseBps(f.mm) ?? undefined, liqFeeBps: parseBps(f.liq) ?? undefined,
    tradeFeeBps: parseBps(f.fee) ?? undefined, maxMoveBps: parseBps(f.move) ?? undefined, maxOi: parseUnits(f.oi, 6) ?? undefined,
    maxStaleness: /^\d+$/.test(f.age) ? (BigInt(f.age) * 5n) / 2n : 0n, minMm: parseUnits(f.minMm, 6) ?? undefined, // max age: about 2.5 slots per second
  };
  const problems = L.cfg ? validateLaunch(inputs, L.cfg, L.gate ?? null) : ["Loading the launcher…"];
  const split = L.cfg ? feeSplit(L.cfg) : null;
  const ready = problems.length === 0 && !!wallet.publicKey && !L.busy;
  const step = L.status?.match(/^(\d)\/2/)?.[1];

  return (
    <div data-testid="launcher-panel" className="flex flex-col gap-4">
      <section data-testid="launcher-create" className={box}>
        <h2 className="mb-2 font-medium">Create a market</h2>
        <div className="grid gap-2 md:grid-cols-3 text-[13px]">
          <label>Price feed
            <select data-testid="launcher-feed" className={input} value={feed?.symbol ?? ""} onChange={(e) => setFeedKey(e.target.value)}>
              {L.feeds?.map((x) => <option key={x.symbol} value={x.symbol}>{x.label}</option>)}
            </select>
          </label>
          {ctx.dep.feedRelay && (
            <label>Price and funding
              <select data-testid="launcher-class" className={input} value={klass} onChange={(e) => setKlass(e.target.value === "1" ? 1 : 0)}>
                <option value={0}>Price only</option>
                <option value={1}>Real funding (FeedRelay)</option>
              </select>
            </label>
          )}
          <label>Starting price (USDC)<input data-testid="launcher-price" className={input} inputMode="decimal" value={priceText} onChange={(e) => setPrice(e.target.value)} /></label>
          <label>Open interest cap (USDC)<input data-testid="launcher-oi" className={input} inputMode="decimal" value={f.oi} onChange={set("oi")} /></label>
          <label>Initial margin (%)<input data-testid="launcher-im" className={input} inputMode="decimal" value={f.im} onChange={set("im")} /></label>
          <label>Maintenance margin (%)<input data-testid="launcher-mm" className={input} inputMode="decimal" value={f.mm} onChange={set("mm")} /></label>
          <label>Liquidation fee (%)<input data-testid="launcher-liq" className={input} inputMode="decimal" value={f.liq} onChange={set("liq")} /></label>
          <label>Trading fee (%)<input data-testid="launcher-fee" className={input} inputMode="decimal" value={f.fee} onChange={set("fee")} /></label>
          <label>Max price move per update (%)<input data-testid="launcher-move" className={input} inputMode="decimal" value={f.move} onChange={set("move")} /></label>
          <label>Price max age (seconds)<input data-testid="launcher-age" className={input} inputMode="numeric" value={f.age} onChange={set("age")} /></label>
        </div>
        {L.gate !== undefined && L.gate !== null && <p data-testid="launcher-gate" className="mt-2 text-[13px]">Creation is gated (BetaGate beta){L.gate.permitData && !L.gate.permitData.revoked ? ": this wallet has a permit." : ": a permit is required."}</p>}
        {split && (
          <p data-testid="launcher-split" className="mt-3 text-[13px]">
            Every trading fee is split automatically: you {pct(split.creatorBps)}, protocol {pct(split.protocolBps)}, stakers {pct(split.bufferBps)}, Earn vault {pct(split.lpBps)}.
          </p>
        )}
        {problems.length > 0 && <ul data-testid="launcher-problems" className="mt-2 text-[12px] text-[var(--text-muted)]">{problems.map((p) => <li key={p}>{p}</li>)}</ul>}
        <div className="mt-3 flex flex-wrap items-center gap-2">
          <button data-testid="launcher-submit" className={btn} disabled={!ready} onClick={() => L.launch(inputs as LaunchInputs)}>Launch market</button>
          {L.pending && <button data-testid="launcher-resume" className={btn} disabled={L.busy} onClick={() => L.resume()}>Finish launch</button>}
          {L.busy && step && <span data-testid="launcher-progress" className="text-[13px]">Step {step} of 2: {L.status?.replace(/^\d\/2\s*/, "")}. Approve in your wallet.</span>}
        </div>
        {!L.busy && L.error && <p data-testid="launcher-error" role="alert" className="mt-2 text-[13px]">{L.error}{L.pending ? " The market exists but is not verified yet: press Finish launch." : ""}</p>}
        {!L.busy && !L.error && L.last && <p data-testid="launcher-done" className="mt-2 text-[13px]">Market launched and verified: {L.last.market}</p>}
      </section>
      <LauncherMarketsTable markets={L.markets} />
    </div>
  );
};
