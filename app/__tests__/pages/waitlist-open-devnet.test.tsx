/**
 * The page percolator.trade opens on: devnet is open, with one button to it.
 * The signup card is not on it; people who signed up still find it at ?member=1,
 * and a shared /r/<code> link opens the front page instead of the signup form.
 */
import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({ whoami: { status: "idle" } as Record<string, unknown>, redirect: vi.fn() }));

vi.mock("next/navigation", () => ({ redirect: h.redirect }));

vi.mock("@privy-io/react-auth", () => ({
  usePrivy: () => ({ ready: true, authenticated: false, user: null, login: vi.fn(), logout: vi.fn() }),
  useLoginWithEmail: () => ({ sendCode: vi.fn(), loginWithCode: vi.fn() }),
}));
vi.mock("@privy-io/react-auth/solana", () => ({
  useWallets: () => ({ wallets: [] }),
  useSignMessage: () => ({ signMessage: vi.fn() }),
}));
vi.mock("@/hooks/usePrivySafe", () => ({ usePrivyAvailable: () => true }));
vi.mock("@/hooks/useWaitlistWhoami", () => ({ useWaitlistWhoami: () => h.whoami }));
vi.mock("@/components/waitlist/TurnstileGate", () => ({ TurnstileGate: () => null }));

import ReferralLandingPage from "@/app/r/[code]/page";
import WaitlistPage from "@/app/waitlist/page";

beforeEach(() => {
  h.whoami = { status: "idle" };
  window.history.replaceState({}, "", "/");
  vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ count: 0 }), { status: 200 })));
});

/** The page's text with every "more about" tab opened in turn. */
function everyWord(container: HTMLElement): string {
  let text = container.textContent ?? "";
  for (const button of Array.from(container.querySelectorAll("button[aria-controls]"))) {
    fireEvent.click(button);
    text += " " + (container.textContent ?? "");
  }
  return text;
}

describe("public page", () => {
  it("says devnet is open and links to it", () => {
    const { container } = render(<WaitlistPage />);
    expect(screen.getByText("Devnet is open. Trade or launch a market with test money.")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Open devnet" })).toHaveAttribute("href", "https://devnet.percolator.trade");
    expect(container.textContent).toMatch(/mainnet: no date yet/);
  });

  it("has no invite, referral or waitlist wording in any tab, and no form or link into one", () => {
    const { container } = render(<WaitlistPage />);
    expect(everyWord(container)).not.toMatch(/invite|referral|wait ?list|sign(ing)? ?up/i);
    expect(container.querySelector("input")).toBeNull();
    expect(container.querySelector('a[href*="waitlist"], a[href*="playground"], a[href*="/r/"]')).toBeNull();
  });
});

describe("?member: what somebody who signed up before had", () => {
  beforeEach(() => window.history.replaceState({}, "", "/waitlist?member=1"));

  it("still has the signup card", async () => {
    render(<WaitlistPage />);
    expect(await screen.findByText("waitlist · v1")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Open devnet" })).toBeInTheDocument();
  });

  it("shows no old wording in its tabs that an open devnet makes false", () => {
    const { container } = render(<WaitlistPage />);
    expect(everyWord(container)).not.toMatch(/is invite-only|gets a code to share|early (waitlist )?members|access is recognised/i);
    expect(screen.getByRole("button", { name: "Updates" })).toBeInTheDocument();
  });

  it("still shows a recognised member their position and referral code", async () => {
    h.whoami = { status: "found", referralCode: "AB23XYZ9", position: 12 };
    render(<WaitlistPage />);
    expect(await screen.findByText("AB23XYZ9")).toBeInTheDocument();
    expect(screen.getByText("#12")).toBeInTheDocument();
  });
});

it("a shared /r/<code> link opens the front page", async () => {
  await (ReferralLandingPage as unknown as (p: unknown) => unknown)({ params: Promise.resolve({ code: "AB23XYZ9" }) });
  expect(h.redirect).toHaveBeenCalledWith("/");
});
