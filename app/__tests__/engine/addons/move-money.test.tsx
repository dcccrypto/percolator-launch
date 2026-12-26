/** Moving money is two approvals. A step with no answer yet may still go through: nothing may then say that no money moved, and the box must not invite a second press. */
import { render, screen, fireEvent, cleanup, act } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PublicKey } from "@solana/web3.js";
import type { Outcome, Settle } from "@/hooks/lean/useTypedAmount";
import { __forgetTypedForTest } from "@/hooks/lean/useTypedAmount";

const seat = vi.hoisted(() => ({ leave: vi.fn(), enter: vi.fn(), fail: vi.fn(), done: vi.fn() }));
vi.mock("@/hooks/useWalletCompat", () => ({ useWalletCompat: () => ({ publicKey: null }) }));
vi.mock("@/hooks/lean/addons/useSeat", () => ({ useSeat: () => ({ view: null, status: null, leave: seat.leave, enter: seat.enter }) }));
vi.mock("@/components/lean/addons/money-toast", () => ({ moneyToast: () => ({ step: () => {}, done: seat.done, fail: seat.fail, error: () => "" }) }));

import { MoveMoney } from "@/components/lean/app/pages/portfolio/MoveMoney";

const item = (n: number) => ({ address: new PublicKey(new Uint8Array(32).fill(n)) }) as never;
const answers = (o: Outcome) => (...args: unknown[]) => { const done = args[args.length - 1]; if (typeof done === "function") (done as Settle)(o); return Promise.resolve(o === "landed"); };

async function move() {
  render(<MoveMoney ctx={{} as never} from={item(1)} fromName="RAY" free={100_000_000n} targets={[{ it: item(2), name: "JUP" }]} onClose={() => {}} refresh={async () => {}} />);
  fireEvent.click(screen.getByTestId("move-money-to"));
  fireEvent.click(screen.getByTestId("move-money-option"));
  fireEvent.change(screen.getByTestId("move-money-amount"), { target: { value: "25" } });
  await act(async () => { fireEvent.click(screen.getByTestId("move-money-submit")); });
}
const box = () => screen.getByTestId("move-money-amount") as HTMLInputElement;
const said = () => screen.getByTestId("move-money-said").textContent ?? "";

beforeEach(() => { vi.resetAllMocks(); __forgetTypedForTest(); });
afterEach(cleanup);

describe("moving money between markets", () => {
  it("no answer to the withdrawal: it may still go through, the box stays shut, nothing more is sent", async () => {
    seat.leave.mockImplementation(answers("unknown"));
    await move();
    expect(said()).toContain("may still go through");
    expect(said()).not.toMatch(/nothing moved|was not taken out/i);
    expect(seat.fail).toHaveBeenCalledWith(expect.stringContaining("may still go through"), null);
    expect(box().readOnly).toBe(true);
    expect((screen.getByTestId("move-money-submit") as HTMLButtonElement).disabled).toBe(true);
    expect(seat.enter).not.toHaveBeenCalled();
  });

  it("no answer to the deposit: it is not said to have failed, and the box stays shut", async () => {
    seat.leave.mockImplementation(answers("landed")); seat.enter.mockImplementation(answers("unknown"));
    await move();
    expect(said()).toContain("may still go through");
    expect(said()).not.toMatch(/did not go into/i);
    expect(seat.fail).toHaveBeenCalledWith(expect.stringContaining("may still go through"), null);
    expect(box().readOnly).toBe(true);
  });

  it("a refused withdrawal says that nothing moved and gives the box back", async () => {
    seat.leave.mockImplementation(answers("failed"));
    await move();
    expect(said()).toContain("nothing moved");
    expect(seat.fail).toHaveBeenCalledWith(expect.stringContaining("nothing moved"), false);
    expect(box().readOnly).toBe(false);
    expect(seat.enter).not.toHaveBeenCalled();
  });

  it("a refused deposit says where the money is", async () => {
    seat.leave.mockImplementation(answers("landed")); seat.enter.mockImplementation(answers("failed"));
    await move();
    expect(said()).toContain("is in your wallet");
    expect(seat.fail).toHaveBeenCalledWith(expect.stringContaining("is in your wallet"), true);
    expect(box().readOnly).toBe(false);
  });
});
