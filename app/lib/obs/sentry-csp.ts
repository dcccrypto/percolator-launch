/** CSP connect-src entry for the browser Sentry DSN's ingest origin (exact host, https only). "" when unset/invalid. */
export function sentryConnectSrc(dsn: string | undefined): string {
  if (!dsn) return "";
  try {
    const u = new URL(dsn.trim());
    if (u.protocol !== "https:" || !/\.sentry\.io$/i.test(u.hostname)) return "";
    return `https://${u.hostname} `;
  } catch {
    return "";
  }
}
