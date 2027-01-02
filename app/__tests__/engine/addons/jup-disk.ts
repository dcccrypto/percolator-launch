/** For local-chain runs only: Jupiter's real answers, kept on disk for a few hours, because keyless Jupiter soon refuses a machine that runs these tests again and again. Everything else goes to the network. */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const MAX_AGE_MS = 12 * 3_600_000;
export function diskFetch(dir: string): typeof fetch {
  mkdirSync(dir, { recursive: true });
  const file = (k: string) => join(dir, `${k.replace(/[^A-Za-z0-9]/g, "_").slice(0, 80)}.json`);
  const get = (k: string): unknown => { try { const x = JSON.parse(readFileSync(file(k), "utf8")) as { at: number; v: unknown }; return Date.now() - x.at < MAX_AGE_MS ? x.v : undefined; } catch { return undefined; } };
  const put = (k: string, v: unknown) => writeFileSync(file(k), JSON.stringify({ at: Date.now(), v }));
  const json = (v: unknown) => new Response(JSON.stringify(v), { status: 200, headers: { "content-type": "application/json" } });
  return async (input, init) => {
    const url = new URL(String(input));
    if (!url.host.endsWith("jup.ag")) return fetch(input, init);
    const q = url.searchParams.get("query") ?? "", mints = q.split(",");
    if (url.pathname.endsWith("/search") && mints.every((m) => m.length > 31)) {
      const had = mints.map((m) => get(`mint-${m}`));
      if (had.every((x) => x !== undefined)) return json(had.filter(Boolean));
      const r = await fetch(input, init);
      if (!r.ok) return r;
      const rows = (await r.json()) as { id: string }[];
      for (const m of mints) put(`mint-${m}`, rows.find((x) => x.id === m) ?? null);
      return json(rows);
    }
    const key = url.pathname + url.search, old = get(key);
    if (old !== undefined) return json(old);
    const r = await fetch(input, init);
    if (!r.ok) return r;
    const v: unknown = await r.json(); put(key, v); return json(v);
  };
}
