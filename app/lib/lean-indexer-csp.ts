/**
 * CSP connect-src entry for the Lean history indexer (NEXT_PUBLIC_LEAN_INDEXER_URL; components/lean/HistoryPanel.tsx).
 * Without it the browser blocks the history fetch ("Failed to fetch", found by the hosted-devnet walk). Allows EXACTLY the configured origin:
 * https only, or http for a loopback host (the user's own machine). Anything else adds nothing.
 */
export function leanIndexerConnectSrc(raw: string | undefined): string {
  const t = (raw ?? "").trim();
  if (!t) return "";
  let u: URL;
  try { u = new URL(t); } catch { return ""; }
  if (u.username || u.password) return "";
  const loopback = u.hostname === "localhost" || u.hostname === "127.0.0.1" || u.hostname === "[::1]";
  if (u.protocol === "https:" || (u.protocol === "http:" && loopback)) return `${u.origin} `;
  return "";
}
