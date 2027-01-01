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

/** The characters the HTML standard allows in an email field, so an address has one spelling. */
const EMAIL_RE = /^[a-z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+$/;

/** Trimmed and lower-cased address, or null when it is not one. */
export function normaliseEmail(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const email = raw.trim().toLowerCase();
  return email.length <= 254 && EMAIL_RE.test(email) ? email : null;
}

/** The mailbox behind an address: "+tags" go, and Gmail's dots go. Used to count mails, never stored. */
export function mailboxOf(email: string): string {
  const at = email.lastIndexOf("@");
  let local = email.slice(0, at).split("+")[0]!;
  let domain = email.slice(at + 1);
  if (domain === "googlemail.com") domain = "gmail.com";
  if (domain === "gmail.com") local = local.replace(/\./g, "");
  return `${local}@${domain}`;
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const isRowId = (s: unknown): s is string => typeof s === "string" && UUID_RE.test(s);

/**
 * The link in the mail. The row id is random (122 bits) and is shown nowhere else,
 * so holding it proves the mail arrived. It sits behind "#", which browsers do not
 * send to servers.
 */
export const confirmUrl = (rowId: string) => `https://percolator.trade/waitlist/confirm#${rowId}`;
