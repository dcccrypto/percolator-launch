/**
 * What a program's refusal means, for the person who pressed. The programs answer with a name and a number ("core refused: oracleStale (106)", "claim: launcher.nothingAccrued (909)",
 * "3GURoM8o… refused: custom 1311 (1311)"); a flow that knows more says it itself (seat/words.ts for orders, views/lp-withdraw.ts, views/rc.ts). A refused transaction is undone whole,
 * so the step that was refused changed nothing: that is said too. The number stays at the end, for whoever asks for help.
 */
const AGAIN = "Reload the page and try again.", FEED = "The market's price source could not be read.", SOON = "Wait a moment and try again.";
const span = (from: number, to: number, text: string): Record<number, string> => Object.fromEntries(Array.from({ length: to - from + 1 }, (_, i) => [from + i, text]));
const MATCH = `What was sent does not fit this market. ${AGAIN}`, SETUP = `The market's settings were refused. Change them and try again.`;
const WORDS: Readonly<Record<number, string>> = {
  // Core 100-130
  100: `This market's account could not be read. ${AGAIN}`, 101: `This is not possible in the market's present state; it may have ended. ${AGAIN}`,
  102: "This wallet may not do this. Use the wallet that owns it.", 103: "One of the values was refused. Check the amount and try again.",
  104: `The price moved further than one step allows. ${SOON}`, 105: "The market still has a fresh price, so it cannot be ended this way.",
  106: `The market's price is too old right now. ${SOON}`, 107: "There is not enough margin for this. A smaller amount can go through.", 108: "There is not enough free money for this amount. Try a smaller one.",
  ...span(109, 113, MATCH), 114: "This market has reached its limit of open positions. Try a smaller size or the other side.", 116: "This position has enough margin and cannot be closed by others.",
  118: "There are still open positions in this market. Wait until they are closed.", 119: "There is still money of others in this market. Wait until it is settled.",
  120: MATCH, 121: MATCH, 122: "Another of your positions has to be brought up to date first. Try again in a moment.", 123: `This market does not know this action. ${AGAIN}`,
  125: "This position is closed already.", 126: `The price was updated in the same moment. ${SOON}`, 127: "This market belongs to another version of the exchange. Open it from the list of markets.",
  130: "The price has just jumped, and the market's own price is still catching up. Try again in a few minutes.",
  // launcher
  ...span(900, 919, MATCH), 906: SETUP, 907: SETUP, 909: "There is nothing to claim yet.", 914: FEED, 915: "This market is open already.",
  1090: SETUP, 1091: FEED, 1094: FEED, 1095: SETUP, 1099: FEED, ...span(1130, 1132, FEED), 1133: "This market is not open yet.", 1134: FEED, 1135: `The market's price is too old right now. ${SOON}`,
  // price relay and price feeds
  961: "The price source of this market is stopped for safety.", 965: `The price is too uncertain right now. ${SOON}`, 971: `The last price update was only a moment ago. ${SOON}`,
  972: FEED, ...span(976, 978, FEED), 983: "This market has reached its limit of open positions. Try a smaller size.", ...span(1300, 1318, `${FEED} ${SOON}`),
  // pool rules 1020-1055
  1020: MATCH, 1021: MATCH, 1022: MATCH, 1023: SETUP, 1024: "This side of the market is full. Try a smaller size.", 1025: "This is more leverage than the market allows. Try a smaller size or put in more money.",
  1026: "New positions are not open yet in this market.", 1027: "The price passed your limit.", 1028: "Only the wallet that put in the liquidity can do this.", 1029: "Part of the liquidity has to stay for the positions that are open. Take out less, or wait until they are closed.",
  1030: MATCH, 1031: "The market's liquidity cannot take this size right now. A smaller one can go through.", 1032: MATCH, 1033: `${FEED} ${SOON}`, 1034: `The token's price is missing or too far from the market's. ${SOON}`,
  1035: "The liquidity is locked while the market's risk rules need it. Take out less, or wait until positions are closed.", 1036: "The liquidity stays until all positions in this market are closed.", 1039: "Only the wallet that launched this market can do this.",
  1042: "A close is already asked for here. Wait until it fills, or cancel it after 20 seconds.", 1050: `The prices of the token's pools are too far apart right now. ${SOON}`, 1051: "This market is full. Try a smaller size.", 1052: "It is too early for this. Wait a few seconds and try again.",
  1054: "The price for this has not been reached.", 1055: "The market is healthy, so this kind of close does not apply. Close normally.",
};
/** a refusal in the programs' own form. Words that a flow has written itself end in a number too ("… retry (106)") and are left alone */
const RAW = /(?:\brefused: (?:custom \d+|[A-Za-z]+(?:\(\d+\))?)|\b(?:launcher|relay|risk|feedRelay|riskController|pushFeed)\.\w+(?:\(\d+\))?) \((\d{3,4})\)/i;
export const refusalCode = (message: string): number | null => { const m = RAW.exec(message); return m ? Number(m[1]) : null; };
/** null: no refusal in the programs' form, or a number nobody has written words for */
export const refusalWords = (message: string): string | null => { const code = refusalCode(message), t = code === null ? undefined : WORDS[code]; return t ? `${t} This step changed nothing. (${code})` : null; };
