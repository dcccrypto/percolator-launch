/** The creator's page after $50 was taken out: the pool's own balance was new after 2 s, the list's figure came many seconds later on a chain with 500 markets, and the page said "Pool $1,103" and "Not paid in yet -$50.00" */
import { renderHook } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { useSameMoment } from "@/components/lean/app/pages/LeanCreatorMarket";

type P = { worth: bigint | null | undefined; pool: bigint | null };
const page = (first: P) => { const h = renderHook((p: P) => useSameMoment(p.worth, p.pool), { initialProps: first }); return (p: P) => { h.rerender(p); h.rerender(p); return h.result.current; }; };
describe("the pool's figure", () => {
  it("money that left is gone from it as soon as the balance shows it, and nothing is called not paid in yet", () => {
    const show = page({ worth: undefined, pool: 1103n }); expect(show({ worth: 1103n, pool: 1103n })).toBe(1103n);
    expect(show({ worth: 1053n, pool: 1103n })).toBe(1053n); expect(show({ worth: 1053n, pool: 1053n })).toBe(1053n);
    expect(show({ worth: 1153n, pool: 1053n })).toBe(1153n); // the same for money that goes in
    expect(show({ worth: 1153n, pool: 1153n })).toBe(1153n); expect(show({ worth: undefined, pool: 1153n })).toBe(1153n); expect(show({ worth: 1103n, pool: 1153n })).toBe(1103n); // as the page has it: the new read starts with nothing
  });
  it("what open positions owe the pool stays in it: the list's figure counts again once the list is newer", () => {
    const show = page({ worth: undefined, pool: 1110n }); expect(show({ worth: 1100n, pool: 1110n })).toBe(1110n); // the first look: both are as they are
    expect(show({ worth: 1050n, pool: 1110n })).toBe(1050n); expect(show({ worth: 1050n, pool: 1061n })).toBe(1061n); expect(show({ worth: 1050n, pool: 1064n })).toBe(1064n);
    expect(show({ worth: undefined, pool: 1064n })).toBe(1064n); expect(show({ worth: null, pool: null })).toBeNull();
  });
});
