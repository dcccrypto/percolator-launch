/**
 * A request to leave a fund names the most it pays. In a settled market the program does not keep to it: each gets the shares' part, with what came in after the request (InsuranceModule ops 2 and 8;
 * percolator-lean companions/docs/buffer-end.md). So the limit is taken off what is read, for the page and for the press alike. For the page a market that cannot be read keeps the limit: that
 * promises less. At the press it throws: whether the amount on the button still holds is then not known.
 */
import { STATUS, parseMarket, type StakeView } from "@percolator/lean";
import type { AddonsContext } from "./context";

/** no limit: more than any share of any fund can be */
const NONE = 2n ** 64n - 1n;
export async function asPaid<S extends StakeView>(ctx: AddonsContext, s: S, atPress = false): Promise<S> {
  if (!s.request) return s;
  try {
    const a = await ctx.conn.getAccountInfo(s.pool.market, "confirmed");
    if (!a?.owner.equals(ctx.lean.deployment.programs.percolator) || parseMarket(Buffer.from(a.data)).status !== STATUS.RESOLVED) return s;
  } catch (e) { if (atPress) throw e; return s; }
  return { ...s, request: { ...s.request, most: NONE } };
}
