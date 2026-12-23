import { describe, it, expect, vi } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";

vi.mock("@/components/wallet/ConnectButton", () => ({ ConnectButton: () => null }));
import LeanTry from "@/components/lean/app/pages/LeanTry";

describe("/try", () => {
  it("tells a new visitor to set the wallet to devnet, claim funds, trade, what is limited, and has a feedback box", () => {
    const { getByTestId } = render(<LeanTry />);
    const wallet = getByTestId("lean-try-wallet").textContent ?? "";
    for (const w of ["Phantom", "Solflare", "Backpack", "Devnet"]) expect(wallet).toContain(w);
    expect(getByTestId("lean-try-funds").querySelector('a[href="/faucet"]')).not.toBeNull();
    expect(getByTestId("lean-try-trade").querySelector('a[href="/markets"]')).not.toBeNull();
    expect(getByTestId("lean-try-limits").textContent).toMatch(/Test network only/);
    expect(getByTestId("lean-try-limits").textContent).not.toMatch(/paused for now/); // trading on a new market is not paused (lib/engine/addons/views/enable.ts LP_DEPOSIT_PAUSED)
    expect(getByTestId("lean-feedback")).toBeTruthy();
  });
  it("feedback: send is disabled for a few words, posts the text and kind, and shows the answer", async () => {
    const f = vi.fn(async () => new Response(JSON.stringify({ ok: true }), { status: 200 }));
    vi.stubGlobal("fetch", f);
    render(<LeanTry />);
    const send = screen.getByTestId("lean-feedback-send") as HTMLButtonElement;
    expect(send.disabled).toBe(true);
    fireEvent.change(screen.getByTestId("lean-feedback-text"), { target: { value: "close did nothing on BTC" } });
    fireEvent.click(screen.getByTestId("lean-feedback-kind-idea"));
    expect(send.disabled).toBe(false);
    fireEvent.click(send);
    await waitFor(() => expect(screen.getByTestId("lean-feedback-note").textContent).toMatch(/Thanks/));
    const body = JSON.parse(((f.mock.calls[0] as unknown) as [string, RequestInit])[1].body as string);
    expect(body).toMatchObject({ message: "close did nothing on BTC", kind: "idea" });
    f.mockResolvedValueOnce(new Response(JSON.stringify({ error: "Too many messages for now. Try again later." }), { status: 429 }));
    fireEvent.change(screen.getByTestId("lean-feedback-text"), { target: { value: "second message here ok" } });
    fireEvent.click(send);
    await waitFor(() => expect(screen.getByTestId("lean-feedback-note").textContent).toMatch(/Too many/));
    vi.unstubAllGlobals();
  });
});
