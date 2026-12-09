import { describe, expect, it, vi } from "vitest";
import { createResignTracker, orderSentProgress } from "@/lib/pendingFills";

describe("createResignTracker", () => {
  it("never fires before anything was broadcast (pre-sign re-checks)", () => {
    const onResign = vi.fn();
    const t = createResignTracker(onResign);
    t.beforeSend();
    t.beforeSend();
    t.beforeSend();
    expect(onResign).not.toHaveBeenCalled();
  });

  it("fires once before the next send after a broadcast, then needs a new broadcast", () => {
    const onResign = vi.fn();
    const t = createResignTracker(onResign);
    t.beforeSend();
    t.progress(undefined)(0); // broadcast
    t.progress(undefined)(350); // later polls
    t.beforeSend();
    expect(onResign).toHaveBeenCalledTimes(1);
    t.beforeSend(); // pre-sign re-check of the new send
    expect(onResign).toHaveBeenCalledTimes(1);
  });

  it("multi-asset: an order broadcast that fails on-chain 22, then a refresh tx send -> onResign (row + timer restart)", () => {
    const onResign = vi.fn();
    const onConfirming = vi.fn();
    const t = createResignTracker(onResign);
    t.beforeSend(); // order
    const onRefresh = vi.fn();
    t.progress(orderSentProgress("order", onConfirming, onRefresh))(0); // order broadcast
    expect(onConfirming).toHaveBeenCalledTimes(1);
    t.beforeSend(); // refresh tx
    expect(onResign).toHaveBeenCalledTimes(1);
    t.progress(orderSentProgress("refresh", onConfirming, onRefresh))(0); // the refresh tx is broadcast
    expect(onRefresh).toHaveBeenCalledTimes(1); // button "Confirming…", not "order sent"
    expect(onConfirming).toHaveBeenCalledTimes(1);
    t.beforeSend(); // the order again: a wallet prompt, so the row/phase restart
    expect(onResign).toHaveBeenCalledTimes(2);
  });

  it("forwards progress to the ticket's onConfirming", () => {
    const onConfirming = vi.fn();
    createResignTracker(undefined).progress(onConfirming)(10);
    expect(onConfirming).toHaveBeenCalledWith(10);
  });
});
