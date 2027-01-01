/** The one field on percolator.trade: what somebody reads in each state. */
import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const gate = vi.hoisted(() => ({ onToken: null as null | ((t: string | null) => void), mounts: 0 }));
vi.mock("@/lib/analytics", () => ({ track: vi.fn() }));
vi.mock("@/components/waitlist/TurnstileGate", async () => {
  const { useEffect } = await import("react");
  return {
    TurnstileGate: ({ onToken }: { onToken: (t: string | null) => void }) => {
      useEffect(() => {
        gate.mounts++;
        gate.onToken = onToken;
      }, [onToken]);
      return null;
    },
  };
});

import { MainnetSignup, mainnetSignupOffered } from "@/components/waitlist/MainnetSignup";

const fetchMock = vi.fn();
const answer = (status: number, body: unknown) => fetchMock.mockResolvedValueOnce(new Response(JSON.stringify(body), { status }));
const field = () => screen.getByLabelText("Email");

async function enter(email: string) {
  fireEvent.change(field(), { target: { value: email } });
  await act(async () => void fireEvent.submit(field().closest("form")!));
}
const human = (t = "tok") => act(async () => gate.onToken!(t));

beforeEach(() => {
  fetchMock.mockReset();
  Object.assign(gate, { onToken: null, mounts: 0 });
  vi.stubGlobal("fetch", fetchMock);
  vi.stubEnv("NEXT_PUBLIC_TURNSTILE_SITE_KEY", "k");
  window.history.replaceState({}, "", "/");
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
});

describe("MainnetSignup", () => {
  it("empty: one field, one button, the use of the address and the way off the list; no third-party script", () => {
    const { container } = render(<MainnetSignup />);
    expect(container.querySelectorAll("input")).toHaveLength(1);
    expect(screen.getByRole("button", { name: "Tell me" })).toBeEnabled();
    expect(container.textContent).toMatch(/to tell you when mainnet opens, and for nothing else/);
    expect(container.textContent).toMatch(/To be taken off the list, write to contact@percolator\.trade/);
    expect(container.textContent).toMatch(/No date yet; an external audit comes first/);
    expect(container.textContent).not.toMatch(/Q[1-4]|202\d|soon|token|airdrop|reward|priority|early access|code/i);
    expect(gate.mounts).toBe(0);
    // A plain browser submit carries named fields only.
    expect([...new FormData(container.querySelector("form")!).keys()]).toEqual([]);
  });

  it("wrong address: says so and asks nobody", async () => {
    render(<MainnetSignup />);
    await enter("nobody");
    expect(screen.getByRole("alert")).toHaveTextContent("That doesn't look like an email address");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("sending: waits for the person check, and a second press does not send twice", async () => {
    render(<MainnetSignup />);
    await enter("a@example.com");
    expect(screen.getByRole("button", { name: "Sending…" })).toBeDisabled();
    await act(async () => void fireEvent.submit(field().closest("form")!));
    expect(fetchMock).not.toHaveBeenCalled();
    answer(200, { ok: true, mail: "sent" });
    await human();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(JSON.parse(fetchMock.mock.calls[0]![1].body)).toMatchObject({ email: "a@example.com", turnstile_token: "tok" });
  });

  it("done: the same words for a new address and one on the list", async () => {
    render(<MainnetSignup />);
    answer(200, { ok: true, mail: "sent" });
    await enter("a@example.com");
    await human();
    expect(screen.getByRole("status")).toHaveTextContent(
      "You're on the list.If this address is new, we mail it once, with a button to press (once a month for all spellings of a mailbox). Until you press it we can't write to you about mainnet. No mail after some minutes? Look in spam, then reload this page and enter it again, or write to contact@percolator.trade. Pressed it already, or signed up with this address before 2027? Nothing more to do.",
    );
  });

  it("done while no mail can go out: says the address still has to be confirmed", async () => {
    render(<MainnetSignup />);
    answer(200, { ok: true, mail: "later" });
    await enter("a@example.com");
    await human();
    expect(screen.getByRole("status")).toHaveTextContent(/can't send that right now\. Enter it here again tomorrow/);
  });

  it.each([
    ["service down", 503, {}, /didn't go through/],
    ["too many", 429, {}, /Too many tries from this network/],
    ["check refused", 400, { captcha: "verification_failed" }, /couldn't check that you're a person/],
    ["throwaway", 400, { reason: "provider" }, /Throwaway addresses/],
    ["address refused", 400, { reason: "email" }, /doesn't look like an email/],
  ])("%s: says so, keeps the address and takes a fresh check", async (_n, status, body, words) => {
    render(<MainnetSignup />);
    answer(status as number, body);
    await enter("a@example.com");
    const mounts = gate.mounts;
    await human();
    expect(screen.getByRole("alert")).toHaveTextContent(words as RegExp);
    expect(field()).toHaveValue("a@example.com");
    expect(screen.getByRole("button", { name: "Tell me" })).toBeEnabled();
    expect(gate.mounts).toBe(mounts + 1);
  });

  it("no connection: says so", async () => {
    render(<MainnetSignup />);
    fetchMock.mockRejectedValueOnce(new TypeError("offline"));
    await enter("a@example.com");
    await human();
    expect(screen.getByRole("alert")).toHaveTextContent(/didn't go through/);
  });

  it("the person check never answers: gives up after 30 s and says so", async () => {
    vi.useFakeTimers();
    render(<MainnetSignup />);
    await enter("a@example.com");
    await act(async () => void (await vi.advanceTimersByTimeAsync(30_000)));
    expect(screen.getByRole("alert")).toHaveTextContent(/couldn't check that you're a person/);
  });

  it("brings along the code of the person who sent them", async () => {
    window.history.replaceState({}, "", "/?referrer=AB23XYZ9");
    render(<MainnetSignup />);
    answer(200, { ok: true });
    await enter("a@example.com");
    await human();
    expect(JSON.parse(fetchMock.mock.calls[0]![1].body).referred_by_code).toBe("AB23XYZ9");
  });

  it("is not offered on the mainnet app, nor in production without the person check", () => {
    expect(mainnetSignupOffered()).toBe(true);
    vi.stubEnv("NEXT_PUBLIC_DEFAULT_NETWORK", "mainnet");
    expect(mainnetSignupOffered()).toBe(false);
    vi.stubEnv("NEXT_PUBLIC_DEFAULT_NETWORK", "devnet");
    vi.stubEnv("NEXT_PUBLIC_TURNSTILE_SITE_KEY", "");
    vi.stubEnv("NODE_ENV", "production");
    expect(mainnetSignupOffered()).toBe(false);
  });
});
