/** The risk page of the Lean build, for the rewritten Core and its add-ons (24 Dec 2026). Engine facts: percolator-lean, Percolator/Core/Audit/Headline.lean ("what Core promises"). */
export const READ_FIRST = "This is beta software on a test network. Nobody outside the project has audited it, and the security review of the newest add-on programs is not finished. Never put in money you cannot lose.";
export const RISK_SECTIONS: { title: string; items: string[] }[] = [
  { title: "Trading", items: [
    "You can lose everything in your trading account. Your free money is shared by all your positions.",
    "Anyone can take over or close your positions when your account no longer covers its maintenance margins. One position can go while the account total still looks fine.",
    "A market pays only from its own money. A gain waits until the losing side has paid, and a market's losers may not be able to pay its winners in full.",
    "A gain that has not been paid yet cannot be withdrawn and does not count towards a new position.",
    "When a losing position is closed, the other side of that market can be made smaller by the same amount.",
    "Orders fill against the market's own liquidity. If it runs out, or a limit is reached, an order can fail, and so can a close.",
    "Funding is paid between longs and shorts, and its direction can change.",
    "An account holds at most 8 positions.",
  ] },
  { title: "Prices", items: [
    "Prices come from Pyth. A market follows its feed only a small step per slot, so in a fast move its price lags behind.",
    "If a feed stops, new positions are blocked. Anyone can then wind the market down, and its positions settle at the last price.",
  ] },
  { title: "Markets made by users", items: [
    "Anyone can create a market. A market is only as good as the money behind it, and a bad one can take all the free money of the people who trade in it.",
    "The creator's liquidity is on the other side of every trade. It earns the spread and loses when traders win.",
    "The creator cannot take the liquidity back while anyone has an open position there. There is no time limit.",
    "A market's margins and trading fee are set at launch. Its creator can change the leverage limit, the market's size and the extra fee charged when the market is busy, within program limits.",
  ] },
  { title: "Earn", items: [
    "A market buffer pays what losing traders cannot. The creator's share goes first, then yours. You can lose all of it.",
    "A withdrawal takes a request, a delay, and then a short window to finish it. Miss the window and you ask again.",
    "Losses during the delay still count against you.",
  ] },
  { title: "Position NFTs", items: [
    "Whoever holds the NFT controls the position and its money. It is frozen in your wallet: a wallet cannot send it, and this app has no way to sell it yet.",
  ] },
  { title: "Who can change things", items: [
    "The programs can still be upgraded. The project holds the upgrade keys, so it could change the rules or move the money inside them.",
    "The protocol can halt a market's price. New positions then stop.",
  ] },
  { title: "This site", items: [
    "The site, its price charts and its network connection can be slow, wrong or down. What counts is what the programs hold on chain.",
    "Test funds have no value, and test markets can be reset at any time.",
  ] },
];
