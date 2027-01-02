/**
 * The three price servers a launch pool is traded through (lib/engine/addons/seat). NEXT_PUBLIC_LEAN_ORDER_SERVERS, three addresses with commas, is the one place that names them for the
 * browser: the page connects to these and the CSP allows exactly these. Without it the deployment manifest's `orderServers` are used, and the CSP must then allow them otherwise.
 */
import { orderServersOf } from "@/lib/engine/order-servers";

export const orderServersFromEnv = (raw: string | undefined): string[] | undefined => {
  const t = (raw ?? "").trim();
  if (!t) return undefined;
  try { return orderServersOf(t.split(",").map((x) => x.trim())); } catch { return undefined; }
};
export const orderServersConnectSrc = (raw: string | undefined): string => (orderServersFromEnv(raw) ?? []).map((u) => `${new URL(u).origin} `).join("");
