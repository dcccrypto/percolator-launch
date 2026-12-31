/** The risk page of the Lean build, for the rewritten Core and its add-ons (24 Dec 2026). Engine facts: percolator-lean, Percolator/Core/Audit/Headline.lean ("what Core promises"). */
export const READ_FIRST = "This site runs on Solana devnet with test money only: nothing you put in here is real money, and you can lose all of it. It is beta software. Nobody outside the project has audited it, and the security review of the newest add-on programs is not finished.";
export const RISK_SECTIONS: { title: string; items: string[] }[] = [
  { title: "Trading", items: [
    "You can lose everything you put into a market. Each market holds your money apart: what is in one does not protect a position in another.",
    "Anyone can take over or close your positions when your money in that market no longer covers its maintenance margin.",
    "A market pays only from its own money. A gain waits until the losing side has paid, and a market's losers may not be able to pay its winners in full.",
    "A gain that has not been paid yet cannot go to your wallet and does not count towards a new position.",
    "When a losing position is closed, the other side of that market can be made smaller by the same amount.",
    "Orders fill against the market's own vault. If it runs out, or a limit is reached, an order can fail, and so can a close.",
    "Funding is paid between longs and shorts, and its direction can change.",
    "In each market you hold one position at a time, long or short.",
  ] },
  { title: "Prices", items: [
    "The price of a token comes from its own trading pools: two of three price servers have to agree on it. A market follows its feed only a small step at a time, so in a fast move its price lags behind.",
    "A token with thin pools can be moved by one large trade, and the market follows.",
    "Nothing but a token's own pools is asked for its price. When a token has one deep pool and that pool is old or pushed off at the moment of a launch, the market starts at that wrong price.",
    "If a feed stops, new positions are blocked. After a day without a price this site lets the market be wound down, and its positions settle at the last price. The program itself lets anyone do that sooner.",
  ] },
  { title: "Markets made by users", items: [
    "Anyone can create a market. A market is only as good as the money behind it, and a bad one can take all the free money of the people who trade in it.",
    "The creator's vault is on the other side of every trade. It earns the spread and loses when traders win.",
    "The creator cannot take money out of the vault while anyone has an open position there. There is no time limit.",
    "The program can lock the vault of a newer market made by a user; the market's page says whether yours is locked. A locked vault keeps all of its money until 7 days after its creator's public notice. From then on nobody can open, and anybody may close the positions that are left: our keeper does, and there is a button on the market's page.",
    "On a market without that lock, this site also keeps the money a creator starts it with in the vault for as long as the market is open and has a price. That is a rule of this site, not of the programs.",
    "A market's margins, trading fee and spread are set at launch and this site offers no way to change them. Its leverage limit and size move by themselves with its vault. On chain its creator can still change the leverage limit, the size and the size cost, within program limits.",
    "Size cost: when a side is more full after your order, the whole order costs more. An order that turns your position round pays it only for the part that opens. The first trader of a market can pay it too, with a big order. The order box shows it before you press.",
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
