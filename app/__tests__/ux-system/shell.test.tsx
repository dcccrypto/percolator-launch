// @vitest-environment happy-dom
/** The frame of the Lean app: the trade page is the window, the network and the risk are always said, an incident is a line over the page, a test build's own line stands behind the chip. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";

const h = vi.hoisted(() => ({ path: "/markets", network: "devnet", account: { wallet: null as unknown, tokenBalance: undefined as bigint | null | undefined } }));
vi.mock("next/navigation", () => ({ usePathname: () => h.path }));
vi.mock("next/dynamic", () => ({ default: () => () => <div data-testid="later" /> }));
vi.mock("@/lib/config", async (o) => ({ ...(await o<object>()), getNetwork: () => h.network }));
vi.mock("@/components/lean/app/LeanAppProvider", () => ({ useLeanAccount: () => h.account }));

import { Shell } from "@/components/lean/shell/Shell";
import { chainsOf } from "@/lib/wallet-chains";
import { PageFault } from "@/components/lean/shell/Fault";
import { setShellStatus, statusWords } from "@/components/lean/shell/status";
import { setRuntimeIncident } from "@/lib/maintenance";

beforeEach(() => { vi.stubGlobal("fetch", vi.fn(async () => { throw new Error("no network"); })); });
afterEach(() => { cleanup(); act(() => { setRuntimeIncident(null); setShellStatus({ price: null, fillSecs: null }); }); h.path = "/markets"; h.network = "devnet"; h.account = { wallet: null, tokenBalance: undefined }; vi.unstubAllEnvs(); vi.unstubAllGlobals(); });
const page = () => render(<Shell><p data-testid="in">page</p></Shell>);

describe("the frame", () => {
  it("on a phone the foot of a page leads to the developers page too", () => {
    h.path = "/markets"; page();
    expect(screen.getByTestId("lean-beta-footnote").querySelector('a[href="/developers"]')?.textContent).toBe("Developers");
  });
  it("the trade page is the window: nothing scrolls outside it and nothing stands under it but the status line", () => {
    h.path = "/trade/abc"; page(); expect(screen.getByTestId("shell").dataset.frame).toBe("terminal"); expect(screen.getByTestId("shell").className).toContain("h-dvh"); expect(screen.queryByTestId("lean-beta-footnote")).toBeNull(); expect(screen.getByTestId("shell-risk").textContent).toBe("Test money only, no real money. Not audited: you can lose all of it.");
  });
  it("another page scrolls, and says the risk at its end on a phone", () => { page(); expect(screen.getByTestId("shell").dataset.frame).toBe("page"); expect(screen.getByTestId("lean-beta-footnote").textContent).toMatch(/Not audited: you can lose all of it\./); });
  it("a page with its own screen has no frame", () => { h.path = "/locked"; page(); expect(screen.queryByTestId("shell")).toBeNull(); expect(screen.getByTestId("in")).toBeTruthy(); });
  it("where one is, is marked in both bars; their names differ", () => {
    h.path = "/portfolio"; page();
    for (const n of ["Main navigation", "Bottom tab bar"]) expect(within(screen.getByRole("navigation", { name: n })).getByRole("link", { name: "Portfolio" }).getAttribute("aria-current")).toBe("page");
    expect(within(screen.getByRole("navigation", { name: "Main navigation" })).getByRole("link", { name: "Trade" }).getAttribute("aria-current")).toBeNull();
  });
  it("the money that is free is there only with a wallet, a dash when it is not known", () => {
    page(); expect(screen.queryByTestId("shell-free")).toBeNull(); cleanup(); h.account = { wallet: {}, tokenBalance: 2_397_080_000n }; page(); expect(screen.getByTestId("shell-free").textContent).toBe("$2,397.08"); cleanup(); h.account = { wallet: {}, tokenBalance: null }; page(); expect(screen.getByTestId("shell-free").textContent).toBe("–");
  });
});

describe("a wallet for another network", () => {
  const std = (chains?: string[]) => ({ wallet: { accounts: [{ address: "me", chains }] } });
  it("is known only when the wallet itself lists the networks of this account", () => {
    expect(chainsOf(std(["solana:mainnet"]), "me")).toEqual(["solana:mainnet"]);
    for (const [a, who] of [[std(), "me"], [std([]), "me"], [std(["solana:mainnet"]), "other"], [{}, "me"], [null, "me"]] as const) expect(chainsOf(a, who)).toBeNull();
  });
});

describe("what has to be read", () => {
  it("devnet is said by the chip, on mainnet there is none and no test money is offered", () => {
    page(); fireEvent.click(screen.getByTestId("devnet-chip")); expect(screen.getByTestId("devnet-note").textContent).toMatch(/test money only\. Prices are real, the money is not\.Not audited: you can lose all your test money\./); cleanup();
    h.network = "mainnet"; page(); expect(screen.queryByTestId("devnet-chip")).toBeNull(); expect(screen.getByTestId("shell-risk").textContent).toBe("Beta, not audited. You can lose everything you put in."); fireEvent.click(screen.getByRole("button", { name: "More" })); expect(screen.queryByText("Get test money")).toBeNull(); expect(screen.queryByText("How to try it")).toBeNull();
  });
  it("the way to try it is in the menu of every page, not on the start page alone", () => {
    page(); fireEvent.click(screen.getByRole("button", { name: "More" })); expect(screen.getByText("How to try it").closest("a")!.getAttribute("href")).toBe("/try");
  });
  it("the line of a test build is behind the chip and no bar; one that stops opening is a bar", () => {
    vi.stubEnv("NEXT_PUBLIC_MAINTENANCE", "1"); vi.stubEnv("NEXT_PUBLIC_MAINTENANCE_MESSAGE", "TEST BUILD, it can stop at any time.");
    page(); expect(screen.queryByTestId("maintenance-banner")).toBeNull(); fireEvent.click(screen.getByTestId("devnet-chip")); expect(screen.getByTestId("devnet-note").textContent).toContain("it can stop at any time"); cleanup();
    vi.stubEnv("NEXT_PUBLIC_MAINTENANCE_BLOCK_WRITES", "1"); page(); expect(screen.getByTestId("maintenance-banner").textContent).toMatch(/stop at any time.*still close/); cleanup();
    vi.stubEnv("NEXT_PUBLIC_MAINTENANCE_BLOCK_WRITES", "0"); h.network = "mainnet"; page(); expect(screen.getByTestId("maintenance-banner")).toBeTruthy();
  });
  it("an incident is a bar at once", () => { page(); act(() => setRuntimeIncident({ active: true, message: "Prices are late.", pauseOpens: true })); expect(screen.getByRole("alert").textContent).toMatch(/Prices are late\..*still close/); });
  it("the status line does not call prices live before the terminal has said so, and a failing network wins", () => {
    expect(statusWords({ price: null, fillSecs: null }, false).text).toBe("Connected"); expect(statusWords({ price: "live", fillSecs: 1.34 }, false).text).toBe("Live · fills in about 1.3 s"); expect(statusWords({ price: "stopped", fillSecs: 1 }, false).tone).toBe("warn"); expect(statusWords({ price: "live", fillSecs: 1 }, true)).toEqual({ text: "Reconnecting to Solana", tone: "warn" });
    page(); act(() => setShellStatus({ price: "live" })); expect(screen.getByTestId("shell-status").textContent).toBe("Live");
  });
});
it("a piece of a page that did not arrive: says so, and the button reloads, for trying again in the same tab cannot help", () => {
  const again = vi.fn(), reload = vi.fn(), at = window.location; vi.spyOn(console, "error").mockImplementation(() => {});
  Object.defineProperty(window, "location", { configurable: true, value: { ...at, pathname: "/stake", hostname: "localhost", href: "http://localhost/stake", reload } });
  try {
    render(<PageFault error={Object.assign(new Error("Failed to load chunk /_next/static/chunks/a.js from module 1"), { name: "ChunkLoadError" })} reset={again} where="app-error" />);
    expect(screen.getByText(/A part of it did not arrive/)).toBeTruthy(); expect(screen.getByText(/not touched/)).toBeTruthy(); expect(screen.queryByText(/chunk/i)).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Reload" }));
    expect(reload).toHaveBeenCalledTimes(1); expect(again).not.toHaveBeenCalled();
  } finally { Object.defineProperty(window, "location", { configurable: true, value: at }); }
});
it("a page that stopped says that money is not touched, gives the next step and keeps the reason for a report", () => {
  const again = vi.fn(); vi.spyOn(console, "error").mockImplementation(() => {}); render(<PageFault error={new Error("x is undefined")} reset={again} where="trade" />);
  expect(screen.getByRole("heading").textContent).toBe("This page stopped"); expect(screen.getByText(/not touched/)).toBeTruthy(); fireEvent.click(screen.getByRole("button", { name: "Try again" })); expect(again).toHaveBeenCalled(); expect(screen.queryByText(/x is undefined/)).toBeNull(); expect(screen.getByText(/check your portfolio/)).toBeTruthy();
});
