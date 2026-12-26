/** CSP connect-src entry for the second address of error reports (NEXT_PUBLIC_OBS_BEACON_URL): its exact origin, https only (http on this machine). "" when unset. */
export function beaconConnectSrc(url: string | undefined): string {
  if (!url) return "";
  try {
    const u = new URL(url.trim());
    if (u.username || u.password || /[\s;,'"]/.test(u.host)) return "";
    if (u.protocol !== "https:" && !(u.protocol === "http:" && ["127.0.0.1", "localhost"].includes(u.hostname))) return "";
    return `${u.origin} `;
  } catch {
    return "";
  }
}
