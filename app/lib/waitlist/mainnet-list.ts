/**
 * The mainnet list: people who left an email on percolator.trade to be told when
 * mainnet opens.
 *
 * They share the `waitlist` table with everybody who signed up before. `source`
 * tells them apart, and only the server writes these two values:
 *
 *   mainnet-2027            left the address, has not confirmed it
 *   mainnet-2027-confirmed  pressed the button behind the link we mailed
 *   anything else, or null  signed up before January 2027
 *
 * A later mail goes to the confirmed and to the earlier sign-ups, not to an
 * address that nobody confirmed.
 */
export const SOURCE_PENDING = "mainnet-2027";
export const SOURCE_CONFIRMED = "mainnet-2027-confirmed";

/** PostgREST filter: everybody but the addresses nobody confirmed. */
export const WITHOUT_PENDING = `source.is.null,source.neq.${SOURCE_PENDING}`;
/** PostgREST filter: only the people who signed up before the mainnet list. */
export const ONLY_EARLIER = `source.is.null,source.not.in.(${SOURCE_PENDING},${SOURCE_CONFIRMED})`;

/** True for a row of the mainnet list. Its place number is told to nobody: two
 *  places compared would show whether an address entered in between was new. */
export const onMainnetList = (source: string | null | undefined) =>
  source === SOURCE_PENDING || source === SOURCE_CONFIRMED;

/** The characters the HTML standard allows in an email field, minus dots at the start, the end or two in a row (one Gmail mailbox would have many addresses). */
const EMAIL_RE = /^(?!\.)(?!.*\.[.@])[a-z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+$/;

/** Trimmed and lower-cased address, or null when it is not one. */
export function normaliseEmail(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const email = raw.trim().toLowerCase();
  return email.length <= 254 && EMAIL_RE.test(email) ? email : null;
}

/**
 * A Postgres pattern for every spelling of the mailbox behind an address: any
 * "+tag", and for Gmail any dots and both of its domains.
 */
export function mailboxPattern(email: string): string {
  const at = email.lastIndexOf("@");
  const local = email.slice(0, at).split("+")[0]!;
  const domain = email.slice(at + 1);
  const literal = (t: string) => t.replace(/[^a-z0-9]/g, "\\$&");
  const gmail = domain === "gmail.com" || domain === "googlemail.com";
  const name = gmail ? [...local.replace(/\./g, "")].map(literal).join("\\.?") : literal(local);
  return `^${name}${gmail ? "\\.?" : ""}(\\+.*)?@${gmail ? "g(oogle)?mail\\.com" : literal(domain)}$`;
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const isRowId = (s: unknown): s is string => typeof s === "string" && UUID_RE.test(s);

/**
 * The link in the mail. The row id is random (122 bits) and is shown nowhere else,
 * so holding it proves the mail arrived. It sits behind "#", which browsers do not
 * send to servers.
 */
export const confirmUrl = (rowId: string) => `https://percolator.trade/waitlist/confirm#${rowId}`;
