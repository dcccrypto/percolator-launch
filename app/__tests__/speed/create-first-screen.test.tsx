/** /create shows its trending tokens before the app is there: the server's frame, filled by the <head> script, then taken over by the page. */
import { describe, it, expect, vi, afterEach } from "vitest";
import { render, cleanup, waitFor, fireEvent } from "@testing-library/react";
import { renderToString } from "react-dom/server";
import { SWRConfig } from "swr";
import { bootScript, QUALIFYING_PATH } from "@/lib/engine/snapshot";
import { CreateFrame, CreateFramePage, CREATE_ROWS } from "@/components/lean/app/CreateFrame";
import { TrendingTokens } from "@/components/lean/addons/TrendingTokens";
import { earlyTokens, EARLY_TOKENS } from "@/lib/feeds/early";
import { START_HOURS, START_LIQUIDITY } from "@/components/lean/addons/start-look";
import { RULES } from "@/lib/feeds/rules";
import { __setEngineForTest } from "@/lib/engine/config";
import CreateLoading from "@/app/create/loading";

const win = window as unknown as { __LEAN_BOOT__?: Record<string, unknown> };
afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.useRealTimers(); delete win.__LEAN_BOOT__; __setEngineForTest(null); window.history.pushState({}, "", "/"); });

const mint = (c: string) => c.repeat(44);
const row = (c: string, o: Record<string, unknown> = {}) => ({ mint: mint(c), symbol: `SYM${c}`, name: `Name ${c}`, priceUsd: 0.0000123, change24h: 211.25, liquidityUsd: 66_200, volume24hUsd: 165_200, holders: 10, topHoldersPct: 1, pools: [], ageHours: 50, decimals: 6, icon: null, check: { status: "ok", tier: "a", oiCapUsd: 1, flags: ["new", "unverified"], reasons: [] }, ...o });
const rows = [row("A"), row("B", { symbol: "<b>x</b>", change24h: -9.5, volume24hUsd: null, check: { status: "ok", tier: "a", oiCapUsd: 1, flags: [], reasons: [] } })];
const list = { results: rows, early: earlyTokens(rows as never) };

/** the <head> script as the browser runs it, with the server answering `body` for the trending list */
const boot = (body: unknown = list) => {
  const get = vi.fn(async (u: string) => new Response(JSON.stringify(u === QUALIFYING_PATH ? body : { v: 1, at: Date.now(), entries: {} }), { status: 200 }));
  vi.stubGlobal("fetch", get);
  new Function(bootScript(undefined))();
  return get;
};
const frameRows = (c: HTMLElement) => [...c.querySelectorAll<HTMLElement>("[data-early-token]")];
const slot = (r: Element, k: string) => r.querySelector(`[data-early="${k}"]`)!;
const at = (path: string) => window.history.pushState({}, "", path);
const card = (p: Partial<Parameters<typeof TrendingTokens>[0]> = {}) => (
  <SWRConfig value={{ provider: () => new Map() }}><TrendingTokens compact most={4} hasMarket={() => false} action={() => <button type="button">go</button>} {...p} /></SWRConfig>
);

describe("/create before the app is there", () => {
  it("the server's HTML has the title, the words and the list's rows, on the route and on a Lean build's loading page", () => {
    __setEngineForTest("lean");
    for (const html of [renderToString(<CreateFramePage />), renderToString(<CreateLoading />)]) {
      expect(html).toContain("Launch a market");
      expect(html).toContain('data-testid="start-qualifying"');
      expect(html.split('data-early-token=""')).toHaveLength(CREATE_ROWS + 1);
    }
  });
  it("the words name the rule's own numbers", () => {
    expect(START_HOURS).toBe(RULES.devnet.minAgeHours);
    expect(START_LIQUIDITY).toBe(`$${RULES.devnet.minLiquidityUsd.toLocaleString("en-US")}`);
    expect(CREATE_ROWS).toBe(EARLY_TOKENS);
  });
  it("the <head> script asks for the list on /create alone", () => {
    const asked = (path: string) => { at(path); return boot().mock.calls.map((c) => c[0]); };
    expect(asked("/create")).toContain(QUALIFYING_PATH);
    for (const p of ["/", "/markets", "/trade", "/created"]) expect(asked(p)).not.toContain(QUALIFYING_PATH);
  });
  it("writes the rows as text, hides the spare ones, and keeps a press", async () => {
    at("/create");
    const { container } = render(<CreateFrame />);
    boot();
    await waitFor(() => expect(slot(frameRows(container)[0]!, "s").textContent).toBe("SYMA"));
    const [a, b, c] = frameRows(container);
    expect(slot(a!, "w").textContent).toBe("new, unverified");
    expect(slot(a!, "p").textContent).toBe("$0.0₄1230");
    expect(slot(a!, "c").textContent).toBe("+211.25%");
    expect(slot(a!, "c").getAttribute("data-dir")).toBe("up");
    expect(slot(a!, "l").textContent).toBe("$66.2K");
    expect(slot(a!, "v").textContent).toBe("$165.2K traded");
    expect(slot(a!, "i").querySelector("img")!.getAttribute("src")).toBe(`/api/lean/token-icon/${mint("A")}`);
    expect(slot(b!, "s").textContent).toBe("<b>x</b>"); // text, never markup
    expect(slot(b!, "c").getAttribute("data-dir")).toBe("down");
    expect(slot(b!, "v").textContent).toBe("");
    expect(c!.style.display).toBe("none");
    const press = b!.querySelector<HTMLButtonElement>("[data-early-pick]")!;
    expect(press.getAttribute("aria-label")).toBe("Pick <b>x</b>");
    fireEvent.click(press);
    expect(press.getAttribute("aria-pressed")).toBe("true");
    expect(win.__LEAN_BOOT__!.pick).toBe(mint("B"));
    // the last press counts, and it alone is shown as pressed
    const first = a!.querySelector<HTMLButtonElement>("[data-early-pick]")!;
    fireEvent.click(first);
    expect([first.getAttribute("aria-pressed"), press.getAttribute("aria-pressed"), win.__LEAN_BOOT__!.pick]).toEqual(["true", "false", mint("A")]);
  });
  it("a frame drawn long after the answer is not filled with it", async () => {
    at("/create");
    boot();
    await waitFor(() => expect(win.__LEAN_BOOT__!.trending).toBeTruthy());
    win.__LEAN_BOOT__!.trendAt = Date.now() - 31_000;
    const { container } = render(<CreateFrame />);
    expect(frameRows(container).every((r) => slot(r, "s").textContent === "")).toBe(true);
  });
  it("two frames in one document, as the streamed HTML has them: each gets its rows", async () => {
    at("/create");
    const { container } = render(<><CreateFrame /><CreateFrame /></>);
    boot();
    await waitFor(() => expect(slot(frameRows(container)[0]!, "s").textContent).toBe("SYMA"));
    const all = frameRows(container);
    expect(all.map((r) => (r.style.display === "none" ? "-" : slot(r, "s").textContent))).toEqual(["SYMA", "<b>x</b>", "-", "-", "SYMA", "<b>x</b>", "-", "-"]);
  });
  it("a frame that streams in after the answer is filled too", async () => {
    at("/create");
    const state = vi.spyOn(document, "readyState", "get").mockReturnValue("loading");
    const first = render(<CreateFrame />);
    boot();
    await waitFor(() => expect(slot(frameRows(first.container)[0]!, "s").textContent).toBe("SYMA"));
    await new Promise((r) => setTimeout(r, 3_300)); // longer than the script's own retries
    // the server's next piece of HTML: no code of the app runs for it
    const later = document.createElement("div");
    later.innerHTML = renderToString(<CreateFrame />);
    document.body.appendChild(later);
    state.mockReturnValue("interactive");
    document.dispatchEvent(new Event("DOMContentLoaded"));
    expect(slot(frameRows(later)[0]!, "s").textContent).toBe("SYMA");
    later.remove(); state.mockRestore();
  }, 10_000);
  it("a token in the address: no list is shown over it", async () => {
    at(`/create?mint=${mint("A")}`);
    const { container } = render(<CreateFrame />);
    boot();
    await waitFor(() => expect(container.querySelector<HTMLElement>("[data-early-tokens]")!.style.display).toBe("none"));
  });
  it("an answer that is no list leaves the rows as they wait", async () => {
    at("/create");
    const { container } = render(<CreateFrame />);
    boot({ error: "Not available right now." });
    await new Promise((r) => setTimeout(r, 80));
    expect(frameRows(container).every((r) => slot(r, "s").textContent === "")).toBe(true);
  });
});

describe("the page takes the frame over", () => {
  const arrived = async () => { await waitFor(() => expect(win.__LEAN_BOOT__!.trending).toBeTruthy()); };
  it("its first draw has the rows, and the list is not asked for again", async () => {
    at("/create");
    const get = boot();
    await arrived();
    const r = render(card());
    expect(r.getByTestId(`trending-${mint("A")}`)).toBeTruthy();
    await new Promise((ok) => setTimeout(ok, 50));
    expect(get.mock.calls.filter((c) => c[0] === QUALIFYING_PATH)).toHaveLength(1);
  });
  it("a list that is still on its way is waited for, not asked twice", async () => {
    at("/create");
    const get = boot();
    const r = render(card());
    await waitFor(() => expect(r.getByTestId(`trending-${mint("A")}`)).toBeTruthy());
    expect(get.mock.calls.filter((c) => c[0] === QUALIFYING_PATH)).toHaveLength(1);
  });
  it("no answer to the <head> script: the page asks itself", async () => {
    at("/create");
    let n = 0;
    const get = vi.fn(async (u: string) => (u === QUALIFYING_PATH && ++n === 1 ? new Response("nonsense", { status: 200 }) : new Response(JSON.stringify(u === QUALIFYING_PATH ? list : { v: 1, at: Date.now(), entries: {} }), { status: 200 })));
    vi.stubGlobal("fetch", get);
    new Function(bootScript(undefined))();
    const r = render(card());
    await waitFor(() => expect(r.getByTestId(`trending-${mint("A")}`)).toBeTruthy());
    expect(n).toBe(2);
  });
  it("an old answer is not taken: the page asks", async () => {
    at("/create");
    const get = boot();
    await arrived();
    win.__LEAN_BOOT__!.trendAt = Date.now() - 31_000;
    const r = render(card());
    expect(r.queryByTestId(`trending-${mint("A")}`)).toBeNull();
    await waitFor(() => expect(r.getByTestId(`trending-${mint("A")}`)).toBeTruthy());
    expect(get.mock.calls.filter((c) => c[0] === QUALIFYING_PATH)).toHaveLength(2);
  });
  it("a token pressed in the frame is picked, once", async () => {
    at("/create");
    boot();
    await arrived();
    win.__LEAN_BOOT__!.pick = mint("B");
    const onEarly = vi.fn();
    const r = render(card({ onEarly }));
    await waitFor(() => expect(onEarly).toHaveBeenCalledTimes(1));
    expect(onEarly.mock.calls[0]![0].mint).toBe(mint("B"));
    r.rerender(card({ onEarly }));
    expect(onEarly).toHaveBeenCalledTimes(1);
  });
  it("says in the frame what it says on the page, in the same boxes", async () => {
    at("/create");
    const frame = render(<CreateFrame />);
    boot();
    await waitFor(() => expect(slot(frameRows(frame.container)[0]!, "s").textContent).toBe("SYMA"));
    const early = frameRows(frame.container)[0]!;
    const page = render(card());
    await waitFor(() => expect(page.queryByTestId(`trending-${mint("A")}`)).toBeTruthy());
    const live = page.getByTestId(`trending-${mint("A")}`);
    for (const k of ["s", "w", "p", "c", "l", "v"]) expect(live.textContent).toContain(slot(early, k).textContent!);
    const boxes = (li: Element) => [...li.children].slice(1, 4).map((x) => x.className);
    expect(boxes(early)).toEqual(boxes(live));
    expect(early.className.startsWith(live.className)).toBe(true);
  });
  // keep last: its <head> script has no frame to fill, and keeps looking for one for 3 s
  it("an early answer that could not check every token is said as that, not as none", async () => {
    at("/create"); boot({ results: [], unchecked: true });
    await waitFor(() => expect(win.__LEAN_BOOT__!.trending).toBeDefined());
    const { findByTestId } = render(card());
    expect((await findByTestId("trending-empty")).textContent).toContain("Not all trending tokens could be checked");
  });
  it("until the market list is there, only the tokens the server knew to have none are offered", async () => {
    at("/create");
    boot({ results: rows, early: earlyTokens([rows[1]] as never) }); // A has a feed, B none
    await arrived();
    const r = render(card({ hasMarket: undefined }));
    expect(r.queryByTestId(`trending-${mint("A")}`)).toBeNull();
    expect(r.getByTestId(`trending-${mint("B")}`)).toBeTruthy();
    // the list says A has no market after all: it is offered
    r.rerender(card({ hasMarket: () => false }));
    await waitFor(() => expect(r.getByTestId(`trending-${mint("A")}`)).toBeTruthy());
  });
});
