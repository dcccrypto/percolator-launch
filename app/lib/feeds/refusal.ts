/** How the reasons of rules.ts and registrar.ts are read: is this token refused, or was the check itself not finished? A check that failed is never told as a refusal. */
import { AGE_UNREAD, FEE_UNREAD, NOT_CHECKED, NOT_YET } from "./rules";

/** how the line begins that says what became of the money for the price feed: it stands with the reasons and is none */
export const RENT_NOTE = "The price feed's rent";
const UNFINISHED: readonly string[] = [NOT_YET, NOT_CHECKED, FEE_UNREAD, AGE_UNREAD];
export interface Refusal { /** nothing speaks against the token: the check could not be finished */ unfinished: boolean; reasons: string[]; notes: string[] }
export function readRefusal(all: readonly string[]): Refusal {
  const notes = all.filter((r) => r.startsWith(RENT_NOTE)), said = all.filter((r) => !r.startsWith(RENT_NOTE)), real = said.filter((r) => !UNFINISHED.includes(r));
  return real.length ? { unfinished: false, reasons: real, notes } : { unfinished: true, reasons: said, notes };
}
