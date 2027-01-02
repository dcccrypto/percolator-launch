/**
 * Every program error a person can meet, in plain words: what happened, whether money moved, what to do. A refused transaction moves nothing (the network keeps its
 * fee). The codes of Core, the price adapter, the insurance module, the launcher, the feed relay, the push feed and the risk controller do not overlap, so the
 * number alone picks the sentence. Display only: the raw message, with its number, stays on the error for the code that reads it.
 */
export const NO_MONEY = "No money moved.";

const say = (what: string, todo: string) => `${what} ${NO_MONEY} ${todo}`;
const RELOAD = "Reload the page and try again.", SOON = "Try again in a moment.", SMALLER = "Try a smaller size.";

const MISMATCH = say("The accounts for this did not match the market.", RELOAD);
const NOT_YOURS = say("This wallet is not allowed to do this.", "Connect the wallet that owns it.");
const SOURCE_UNREAD = say("This market's price source could not be read.", RELOAD);
const BAD_SOURCE = say("This token's price source cannot be used.", "Pick another token.");
const SOURCE_CHANGED = say("The token pool this market reads its price from has changed.", "Try again later.");
const SOURCES_APART = say("The price sources disagree too much right now.", "Try again in a minute.");
const FEED_MISMATCH = say("The price feed accounts did not match.", RELOAD);
const FEED_NOT_READY = say("The price feed is not ready yet.", "Wait a minute, then try again.");
const FEED_ADMIN = say("This wallet is not allowed to change the price feed.", "Nothing for you to do here.");
const FEED_SETTING = say("A price feed setting was not accepted.", RELOAD);
const LAUNCH_MISMATCH = say("The launch accounts did not match.", RELOAD);
const BUFFER_SETUP = say("The market's insurance fund is not set up as this launch needs.", RELOAD);
const POOL_MISMATCH = say("The accounts for the insurance fund did not match.", RELOAD);
const REFUSED_LAUNCH = say("The launcher did not accept this.", RELOAD);
const REFUSED_RISK = say("The market's risk rules did not accept this.", RELOAD);

export const PROGRAM_SENTENCES: Readonly<Record<number, string>> = {
  // Core
  100: say("This is not a market this app knows.", "Open it from the Markets list."),
  101: say("The market's state does not allow this: it may be ending or ended.", "Reload the page to see what you can still do."),
  102: NOT_YOURS,
  103: say("The market did not accept one of the numbers.", "Check the amount and try again."),
  104: say("The price moved further than one update allows.", SOON),
  105: say("The market still has a fresh price, so it cannot be ended.", "Close your position instead."),
  106: say("The market's price is too old right now.", SOON),
  107: say("There is not enough margin for this, on your side or the market's.", "Try a smaller size, or add money."),
  108: say("There is not enough money for this.", "Try a smaller amount."),
  109: MISMATCH, 110: MISMATCH, 111: MISMATCH, 112: MISMATCH, 113: MISMATCH,
  114: say("This market has reached its limit of open positions.", SMALLER),
  116: say("This position is healthy, so nobody can close it for you.", "Reload the page."),
  118: say("There are still open positions here.", "Try again once they are closed."),
  119: say("There is still money or an open record here.", "Take all of it out first, then try again."),
  120: MISMATCH,
  121: say("The order's side was not accepted.", RELOAD),
  122: say("One of your positions on another market is not up to date.", "Close or settle that position, then try again."),
  123: say("The market did not understand this request.", RELOAD),
  125: say("That position is already closed.", "Reload the page to see your balance."),
  126: say("The price was being updated at the same moment.", SOON),
  127: say("This market belongs to another version of the app.", "Open it from the Markets list."),
  130: say("The price has just jumped and the market is still catching up.", "Try again in a few minutes."),
  200: say("The market's order maker is paused.", "Try again later."),
  201: say("The order maker does not trade this market.", "Pick another market."),
  // price adapter
  300: say("The price source has no fresh price.", "Try again in a minute."),
  301: SOURCES_APART,
  302: SOURCE_UNREAD, 303: SOURCE_UNREAD, 304: SOURCE_UNREAD, 305: SOURCE_UNREAD,
  // insurance module
  500: POOL_MISMATCH, 501: POOL_MISMATCH, 502: POOL_MISMATCH, 503: POOL_MISMATCH, 504: POOL_MISMATCH,
  505: say("Your last deposit is still in its waiting time.", "Try again later."),
  506: NOT_YOURS,
  507: POOL_MISMATCH,
  508: say("This insurance fund is used up, or nearly, so nothing can be put in right now.", "Pick another market, or try again later."),
  509: say("Your receipt still holds shares.", "Withdraw them first."),
  510: say("The share price moved while you were confirming.", "Press again for a new quote."),
  511: say("A withdrawal here has to be asked for first.", "Ask for it, wait, then withdraw."),
  512: say("That is more than you asked to withdraw.", "Enter a smaller amount."),
  513: say("The waiting time of your withdrawal is not over.", "Try again later."),
  514: say("A withdrawal is already asked for.", "Wait for it, or cancel it first."),
  515: say("The payout fell below the quote while you were confirming.", "Press again for a new quote."),
  516: say("Your shares are still worth something, or will be once waiting fees are paid in.", "Ask to withdraw them instead."),
  // launcher
  900: LAUNCH_MISMATCH, 901: LAUNCH_MISMATCH, 902: LAUNCH_MISMATCH, 903: LAUNCH_MISMATCH, 904: LAUNCH_MISMATCH, 905: LAUNCH_MISMATCH,
  906: say("The trading fee is below the minimum.", "Set a higher fee and try again."),
  907: say("One of the launch settings was not accepted.", "Check the numbers and try again."),
  908: say("The money cannot be sent to that account.", "Check that the right wallet is connected."),
  909: say("There are no earnings to claim yet.", "Come back after more trading."),
  910: say("This market's record does not match its launch.", RELOAD),
  911: BUFFER_SETUP, 912: BUFFER_SETUP,
  913: BAD_SOURCE, 914: BAD_SOURCE,
  915: say("This market is already open.", "Find it in My markets."),
  916: REFUSED_LAUNCH, 917: REFUSED_LAUNCH,
  918: say("The market's safety settings did not match the launch.", RELOAD),
  919: say("This wallet may not do this for this market.", "Connect the wallet that launched it."),
  1090: say("The price source's settings were not accepted.", "Pick another token, or reload the page."),
  1091: FEED_NOT_READY,
  1092: say("This page is older than the launcher.", RELOAD),
  1093: REFUSED_LAUNCH,
  1094: FEED_NOT_READY,
  1095: say("The starting price settings were not accepted.", "Check the numbers and try again."),
  1096: say("The price feed list did not match.", RELOAD),
  1097: say("This is still valid, so there is nothing to replace.", "Nothing for you to do."),
  1098: REFUSED_LAUNCH,
  1099: BAD_SOURCE,
  1130: say("The market's price is too far from the token's price.", "Try again in a minute."),
  1131: BAD_SOURCE,
  1132: say("This token's price is too small for these price settings.", "Pick another token."),
  1133: say("This market is not open.", "Reload the page."),
  1134: say("The price is too small for this price move.", "Use a larger max price move."),
  1135: say("The market's price is too old for this step.", SOON),
  1136: say("The market's vault accounts did not match.", RELOAD),
  1137: say("Fees that wait in this market have to be paid out first.", SOON),
  1138: say("This market has not ended yet.", RELOAD),
  1139: say("This market ended just now.", "Press again."),
  // feed relay
  960: FEED_MISMATCH,
  961: say("Price updates for this market are halted for safety.", "Try again later. Closing a position still works."),
  962: FEED_ADMIN,
  963: FEED_SETTING,
  964: FEED_MISMATCH,
  965: SOURCES_APART,
  966: FEED_MISMATCH, 967: FEED_MISMATCH, 968: FEED_MISMATCH, 969: FEED_MISMATCH,
  970: say("The price feed is not set up for this.", RELOAD),
  971: say("The price was updated a moment ago.", "Wait a few seconds and try again."),
  972: say("The price feed is not switched on yet.", "Wait a minute, then try again."),
  973: say("The price source has no price right now that this market can use.", "Try again later."), // it was stopped by hand and reads 0, or it is live and too low for a market to start on
  974: FEED_ADMIN,
  975: FEED_NOT_READY, 976: FEED_NOT_READY,
  977: SOURCE_CHANGED, 978: SOURCE_CHANGED,
  979: BAD_SOURCE,
  980: FEED_ADMIN,
  981: BAD_SOURCE,
  982: say("The settings for this token were not accepted.", "Check the numbers and try again."),
  983: say("The token's price rose so much that this market's size limit no longer fits.", "Launch a new market."),
  984: FEED_MISMATCH,
  // risk controller
  1020: MISMATCH, 1021: MISMATCH, 1022: MISMATCH,
  1023: say("The market did not accept this: a setting is out of range, or the order would not make your position smaller.", "Check the numbers and try again."),
  1024: say("This market is full on this side.", SMALLER),
  1025: say("That is more leverage than this market allows right now.", "Try a smaller size, or add money."),
  1026: say("New positions are not open yet on this market.", "Try again a little later."),
  1027: say("The price moved past your limit.", "Check the new price and try again."),
  1028: say("Only the wallet that owns this market's vault can do this.", "Connect that wallet."),
  1029: say("The market keeps part of its vault while positions are open.", "Try a smaller amount."),
  1030: MISMATCH,
  1031: say("The market's vault has no room for this size.", SMALLER),
  1032: MISMATCH,
  1033: say("The market's price proof was missing.", SOON),
  1034: say("The price is not good enough for a new position right now.", "Try again in a moment. Closing still works."),
  1035: say("The vault is locked for now.", "Try again later."),
  1036: say("The vault is held back while anyone has an open position here.", "Try again once they have closed."),
  1037: REFUSED_RISK, 1038: REFUSED_RISK,
  1039: say("This wallet may not change this market.", "Connect the creator's wallet."),
  1040: say("This market takes orders only through its price servers.", "Reload the page and place the order again."),
  1041: MISMATCH,
  1042: say("A close is already asked for.", "Wait for it. If you asked for it, you can cancel it after about 30 seconds."),
  1043: say("Something is wrong with this order.", RELOAD),
  1044: say("This device may no longer trade.", "Sign once with your wallet."),
  1045: say("Another device was faster.", "Look at your position and try again."),
  1046: say("The order was too slow.", "Try again."),
  1047: say("The price in this order was not accepted.", "Try again."),
  1048: say("The price is moving fast, so openings wait a moment.", "Try again shortly. Closing still works."),
  1049: say("The price passed your limit.", "Try again at the new price."),
  1050: say("This market's price is still catching up with the token's pools.", "Try again in a minute. Closing still works."),
  1051: say("This market is full.", SMALLER),
  1052: say("It is too early for this.", "Wait a few seconds and try again."),
  1053: say("This market does not take this kind of order.", RELOAD),
  1054: say("The price has not reached the level for this.", "Nothing for you to do."),
  1055: say("The price is calm, so there is nothing to act on.", "Nothing for you to do."),
  // risk controller: the creator's lock (lock.ts)
  1056: say("This vault is locked until 7 days after its creator's public notice.", "Try again after that date."),
  1057: say("This market has reached its end, so no new positions open.", "You can still close yours."),
  1058: say("Notice cannot be given here: it was given already, or this vault has no lock.", RELOAD),
  // push feed
  1300: FEED_MISMATCH, 1301: FEED_MISMATCH, 1302: FEED_MISMATCH, 1303: FEED_MISMATCH,
  1304: FEED_ADMIN, 1305: FEED_ADMIN, 1306: FEED_ADMIN,
  1307: FEED_SETTING, 1308: FEED_SETTING,
  1309: say("A price feed change is already waiting.", "Try again later."),
  1310: say("There is no price feed change waiting.", "Reload the page."),
  1311: say("It is too early for this price feed step.", "Try again later."),
  1312: say("This price feed request is too old.", "Press again."),
  1313: say("A price feed limit can only be made stricter.", "Nothing for you to do."),
  1314: FEED_ADMIN,
  1315: say("This price feed is already set up.", "Reload the page."),
  1316: FEED_ADMIN,
  1317: FEED_SETTING, 1318: FEED_SETTING,
};

/** a number none of our programs has: the token program, the wallet's own guard, anything else on the way */
export const UNKNOWN_REFUSAL = say("The network refused this.", "Reload the page and try again.");
export const programSentence = (code: number): string => PROGRAM_SENTENCES[code] ?? UNKNOWN_REFUSAL;

/** the number in a refusal's message, or null: the node's "custom program error: 0x..", or one of ours in brackets at the end of the line or before its ": help" */
export function programCodeOf(message: string): number | null {
  const hex = /custom program error: 0x([0-9a-f]+)/i.exec(message);
  if (hex) return parseInt(hex[1], 16);
  const json = /"Custom"\s*:\s*(\d+)/.exec(message);
  if (json) return Number(json[1]);
  const other = /refused: custom (\d+) \(\1\)/.exec(message);
  if (other) return Number(other[1]);
  const ours = /\((\d{3,4})\)(?=$|:)/.exec(message);
  return ours && PROGRAM_SENTENCES[Number(ours[1])] ? Number(ours[1]) : null;
}

/** the risk controller's set-up refusal: its own sentence says which setting, so it stays (views/rc.ts, RC_SETUP_*) */
const SETUP = /^(?:[^:]*: )?(the (?:risk controller's settings were refused|step was refused because a setting was not accepted).*?) \(\d+\)$/;

/** the sentence for a message that carries a program's number, or null when it carries none */
export function programRefusal(message: string): string | null {
  const setup = SETUP.exec(message);
  if (setup) return `${setup[1][0].toUpperCase()}${setup[1].slice(1)}. ${NO_MONEY} Check the settings and try again.`;
  const code = programCodeOf(message);
  return code === null ? null : programSentence(code);
}
