// @vitest-environment happy-dom
import { afterEach, expect, it } from "vitest";
import { cleanup, render } from "@testing-library/react";
import { Fold, useFoldMemory } from "@/components/lean/addons/Fold";
afterEach(cleanup);

const List = ({ start, there = true }: { start: boolean; there?: boolean }) => {
  const folds = useFoldMemory();
  return there ? <Fold id="a" memory={folds} start={start} summary="Vault" summaryClass="">body</Fold> : null;
};
const row = (c: HTMLElement) => c.querySelector("details")!;
const toggle = (d: HTMLDetailsElement, open: boolean) => { d.open = open; d.dispatchEvent(new Event("toggle")); };

it("opens when the wallet's own data arrives, and does not close by itself when that data is gone (a collect that empties the row)", () => {
  const r = render(<List start={false} />);
  expect(row(r.container).open).toBe(false);
  r.rerender(<List start />); expect(row(r.container).open).toBe(true);
  r.rerender(<List start={false} />); expect(row(r.container).open).toBe(true);
});
it("a row the user closed stays closed over polls", () => {
  const r = render(<List start />);
  toggle(row(r.container), false); r.rerender(<List start />); expect(row(r.container).open).toBe(false);
});
it("a row that leaves the list for a moment (its re-read failed on a busy network) comes back as the user left it", () => {
  const r = render(<List start={false} />);
  toggle(row(r.container), true);
  r.rerender(<List start={false} there={false} />); r.rerender(<List start={false} />); expect(row(r.container).open).toBe(true);
  toggle(row(r.container), false);
  r.rerender(<List start there={false} />); r.rerender(<List start />); expect(row(r.container).open).toBe(false);
});
