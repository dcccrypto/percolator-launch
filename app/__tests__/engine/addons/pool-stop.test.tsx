/** The owner of a pool that has lost too much opens it again (lib/engine/addons/seat/stop.ts, PoolStop.tsx). The servers' side: percolator-lean orders-server/loss.ts. */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { Keypair, PublicKey } from "@solana/web3.js";
import nacl from "tweetnacl";

const w = { publicKey: null as PublicKey | null, signMessage: undefined as undefined | ((m: Uint8Array) => Promise<Uint8Array>) };
vi.mock("@/hooks/useWalletCompat", () => ({ useWalletCompat: () => w }));
import { PoolStop } from "@/components/lean/addons/PoolStop";
import { LiveServers } from "@/hooks/lean/addons/useLivePrice";
import { goOnText, stopOf, stopSaid } from "@/lib/engine/addons/seat/stop";
import { noText } from "@/lib/engine/addons/seat/words";

class Fake {
  static all: Fake[] = []; readyState = 1; sent: Record<string, unknown>[] = []; onopen: (() => void) | null = null; onmessage: ((e: { data: unknown }) => void) | null = null; onclose: (() => void) | null = null; onerror = null;
  constructor(readonly url: string) { Fake.all.push(this); }
  send(s: string) { this.sent.push(JSON.parse(s)); } close() { this.onclose?.(); } say(x: unknown) { this.onmessage?.({ data: JSON.stringify(x) }); }
}
/** jsdom has a Uint8Array of its own, and tweetnacl asks for that one */
const u8 = (b: Uint8Array) => Uint8Array.from(b);
let n = 0; const own = Keypair.generate(), pool = Keypair.generate().publicKey, k = pool.toBase58(), P = "m";
/** each test has servers of its own: the app keeps one set of sockets for a list of addresses */
const show = () => { const urls = [0, 1, 2].map((i) => `ws://${++n}-${i}`); render(<LiveServers.Provider value={urls}><PoolStop pool={pool} id={P} /></LiveServers.Provider>); const s = urls.map((u) => Fake.all.find((f) => f.url === u)!); act(() => s.forEach((f) => f.onopen?.())); return s; };
const ready = (s: Fake[], stops: unknown[]) => act(() => s.forEach((f, i) => f.say({ t: "ready", pool: k, slot: "5000", price: "1000000", capUsd: "0", minUsd: "1", stop: stops[i] })));
const lost = (lostPct: number, stopped = true) => ({ stopped, lostPct, line: 10 }), go = () => screen.getByTestId(`pool-stop-go-${P}`), goons = (s: Fake[]) => s.map((f) => f.sent.filter((x) => x.t === "goon"));
beforeEach(() => { cleanup(); Fake.all = []; vi.stubGlobal("WebSocket", Fake); w.publicKey = own.publicKey; w.signMessage = async (m) => nacl.sign.detached(u8(m), u8(own.secretKey)); });

describe("a pool that has lost too much", () => {
  it("the text is letter for letter the one that the servers check", () => {
    expect(goOnText({ pool: new PublicKey("So11111111111111111111111111111111111111112"), shown: 123, slot: 77n })).toBe("Percolator: take new positions in my market again.\n\nPool: So11111111111111111111111111111111111111112\nIt has lost 12.3 % of its best value of the last 7 days.\nFrom now on the loss is counted anew. This moves no money.\nSlot: 77");
  });
  it("what one server alone says is not believed", () => {
    expect(stopOf([lost(12)])).toBeNull(); expect(stopOf([lost(90), lost(12, false), lost(11, false)])).toEqual({ stopped: false, lostPct: 12 }); expect(stopOf([lost(12), lost(11.8), lost(0, false)])).toEqual({ stopped: true, lostPct: 11.8 }); expect(stopOf([lost(12), lost(9, false)])).toEqual({ stopped: true, lostPct: 12 });
    for (const x of [null, 1, {}, { stopped: 1, lostPct: 2 }, { stopped: true, lostPct: 101 }, { stopped: true, lostPct: NaN }]) expect(stopSaid(x)).toBeNull();
  });
  it("nothing is shown while all is well, or where the servers have no such rule", () => {
    const s = show(); expect(screen.queryByTestId(`pool-stop-${P}`)).toBeNull(); ready(s, [lost(3, false), lost(3, false), lost(3, false)]); expect(screen.queryByTestId(`pool-stop-${P}`)).toBeNull(); ready(s, [undefined, undefined, undefined]); expect(screen.queryByTestId(`pool-stop-${P}`)).toBeNull();
  });
  it("the owner sees the loss, signs it, and two servers are enough", async () => {
    const s = show(); ready(s, [lost(12.3), lost(12.3), lost(12.3)]); expect(screen.getByTestId(`pool-stop-lost-${P}`).textContent).toBe("12.3 %"); expect(go().textContent).toContain("after losing 12.3 %");
    await act(async () => { fireEvent.click(go()); }); const g = goons(s); expect(g.map((x) => x.length)).toEqual([1, 1, 1]); const m = g[0]![0]!; expect(m).toMatchObject({ pool: k, shown: 123, slot: "5000" });
    expect(nacl.sign.detached.verify(u8(new TextEncoder().encode(goOnText({ pool, shown: 123, slot: 5000n }))), u8(Buffer.from(String(m.sig), "base64")), u8(own.publicKey.toBytes()))).toBe(true);
    act(() => s[0]!.say({ t: "goon", pool: k, open: true, by: 0 })); expect(screen.queryByTestId(`pool-stop-said-${P}`)).toBeNull(); await act(async () => { s[2]!.say({ t: "goon", pool: k, open: true, by: 2 }); });
    await waitFor(() => expect(screen.getByTestId(`pool-stop-said-${P}`).textContent).toMatch(/^Open again/)); ready(s, [lost(0, false), lost(0, false), lost(0, false)]); expect(screen.queryByTestId(`pool-stop-go-${P}`)).toBeNull();
  });
  it("two noes are a no, with the reason; one does not end it", async () => {
    const s = show(); ready(s, [lost(12.3), lost(12.3), lost(12.3)]); await act(async () => { fireEvent.click(go()); }); const no = { t: "goon", pool: k, open: false, why: "the loss has grown since: look again" };
    await act(async () => { s[0]!.say(no); }); expect(screen.queryByTestId(`pool-stop-said-${P}`)).toBeNull(); await act(async () => { s[1]!.say(no); }); await waitFor(() => expect(screen.getByTestId(`pool-stop-said-${P}`).textContent).toContain("the loss has grown since")); expect((go() as HTMLButtonElement).disabled).toBe(false);
  });
  it("a wallet that says no, or cannot sign a text, sends nothing", async () => {
    const s = show(); ready(s, [lost(12), lost(12), lost(12)]); w.signMessage = async () => { throw new Error("User rejected the request."); }; await act(async () => { fireEvent.click(go()); }); await waitFor(() => expect(screen.getByTestId(`pool-stop-said-${P}`)).toBeTruthy()); expect(goons(s).flat()).toEqual([]);
    w.signMessage = undefined; ready(s, [lost(12.1), lost(12.1), lost(12.1)]); await act(async () => { fireEvent.click(go()); }); expect(screen.getByTestId(`pool-stop-said-${P}`).textContent).toContain("cannot sign a text"); expect(goons(s).flat()).toEqual([]);
  });
  it("half of the way there it says that the size goes down", () => { const s = show(); ready(s, [lost(6, false), lost(6, false), lost(6, false)]); expect(screen.getByTestId(`pool-stop-${P}`).textContent).toContain("smaller positions"); });
  it("a trader is told why nothing opens, and that closing works", () => { expect(noText("stop")).toMatch(/no new positions until it has won some back or its creator opens it again\. You can close/); });
});
