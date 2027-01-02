/** three different wss:// addresses (ws:// only on this machine), or none. No dependency: middleware reads it too */
export function orderServersOf(v: unknown): string[] | undefined {
  if (v === undefined || v === null) return undefined;
  if (!Array.isArray(v) || v.length !== 3) throw new Error("manifest: orderServers must be three different addresses");
  const out = v.map((u) => {
    let x: URL; try { x = new URL(String(u)); } catch { throw new Error("manifest: orderServers must be addresses"); }
    if (x.username || x.password || !/^[a-z0-9]([a-z0-9.-]*[a-z0-9])?$/i.test(x.hostname) || /[\s;,]/.test(String(u))) throw new Error("manifest: orderServers must be plain addresses");
    if (x.protocol !== "wss:" && !(x.protocol === "ws:" && ["127.0.0.1", "localhost"].includes(x.hostname))) throw new Error("manifest: orderServers must be wss:// addresses");
    return x.href;
  });
  if (new Set(out).size !== 3) throw new Error("manifest: orderServers must be three different addresses");
  return out;
}
