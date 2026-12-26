/**
 * Pyth Hermes stream for the majors (the same feed the chain's mark follows): server-sent events, about every 400 ms.
 * Needs an authenticated Hermes (LIVE_HERMES_URL + LIVE_HERMES_KEY): the public one answers 401 today. Not used unless LIVE_SOURCES names `pyth`.
 * Status: parse and reconnect are unit-tested; it has NOT been run against a real Hermes (no key available when this was written).
 */
import type { PriceHub } from "../hub";
import type { Sym } from "./exchange";

export const PYTH_IDS: Record<Sym, string> = {
  BTC: "e62df6c8b4a85fe1a67db44dc12de5db330f7ac66b72dc658afedf0f4a415b43",
  ETH: "ff61491a931112ddf1bd8147cd1b641375f79f5825126d665480874634fd0ace",
  SOL: "ef0d8b6fda2ceba41da15d4095d1da392a0d2f8ed0c6c7bc0f4cfac8c280b56d",
};
const SYM_OF = new Map(Object.entries(PYTH_IDS).map(([s, id]) => [id, s as Sym]));

/** one SSE `data:` payload -> prices */
export function parseHermes(json: unknown): { sym: Sym; price: number; at: number }[] {
  const parsed = (json as { parsed?: unknown })?.parsed;
  if (!Array.isArray(parsed)) return [];
  return parsed.flatMap((p) => {
    const id = String(p?.id ?? "").replace(/^0x/, ""), sym = SYM_OF.get(id), px = p?.price;
    if (!sym || !px) return [];
    const price = Number(px.price) * 10 ** Number(px.expo), at = Number(px.publish_time) * 1000;
    return Number.isFinite(price) && price > 0 ? [{ sym, price, at: Number.isFinite(at) ? at : Date.now() }] : [];
  });
}

export interface PythOptions { hub: PriceHub; syms: readonly Sym[]; url: string; key?: string; authHeader?: string; fetchImpl?: typeof fetch; log?: (s: string) => void }
export function startPyth(o: PythOptions): () => void {
  const f = o.fetchImpl ?? fetch, log = o.log ?? (() => {}), ctl = { stopped: false, abort: null as AbortController | null };
  const qs = o.syms.map((s) => `ids[]=${PYTH_IDS[s]}`).join("&");
  const run = async () => {
    let backoff = 500;
    while (!ctl.stopped) {
      const ac = (ctl.abort = new AbortController());
      try {
        const res = await f(`${o.url.replace(/\/$/, "")}/v2/updates/price/stream?${qs}&parsed=true&allow_unordered=true`, { signal: ac.signal, headers: { accept: "text/event-stream", ...(o.key ? { [o.authHeader ?? "x-api-key"]: o.key } : {}) } });
        if (!res.ok || !res.body) throw new Error(`HTTP ${res.status}`);
        backoff = 500;
        const dec = new TextDecoder(); let buf = "";
        for await (const chunk of res.body as unknown as AsyncIterable<Uint8Array>) {
          buf += dec.decode(chunk, { stream: true });
          let i: number;
          while ((i = buf.indexOf("\n\n")) >= 0) {
            const ev = buf.slice(0, i); buf = buf.slice(i + 2);
            const data = ev.split("\n").filter((l) => l.startsWith("data:")).map((l) => l.slice(5).trim()).join("");
            if (!data) continue;
            let j: unknown; try { j = JSON.parse(data); } catch { continue; }
            for (const t of parseHermes(j)) o.hub.update(t.sym, "pyth", t.price, t.at);
            o.hub.aliveSource("pyth");
          }
        }
        throw new Error("stream ended");
      } catch (e) {
        if (ctl.stopped) return;
        o.hub.reset("pyth"); log(`[live] pyth down: ${e instanceof Error ? e.message : e}`);
        await new Promise((r) => setTimeout(r, backoff)); backoff = Math.min(8_000, backoff * 2);
      }
    }
  };
  void run();
  return () => { ctl.stopped = true; ctl.abort?.abort(); };
}
