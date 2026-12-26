"use client";

/**
 * Free money from one market into another: the same withdrawal and the same deposit the trade page sends (useSeat leave and enter), one after the other, two approvals.
 * If the second does not happen the money is in the wallet, and the page says so.
 */
import { useState, type FC } from "react";
import { useSeat } from "@/hooks/lean/addons/useSeat";
import { useTypedAmount, type Outcome } from "@/hooks/lean/useTypedAmount";
import { NO_MONEY } from "@/lib/engine/program-errors";
import { moneyToast } from "@/components/lean/addons/money-toast";
import { BoxNote } from "@/components/lean/BoxNote";
import type { MarketItem } from "@/lib/engine/addons/views/read";
import type { AddonsContext } from "@/lib/engine/addons/context";
import { formatUnits, parseUnits } from "@/lib/engine/units";
import { Button, Dialog, Field, Menu, MenuItem, moneyText } from "../../../kit";

export const MoveMoney: FC<{ ctx: AddonsContext; from: MarketItem; fromName: string; free: bigint; targets: readonly { it: MarketItem; name: string }[]; onClose: () => void; refresh: () => Promise<unknown> }> = ({ ctx, from, fromName, free, targets, onClose, refresh }) => {
  const [to, setTo] = useState<string | null>(null), [busy, setBusy] = useState(false), [said, setSaid] = useState<string | null>(null);
  const target = targets.find((t) => t.it.address.toBase58() === to) ?? null;
  const out = useSeat(ctx, from, refresh), into = useSeat(ctx, target?.it ?? null, refresh);
  // an empty-box-acts box: after an unclear answer it keeps its amount and stays shut for a while
  const box = useTypedAmount("move-money", from.address.toBase58(), true), text = box.text ?? "", amount = parseUnits(text, 6);
  const why = !target ? "Choose a market" : amount === null || amount === 0n ? "Enter an amount" : amount > free ? `${moneyText(free)} is free` : into.view === undefined ? "Reading the market…" : null;
  const move = async () => {
    if (!target || amount === null || why) return;
    setBusy(true); setSaid(null);
    const settle = box.sending(), t = moneyToast(`Move ${moneyText(amount)} to ${target.name}`);
    // false from leave and enter is "refused" and also "sent, no answer yet": only what the press says of itself tells them apart
    const answer: { out?: Outcome; into?: Outcome } = {};
    const stop = (text: string, moved: boolean | null, box: Outcome) => { t.fail(text, moved); setSaid(text); settle(box); setBusy(false); };
    t.step(`1 of 2: approve taking it out of ${fromName}`);
    if (!(await out.leave(amount, (o) => { answer.out = o; }))) {
      return answer.out === "failed" ? stop("It was not taken out, so nothing moved.", false, "failed")
        : stop(`No answer yet: taking it out of ${fromName} may still go through. Look at your wallet before you press again.`, null, "unknown");
    }
    t.step(`2 of 2: approve putting it into ${target.name}`);
    if (!(await into.enter(amount, false, (o) => { answer.into = o; }))) {
      return answer.into === "failed" ? stop(`${moneyText(amount)} is in your wallet. It did not go into ${target.name}.`, true, "landed")
        : stop(`${moneyText(amount)} left ${fromName}. No answer yet from ${target.name}: it may still go through. Look at your wallet before you press again.`, null, "unknown");
    }
    settle("landed");
    t.done(`${moneyText(amount)} is in ${target.name}.`);
    setBusy(false); onClose();
  };
  const status = out.status?.tone === "bad" ? out.status.text : into.status?.tone === "bad" ? into.status.text.replace(` ${NO_MONEY}`, "") : null;
  return (
    <Dialog open onClose={onClose} closable={!busy} title={`Move money from ${fromName}`} testid="move-money"
      footer={<Button kind="act" size="l" full data-testid="move-money-submit" busy={busy} busyText="Approve in your wallet" why={busy ? null : why} disabled={box.locked || box.resting} onClick={() => void move()}>Move</Button>}>
      <div className="flex flex-col gap-2">
        <Menu label="Move into" width={260} button={({ props }) => <Button full data-testid="move-money-to" icon="down" disabled={busy} {...props}>{target ? `Into ${target.name}` : "Into which market?"}</Button>}>
          {(close) => <div className="max-h-60 overflow-y-auto">{targets.map((x) => <MenuItem key={x.it.address.toBase58()} data-testid="move-money-option" onClick={() => { setTo(x.it.address.toBase58()); close(); }}>{x.name}</MenuItem>)}</div>}
        </Menu>
        <Field label="Amount" unit="USDC" testid="move-money-amount" value={text} readOnly={box.locked} onChange={box.type} note={`${moneyText(free)} free`} onMax={() => box.type(formatUnits(free, 6, 6))} />
        <p className="text-label text-soft">Two approvals: out of {fromName} into your wallet, then into the other market. It takes a few seconds each.</p>
        {said || status ? <p data-testid="move-money-said" role="status" className="text-label text-short">{said ?? status}{said && status ? ` ${status}` : ""}</p> : null}
        <BoxNote boxes={[box]} busy={busy} testid="move-money-wait" />
      </div>
    </Dialog>
  );
};
