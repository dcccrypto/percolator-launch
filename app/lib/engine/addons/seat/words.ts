/** What a trader is told when an order against a pool does not fill: the program's codes 1040 to 1053 and the price servers' own (pool-order IFACE v1). */
export const WRONG = "Something is wrong with this order. Nothing happened.";
const BY_CODE: Record<number, string> = {
  1040: WRONG, 1041: WRONG, 1043: WRONG, 1047: WRONG, 1053: WRONG,
  1042: "You asked for a close. Wait for it, or cancel it after 10 seconds.",
  1044: "This device may no longer trade. Sign once with your wallet.",
  1045: "Another device was faster. Look at your position and try again.",
  1046: "Too slow. Nothing happened, try again.",
  1048: "The price is moving fast. Openings wait a moment.",
  1050: "The token's last trade and its pool are too far apart right now. Openings wait until they meet again. Nothing happened.",
  1049: "The price passed your limit. Nothing happened.",
  1051: "This market is full. Try a smaller order.",
  1052: "Not yet. Wait a few seconds and try again.",
  1022: "The market could not take this order right now. Nothing happened.",
  1023: "This order would not make your position smaller. Nothing happened.",
  1024: "This market is full. Try a smaller order.",
  1025: "Too much leverage for this market. Try a smaller order or deposit more.",
  1026: "New positions are not open yet on this market.",
  1031: "The market's liquidity cannot take this order right now. Try a smaller size.",
};
/** a server's "no": it will never sign this order */
const BY_WORD: Record<string, string> = {
  form: WRONG, pool: WRONG, seat: WRONG,
  old: "The price servers have just started. Press again.",
  over: BY_CODE[1046], long: WRONG, number: BY_CODE[1045], key: BY_CODE[1044], asked: BY_CODE[1042],
  busy: "The price servers are busy. Press again in a moment.",
  small: "This order is too small for the price servers. Try a larger size.",
  price: "There is no live price right now. Try again in a moment.",
  spoil: "Several of your orders failed on their own terms. New positions are open to you again tomorrow; closing always works.",
};
export const codeText = (code: number): string => BY_CODE[code] ?? `The market refused this order (${code}). Nothing happened.`;
export const noText = (word: string): string => BY_WORD[word] ?? "The price servers refused this order. Nothing happened.";

export const CONSENT = "Allow this browser to trade for you? It can open and close positions in this market. It can never withdraw.";
export const APART = "The token's last trade and its pool are too far apart right now. Openings wait until they meet again; closing works.";
export const NO_CAP = "The limit of this market is still being measured from the token's pools. Openings start in a moment; closing works.";
export const SERVERS_AWAY = "Fast trading is down. You can close with your wallet.";
export const UNSURE = "The answer got lost. Look at your position before you press again.";
export const LATE = "Nothing happened: no price server filled the order in time. Try again.";
