/**
 * The page percolator.trade opens on: devnet is open, with one button to it.
 * Under it, one field for an email: get told when mainnet opens. People who signed
 * up before find their card at ?member=1, and a shared /r/<code> link opens the
 * front page and brings the code along.
 */
import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({ whoami: { status: "idle" } as Record<string, unknown>, redirect: vi.fn(), logout: vi.fn(async () => {}) }));

vi.mock("next/navigation", () => ({ redirect: h.redirect, usePathname: () => "/" }));

vi.mock("@privy-io/react-auth", () => ({
  usePrivy: () => ({ ready: true, authenticated: false, user: null, login: vi.fn(), logout: h.logout }),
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
import { TickerBanner } from "@/components/layout/TickerBanner";
import { MusicPlayer } from "@/components/ui/MusicPlayer";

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

it("the banner over every page names no time for mainnet", () => {
  const { container } = render(<TickerBanner />);
  expect(container.textContent).toMatch(/devnet/i);
  expect(container.textContent).not.toMatch(/soon|Q[1-4]|20\d\d/i);
});

it.each([
  ["percolator.trade", true],
  ["mainnet.percolatorlaunch.com", false],
])("the music player on the front page of %s is hidden on a phone: %s", (hostname, hidden) => {
  vi.stubGlobal("location", { ...window.location, hostname });
  const { container } = render(<MusicPlayer />);
  vi.unstubAllGlobals();
  expect((container.firstElementChild as HTMLElement).className.includes("hidden sm:block")).toBe(hidden);
});

describe("public page", () => {
  it("says devnet is open and links to it", () => {
    const { container } = render(<WaitlistPage />);
    expect(screen.getByText("Devnet is open. Trade or launch a market with test money.")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Open devnet" })).toHaveAttribute("href", "https://devnet.percolator.trade");
    expect(container.textContent).toMatch(/mainnet: no date yet/);
  });

  it("has no invite, referral or waitlist wording in any tab, and asks for nothing but an email, after the devnet button", () => {
    const { container } = render(<WaitlistPage />);
    expect(everyWord(container)).not.toMatch(/invite|referral|wait ?list|sign(ing)? ?up/i);
    const inputs = container.querySelectorAll("input");
    expect(Array.from(inputs, (i) => i.type)).toEqual(["email"]);
    const devnet = screen.getByRole("link", { name: "Open devnet" });
    expect(devnet.compareDocumentPosition(inputs[0]!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(container.querySelector('a[href*="waitlist"], a[href*="playground"], a[href*="/r/"]')).toBeNull();
  });
});

it("the FAQ says what to do when no mail comes, and only where the field is", () => {
  const { container, unmount } = render(<WaitlistPage />);
  expect(everyWord(container)).toMatch(/no mail came.*Look in spam first.*at most one such mail in 30 days.*write to contact@percolator\.trade/);
  unmount();
  vi.stubEnv("NEXT_PUBLIC_DEFAULT_NETWORK", "mainnet");
  const mainnet = render(<WaitlistPage />);
  const text = everyWord(mainnet.container);
  vi.unstubAllEnvs();
  expect(text).toMatch(/When does mainnet open/);
  expect(text).not.toMatch(/no mail came/);
});

it("the mainnet app, built from the same code, shows no field", () => {
  vi.stubEnv("NEXT_PUBLIC_DEFAULT_NETWORK", "mainnet");
  const { container } = render(<WaitlistPage />);
  vi.unstubAllEnvs();
  expect(screen.getByRole("link", { name: "Open devnet" })).toBeInTheDocument();
  expect(container.querySelector("input")).toBeNull();
  expect(container.textContent).not.toMatch(/Get told when mainnet opens/);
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
    expect(everyWord(container)).not.toMatch(/invite.only|code required|claim (your )?spot|gets a code to share|early (waitlist )?members|access is recognised/i);
    expect(screen.getByRole("button", { name: "Updates" })).toBeInTheDocument();
  });

  it("still shows a recognised member their position and referral code", async () => {
    h.whoami = { status: "found", referralCode: "AB23XYZ9", position: 12 };
    render(<WaitlistPage />);
    expect(await screen.findByText("AB23XYZ9")).toBeInTheDocument();
    expect(screen.getByText("#12")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Signed up another way? Sign out" }));
    expect(h.logout).toHaveBeenCalled();
  });
});

it("a shared /r/<code> link opens the front page and brings the code along", async () => {
  await (ReferralLandingPage as unknown as (p: unknown) => unknown)({ params: Promise.resolve({ code: "AB23XYZ9" }) });
  expect(h.redirect).toHaveBeenCalledWith("/?referrer=AB23XYZ9");
  await (ReferralLandingPage as unknown as (p: unknown) => unknown)({ params: Promise.resolve({ code: "a&b=//evil" }) });
  expect(h.redirect).toHaveBeenLastCalledWith("/");
});
