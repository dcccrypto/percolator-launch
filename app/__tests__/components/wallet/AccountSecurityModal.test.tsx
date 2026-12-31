/**
 * Account and Security window (wallet dropdown): signed-in identity, referral code (from
 * /api/playground/me, else a link to the waitlist page), Connect X through Privy, and a
 * confirmed reset of this device's chart settings.
 *
 * The window is rendered outside PrivyProvider, so it reads Privy only through the bridge. The bridge
 * context is fed directly here, and the Privy SDK is NOT mocked: a direct SDK hook in the window would
 * read the real, empty SDK state (or throw), and these assertions fail. The import guard and the
 * user-path test pin the boundary itself.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { PRIVY_NOT_READY, PrivyBridgeContext, type PrivyBridgeValue } from "@/hooks/usePrivyBridge";
import { AccountSecurityModal, clearChartSettings } from "@/components/wallet/AccountSecurityModal";
import { __setEngineForTest } from "@/lib/engine/config";

const h = vi.hoisted(() => ({
  user: null as unknown,
  linkTwitter: vi.fn(async (): Promise<void> => {}),
  unlinkOAuth: vi.fn(async (_o: { provider: string; subject: string }): Promise<unknown> => ({})),
  getAccessToken: vi.fn(async (): Promise<string | null> => "privy-token"),
}));

const WALLET = "GXjpKbhkJMgJiooFAJAn2LpeByYLD8LsaBJszbqQtxfQ";
const fetchRef = (ref: string | null, ok = true) =>
  vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ ref }), { status: ok ? 200 : 401 })));
const open = () => {
  const bridge = {
    ...PRIVY_NOT_READY,
    ready: true,
    authenticated: true,
    user: h.user,
    getAccessToken: h.getAccessToken,
    linkTwitter: h.linkTwitter,
    unlinkOAuth: h.unlinkOAuth,
  } as unknown as PrivyBridgeValue;
  return render(
    <PrivyBridgeContext.Provider value={bridge}>
      <AccountSecurityModal onClose={() => {}} walletAddress={WALLET} />
    </PrivyBridgeContext.Provider>,
  );
};

beforeEach(() => {
  h.user = { email: { address: "me@x.io" } };
  h.linkTwitter.mockReset().mockResolvedValue(undefined);
  h.unlinkOAuth.mockReset().mockResolvedValue({});
  h.getAccessToken.mockReset().mockResolvedValue("privy-token");
  localStorage.clear();
});
afterEach(() => vi.unstubAllGlobals());

describe("AccountSecurityModal", () => {
  it("shows who is signed in: email, Google and the wallet", async () => {
    h.user = { email: { address: "me@x.io" }, google: { email: "me@gmail.com" } };
    fetchRef(null);
    open();
    const s = within(screen.getByTestId("account-signed-in"));
    expect(s.getByText("me@x.io")).toBeTruthy();
    expect(s.getByText("me@gmail.com")).toBeTruthy();
    expect(s.getByText("GXjp...txfQ")).toBeTruthy();
  });

  it("shows the referral code with copy buttons for the code and the link", async () => {
    fetchRef("PERC7Q");
    const writeText = vi.fn(async () => {});
    vi.stubGlobal("navigator", { ...navigator, clipboard: { writeText } });
    open();
    const r = within(screen.getByTestId("account-referral"));
    expect(await r.findByText("PERC7Q")).toBeTruthy();
    fireEvent.click(r.getByText("Copy link"));
    expect(writeText).toHaveBeenCalledWith("https://percolator.trade/r/PERC7Q");
    expect(await r.findByText("Copied")).toBeTruthy();
  });

  it("reads the code with the Privy access token (the route serves it only to the login the gate verified)", async () => {
    fetchRef("PERC7Q");
    open();
    expect(await within(screen.getByTestId("account-referral")).findByText("PERC7Q")).toBeTruthy();
    const f = fetch as unknown as ReturnType<typeof vi.fn>;
    expect(f).toHaveBeenCalledWith("/api/playground/me", expect.objectContaining({ headers: { Authorization: "Bearer privy-token" } }));
  });

  it("no Privy access token: no read, links to the waitlist page", async () => {
    h.getAccessToken.mockResolvedValue(null);
    fetchRef("PERC7Q");
    open();
    const link = await within(screen.getByTestId("account-referral")).findByRole("link", { name: "waitlist page" });
    expect(link.getAttribute("href")).toBe("https://percolator.trade/waitlist");
    expect(fetch as unknown as ReturnType<typeof vi.fn>).not.toHaveBeenCalled();
  });

  it.each([
    ["no code in the session", () => fetchRef(null)],
    ["the request is refused", () => fetchRef(null, false)],
  ])("%s: links to the waitlist page instead", async (_n, setup) => {
    setup();
    open();
    const link = await within(screen.getByTestId("account-referral")).findByRole("link", { name: "waitlist page" });
    expect(link.getAttribute("href")).toBe("https://percolator.trade/waitlist");
  });

  describe("on the Lean engine", () => {
    beforeEach(() => __setEngineForTest("lean"));
    afterEach(() => __setEngineForTest(null));
    it("without a code there is no referral row and no word of a waitlist", async () => {
      fetchRef(null);
      open();
      await act(async () => {});
      expect(screen.queryByTestId("account-referral")).toBeNull();
      expect(document.body.textContent).not.toMatch(/waitlist/i);
    });
    it("a code that is here is shown as before", async () => {
      fetchRef("PERC7Q");
      open();
      expect(await within(await screen.findByTestId("account-referral")).findByText("PERC7Q")).toBeTruthy();
    });
  });

  it("Connect X starts Privy's X link flow; only a failure before the redirect (a rejection) is shown", async () => {
    fetchRef(null);
    open();
    const x = within(screen.getByTestId("account-x"));
    expect(x.getByText("Not connected")).toBeTruthy();
    expect(x.getByRole("img", { name: "X" })).toBeTruthy();
    fireEvent.click(x.getByText("Connect X"));
    expect(h.linkTwitter).toHaveBeenCalledTimes(1);
    await act(async () => {}); // the resolved link settles: nothing to show
    expect(x.queryByRole("alert")).toBeNull();
    h.linkTwitter.mockRejectedValueOnce(new Error("oauth init refused"));
    fireEvent.click(x.getByText("Connect X"));
    expect((await x.findByRole("alert")).textContent).toBe("Couldn't connect X. Try again later.");
  });

  it("a linked X account shows its handle and disconnects by its subject", async () => {
    h.user = { email: { address: "me@x.io" }, twitter: { subject: "12345", username: "brian", name: null, profilePictureUrl: null } };
    fetchRef(null);
    open();
    const x = within(screen.getByTestId("account-x"));
    expect(x.getByText("@brian")).toBeTruthy();
    expect(x.queryByText("Not connected")).toBeNull();
    fireEvent.click(x.getByText("Disconnect"));
    await waitFor(() => expect(h.unlinkOAuth).toHaveBeenCalledWith({ provider: "twitter", subject: "12345" }));
  });

  it("before the bridge is up, Connect X says it failed instead of doing nothing", async () => {
    fetchRef(null);
    render(
      <PrivyBridgeContext.Provider value={PRIVY_NOT_READY}>
        <AccountSecurityModal onClose={() => {}} walletAddress={WALLET} />
      </PrivyBridgeContext.Provider>,
    );
    const x = within(screen.getByTestId("account-x"));
    fireEvent.click(x.getByText("Connect X"));
    expect((await x.findByRole("alert")).textContent).toBe("Couldn't connect X. Try again later.");
  });

  it("a failed disconnect keeps the handle and says so", async () => {
    h.user = { email: { address: "me@x.io" }, twitter: { subject: "12345", username: "brian", name: null, profilePictureUrl: null } };
    h.unlinkOAuth.mockRejectedValue(new Error("nope"));
    fetchRef(null);
    open();
    const x = within(screen.getByTestId("account-x"));
    fireEvent.click(x.getByText("Disconnect"));
    expect((await x.findByRole("alert")).textContent).toBe("Couldn't disconnect X. Try again later.");
    expect(x.getByText("@brian")).toBeTruthy();
  });

  it("Reset chart settings asks first; only the confirm clears and reloads", async () => {
    fetchRef(null);
    const reload = vi.fn();
    vi.stubGlobal("location", { ...window.location, reload });
    localStorage.setItem("perc:chart:style", "candles");
    open();
    const c = within(screen.getByTestId("account-chart-reset"));
    fireEvent.click(c.getByText("Reset"));
    expect(c.getByText(/Delete your chart drawings, indicators and layouts on this device\?/)).toBeTruthy();
    expect(localStorage.getItem("perc:chart:style")).toBe("candles");
    expect(reload).not.toHaveBeenCalled();
    fireEvent.click(c.getByText("Cancel"));
    expect(c.queryByText(/Delete your chart drawings, indicators and layouts on this device\?/)).toBeNull();
    fireEvent.click(c.getByText("Reset"));
    fireEvent.click(c.getAllByText("Reset").at(-1)!);
    expect(localStorage.getItem("perc:chart:style")).toBeNull();
    expect(reload).toHaveBeenCalledTimes(1);
  });
});

describe("clearChartSettings", () => {
  it("removes only chart and TradingView keys; launch recovery, entry prices and the rest stay", () => {
    const keep = {
      "percolator:in-flight-market:SLAB": "{secret}",
      "perc.keeperProofTx.SLAB": "x",
      "perc:entry:SLAB:0": "1",
      "pco-theme": "dark",
      "perc:watchlist:v1": "[]",
      "privy:token": "t",
    };
    const drop = ["perc:chart:drawings:SLAB", "perc:chart:indicators:SLAB", "perc:chart:style", "perc:tv:charts", "perc:tv:chart:1", "perc:tv:interval"];
    localStorage.clear();
    Object.entries(keep).forEach(([k, v]) => localStorage.setItem(k, v));
    drop.forEach((k) => localStorage.setItem(k, "x"));
    expect(clearChartSettings(localStorage)).toBe(drop.length);
    drop.forEach((k) => expect(localStorage.getItem(k)).toBeNull());
    Object.entries(keep).forEach(([k, v]) => expect(localStorage.getItem(k)).toBe(v));
  });
});
