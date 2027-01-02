import { friendlyRpcError } from "../../friendly-error";
import { programCodeOf, programSentence } from "../../program-errors";
import { tokenFillText, tokenPxText, type Per } from "../../per-token";
import { slotsToText } from "../../slot-time";
import { PUSH_LIFE } from "./orders";
import { lockDate } from "../views/lock";
type Closing = { end: bigint; ended: boolean };
/** What a trader is told when an order against a pool does not fill: the program's codes 1040 to 1054 and the price servers' own (pool-order IFACE v1). */
export const WRONG = "Something is wrong with this order. Nothing happened. Reload the page and try again.";
const BY_CODE: Record<number, string> = {
  1040: WRONG, 1041: WRONG, 1043: WRONG, 1047: WRONG, 1053: WRONG,
  1042: "A close is already asked for here. Wait for it. If you asked for it, you can cancel it after about 30 seconds. Nothing happened.",
  1044: "This device may no longer trade. Nothing happened. Sign once with your wallet.",
  1045: "Another device was faster. Nothing happened. Look at your position and try again.",
  1046: "Too slow. Nothing happened, try again.",
  1048: "The price is moving fast. Openings wait a moment. Nothing happened.",
  1050: "This market's price is still catching up with the token's pools. Openings wait until it has. Nothing happened.",
  1049: "The price passed your limit. Nothing happened. Try again at the new price.",
  1051: "This market is full. Nothing happened. Try a smaller order.",
  1052: "Not yet. Wait a few seconds and try again. Nothing happened.",
  1022: "The market could not take this order right now. Nothing happened. Try again in a moment.",
  1023: "This order would not make your position smaller. Nothing happened. Check the side and size.",
  1024: "This market is full. Nothing happened. Try a smaller order.",
  1025: "Too much leverage for this market. Nothing happened. Try a smaller order or put more money in.",
  1026: "New positions are not open yet on this market. Nothing happened. Try again later.",
  106: "This market has had no fresh price for a while, and until it has one nothing can fill at a worse price than the one shown. Nothing happened, try again in a moment.",
  // Core's own margin checks: the trader's or, also for a close after a large move, the pool's (docs/risk-known-limits.md, 9)
  107: "There is not enough margin for this order, on your side or the vault's. Nothing happened. A smaller one can go through, or closing all of it.",
  108: "There is not enough margin for this order, on your side or the vault's. Nothing happened. A smaller one can go through.",
  // Core takes no fill further than its price band from the mark (docs/pool-orders.md): the mark follows a jump in small steps
  130: "The price has just jumped, and the market's own price is still catching up. That usually takes a few minutes. Nothing happened, try again then.",
  1031: "The market's vault cannot take this order right now. Nothing happened. A smaller one can go through.",
};
/** a position that was cut down to nothing (plans.ts, nothingLeft) */
export const NOTHING_LEFT = "Nothing is left of this position. An account on the other side lost more than it had, and that cut yours down to zero. The rest of your money here is yours.";
/** the market has ended with a position in it (Core: winding down or later): no order is taken any more, everybody leaves at the last price */
export const ENDED = "This market has ended. No order is taken any more: take your position out at the market's last price, and your money goes to your wallet.";
/** a gain that the market has not paid yet */
/** pressed in a tab that still shows the money, after another one sent it out: only its owner closes an account, and only an empty one */
export const OUT_ALREADY = "Your account here is closed already, and what was in it went to your wallet. Reload the page.";
export const GAIN_WAITS = "Nothing can go to your wallet right now: the market still owes you your gain. It is paid as others settle their losses.";
export const OWED = "The market still owes you a gain. It is paid as others settle their losses: come back for it later, it stays yours.";
/** nobody has priced the market for longer than Core allows */
/** a close that ran out stays on the seat until its owner takes it back or asks again, and the program pays nothing out before that (1042) */
export const NOT_IN_TIME = "No price was agreed in time, so this close did not fill. Your position is unchanged.", ASK_STAYS = "Ask again, or cancel it: until then no money can go to your wallet.";
/** ... and the market's own close: a price stood all along, so it is the time that ran out, not a price that was missing */
export const POOL_NOT_IN_TIME = "The market's close ran out before it was finished, so nothing was closed. Your position is unchanged.";
export const NO_PRICE_ENDS = "This market has had no price for a long time, so no close can fill. You can end the market: everybody in it then leaves at its last price, and your money goes to your wallet.";
/** ... to somebody without a position, whose gain nothing else can bring */
export const OWED_ENDS = "The market still owes you a gain, and without a price nobody can settle what others owe. You can end the market: everybody in it then leaves at its last price, and your gain is paid as far as the losses of the others cover it.";
/** the same, while it cannot be ended yet */
export const OWED_NO_PRICE = "The market still owes you a gain, and it has no price: until one comes nobody can settle what others owe.";
/** "End the market" was pressed and the gain can still be paid without that */
export const GAIN_COMES = "What the market owes you can still be paid while it goes on, so it was not ended and nothing was sent. Press Send to wallet instead.";
/** to the owner of its liquidity */
export const NOT_NEEDED = "Nothing that only the end of this market frees holds your vault back any more, so it was not ended and nothing was sent. Withdraw instead.";
/** nothing is locked, but a gain is still owed */
export const POOL_OWED_ENDS = "This market has had no price for more than a day and still owes your vault a gain. You can end the market: everybody in it then leaves at its last price, and the gain is paid as far as the losers left money for it.";
export const POOL_ENDS = "This market has had no price for more than a day, so nobody can close and your vault stays in. You can end the market: everybody in it then leaves at its last price, and you can withdraw.";
export const poolEndsIn = (left: string): string => `This market has no price, so nobody can close. If none comes, you can end the market in about ${left}: everybody in it then leaves at its last price, and you can withdraw your vault.`;
/** the same, on a market that others trade in, before the day is over */
export const endsIn = (left: string): string => `If none comes, you can end the market in about ${left}: everybody in it then leaves at its last price.`;
export const noPriceYet = (left: string): string => `No close can fill while the market has no price. ${endsIn(left)}`;
/** "End the market" was pressed and the market can have a price again */
export const PRICE_IS_BACK = "This market can get a price again, so it was not ended and nothing was sent. Close your position instead: ask for the close again.";
/** a price that is young enough to fill the asked close is not there */
export const NO_NEW_PRICE = "No new price has come since you asked, so nothing can fill yet. Nothing was sent. Try again in a few seconds.";
/** ... to the market's own close, which nobody asked for and which takes a price that stands */
export const POOL_PRICE_OLD = "This market's price is too old to close at, so nothing can fill yet. Nothing was sent. Try again in a few seconds.";
/** the wallet finished an asked close, and the program ended the ask without a fill */
export const NOT_SEEN = "Sent and confirmed. The network has not shown your account since: look at it again in a moment.";
export const PAST_LIMIT = "Your close ended without a fill: the next price was more than 10% worse than the market's price, or past your limit. Your position is unchanged. You can ask again, with a limit from the price now.";
/** an asked close that the chain showed and that is gone, with the position as it was. The chain does not say which of the two it was */
export const ASK_GONE = "Your close ended without a fill: the next price was more than 10% worse than the market's price or past your limit, or it was cancelled in another window. Your position is unchanged. You can ask again, with a limit from the price now.";
/** the limit of a close, said where no price stands beside the button. It counts from the worse of the token's price and the market's (seat/servers.ts) */
export const ASK_LIMIT = "It fills at the next price. The limit is 10% past the market's price or the token's price now, whichever is worse for you. If the price moves further, nothing is closed. If it is more than 10% worse than the market's price, all or a part of your position can stay open. You can then ask again.";
/** more than the market's liquidity could take: the program closes what it can and keeps the rest asked for */
export const PART_CLOSED = "A part of your position is closed, as much as this market's vault can take now. The rest is still asked for and goes as soon as it can.";
/** the same where the market's close stood beside the owner's: the rest may wait for a newer price, not for liquidity */
export const PART_CLOSED_BOTH = "A part of your position is closed, as much as could go now. The rest is still asked for and goes as soon as it can.";
/** the pool closed its part, and the owner had not asked for more */
export const PART_ONLY = "Only a part of your position is closed. Close the rest again.";
export const STILL_ASKED = "Nothing could fill at this price. Your close is still asked for. Try again in a few seconds.";
/** a close by the pool that ended without a fill: nobody but the pool had asked for it, so there is no price of the owner's to blame */
export const CALLED_OFF = "The market has called its close off, and nothing was closed. Your position is unchanged.";
/** what "finish the close" came to. `was`: the size at the press; `now`: what the chain shows after it, null: it has not shown it; `pools`: only the pool had asked for the close; `both`: the pool and the owner had */
export function closeSaid(was: bigint | undefined, now: { held: bigint; asked: boolean } | null, pools = false, both = false): { bad: boolean; text: string } {
  if (!now) return { bad: false, text: NOT_SEEN };
  if (now.held === 0n) return { bad: false, text: "Closed." };
  const size = (v: bigint) => (v < 0n ? -v : v), part = was !== undefined && size(now.held) < size(was);
  if (!part && !now.asked && pools) return { bad: false, text: CALLED_OFF };
  return part ? { bad: !now.asked, text: now.asked ? (both ? PART_CLOSED_BOTH : PART_CLOSED) : PART_ONLY } : { bad: true, text: now.asked ? STILL_ASKED : PAST_LIMIT };
}
/** what became of a close that was asked, as the chain moves on; null: nothing yet. `was`: the size it was asked for. The chain may show the seat from before the ask first: the same size, nothing asked. `seen`: it has shown the ask since */
export const askSaid = (was: bigint, now: { held: bigint; asked: boolean }, seen = false): { bad: boolean; text: string } | null => now.held !== 0n && now.held === was && !now.asked && seen ? { bad: true, text: ASK_GONE } : now.held !== 0n && (now.asked || now.held === was) ? null : closeSaid(was, now);
/** what taking a close back came to. `now`: what the chain shows after it, null: it has not shown it. Only the owner's own wish goes: the pool's close, if there is one, stays */
export const droppedText = (now: { held: bigint; asked: boolean } | null): string => !now ? "The close you asked for is cancelled." : now.held === 0n ? "Your position is closed already." : now.asked ? "What you asked for is cancelled. The market's own close still stands and can close your position, or a part of it, at the next price." : "The close is cancelled. Your position is unchanged.";
/** the pool's close is still on the seat: the money is out, the empty account goes later */
export const laterEmpty = (): string => `Your money is out. The empty account can be closed in about ${slotsToText(PUSH_LIFE)}, and the SOL it holds comes back then.`;
/** the money went alone, because the account was not empty any more (send-leave.ts) */
export const KEPT = "Somebody had put a little money into your account here meanwhile, so it stays open. Press Send to wallet once more to close it and get its SOL back.";
/** the same when the chain gave another reason than money in it */
export const KEPT_OPEN = "Your account here changed meanwhile, so it stays open. Press Send to wallet once more to close it and get its SOL back.";
/** the wallet is asked a second time */
export const ALONE = "This market or your account in it changed meanwhile. Confirm once more";
/** the same money alone, while the market still owes a gain */
export const KEPT_GAIN = "The gain that this market owes you is still to come, so your account here stays open. Press Send to wallet once more for it.";
/** what a withdrawal came to. `claims`: a gain came into the account with it; `more`: others' losses were booked for it, and there are more */
/** a market that ended shares out what the losers left: with somebody broke in it that is less than the gains */
export const cutText = (cut: bigint | undefined): string => (cut && cut >= 10_000n ? ` It is ${usdText(cut)} less than you had won: others lost more than they had.` : "");
const usdText = (v: bigint) => `$${(Number(v) / 1e6).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
export const leftText = (p: { claims?: boolean; more?: boolean; left?: number; amount?: bigint; cut?: bigint; kept?: boolean | "changed" | "gain" }): string => {
  const out = !p.amount || p.amount <= 0n ? "" : p.amount < 10_000n ? "Less than a cent went to your wallet." : `${usdText(p.amount)} went to your wallet.`;
  if (p.claims) return `${out ? `${out} ` : ""}Your gain is in your account here now.${cutText(p.cut)} Press Send to wallet once more.`;
  if (p.more) return `${out ? `${out} ` : ""}The market still owes you a gain, and part of what others owe is settled now. ${p.left ? `${p.left} of them ${p.left === 1 ? "is" : "are"} left: press Send to wallet again.` : "Press Send to wallet once more."}`;
  return `${out || "Your account here is closed, and what it held in SOL is back in your wallet."}${cutText(p.cut)}${p.kept && out ? ` ${p.kept === "gain" ? KEPT_GAIN : p.kept === "changed" ? KEPT_OPEN : KEPT}` : ""}`;
};
/** the money went in and the order after it did not fill: what to do with it. `why`: the reason, whose "nothing happened" is about the order alone */
export const orderNot = (why: string, /** there is a position: the money stands behind it then, and the next order takes none of it */ holds = false): string => `${why.replace(/\s*(?:Nothing happened|No money moved|Nothing was sent)[^.]*\./g, "").trim()} ${holds ? MONEY_BEHIND : MONEY_WAITS}`.trim();
export const MONEY_WAITS = "Your money is in this market and waits for you: the next order uses it first, or send it to your wallet.";
/** an order went before the pay-out of a close, and did not fill. It fits with and without a position: the page may not have read the close yet */
export const CLOSED_STAYS = "The money of what you closed has not gone to your wallet, it is still here: with nothing open press Send to wallet, with a part still open it is under Add money on this market's page.";
/** a pay-out that the wallet has signed is still on its way: an order now would count money that is about to leave */
export const MONEY_GOING = "The network is still confirming what went to your wallet before, so no order was sent. Press again in a moment.";
/** an order beside a payment that the wallet was asked to send itself and has not finished: that money can still leave */
export const MONEY_ASKED = "An earlier payment to your wallet is not finished, so no order was sent. Approve or close it in your wallet, or wait a moment, then press again.";
/** a payment to the wallet whose answer got lost: the money can still leave */
export const MONEY_UNCLEAR = "A payment to your wallet may still be on its way, so no order was sent. Press again in a minute or two.";
/** a wallet that was asked to sign a payment to it and never answered: the app sends nothing that it did not get back */
export const WALLET_SILENT = "Your wallet did not answer in two minutes, so nothing was sent.";
/** the same for a wallet that sends by itself */
export const WALLET_UNSAID = "Your wallet did not say whether it sent this, so it may still land. Check your balance before trying again.";
export const MONEY_BEHIND = "Your money is in and stands behind your position now. What the position does not need can go back to your wallet, under Add money.";
/** a pay-out after a close that did not go through: the close stands */
export const STAYS_HERE = "The money waits for you here: press Send to wallet.";
/** the same after a part of a close: there is no "Send to wallet" beside a position, and the money takes part in it. `amount`: what that part came to; not given = not known */
export const partStays = (amount?: bigint): string => amount ? `The part is closed, and its ${usdText(amount)} stands behind what is still open. To take it out, press Add money on this market's page, type the amount and press Send.` : "The part is closed, and its money stands behind what is still open. What that does not need can go to your wallet, under Add money on this market's page.";
/** the pay-out of a part that was not sent, since a later close took its place: said with what became of that one */
export const earlierStays = (amount: bigint): string => `The part you closed before is closed, and its ${usdText(amount)} stands behind what is still open. To take it out, press Add money on this market's page, type the amount and press Send.`;
/** the same, when the wallet has just asked for the rest: nothing is paid out until that is over */
export const earlierLost = (amount: bigint): string => `The part you closed before is closed. Whether its ${usdText(amount)} went to your wallet is not known, because the answer got lost: what is not in your wallet is still in your account here.`;
export const EARLIER_WAITS = "The money of the part you closed before can go to your wallet once the rest is closed, or once you cancel it.";
/** "finish the close" filled a part, and the rest is still asked for: the program pays nothing out until that is over (1042) */
export const PART_WAITS = "The money of that part can go to your wallet once the rest is closed, or once you cancel it.";
/** no read shows the close, so nobody can say which of the two it is */
export const CLOSE_UNSEEN = "The network does not show the close yet, so nothing was sent. Once it does: with nothing open press Send to wallet, with a part still open the money is under Add money on this market's page.";
/** beside "You get about": a gain that the market cannot pay with the close itself. The pay-out settles others first where that helps (plans.ts), so it can come with it: nobody knows before */
export const owedText = (v: bigint): string => `About ${usdText(v)} more of your gain is paid once others have settled their losses. That can be right away or later.`;
/** money was to go out, and the position is not the one that the page had when it was pressed (another tab or device) */
export const NOT_AS_SHOWN = "Your position here is not the one that this page showed, so no money was sent.";
/** "finish the close" was refused by Core for want of margin (107, 108): a close pays no fee and needs none of the trader's, so it is the pool's */
export const NO_ROOM = "This market's vault cannot take your position right now, so nothing was sent. Your close is still asked for: try again in a moment.";
/** nobody but the keepers can close it then */
export const OWES_MORE = "This position has lost all the money that stood behind it, so it is being closed for you and no close of yours can fill. Nothing was sent, and you owe nothing more.";
/** the same, with a price that is young enough (plans.ts looks at that first): the wish closes only near the market's price (`near`: at most a tenth away) */
export const TOO_FAR = "The token's price is too far from the market's right now, and your close waits until they are nearer. Nothing was sent. Try again in a moment, or cancel the close and ask for a new one.";
export const whyNotFilled = (e: unknown, near = false, /** only the pool had asked for the close */ pools = false): string => { const t = e instanceof Error ? e.message : String(e); if (pools && t === NOT_IN_TIME) return POOL_NOT_IN_TIME; if (pools && t === NO_NEW_PRICE) return POOL_PRICE_OLD; return /\((107|108)\)/.test(t) ? NO_ROOM : near && /\(1052\)/.test(t) ? TOO_FAR : whyNot(e); };
/** a device was taken off the seat, and the program took the asked close back with it: it does so while no price for that close can exist yet, or when its time is over */
export const CLOSE_GONE = "Your asked close was taken back with it: ask for it again.";
/** a close is still asked, but there is nothing left to close */
export const ASKED_FLAT = "A close is still asked here, but nothing is left to close. It is taken back when you send your money to your wallet, from half a minute after you asked.";
export const REFUSED = "The price servers did not take this order. Nothing happened.";
/** a server's "no" */
const BY_WORD: Record<string, string> = {
  form: WRONG, seat: WRONG,
  pool: "The price servers do not know this market yet. After a launch that takes a moment. Nothing happened, try again.",
  old: "The price servers have just started. Nothing happened. Press again.",
  over: BY_CODE[1046], long: WRONG, number: BY_CODE[1045], key: BY_CODE[1044], asked: BY_CODE[1042],
  far: BY_CODE[1050], worst: BY_CODE[1049],
  busy: "The price servers are busy. Nothing happened. Press again in a moment.",
  /* the page's own word */ wait: "Your last order here can still fill for a few seconds, so nothing new was sent. Look at your position, then press again.",
  small: "This order is too small for the price servers. Nothing happened. Try a larger size. A full close can be any size.",
  price: "There is no live price right now. Nothing happened. Try again in a moment.",
  twice: "Two orders went out at once, from another tab or device, and this one did nothing. Look at your position and try again.",
  flat: "You have no position that this order would close. Nothing happened.",
  paused: "Trading is paused for safety: closing works. Nothing happened.",
  spoil: "An order of yours failed because something was changed in your account meanwhile. Nothing happened. You can open again within 15 minutes, often much sooner, and close at any time.",
};
/** a server refused a close with "spoil". Ours never do: only openings wait (server.ts, `opens`). So it is a server that is wrong, and the wallet's way on the chain is open */
export const SPOILT = "The price servers did not take this close. Nothing happened. You can close with your wallet.";
/** a close that the pool asked for (op 21) */
export const FORCED = "This market lost too much. Your position is being closed at the token's last price, which can be about a minute old, or at the market's price if that is worse for you, but never more than 10% worse than the market's price. The market may still call it off. What is left is yours.";
/** beside FORCED, while the owner has not asked for all of it */
export const FORCED_ALL = "The market may close only a part of it. If you want to be out completely, ask for all of it: it then leaves at the next agreed price.";
/** the owner's own close, once anybody may fill it and nobody has */
export const ASKED_YOURS = "Your close is asked, and nobody has filled it yet. Finish it yourself now, with one more confirmation in your wallet. If you wait too long, you have to ask again.";
export const ASKED = "Your close is asked. It fills at the next price that is agreed, usually in 10 to 20 seconds. More than this market's vault can take at once goes in parts.";
/** said on the market's page, before it happens (ops 21 and 23; op 22 is the margin line above it) */
export const OTHERS_CLOSE = "A position under 10% margin at the market's own price is closed even if the token's price has already come back. In three more cases a position can be closed without its owner, or made smaller. First, when the market's vault lost too much or is small for what is open (at the token's price or the market's, whichever is worse for the position, at most 10% past the market's). Second, when one side grows to more than half of that vault (against the other side, within 1%). In both there is no fee, and what is left is the owner's. Third, when a position on the other side ends owing more than it had, yours can be made smaller.";
export const CLOSING = "A close costs no spread and no fee. When the price is old or has just jumped, or the vault is thin, it can take a few minutes or go only in part. Closing all of it works sooner than a part.";
/** the seat fell under its margin and somebody had it closed (op 22), one side was too large and two seats were closed against each other (op 23), or the pool lost too much and closed it (op 21). `line`: bps */
/** closed after the market's closing date (views/lock.ts): then anybody may close any seat, so nothing is said of a margin. A close whose time is not known counts as one of these once the date has come */
const afterEnd = (u: { broke: boolean; time?: bigint }, c: Closing | null | undefined): boolean => !!c && !u.broke && (u.time === undefined ? c.ended : u.time >= c.end);
/** `closing`: the market's closing date, if it has one */
export const underText = (u: { broke: boolean; two?: boolean; forced?: boolean; px: bigint; qty?: bigint; time?: bigint }, line: bigint | null, per: Per = 1n, asset = "", closing?: Closing | null): string =>
  u.forced ? `This market lost too much, so ${tokenFillText(u.qty ?? 0n, per)}${asset ? ` ${asset}` : ""} of your position was closed at ${tokenPxText(u.px, per)}, without a fee. What is left is yours.`
  : u.two ? `One side of this market grew to more than half of its vault. So ${tokenFillText(u.qty ?? 0n, per)}${asset ? ` ${asset}` : ""} of your position was closed against a trader of the other side, at ${tokenPxText(u.px, per)} and without a fee.`
  : u.broke ? "Your position lost more than the money you had here, so it was closed. You owe nothing." : afterEnd(u, closing) ? `This market closed on ${lockDate(closing!.end)}, and your position was closed after that at ${tokenPxText(u.px, per)}. What is left is yours.` : `Your margin fell below ${line === null ? "what this market needs" : `${Number(line) / 100}%`}, so your position was closed at ${tokenPxText(u.px, per)}. What is left is yours.`;
export const codeText = (code: number): string => BY_CODE[code] ?? programSentence(code);
/** a refusal of the pool's own program in plain words: "finish the close: risk.notYet (1052)" */
export const whyNot = (e: unknown): string => {
  const m = e instanceof Error ? e.message : String(e);
  // a withdrawal short of money has its own sentence (friendly-error.ts), and a send that may still land is never told it did nothing
  const code = /^withdraw: .*\(108\)|may still land|did not say whether|confirmation timeout/i.test(m) ? null : programCodeOf(m);
  return code !== null && BY_CODE[code] ? BY_CODE[code] : friendlyRpcError(e);
};
export const noText = (word: string): string => BY_WORD[word] ?? REFUSED;

/** the reason alone, while it is not yet sure that nothing happened */
export const heldText = (text: string): string => `${/^.*?\.(?= |$)/.exec(text)?.[0] ?? text} Checking that nothing was filled, a few seconds…`;

export const CONSENT = "Your approval also lets this browser send orders in this market. It can never take money out: only your wallet can. But whoever uses this browser can trade your money in this market, and lose it.";
export const APART = "This market's price is still catching up with the token's pools. Openings wait until it has. You can still close.";
/** the same bound, but the price on chain is only old: the token moved while nobody updated the market. `age`: in words */
/** older than the program takes for an opening, wherever the token's price is */
export const markStopped = (age: string): string => `This market's own price was last updated ${age} ago. Openings wait for the next update. You can still close.`;
export const markOld = (age: string): string => `This market's own price was last updated ${age} ago and is too far from the token's price now. Openings wait for the next update. You can still close.`;
/** from this age on (slots, about 5 minutes) the price on chain counts as old, on the chart too */
export const MARK_OLD_SLOTS = 750n;
export const NO_CAP = "This market's limit is 0 just now (a new market's is still being measured), so nothing new can be opened. If the price servers do not take your close, your wallet can ask for it.";
/** a close refused for the market's limit (1024, 1051): a smaller one would not pass either. The wallet's close asks the chain and is not held to that limit */
export const CLOSE_AT_LIMIT = "This market is at its limit, so the price servers did not take this close. Nothing happened. You can close with your wallet.";
/** the page has only just asked: no order can be filled before two have answered */
export const ASKING = "Asking the price servers about this market. Openings start when they answer.";
export const ONE_ANSWERS = "Only one price server has answered for this market. Openings start when a second one does.";
export const SERVERS_AWAY = "Fast trading is down. You can close with your wallet.";
/** nothing can be filled now: why, and what is left to do */
export const awayText = (unknown: boolean | undefined, holds: boolean): string =>
  unknown ? `The price servers are still picking up this market. After a launch that takes a moment, and trading starts by itself.${holds ? " You can close with your wallet." : ""}` : holds ? SERVERS_AWAY : "Fast trading is down, so nothing can be opened right now.";
export const UNSURE = "The answer got lost. Look at your position before you press again.";
/** a withdrawal beside a position that the program refused (1025): its words for an order would say something else */
/** the same for the pay-out of a part, which says next where that money is */
export const STAYS_BEHIND = "The price moved, so what is still open needs more money behind it. Nothing went out.";
export const STAYS = "The price moved, so a little more has to stay behind your position. Nothing went out. Press again, or take out less.";
export const AGAIN = "That was too slow and nothing filled. Sending it once more…";
/** more than the chain lets go at this moment. Beside a position it is the price that moved since the figure on the page: STAYS */
export const TOO_MUCH_NOW = "That is more than you can take out right now.";
/** what stood behind the position was taken out while the wallet's window was open (another tab): the order was made for more */
export const LESS_BEHIND = "Money behind your position has left since you pressed, so no order was sent.";
/** a price server says that the order filled; the price is the chain's to say */
export const SENT_FILLED = "A price server says it filled. Checking the price on the chain…";
export const LATE = "Nothing happened: no price server filled the order in time. Try again.";

/** "Long 0.02 BTC at $49,476.49"; an order that made the position smaller: "Closed 0.02 BTC at …" */
/** `per`: the size and the price are said per token, whatever the market counts in */
export const filledText = (f: { px: bigint; qty: bigint; exit: boolean }, buys: boolean, asset: string, per: Per = 1n, /** signed size before it: an order that turned that round is said as the position it left */ was = 0n) => {
  const size = (v: bigint) => `${tokenFillText(v, per)}${asset ? ` ${asset}` : ""}`, shut = !f.exit && was !== 0n && (was < 0n) === buys ? (was < 0n ? -was : was) : 0n, turned = shut > 0n && shut < f.qty;
  return `${f.exit ? "Closed" : buys ? "Long" : "Short"} ${size(turned ? f.qty - shut : f.qty)} at ${tokenPxText(f.px, per)}${turned ? `. Your ${buys ? "short" : "long"} of ${size(shut)} is closed` : ""}`;
};
